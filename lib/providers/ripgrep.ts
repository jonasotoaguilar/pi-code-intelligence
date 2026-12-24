import { relative } from "node:path";

import Type from "typebox";
import Value from "typebox/value";

import type { CommandRunner, TextSearchProvider } from "../../contracts/ports.ts";
import type { RequestContext } from "../../contracts/workspace.ts";
import type { Evidence, EvidenceOutcome, EvidenceResult, TextCapabilities, TextSearchQuery } from "../../contracts/evidence.ts";
import { readSourceRange } from "../workspace/source.ts";
import { resolveReadablePath } from "../workspace/scope.ts";
import { createCommandRunner } from "./exec.ts";

/**
 * Ripgrep adapter: `rg --json` only.
 *
 * Native outcomes stay distinct (exit 0 matches, exit 1 no match, exit 2 error,
 * `ENOENT` no backend), the child is bounded and cancellable, and each reported
 * line is re-read through the scope guard before it becomes evidence.
 */

export const DEFAULT_TIMEOUT_MS = 10_000;
export const DEFAULT_MAX_MATCHES = 200;
export const DEFAULT_PREVIEW_CHARS = 200;
/**
 * Hard ceiling for one search's match list: the `TextSearchQuery` contract maximum
 * (`contracts/evidence.ts`). An explicit query `maxMatches` is honored up to this bound even
 * when it exceeds the configured default (a paginated text search asks for `offset + limit`,
 * which can reach 10_500; the excess is cut here and the `match-limit` footer names the
 * effective bound, so the truncation is never reported under the requested number).
 */
export const MAX_MATCHES_CEILING = 10_000;

const MatchEventSchema = Type.Object({
  type: Type.Literal("match"),
  data: Type.Object({
    path: Type.Object({ text: Type.String() }),
    lines: Type.Object({ text: Type.String() }),
    line_number: Type.Integer({ minimum: 1 }),
    submatches: Type.Array(
      Type.Object({ match: Type.Object({ text: Type.String() }), start: Type.Integer(), end: Type.Integer() }),
    ),
  }),
});

export interface RipgrepOptions {
  runner?: CommandRunner;
  binary?: string;
  timeoutMs?: number;
  maxMatches?: number;
  maxOutputBytes?: number;
  maxPreviewChars?: number;
}

interface RawMatch {
  path: string;
  line: number;
  text: string;
}

function previewOf(text: string, maxChars: number): string {
  const collapsed = text.replace(/\r?\n$/, "").trim();
  return collapsed.length > maxChars ? `${collapsed.slice(0, maxChars)}…` : collapsed;
}

function firstLine(stderr: string): string {
  const [line] = stderr.split("\n");
  return (line ?? "").trim();
}

function stripDotSlash(path: string): string {
  return path.startsWith("./") ? path.slice(2) : path;
}

export function createRipgrepProvider(options: RipgrepOptions = {}): TextSearchProvider {
  const runner = options.runner ?? createCommandRunner();
  const binary = options.binary ?? "rg";
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxMatches = options.maxMatches ?? DEFAULT_MAX_MATCHES;
  const maxPreviewChars = options.maxPreviewChars ?? DEFAULT_PREVIEW_CHARS;

  async function searchPaths(
    ctx: RequestContext,
    query: TextSearchQuery,
  ): Promise<{ status: "ok"; paths: string[]; unresolved: string[] } | { status: "denied"; detail: string }> {
    const scope = ctx.authorizedScope;
    if (scope.readRoots.length === 0) {
      return { status: "denied", detail: "no authorized read roots for this call" };
    }

    const requested = query.paths ?? [...scope.readRoots];
    const paths: string[] = [];
    const unresolved: string[] = [];
    let wholeWorkspace = false;

    for (const requestedPath of requested) {
      const guarded = await resolveReadablePath(scope, ctx.workspace, requestedPath);
      if (guarded.status === "denied") {
        unresolved.push(`${requestedPath}: ${guarded.reason}`);
        continue;
      }
      const workspaceRelative = relative(ctx.workspace.root, guarded.realPath);
      if (workspaceRelative === "") {
        wholeWorkspace = true;
        continue;
      }
      paths.push(workspaceRelative);
    }

    if (wholeWorkspace) {
      return { status: "ok", paths: [], unresolved };
    }
    if (paths.length === 0) {
      return { status: "denied", detail: unresolved.join("; ") || "no readable paths to search" };
    }
    return { status: "ok", paths, unresolved };
  }

  return {
    capabilities(): TextCapabilities {
      return { literal: true, regex: true, cancellation: true };
    },

    async search(ctx: RequestContext, query: TextSearchQuery): Promise<EvidenceOutcome> {
      const searched = await searchPaths(ctx, query);
      if (searched.status === "denied") {
        return { status: "denied", reason: "unknown-scope", detail: searched.detail };
      }

      const args = ["--json", "--no-config"];
      if (query.mode === "literal") {
        args.push("--fixed-strings");
      }
      if (query.caseSensitive === false) {
        args.push("--ignore-case");
      }
      if (query.maxMatchesPerFile !== undefined) {
        args.push("--max-count", String(query.maxMatchesPerFile));
      }
      // An explicit "." keeps the search rooted in the workspace instead of stdin.
      args.push("--", query.pattern, ...(searched.paths.length === 0 ? ["."] : searched.paths));

      const result = await runner.run(binary, {
        args,
        cwd: ctx.workspace.root,
        timeoutMs: Math.max(1, Math.min(timeoutMs, ctx.deadlineMs)),
        signal: ctx.signal,
        ...(options.maxOutputBytes === undefined ? {} : { maxOutputBytes: options.maxOutputBytes }),
      });

      if (result.cancelled) {
        return { status: "cancelled" };
      }
      if (result.timedOut) {
        return { status: "timeout", deadlineMs: ctx.deadlineMs };
      }
      if (result.spawnErrorCode === "ENOENT") {
        return {
          status: "backend-failure",
          reason: "missing-backend",
          detail: `rg is not installed on PATH (${binary}); use the filesystem provider instead`,
        };
      }
      if (result.spawnErrorCode !== undefined) {
        return { status: "backend-failure", reason: "spawn-failure", detail: result.spawnErrorCode };
      }
      if (result.exitCode === 2 || (result.exitCode !== 0 && result.exitCode !== 1)) {
        return {
          status: "backend-failure",
          reason: "exit-failure",
          detail: firstLine(result.stderr) || `rg exited with ${String(result.exitCode)}`,
        };
      }

      const limits: string[] = [...searched.unresolved.map((entry) => `outside-scope:${entry}`)];
      const unresolved: string[] = [...searched.unresolved];
      if (result.truncated) {
        limits.push(`output-truncated:${result.stdout.length}`);
      }

      const raw: RawMatch[] = [];
      const lines = result.stdout.split("\n");
      for (const [index, line] of lines.entries()) {
        if (line.trim() === "") {
          continue;
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch {
          const isLast = lines.slice(index + 1).every((rest) => rest.trim() === "");
          if (result.truncated && isLast) {
            continue;
          }
          return {
            status: "backend-failure",
            reason: "invalid-response",
            detail: `rg event ${index} is not JSON: ${line.slice(0, 120)}`,
          };
        }
        if (typeof parsed !== "object" || parsed === null) {
          return { status: "backend-failure", reason: "invalid-response", detail: `rg event ${index} is not an object` };
        }
        if ((parsed as { type?: unknown }).type !== "match") {
          continue;
        }
        if (!Value.Check(MatchEventSchema, parsed)) {
          return {
            status: "backend-failure",
            reason: "invalid-response",
            detail: `rg match event ${index} does not carry path, line number and text`,
          };
        }
        raw.push({
          path: stripDotSlash(parsed.data.path.text),
          line: parsed.data.line_number,
          text: parsed.data.lines.text,
        });
      }

      // An explicit query bound wins over the configured default, up to the contract ceiling;
      // an omitted bound keeps the configured default. The footer below names this effective
      // limit, so a request clamped at the ceiling is reported at the ceiling.
      const configured = Math.min(MAX_MATCHES_CEILING, Math.max(1, Math.floor(maxMatches)));
      const limit =
        query.maxMatches === undefined
          ? configured
          : Math.min(MAX_MATCHES_CEILING, Math.max(1, Math.floor(query.maxMatches)));
      const items: Evidence[] = [];
      for (const match of raw) {
        if (items.length >= limit) {
          limits.push(`match-limit:${limit}`);
          break;
        }
        const guarded = await resolveReadablePath(ctx.authorizedScope, ctx.workspace, match.path);
        if (guarded.status === "denied") {
          unresolved.push(`${match.path}: ${guarded.reason}`);
          limits.push(`outside-scope:${match.path}`);
          continue;
        }

        const workspaceRelative = relative(ctx.workspace.root, guarded.realPath);
        const read = await readSourceRange(ctx, {
          relativePath: workspaceRelative === "" ? guarded.relativePath : workspaceRelative,
          startLine: match.line,
          endLine: match.line,
          expectedText: match.text,
        });
        if (read.status === "denied") {
          unresolved.push(`${match.path}: ${read.reason}`);
          limits.push(`denied:${match.path}`);
          continue;
        }
        if (read.status === "missing") {
          limits.push(`missing:${match.path}`);
          continue;
        }
        if (read.status === "stale") {
          limits.push(`stale:${match.path}:${match.line}:${read.stale.reason}`);
          continue;
        }

        items.push({
          id: `rg:${read.ref.relativePath}:${match.line}:${read.ref.contentHash.slice(0, 12)}`,
          kind: "text-match",
          provenance: { provider: "ripgrep", operation: "rg --json", revision: read.ref.contentHash },
          confidence: "verified",
          freshness: "current",
          refs: [read.ref],
          mode: query.mode,
          line: match.line,
          preview: previewOf(match.text, maxPreviewChars),
        });
      }

      const evidence: EvidenceResult<Evidence> = {
        items,
        completeness: limits.length === 0 && unresolved.length === 0 ? "complete-within-scope" : "partial",
        unresolved,
        limits,
      };

      if (items.length === 0 && limits.length === 0 && unresolved.length === 0) {
        return { status: "no-matches", value: evidence };
      }
      if (evidence.completeness !== "complete-within-scope") {
        return { status: "partial", value: evidence, limits };
      }
      return { status: "ok", value: evidence };
    },

    async close(): Promise<void> {
      // One short-lived child per call; nothing is owned between calls.
    },
  };
}
