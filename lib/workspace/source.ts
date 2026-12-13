import { readFile, stat } from "node:fs/promises";
import { isAbsolute, relative } from "node:path";

import type { RequestContext } from "../../contracts/workspace.ts";
import type { SourceReadOutcome, SourceRef, SourceRequest } from "../../contracts/evidence.ts";
import { sha256Hex } from "../storage/hash.ts";
import { resolveReadablePath } from "./scope.ts";

/**
 * Current-source verification: a graph or index location is a hint until the
 * bytes on disk are read through the scope guard and hashed.
 */

/** Bounded range size, matching the native read limit by default. */
export const DEFAULT_MAX_LINES = 2_000;

export interface SourceReadOptions {
  maxLines?: number;
}

function isErrno(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === code;
}

/** Offsets where each line starts; a trailing newline does not create an empty line. */
function lineStarts(text: string): number[] {
  if (text.length === 0) {
    return [];
  }
  const starts = [0];
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 10 && index + 1 < text.length) {
      starts.push(index + 1);
    }
  }
  return starts;
}

function workspaceRelativePath(ctx: RequestContext, realPath: string, fallback: string): string {
  const candidate = relative(ctx.workspace.root, realPath);
  if (candidate === "" || candidate.startsWith("..") || isAbsolute(candidate)) {
    return fallback;
  }
  return candidate;
}

/**
 * Whether decoded source is text at all.
 *
 * `readSourceRange` decodes with a lenient UTF-8 decoder on purpose: every range it serves is
 * line-addressed, and a caller that sees the replacement character can decide what to do with it.
 * A caller that may not print what it read needs the decision instead, so this answers it from the
 * decoded text: a NUL byte survives the decode and an undecodable sequence becomes U+FFFD, and
 * either one means the range is binary or undecodable. A file whose own bytes are literally U+FFFD
 * is refused with them — the guard fails closed rather than risk quoting bytes it cannot read.
 */
export function isDecodableText(text: string): boolean {
  return !text.includes("\u0000") && !text.includes("\uFFFD");
}

/**
 * Reads the current bytes of one file and verifies the requested range.
 *
 * A hash or line-range mismatch is `stale` and carries the current hash and
 * line count instead of the old text; a file over the line limit is `partial`
 * with the limit that cut it.
 */
export async function readSourceRange(
  ctx: RequestContext,
  request: SourceRequest,
  options: SourceReadOptions = {},
): Promise<SourceReadOutcome> {
  const guarded = await resolveReadablePath(ctx.authorizedScope, ctx.workspace, request.relativePath);
  if (guarded.status === "denied") {
    return guarded;
  }

  try {
    const info = await stat(guarded.realPath);
    if (!info.isFile()) {
      return {
        status: "denied",
        reason: "not-a-regular-file",
        detail: `${request.relativePath} is not a regular file`,
      };
    }
  } catch (error) {
    if (isErrno(error, "ENOENT") || isErrno(error, "ENOTDIR")) {
      return { status: "missing", relativePath: request.relativePath, detail: "the file no longer exists" };
    }
    return { status: "denied", reason: "unresolvable", detail: `${request.relativePath}: ${String(error)}` };
  }

  let bytes: Uint8Array;
  try {
    bytes = await readFile(guarded.realPath);
  } catch (error) {
    if (isErrno(error, "ENOENT")) {
      return { status: "missing", relativePath: request.relativePath, detail: "the file was removed during the read" };
    }
    return { status: "denied", reason: "unresolvable", detail: `${request.relativePath}: ${String(error)}` };
  }

  const contentHash = sha256Hex(bytes);
  const text = new TextDecoder("utf-8").decode(bytes);
  const starts = lineStarts(text);
  const lineCount = starts.length;

  if (request.expectedContentHash !== undefined && request.expectedContentHash !== contentHash) {
    return {
      status: "stale",
      stale: {
        relativePath: workspaceRelativePath(ctx, guarded.realPath, guarded.relativePath),
        startLine: request.startLine ?? 1,
        endLine: request.endLine ?? 0,
        reason: "content-changed",
        detail: "the file changed since this location was indexed",
      },
      current: { contentHash, lineCount },
    };
  }

  const startLine = request.startLine ?? 1;
  let endLine = request.endLine ?? lineCount;
  if (lineCount === 0 || startLine < 1 || endLine < startLine || startLine > lineCount || endLine > lineCount) {
    return {
      status: "stale",
      stale: {
        relativePath: workspaceRelativePath(ctx, guarded.realPath, guarded.relativePath),
        startLine,
        endLine,
        reason: "range-out-of-bounds",
        detail: `requested lines ${startLine}-${endLine} but the file has ${lineCount}`,
      },
      current: { contentHash, lineCount },
    };
  }

  const maxLines = options.maxLines ?? DEFAULT_MAX_LINES;
  let limit: string | undefined;
  if (endLine - startLine + 1 > maxLines) {
    endLine = startLine + maxLines - 1;
    limit = `max-lines:${maxLines}`;
  }

  const rangeStart = starts[startLine - 1] ?? 0;
  const rangeEnd = endLine < lineCount ? (starts[endLine] ?? text.length) : text.length;
  const rangeText = text.slice(rangeStart, rangeEnd);

  if (request.expectedText !== undefined) {
    // A single-line expectation may omit its terminator; anything else must match byte-exactly.
    const withoutTerminator = rangeText.replace(/\r?\n$/, "");
    if (request.expectedText !== rangeText && request.expectedText !== withoutTerminator) {
      return {
        status: "stale",
        stale: {
          relativePath: workspaceRelativePath(ctx, guarded.realPath, guarded.relativePath),
          startLine,
          endLine,
          reason: "range-text-mismatch",
          detail: "the text at this location no longer matches",
        },
        current: { contentHash, lineCount },
      };
    }
  }

  const ref: SourceRef = {
    workspaceId: ctx.workspace.id,
    relativePath: workspaceRelativePath(ctx, guarded.realPath, guarded.relativePath),
    contentHash,
    startLine,
    endLine,
    ...(request.symbol === undefined ? {} : { symbol: request.symbol }),
    ...(request.indexGeneration === undefined ? {} : { indexGeneration: request.indexGeneration }),
  };

  if (limit !== undefined) {
    return { status: "partial", ref, text: rangeText, lineCount, truncated: true, limit };
  }
  return { status: "verified", ref, text: rangeText, lineCount, truncated: false };
}

/** Re-verifies an existing reference against the current bytes. */
export async function verifySourceRange(
  ctx: RequestContext,
  ref: SourceRef,
  options: SourceReadOptions = {},
): Promise<SourceReadOutcome> {
  return await readSourceRange(
    ctx,
    {
      relativePath: ref.relativePath,
      startLine: ref.startLine,
      endLine: ref.endLine,
      expectedContentHash: ref.contentHash,
      ...(ref.symbol === undefined ? {} : { symbol: ref.symbol }),
      ...(ref.indexGeneration === undefined ? {} : { indexGeneration: ref.indexGeneration }),
    },
    options,
  );
}
