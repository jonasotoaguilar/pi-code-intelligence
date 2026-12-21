/**
 * Engram Knowledge Provider adapter (Context Engine P4, docs/ENGRAM_KNOWLEDGE_BASE.md).
 *
 * Engram is the designated Knowledge Base / memory backend. This module is a thin,
 * injected-client adapter over the host-provided Pi native `mem_*` bridge (or an
 * MCP/CLI adapter supplied by the host): it declares no dependency on Engram, loads
 * nothing, touches no filesystem/network/database, and registers no model-facing
 * tools. When the client is absent or a method is missing, every read reports
 * `unavailable` — memory is never fabricated.
 *
 * Knowledge is advisory only: items are labeled `advisory: true` / `isCodeTruth:
 * false` with Engram provenance, and are never presented as verified code truth
 * (code facts come from CIE/source bytes). Reads never write. Curated writes are
 * separate explicit methods, gated behind `allowWrites`, and refuse empty,
 * oversized, or secret-like content before the client is called.
 *
 * Secret handling is heuristic, not a guarantee: obvious credential shapes
 * (api-key/password/token assignments, bearer tokens, `sk-…` keys, JWTs, cloud
 * keys, PEM private keys) are redacted from read results and refused on writes.
 * Observation content is never logged.
 */

/* -------------------------------------------------------------------------- */
/* Client boundary (host-injected; Pi `mem_*`, MCP, or CLI adapter)           */
/* -------------------------------------------------------------------------- */

export type EngramScope = "project" | "session" | "workspace" | (string & {});

export interface EngramContextInput {
  readonly project?: string;
  readonly scope?: EngramScope;
  readonly query?: string;
  readonly limit?: number;
  readonly signal?: AbortSignal;
}

export interface EngramSearchInput {
  readonly query: string;
  readonly project?: string;
  readonly scope?: EngramScope;
  readonly type?: string;
  readonly limit?: number;
  readonly signal?: AbortSignal;
}

export interface EngramGetInput {
  readonly id: string;
  readonly project?: string;
  readonly signal?: AbortSignal;
}

export interface EngramSaveInput {
  readonly project: string;
  readonly topicKey: string;
  readonly content: string;
  readonly title?: string;
  readonly type?: string;
  readonly scope?: EngramScope;
  readonly signal?: AbortSignal;
}

export interface EngramUpdateInput {
  readonly id: string;
  readonly project: string;
  /** The project the caller believes owns the observation; mismatch is refused. */
  readonly expectedProject: string;
  readonly topicKey: string;
  readonly content: string;
  readonly title?: string;
  readonly type?: string;
  readonly scope?: EngramScope;
  readonly signal?: AbortSignal;
}

export type EngramWriteResult =
  | string
  | number
  | {
      readonly id?: string | number;
      readonly observationId?: string | number;
      readonly observation_id?: string | number;
      readonly [key: string]: unknown;
    }
  | null
  | undefined;

/**
 * One observation row as returned by a host client. Field spellings are accepted
 * conservatively (camelCase and the snake_case the CLI/MCP transports use); the
 * adapter normalizes to the camelCase item shape and ignores everything else.
 */
export interface EngramObservationSummary {
  readonly id: string | number;
  readonly title?: string;
  readonly content?: string;
  readonly snippet?: string;
  readonly preview?: string;
  readonly text?: string;
  readonly topicKey?: string;
  readonly topic_key?: string;
  readonly project?: string;
  readonly scope?: string;
  readonly type?: string;
  readonly createdAt?: string;
  readonly created_at?: string;
  readonly updatedAt?: string;
  readonly updated_at?: string;
  readonly revision?: string | number;
  readonly truncated?: boolean;
  readonly [key: string]: unknown;
}

export interface EngramObservation extends EngramObservationSummary {
  readonly content?: string;
}

export type EngramSearchResult =
  | readonly EngramObservationSummary[]
  | { readonly results?: readonly EngramObservationSummary[]; readonly items?: readonly EngramObservationSummary[]; readonly observations?: readonly EngramObservationSummary[] };

export type EngramContextResult =
  | string
  | readonly EngramObservationSummary[]
  | {
      readonly text?: string;
      readonly content?: string;
      readonly results?: readonly EngramObservationSummary[];
      readonly items?: readonly EngramObservationSummary[];
      readonly observations?: readonly EngramObservationSummary[];
      readonly [key: string]: unknown;
    };

export type EngramClientErrorKind =
  | "unavailable"
  | "timeout"
  | "cancelled"
  | "unsupported"
  | "invalid"
  | "failure";

/**
 * Typed client failure. The message is secret-redacted and length-capped at
 * construction, and the provider never echoes client messages into outcomes.
 */
export class EngramClientError extends Error {
  readonly kind: EngramClientErrorKind;
  constructor(kind: EngramClientErrorKind, message: string = kind) {
    super(redactSecrets(message).text.slice(0, 200));
    this.name = "EngramClientError";
    this.kind = kind;
  }
}

/**
 * The injected boundary. Every method is optional: a missing method is reported
 * as unavailable, never guessed. Implementations may throw {@link EngramClientError}
 * (or anything else — the provider maps unknown throws to a fixed, leak-free detail).
 */
export interface EngramKnowledgeClient {
  context?(input: EngramContextInput): Promise<EngramContextResult>;
  search?(input: EngramSearchInput): Promise<EngramSearchResult>;
  getObservation?(input: EngramGetInput): Promise<EngramObservation | null>;
  /** Curated write only; the provider calls this solely from rememberLearning. */
  save?(input: EngramSaveInput): Promise<EngramWriteResult>;
  /** Curated write only; the provider calls this solely from updateLearning. */
  update?(input: EngramUpdateInput): Promise<EngramWriteResult>;
}

/* -------------------------------------------------------------------------- */
/* Provider-facing types                                                      */
/* -------------------------------------------------------------------------- */

export type EngramContentKind = "full" | "snippet";
export type EngramOperation = "search" | "get" | "context";

export interface EngramKnowledgeItem {
  readonly id: string;
  readonly source: "engram";
  readonly title?: string;
  /** Full observation text when `contentKind` is "full"; a labeled snippet otherwise. */
  readonly content: string;
  readonly contentKind: EngramContentKind;
  readonly topicKey?: string;
  readonly project?: string;
  readonly scope?: string;
  readonly type?: string;
  readonly revision?: string;
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly truncated: boolean;
  readonly redacted: boolean;
  readonly secretFlagged: boolean;
  /** Knowledge is advisory; it is never code truth and never `verified`. */
  readonly advisory: true;
  readonly isCodeTruth: false;
  readonly provenance: {
    readonly provider: "engram";
    readonly source: "engram";
    readonly operation: EngramOperation;
  };
}

export type EngramUnavailableReason =
  | "client-unavailable"
  | "method-unavailable"
  | "invalid-request"
  | "client-error";

interface EngramOutcomeBase {
  readonly limits: readonly string[];
  readonly unresolved: readonly string[];
}

export type EngramKnowledgeOutcome =
  | (EngramOutcomeBase & { readonly status: "available"; readonly items: readonly EngramKnowledgeItem[] })
  | (EngramOutcomeBase & { readonly status: "partial"; readonly items: readonly EngramKnowledgeItem[] })
  | (EngramOutcomeBase & { readonly status: "empty"; readonly items: readonly EngramKnowledgeItem[] })
  | (EngramOutcomeBase & {
      readonly status: "unavailable";
      readonly reason: EngramUnavailableReason;
      readonly detail: string;
    })
  | (EngramOutcomeBase & { readonly status: "timeout"; readonly detail: string })
  | (EngramOutcomeBase & { readonly status: "cancelled"; readonly detail: string });

export interface EngramSearchOptions {
  readonly project?: string;
  readonly scope?: EngramScope;
  readonly type?: string;
  readonly limit?: number;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

export interface EngramGetOptions {
  readonly project?: string;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

export interface EngramContextOptions {
  readonly project?: string;
  readonly scope?: EngramScope;
  readonly query?: string;
  readonly limit?: number;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

export type EngramWriteFailureReason =
  | "invalid-request"
  | "secret-like"
  | "too-large"
  | "project-mismatch"
  | "unavailable"
  | "timeout"
  | "cancelled";

export type EngramWriteOutcome =
  | { readonly status: "saved"; readonly id?: string; readonly project: string; readonly topicKey: string }
  | { readonly status: "unsupported"; readonly detail: string }
  | { readonly status: "failure"; readonly reason: EngramWriteFailureReason; readonly detail: string };

export interface EngramRememberInput {
  readonly project: string;
  readonly topicKey: string;
  readonly content: string;
  readonly title?: string;
  readonly type?: string;
  readonly scope?: EngramScope;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

export interface EngramUpdateLearningInput {
  readonly id: string | number;
  readonly project?: string;
  readonly expectedProject?: string;
  readonly topicKey: string;
  readonly content: string;
  readonly title?: string;
  readonly type?: string;
  readonly scope?: EngramScope;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

export interface EngramCapabilities {
  readonly search: boolean;
  readonly context: boolean;
  readonly get: boolean;
  readonly save: boolean;
  readonly update: boolean;
  readonly writesEnabled: boolean;
}

export interface EngramKnowledgeProviderOptions {
  /** Project used when a call does not name one. */
  readonly defaultProject?: string;
  /** When true, a call with no effective project is `unavailable` (invalid-request). */
  readonly requiredProject?: boolean;
  readonly defaultScope?: EngramScope;
  readonly maxResults?: number;
  readonly maxContentBytes?: number;
  readonly maxTotalBytes?: number;
  readonly maxQueryChars?: number;
  readonly maxWriteBytes?: number;
  readonly timeoutMs?: number;
  /** Fetch the full observation via getObservation before returning (default true). */
  readonly fetchFull?: boolean;
  /** Gate for the explicit curated writes; reads never write regardless. Default false. */
  readonly allowWrites?: boolean;
}

export interface EngramKnowledgeProvider {
  capabilities(): EngramCapabilities;
  searchKnowledge(query: string, options?: EngramSearchOptions): Promise<EngramKnowledgeOutcome>;
  getKnowledge(id: string | number, options?: EngramGetOptions): Promise<EngramKnowledgeOutcome>;
  getContext(options?: EngramContextOptions): Promise<EngramKnowledgeOutcome>;
  rememberLearning(input: EngramRememberInput): Promise<EngramWriteOutcome>;
  updateLearning(input: EngramUpdateLearningInput): Promise<EngramWriteOutcome>;
}

/* -------------------------------------------------------------------------- */
/* Limits                                                                     */
/* -------------------------------------------------------------------------- */

interface ResolvedLimits {
  readonly maxResults: number;
  readonly maxContentBytes: number;
  readonly maxTotalBytes: number;
  readonly maxQueryChars: number;
  readonly maxWriteBytes: number;
  readonly timeoutMs: number;
}

function positiveInt(value: number | undefined, fallback: number, hardMax: number): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return fallback;
  return Math.min(Math.floor(value), hardMax);
}

function resolveLimits(options: EngramKnowledgeProviderOptions): ResolvedLimits {
  return {
    maxResults: positiveInt(options.maxResults, 20, 100),
    maxContentBytes: positiveInt(options.maxContentBytes, 32_768, 262_144),
    maxTotalBytes: positiveInt(options.maxTotalBytes, 131_072, 1_048_576),
    maxQueryChars: positiveInt(options.maxQueryChars, 500, 4_000),
    maxWriteBytes: positiveInt(options.maxWriteBytes, 32_768, 262_144),
    timeoutMs: positiveInt(options.timeoutMs, 5_000, 60_000),
  };
}

/* -------------------------------------------------------------------------- */
/* Secret heuristics                                                          */
/* -------------------------------------------------------------------------- */

const SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\bBearer\s+[A-Za-z0-9._\-~+/=]{8,}/gi,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bsk-(?:live|test|proj|ant)?-?[A-Za-z0-9_-]{8,}\b/gi,
  /("(?:api[_-]?key|apikey|secret|password|passwd|access[_-]?token|auth[_-]?token|client[_-]?secret)"\s*:\s*")[^"]+(")/gi,
  /(\b(?:api[_-]?key|apikey|secret|password|passwd|pwd|access[_-]?token|auth[_-]?token|token|client[_-]?secret)\b\s*[:=]\s*)[^\s,;"']+/gi,
];

export function hasSecretLikeContent(text: string): boolean {
  for (const pattern of SECRET_PATTERNS) {
    pattern.lastIndex = 0;
    if (pattern.test(text)) {
      pattern.lastIndex = 0;
      return true;
    }
  }
  return false;
}

/** Redact obvious credential shapes; the replacement never echoes the secret. */
export function redactSecrets(text: string): { readonly text: string; readonly redacted: boolean } {
  let out = text;
  let redacted = false;
  const whole: readonly RegExp[] = [
    SECRET_PATTERNS[0]!, // PEM private-key block
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    /\bAKIA[0-9A-Z]{16}\b/g,
    /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
    /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
    /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
    /\bsk-(?:live|test|proj|ant)?-?[A-Za-z0-9_-]{8,}\b/gi,
  ];
  for (const pattern of whole) {
    pattern.lastIndex = 0;
    out = out.replace(pattern, () => {
      redacted = true;
      return "[redacted]";
    });
  }
  out = out.replace(/\bBearer\s+[A-Za-z0-9._\-~+/=]{8,}/gi, () => {
    redacted = true;
    return "Bearer [redacted]";
  });
  out = out.replace(
    /("(?:api[_-]?key|apikey|secret|password|passwd|access[_-]?token|auth[_-]?token|client[_-]?secret)"\s*:\s*")[^"]+(")/gi,
    (_match, p1: string, p2: string) => {
      redacted = true;
      return `${p1}[redacted]${p2}`;
    },
  );
  out = out.replace(
    /(\b(?:api[_-]?key|apikey|secret|password|passwd|pwd|access[_-]?token|auth[_-]?token|token|client[_-]?secret)\b\s*[:=]\s*)[^\s,;"']+/gi,
    (_match, p1: string) => {
      redacted = true;
      return `${p1}[redacted]`;
    },
  );
  return { text: out, redacted };
}

/* -------------------------------------------------------------------------- */
/* Small pure helpers                                                         */
/* -------------------------------------------------------------------------- */

const encoder = new TextEncoder();
const byteLen = (s: string): number => encoder.encode(s).length;

function truncateBytes(text: string, maxBytes: number): { text: string; truncated: boolean } {
  if (byteLen(text) <= maxBytes) return { text, truncated: false };
  let used = 0;
  let out = "";
  for (const ch of text) {
    const b = byteLen(ch);
    if (used + b > maxBytes) break;
    used += b;
    out += ch;
  }
  return { text: out, truncated: true };
}

function asId(value: unknown): string | undefined {
  if (typeof value === "string") {
    const t = value.trim();
    return t.length > 0 ? t : undefined;
  }
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function pickString(row: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const v = asString(row[key]);
    if (v !== undefined) return v;
  }
  return undefined;
}

/** Pull observation rows out of the several envelope shapes a host client may return. */
function extractRows(
  result: unknown,
  textFallback?: Record<string, unknown>,
): readonly unknown[] {
  if (!result || typeof result !== "object") return [];
  const obj = result as Record<string, unknown>;
  for (const key of ["results", "items", "observations", "data"]) {
    const v = obj[key];
    if (Array.isArray(v)) return v;
  }
  const text = asString(obj["text"]) ?? asString(obj["content"]);
  if (text !== undefined && textFallback !== undefined) {
    return [{ ...textFallback, content: text }];
  }
  return asId(obj["id"]) !== undefined ? [obj] : [];
}

const TOPIC_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._\-/]*$/;

function isValidTopicKey(topicKey: string): boolean {
  return topicKey.length <= 200 && TOPIC_KEY_PATTERN.test(topicKey);
}

/* -------------------------------------------------------------------------- */
/* Timeout / cancellation plumbing                                            */
/* -------------------------------------------------------------------------- */

class TimeoutMarker extends Error {
  constructor() {
    super("timeout");
    this.name = "EngramTimeout";
  }
}

/**
 * Race the client call against timeout + caller abort. The client receives a
 * combined signal; a client that ignores it still loses the race at the deadline.
 */
async function callWithDeadline<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  callerSignal: AbortSignal | undefined,
): Promise<T> {
  if (callerSignal?.aborted) throw new EngramClientError("cancelled");
  const controller = new AbortController();
  let timedOut = false;
  const onCallerAbort = () => controller.abort();
  callerSignal?.addEventListener("abort", onCallerAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const deadline = new Promise<never>((_resolve, reject) => {
    controller.signal.addEventListener(
      "abort",
      () => reject(timedOut ? new TimeoutMarker() : new EngramClientError("cancelled")),
      { once: true },
    );
  });

  let result: Promise<T>;
  try {
    result = fn(controller.signal);
  } catch (err) {
    clearTimeout(timer);
    callerSignal?.removeEventListener("abort", onCallerAbort);
    throw err;
  }
  void result.catch(() => undefined); // a losing promise must never surface later
  try {
    return await Promise.race([result, deadline]);
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener("abort", onCallerAbort);
  }
}

type ErrorClass = "timeout" | "cancelled" | "unsupported" | "unavailable" | "invalid" | "failure";

function classifyError(err: unknown): ErrorClass {
  if (err instanceof TimeoutMarker) return "timeout";
  if (err instanceof EngramClientError) {
    return err.kind === "failure" ? "unavailable" : err.kind;
  }
  if (err instanceof Error) {
    if (err.name === "AbortError" || err.name === "CancelledError") return "cancelled";
    if (err.name === "TimeoutError") return "timeout";
    const code = (err as { code?: unknown }).code;
    if (code === "ETIMEDOUT" || code === "ESOCKETTIMEDOUT") return "timeout";
    if (/unsupported/i.test(err.message)) return "unsupported";
  }
  return "unavailable";
}

function readFailure(
  err: unknown,
  limits: readonly string[],
  unresolved: readonly string[],
): EngramKnowledgeOutcome {
  switch (classifyError(err)) {
    case "timeout":
      return { status: "timeout", detail: "engram client timed out", limits, unresolved };
    case "cancelled":
      return { status: "cancelled", detail: "engram call cancelled", limits, unresolved };
    case "unsupported":
      return { status: "unavailable", reason: "method-unavailable", detail: "engram method unsupported", limits, unresolved };
    case "invalid":
      return { status: "unavailable", reason: "invalid-request", detail: "engram client rejected the request", limits, unresolved };
    default:
      return { status: "unavailable", reason: "client-error", detail: "engram client failed", limits, unresolved };
  }
}

function unavailableOutcome(reason: EngramUnavailableReason, detail: string): EngramKnowledgeOutcome {
  return { status: "unavailable", reason, detail, limits: [], unresolved: [detail] };
}

/* -------------------------------------------------------------------------- */
/* Provider                                                                   */
/* -------------------------------------------------------------------------- */

export function createEngramKnowledgeProvider(
  client: EngramKnowledgeClient | null | undefined,
  options: EngramKnowledgeProviderOptions = {},
): EngramKnowledgeProvider {
  const limits = resolveLimits(options);
  const defaultScope = options.defaultScope;
  const fetchFull = options.fetchFull ?? true;
  const allowWrites = options.allowWrites ?? false;
  const requiredProject = options.requiredProject ?? false;

  function capabilities(): EngramCapabilities {
    return {
      search: typeof client?.search === "function",
      context: typeof client?.context === "function",
      get: typeof client?.getObservation === "function",
      save: typeof client?.save === "function",
      update: typeof client?.update === "function",
      writesEnabled: allowWrites,
    };
  }

  function effectiveProject(perCall: string | undefined): string | undefined {
    const p = perCall?.trim() || options.defaultProject?.trim();
    return p && p.length > 0 ? p : undefined;
  }

  function effectiveTimeout(perCall: number | undefined): number {
    return perCall !== undefined && Number.isFinite(perCall) && perCall > 0
      ? Math.min(Math.floor(perCall), 60_000)
      : limits.timeoutMs;
  }

  function effectiveLimit(perCall: number | undefined): number | undefined {
    if (perCall === undefined) return undefined;
    if (!Number.isFinite(perCall) || perCall <= 0) return undefined;
    return Math.min(Math.floor(perCall), limits.maxResults);
  }

  interface ProcessContext {
    readonly operation: EngramOperation;
    readonly project?: string;
    readonly scope?: string;
    readonly type?: string;
    readonly limit: number;
    readonly maxContentBytes: number;
    readonly signal?: AbortSignal;
    readonly timeoutMs: number;
  }

  /**
   * Normalize rows into advisory items: isolation filters re-applied client-side,
   * dedupe by id (first ranked row wins), optional full fetch, byte caps, redaction.
   * Throws only the timeout/cancelled classification, which the caller maps.
   */
  async function processRows(
    rows: readonly unknown[],
    ctx: ProcessContext,
  ): Promise<{ items: EngramKnowledgeItem[]; limits: string[]; unresolved: string[]; partial: boolean }> {
    const outLimits: string[] = [`maxResults=${ctx.limit}`, `maxContentBytes=${ctx.maxContentBytes}`];
    const unresolved: string[] = [];
    let partial = false;

    let skipped = 0;
    let filtered = 0;
    let duplicates = 0;
    const seen = new Set<string>();
    const kept: { id: string; row: Record<string, unknown> }[] = [];

    for (const raw of rows) {
      if (!raw || typeof raw !== "object") {
        skipped++;
        continue;
      }
      const row = raw as Record<string, unknown>;
      const id = asId(row["id"] ?? row["observationId"] ?? row["observation_id"]);
      if (id === undefined) {
        skipped++;
        continue;
      }
      const rowProject = pickString(row, "project");
      const rowScope = pickString(row, "scope");
      const rowType = pickString(row, "type");
      if (
        (ctx.project !== undefined && rowProject !== undefined && rowProject !== ctx.project) ||
        (ctx.scope !== undefined && rowScope !== undefined && rowScope !== ctx.scope) ||
        (ctx.type !== undefined && rowType !== undefined && rowType !== ctx.type)
      ) {
        filtered++;
        continue;
      }
      if (seen.has(id)) {
        duplicates++;
        continue;
      }
      seen.add(id);
      kept.push({ id, row });
    }

    if (skipped > 0) {
      partial = true;
      unresolved.push(`skipped ${skipped} malformed ${skipped === 1 ? "entry" : "entries"} without id`);
    }
    if (filtered > 0) {
      partial = true;
      unresolved.push(`filtered ${filtered} out-of-scope ${filtered === 1 ? "entry" : "entries"}`);
    }
    if (duplicates > 0) {
      partial = true;
      unresolved.push(`removed ${duplicates} duplicate ${duplicates === 1 ? "entry" : "entries"}`);
    }

    let overLimit = 0;
    let candidates = kept;
    if (kept.length > ctx.limit) {
      overLimit = kept.length - ctx.limit;
      candidates = kept.slice(0, ctx.limit);
      partial = true;
      unresolved.push(`result limit ${ctx.limit} cut ${overLimit} ${overLimit === 1 ? "entry" : "entries"}`);
    }

    const getFn = typeof client?.getObservation === "function" ? client.getObservation.bind(client) : undefined;
    const snippetOnly = fetchFull && getFn === undefined && ctx.operation !== "get" && candidates.length > 0;
    if (snippetOnly) {
      partial = true;
      unresolved.push("full observation unavailable: snippet-only results returned");
    }

    const items: EngramKnowledgeItem[] = [];
    let totalBytes = 0;
    let redactedCount = 0;
    let fetchFailures = 0;

    for (const { id, row } of candidates) {
      let source: Record<string, unknown> = row;
      let contentKind: EngramContentKind = "snippet";
      let clientTruncated = row["truncated"] === true;

      if (fetchFull && getFn !== undefined && ctx.operation !== "get") {
        try {
          const full = await callWithDeadline(
            (signal) => getFn({ id, ...(ctx.project !== undefined ? { project: ctx.project } : {}), signal }),
            ctx.timeoutMs,
            ctx.signal,
          );
          if (full && typeof full === "object") {
            const fullRow = full as unknown as Record<string, unknown>;
            const fullProject = pickString(fullRow, "project");
            if (ctx.project !== undefined && fullProject !== undefined && fullProject !== ctx.project) {
              filtered++;
              partial = true;
              continue;
            }
            source = fullRow;
            clientTruncated = fullRow["truncated"] === true;
            const fullContent = pickString(fullRow, "content", "text");
            contentKind = fullContent !== undefined ? "full" : "snippet";
          } else {
            fetchFailures++;
          }
        } catch (err) {
          const cls = classifyError(err);
          if (cls === "timeout" || cls === "cancelled") throw err;
          fetchFailures++;
        }
      } else if (ctx.operation === "get") {
        contentKind = pickString(row, "content", "text") !== undefined ? "full" : "snippet";
      }

      if (source["truncated"] === true) clientTruncated = true;

      const rawContent = pickString(source, "content", "text", "snippet", "preview") ?? "";
      const redactedContent = redactSecrets(rawContent);
      if (redactedContent.redacted) redactedCount++;

      let budget = ctx.maxContentBytes;
      const remainingTotal = limits.maxTotalBytes - totalBytes;
      if (remainingTotal < budget) budget = Math.max(0, remainingTotal);
      const cut = truncateBytes(redactedContent.text, budget);
      totalBytes += byteLen(cut.text);
      const truncatedItem = clientTruncated || cut.truncated;
      if (truncatedItem) partial = true;

      const item: EngramKnowledgeItem = {
        id,
        source: "engram",
        ...(pickString(source, "title") !== undefined ? { title: pickString(source, "title") } : {}),
        content: cut.text,
        contentKind,
        ...(pickString(source, "topicKey", "topic_key") !== undefined
          ? { topicKey: pickString(source, "topicKey", "topic_key") }
          : {}),
        ...(pickString(source, "project") !== undefined ? { project: pickString(source, "project") } : {}),
        ...(pickString(source, "scope") !== undefined ? { scope: pickString(source, "scope") } : {}),
        ...(pickString(source, "type") !== undefined ? { type: pickString(source, "type") } : {}),
        ...(pickString(source, "revision") !== undefined || typeof source["revision"] === "number"
          ? { revision: String(source["revision"]) }
          : {}),
        ...(pickString(source, "createdAt", "created_at") !== undefined
          ? { createdAt: pickString(source, "createdAt", "created_at") }
          : {}),
        ...(pickString(source, "updatedAt", "updated_at") !== undefined
          ? { updatedAt: pickString(source, "updatedAt", "updated_at") }
          : {}),
        truncated: truncatedItem,
        redacted: redactedContent.redacted,
        secretFlagged: redactedContent.redacted,
        advisory: true,
        isCodeTruth: false,
        provenance: { provider: "engram", source: "engram", operation: ctx.operation },
      };
      items.push(item);
    }

    if (fetchFailures > 0) {
      partial = true;
      unresolved.push(`full observation fetch failed for ${fetchFailures} ${fetchFailures === 1 ? "entry" : "entries"}; snippet returned`);
    }
    if (redactedCount > 0) {
      partial = true;
      unresolved.push(`secret-like content redacted in ${redactedCount} ${redactedCount === 1 ? "item" : "items"}`);
    }
    if (totalBytes >= limits.maxTotalBytes && candidates.length > 0) {
      outLimits.push(`maxTotalBytes=${limits.maxTotalBytes}`);
    }

    return { items, limits: outLimits, unresolved, partial };
  }

  function finish(
    processed: { items: EngramKnowledgeItem[]; limits: string[]; unresolved: string[]; partial: boolean },
  ): EngramKnowledgeOutcome {
    if (processed.items.length === 0) {
      return { status: "empty", items: [], limits: processed.limits, unresolved: processed.unresolved };
    }
    return processed.partial
      ? { status: "partial", items: processed.items, limits: processed.limits, unresolved: processed.unresolved }
      : { status: "available", items: processed.items, limits: processed.limits, unresolved: processed.unresolved };
  }

  function baseLimits(): string[] {
    return [`maxContentBytes=${limits.maxContentBytes}`, `maxTotalBytes=${limits.maxTotalBytes}`];
  }

  async function searchKnowledge(query: string, options: EngramSearchOptions = {}): Promise<EngramKnowledgeOutcome> {
    if (client == null) return unavailableOutcome("client-unavailable", "engram client unavailable");
    if (typeof client.search !== "function") return unavailableOutcome("method-unavailable", "engram search unavailable");
    if (typeof query !== "string" || query.trim().length === 0) {
      return unavailableOutcome("invalid-request", "query must be non-empty");
    }
    if (query.length > limits.maxQueryChars) {
      return unavailableOutcome("invalid-request", `query exceeds ${limits.maxQueryChars} characters`);
    }
    const project = effectiveProject(options.project);
    if (requiredProject && project === undefined) {
      return unavailableOutcome("invalid-request", "project is required");
    }
    if (options.signal?.aborted) {
      return { status: "cancelled", detail: "engram call cancelled", limits: baseLimits(), unresolved: [] };
    }
    const limit = effectiveLimit(options.limit) ?? limits.maxResults;
    const timeoutMs = effectiveTimeout(options.timeoutMs);
    const scope = options.scope ?? defaultScope;
    try {
      const result = await callWithDeadline(
        (signal) =>
          client.search!({
            query,
            ...(project !== undefined ? { project } : {}),
            ...(scope !== undefined ? { scope } : {}),
            ...(options.type !== undefined ? { type: options.type } : {}),
            limit,
            signal,
          }),
        timeoutMs,
        options.signal,
      );
      const rows: readonly unknown[] = Array.isArray(result)
        ? result
        : extractRows(result);
      const processed = await processRows(rows, {
        operation: "search",
        project,
        scope,
        type: options.type,
        limit,
        maxContentBytes: limits.maxContentBytes,
        signal: options.signal,
        timeoutMs,
      });
      return finish(processed);
    } catch (err) {
      return readFailure(err, baseLimits(), []);
    }
  }

  async function getKnowledge(id: string | number, options: EngramGetOptions = {}): Promise<EngramKnowledgeOutcome> {
    if (client == null) return unavailableOutcome("client-unavailable", "engram client unavailable");
    if (typeof client.getObservation !== "function") return unavailableOutcome("method-unavailable", "engram get unavailable");
    const normalizedId = asId(id);
    if (normalizedId === undefined) return unavailableOutcome("invalid-request", "id must be non-empty");
    const project = effectiveProject(options.project);
    if (requiredProject && project === undefined) {
      return unavailableOutcome("invalid-request", "project is required");
    }
    if (options.signal?.aborted) {
      return { status: "cancelled", detail: "engram call cancelled", limits: baseLimits(), unresolved: [] };
    }
    const timeoutMs = effectiveTimeout(options.timeoutMs);
    try {
      const full = await callWithDeadline(
        (signal) =>
          client.getObservation!({
            id: normalizedId,
            ...(project !== undefined ? { project } : {}),
            signal,
          }),
        timeoutMs,
        options.signal,
      );
      if (full == null) {
        return { status: "empty", items: [], limits: baseLimits(), unresolved: ["observation not found"] };
      }
      const processed = await processRows([full], {
        operation: "get",
        project,
        limit: 1,
        maxContentBytes: limits.maxContentBytes,
        signal: options.signal,
        timeoutMs,
      });
      const outcome = finish(processed);
      if (outcome.status === "empty" && outcome.unresolved.length === 0) {
        return { ...outcome, unresolved: ["observation not found"] };
      }
      // A get with only snippet fields is not a full observation.
      if (outcome.status === "available" && outcome.items[0]?.contentKind === "snippet") {
        return { ...outcome, status: "partial", unresolved: [...outcome.unresolved, "full observation unavailable: snippet-only result returned"] };
      }
      return outcome;
    } catch (err) {
      return readFailure(err, baseLimits(), []);
    }
  }

  async function getContext(options: EngramContextOptions = {}): Promise<EngramKnowledgeOutcome> {
    if (client == null) return unavailableOutcome("client-unavailable", "engram client unavailable");
    if (typeof client.context !== "function") return unavailableOutcome("method-unavailable", "engram context unavailable");
    const project = effectiveProject(options.project);
    if (requiredProject && project === undefined) {
      return unavailableOutcome("invalid-request", "project is required");
    }
    if (options.query !== undefined && options.query.length > limits.maxQueryChars) {
      return unavailableOutcome("invalid-request", `query exceeds ${limits.maxQueryChars} characters`);
    }
    if (options.signal?.aborted) {
      return { status: "cancelled", detail: "engram call cancelled", limits: baseLimits(), unresolved: [] };
    }
    const limit = effectiveLimit(options.limit) ?? limits.maxResults;
    const timeoutMs = effectiveTimeout(options.timeoutMs);
    const scope = options.scope ?? defaultScope;
    try {
      const result = await callWithDeadline(
        (signal) =>
          client.context!({
            ...(project !== undefined ? { project } : {}),
            ...(scope !== undefined ? { scope } : {}),
            ...(options.query !== undefined ? { query: options.query } : {}),
            limit,
            signal,
          }),
        timeoutMs,
        options.signal,
      );

      if (typeof result === "string") {
        const redacted = redactSecrets(result);
        const cut = truncateBytes(redacted.text, limits.maxContentBytes);
        const item: EngramKnowledgeItem = {
          id: "context",
          source: "engram",
          content: cut.text,
          contentKind: "snippet",
          ...(project !== undefined ? { project } : {}),
          ...(scope !== undefined ? { scope: String(scope) } : {}),
          truncated: cut.truncated,
          redacted: redacted.redacted,
          secretFlagged: redacted.redacted,
          advisory: true,
          isCodeTruth: false,
          provenance: { provider: "engram", source: "engram", operation: "context" },
        };
        const partial = cut.truncated || redacted.redacted;
        const unresolved = [
          ...(cut.truncated ? ["context text truncated to byte cap"] : []),
          ...(redacted.redacted ? ["secret-like content redacted in context text"] : []),
        ];
        return partial
          ? { status: "partial", items: [item], limits: baseLimits(), unresolved }
          : { status: "available", items: [item], limits: baseLimits(), unresolved };
      }

      const rows: readonly unknown[] = Array.isArray(result)
        ? result
        : extractRows(result, { id: "context", project, scope });
      const processed = await processRows(rows, {
        operation: "context",
        project,
        scope,
        limit,
        maxContentBytes: limits.maxContentBytes,
        signal: options.signal,
        timeoutMs,
      });
      return finish(processed);
    } catch (err) {
      return readFailure(err, baseLimits(), []);
    }
  }

  /* Curated writes: explicit methods only, never invoked by any read above. */

  function validateWriteFields(input: {
    readonly project: string;
    readonly topicKey: string;
    readonly content: string;
  }): EngramWriteOutcome | undefined {
    if (typeof input.project !== "string" || input.project.trim().length === 0) {
      return { status: "failure", reason: "invalid-request", detail: "project is required" };
    }
    if (typeof input.topicKey !== "string" || !isValidTopicKey(input.topicKey.trim())) {
      return { status: "failure", reason: "invalid-request", detail: "topicKey is required and must not contain whitespace" };
    }
    if (typeof input.content !== "string" || input.content.trim().length === 0) {
      return { status: "failure", reason: "invalid-request", detail: "content is required" };
    }
    if (byteLen(input.content) > limits.maxWriteBytes) {
      return { status: "failure", reason: "too-large", detail: `content exceeds ${limits.maxWriteBytes} bytes` };
    }
    if (hasSecretLikeContent(input.content)) {
      return { status: "failure", reason: "secret-like", detail: "content contains secret-like material" };
    }
    return undefined;
  }

  function savedIdFrom(result: EngramWriteResult): string | undefined {
    if (typeof result === "string" || typeof result === "number") return asId(result);
    if (result && typeof result === "object") {
      return asId(result.id ?? result.observationId ?? result.observation_id);
    }
    return undefined;
  }

  function writeFailure(err: unknown): EngramWriteOutcome {
    switch (classifyError(err)) {
      case "timeout":
        return { status: "failure", reason: "timeout", detail: "engram client timed out" };
      case "cancelled":
        return { status: "failure", reason: "cancelled", detail: "engram call cancelled" };
      case "unsupported":
        return { status: "unsupported", detail: "engram write method unsupported" };
      case "invalid":
        return { status: "failure", reason: "invalid-request", detail: "engram client rejected the write" };
      default:
        return { status: "failure", reason: "unavailable", detail: "engram client failed" };
    }
  }

  async function rememberLearning(input: EngramRememberInput): Promise<EngramWriteOutcome> {
    if (!allowWrites) return { status: "unsupported", detail: "curated writes are not enabled" };
    if (client == null) return { status: "unsupported", detail: "engram client unavailable" };
    if (typeof client.save !== "function") return { status: "unsupported", detail: "engram save unavailable" };
    const invalid = validateWriteFields(input);
    if (invalid) return invalid;
    if (input.signal?.aborted) return { status: "failure", reason: "cancelled", detail: "engram call cancelled" };
    try {
      const result = await callWithDeadline(
        (signal) =>
          client.save!({
            project: input.project.trim(),
            topicKey: input.topicKey.trim(),
            content: input.content,
            ...(input.title !== undefined ? { title: input.title } : {}),
            ...(input.type !== undefined ? { type: input.type } : {}),
            ...(input.scope !== undefined ? { scope: input.scope } : {}),
            signal,
          }),
        effectiveTimeout(input.timeoutMs),
        input.signal,
      );
      const savedId = savedIdFrom(result);
      return {
        status: "saved",
        ...(savedId !== undefined ? { id: savedId } : {}),
        project: input.project.trim(),
        topicKey: input.topicKey.trim(),
      };
    } catch (err) {
      return writeFailure(err);
    }
  }

  async function updateLearning(input: EngramUpdateLearningInput): Promise<EngramWriteOutcome> {
    if (!allowWrites) return { status: "unsupported", detail: "curated writes are not enabled" };
    if (client == null) return { status: "unsupported", detail: "engram client unavailable" };
    if (typeof client.update !== "function") return { status: "unsupported", detail: "engram update unavailable" };
    const id = asId(input?.id);
    if (id === undefined) {
      return { status: "failure", reason: "invalid-request", detail: "id is required for update" };
    }
    const project = (input.project?.trim() || input.expectedProject?.trim() || "") as string;
    if (
      input.project?.trim() &&
      input.expectedProject?.trim() &&
      input.project.trim() !== input.expectedProject.trim()
    ) {
      return { status: "failure", reason: "project-mismatch", detail: "project does not match expectedProject" };
    }
    const invalid = validateWriteFields({ project, topicKey: input.topicKey, content: input.content });
    if (invalid) return invalid;
    if (input.signal?.aborted) return { status: "failure", reason: "cancelled", detail: "engram call cancelled" };
    try {
      const result = await callWithDeadline(
        (signal) =>
          client.update!({
            id,
            project,
            expectedProject: project,
            topicKey: input.topicKey.trim(),
            content: input.content,
            ...(input.title !== undefined ? { title: input.title } : {}),
            ...(input.type !== undefined ? { type: input.type } : {}),
            ...(input.scope !== undefined ? { scope: input.scope } : {}),
            signal,
          }),
        effectiveTimeout(input.timeoutMs),
        input.signal,
      );
      const savedId = savedIdFrom(result);
      return {
        status: "saved",
        id: savedId ?? id,
        project,
        topicKey: input.topicKey.trim(),
      };
    } catch (err) {
      return writeFailure(err);
    }
  }

  return { capabilities, searchKnowledge, getKnowledge, getContext, rememberLearning, updateLearning };
}
