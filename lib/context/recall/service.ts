import type {
  BlobStore,
  CaptureLevel,
  Completeness,
  StorageResult,
  StorageScope,
  ToolResultRecord,
  ToolResultRepository,
} from "../../../contracts/ports.ts";
import type { RecallInput, RecallLine, RecallMatch, RecallPage, RecallResult } from "../../../contracts/tools.ts";
import { RECALL_NOTE } from "../../../contracts/tools.ts";
import { executionOutcome } from "../../output/pipeline.ts";
import { isSha256Hex, sha256Hex } from "./hash.ts";
import { isRecallId, type RecallIdAllocator } from "./ids.ts";

/**
 * Recall over the session-scoped store (docs/adrs/0006-session-recall-store.md).
 *
 * The service is scoped to one workspace and session for its whole life: every lookup and every
 * byte read passes through the storage ports with that scope, so another session's row is
 * `denied` and another session's bytes are never reachable. It reads stored bytes only; nothing
 * here can execute a command.
 */

export interface RecallLimits {
  /** Lines returned when the caller asks for no page size. */
  defaultLines: number;
  maxLines: number;
  defaultMatches: number;
  maxMatches: number;
  contextLines: number;
  maxContextLines: number;
  /** Byte cap for one response; the page ends early and says so. */
  maxBytes: number;
}

export const DEFAULT_RECALL_LIMITS: RecallLimits = Object.freeze({
  defaultLines: 200,
  maxLines: 2_000,
  defaultMatches: 50,
  maxMatches: 500,
  contextLines: 3,
  maxContextLines: 20,
  maxBytes: 64 * 1024,
});

/**
 * The command label of a captured result. The storage row keeps hashes and identity only, so
 * the label lives with the session's own files and is purged with them.
 */
export interface RecallLabels {
  read(id: string): string | undefined;
  write(id: string, command: string): void;
}

export interface CaptureRequest {
  branchId: string;
  callId: string;
  toolName: string;
  /** Original command or tool label, stored byte-exact. */
  command: string;
  /** The complete output this side holds; never a re-run of the command. */
  outputText: string;
  /** Absent when the host reported no exit status (timeout, abort): it stays unknown. */
  exitCode?: number;
  captureLevel: CaptureLevel;
  completeness: Completeness;
  receivedAt?: string;
}

export type CaptureOutcome =
  | { status: "captured"; id: string; record: ToolResultRecord }
  /** The same call id was already captured: the stored result is returned, not rewritten. */
  | { status: "replayed"; id: string; record: ToolResultRecord }
  | { status: "unavailable"; reason: string };

/** The storage surface recall needs; the F04 repository type is the single source of it. */
export type RecallStorage = Pick<ToolResultRepository, "record" | "byId" | "byCall">;

export interface RecallServiceOptions {
  scope: StorageScope;
  storage: RecallStorage;
  blobs: Pick<BlobStore, "put" | "get">;
  labels: RecallLabels;
  ids: RecallIdAllocator;
  limits?: Partial<RecallLimits>;
  now?: () => Date;
}

export interface RecallService {
  capture(request: CaptureRequest): CaptureOutcome;
  recall(request: RecallInput): RecallResult;
}

interface Lines {
  lines: RecallLine[];
  /** Bytes of each line including the newline that follows it in the stored text. */
  byteLengths: number[];
  totalBytes: number;
}

/** Splits on `\n`; a trailing newline ends the last line instead of adding an empty one. */
function splitLines(text: string): Lines {
  const parts = text.split("\n");
  if (parts.length > 0 && parts[parts.length - 1] === "") {
    parts.pop();
  }
  return {
    lines: parts.map((line, index) => ({ number: index + 1, text: line })),
    byteLengths: parts.map((line) => Buffer.byteLength(line, "utf8") + 1),
    totalBytes: Buffer.byteLength(text, "utf8"),
  };
}

function clamp(value: number | undefined, fallback: number, maximum: number): number {
  const requested = value ?? fallback;
  return Math.max(1, Math.min(requested, maximum));
}

function failure(
  status: "not-found" | "expired" | "denied" | "unavailable",
  id: string,
  message: string,
): RecallResult {
  return { status, id, message, note: RECALL_NOTE };
}

function reasonOf(result: { status: string; reason?: string }): string {
  return result.reason ?? result.status;
}

function lookupFailure(
  result: Exclude<StorageResult<unknown>, { status: "found" }>,
  id: string,
): RecallResult {
  switch (result.status) {
    case "denied":
      return failure("denied", id, `result "${id}" belongs to a different session or workspace`);
    case "expired":
      return failure("expired", id, "the captured bytes of this result are no longer stored");
    case "unavailable":
      return failure("unavailable", id, `the recall store is unavailable: ${result.reason}`);
    case "not-found":
      return failure("not-found", id, `no stored result has id "${id}" in this session`);
    case "conflict":
    case "invalid":
      return failure("unavailable", id, `the recall store rejected the lookup: ${result.reason}`);
  }
}

export function createRecallService(options: RecallServiceOptions): RecallService {
  const scope = options.scope;
  const limits: RecallLimits = { ...DEFAULT_RECALL_LIMITS, ...options.limits };
  const now = options.now ?? (() => new Date());

  function capture(request: CaptureRequest): CaptureOutcome {
    const existing = options.storage.byCall(scope, request.branchId, request.callId);
    if (existing.status === "found") {
      // A repeated call id is the same captured result; a rewrite would need a second blob.
      return { status: "replayed", id: existing.value.id, record: existing.value };
    }

    const bytes = new Uint8Array(Buffer.from(request.outputText, "utf8"));
    const contentHash = sha256Hex(bytes);
    const stored = options.blobs.put(scope, { contentHash, bytes });
    if (stored.status !== "stored") {
      return { status: "unavailable", reason: reasonOf(stored) };
    }

    const record: ToolResultRecord = {
      id: options.ids.next(),
      scope: { workspaceId: scope.workspaceId, sessionId: scope.sessionId },
      branchId: request.branchId,
      callId: request.callId,
      toolName: request.toolName,
      operationHash: sha256Hex(new Uint8Array(Buffer.from(`${request.toolName}\u0000${request.command}`, "utf8"))),
      execution: executionOutcome(request.exitCode),
      captureLevel: request.captureLevel,
      completeness: request.completeness,
      contentHash,
      rawBlobId: contentHash,
      receivedAt: request.receivedAt ?? now().toISOString(),
    };

    const written = options.storage.record(record);
    if (written.status !== "found") {
      return { status: "unavailable", reason: reasonOf(written) };
    }
    options.labels.write(written.value.id, request.command);
    return { status: "captured", id: written.value.id, record: written.value };
  }

  function recall(request: RecallInput): RecallResult {
    // Only a well-formed id is looked up, so a guessed `R001` cannot reveal another row.
    if (!isRecallId(request.id)) {
      return failure("not-found", request.id, `no stored result has id "${request.id}" in this session`);
    }

    const row = options.storage.byId(scope, request.id);
    if (row.status !== "found") {
      return lookupFailure(row, request.id);
    }
    const record = row.value;

    if (record.rawBlobId === undefined || !isSha256Hex(record.rawBlobId)) {
      return failure("expired", request.id, "the captured bytes of this result are no longer stored");
    }
    const blob = options.blobs.get(scope, record.rawBlobId);
    if (blob.status !== "found") {
      const gone = blob.status === "not-found" || blob.status === "expired";
      return gone
        ? failure("expired", request.id, "the captured bytes of this result are no longer stored")
        : lookupFailure(blob, request.id);
    }
    if (sha256Hex(blob.value.bytes) !== record.contentHash) {
      return failure("unavailable", request.id, "the stored bytes do not match the recorded content hash");
    }

    const split = splitLines(Buffer.from(blob.value.bytes).toString("utf8"));
    const page =
      request.query === undefined
        ? pageOfLines(split, request, limits)
        : pageOfMatches(split, request, request.query, limits);

    return {
      status: record.completeness === "complete" ? "found" : "partial",
      record: {
        id: record.id,
        receivedAt: record.receivedAt,
        command: options.labels.read(record.id) ?? UNKNOWN_COMMAND,
        execution: record.execution,
        captureLevel: record.captureLevel,
        completeness: record.completeness,
      },
      page: page.page,
      ...(page.lines === undefined ? {} : { lines: page.lines }),
      ...(page.matches === undefined ? {} : { matches: page.matches }),
      ...(request.query === undefined ? {} : { query: request.query }),
      note: RECALL_NOTE,
    };
  }

  return { capture, recall };
}

/** Stated instead of inventing a command when the session's label file is gone. */
export const UNKNOWN_COMMAND = "(command label not retained in this session)";

interface PagePart {
  page: RecallPage;
  lines?: RecallLine[];
  matches?: RecallMatch[];
}

function pageOfLines(split: Lines, request: RecallInput, limits: RecallLimits): PagePart {
  const limit = clamp(request.limit, limits.defaultLines, limits.maxLines);
  const offset = Math.max(1, request.offset ?? 1);
  const total = split.lines.length;

  const returned: RecallLine[] = [];
  let returnedBytes = 0;
  let limitedByBytes = false;
  for (const line of split.lines.slice(offset - 1, offset - 1 + limit)) {
    const cost = split.byteLengths[line.number - 1] ?? Buffer.byteLength(line.text, "utf8");
    if (returned.length > 0 && returnedBytes + cost > limits.maxBytes) {
      limitedByBytes = true;
      break;
    }
    returned.push(line);
    returnedBytes += cost;
  }

  const first = returned[0]?.number;
  const last = returned[returned.length - 1]?.number;
  const omittedBefore =
    first === undefined
      ? total > 0
        ? { from: 1, to: total }
        : undefined
      : first > 1
        ? { from: 1, to: first - 1 }
        : undefined;
  const omittedAfter = last !== undefined && last < total ? { from: last + 1, to: total } : undefined;

  return {
    page: {
      mode: "lines",
      offset,
      limit,
      returned: returned.length,
      totalLines: total,
      totalBytes: split.totalBytes,
      omittedLines: total - returned.length,
      omittedBytes: Math.max(0, split.totalBytes - returnedBytes),
      ...(omittedBefore === undefined ? {} : { omittedBefore }),
      ...(omittedAfter === undefined ? {} : { omittedAfter }),
      ...(limitedByBytes ? { limitedByBytes } : {}),
    },
    lines: returned,
  };
}

function pageOfMatches(
  split: Lines,
  request: RecallInput,
  query: string,
  limits: RecallLimits,
): PagePart {
  const limit = clamp(request.limit, limits.defaultMatches, limits.maxMatches);
  const offset = Math.max(1, request.offset ?? 1);
  const context = clamp(limits.contextLines, limits.contextLines, limits.maxContextLines);
  const total = split.lines.length;

  const matching = split.lines.filter((line) => line.text.includes(query));
  const selected = matching.slice(offset - 1, offset - 1 + limit);

  const matches: RecallMatch[] = [];
  const shown = new Set<number>();
  let returnedBytes = 0;
  let limitedByBytes = false;
  for (const line of selected) {
    const before = window(split, line.number - context, line.number - 1);
    const after = window(split, line.number + 1, line.number + context);
    const cost = before.length + 1 + after.length;
    if (matches.length > 0 && returnedBytes + cost > limits.maxBytes) {
      limitedByBytes = true;
      break;
    }
    matches.push({ number: line.number, text: line.text, before, after });
    for (const item of [line, ...before, ...after]) {
      if (!shown.has(item.number)) {
        shown.add(item.number);
        returnedBytes += split.byteLengths[item.number - 1] ?? Buffer.byteLength(item.text, "utf8");
      }
    }
  }

  return {
    page: {
      mode: "matches",
      offset,
      limit,
      returned: matches.length,
      totalLines: total,
      totalBytes: split.totalBytes,
      totalMatches: matching.length,
      omittedLines: total - shown.size,
      omittedBytes: Math.max(0, split.totalBytes - returnedBytes),
      ...(limitedByBytes ? { limitedByBytes } : {}),
    },
    matches,
  };
}

function window(split: Lines, from: number, to: number): RecallLine[] {
  const start = Math.max(1, from);
  const end = Math.min(split.lines.length, to);
  return start > end ? [] : split.lines.slice(start - 1, end);
}
