import { createHash } from "node:crypto";

import { analyzeShellCommand } from "./metrics.ts";
import { classifyBenchTestCommand } from "./test-commands.ts";
import type { ObservedRecord } from "./types.ts";

/**
 * Per-request trajectory instrumentation (S61–S63, T23): pure functions over the runner's
 * observed records. Nothing here runs a host or reads a file; existing code can build turns
 * from records it already has, persist them as JSONL, and score evidence/consumption offline.
 *
 * Unknown is `null`, never 0: a provider that reports no cache counters, no reasoning
 * breakdown and no first-token time yields nulls for those fields rather than invented zeros.
 * Buckets are never double counted (S63): `promptTokens` is the total input P_i (input +
 * cacheRead + cacheWrite, mirroring `promptTokensOf` in metrics.ts); cache read/write are
 * sub-buckets of P_i and are never added to it again. `outputTokens` is the provider-reported
 * output bucket; reasoning, when reported, is a subset of output and is never added to it.
 * `billedCost` is a monetary bucket reported by the provider, never derived from tokens here.
 */

export type SegmentCategory =
  | "discovery"
  | "inspect"
  | "history"
  | "mutate"
  | "test"
  | "validate"
  | "deliver"
  | "unknown";

export interface TurnCall {
  readonly id: string;
  readonly parent: string | null;
  readonly name: string;
  readonly intent: string;
  readonly paths: readonly string[];
  readonly ranges: readonly string[];
  readonly status: string;
  readonly truncated: boolean;
  readonly rawBytes: number | null;
  readonly deliveredBytes: number | null;
  readonly newLines: number | null;
  readonly overlappingLines: number | null;
  readonly evidenceIds: readonly string[];
}

/** One model request, exactly the §3 JSONL shape. Extra segment detail lives in the classifier API. */
export interface Turn {
  readonly run: string;
  readonly arm: string;
  readonly task: string;
  readonly family: string;
  readonly rep: number;
  readonly request: number;
  readonly promptHash: string;
  readonly toolsHash: string;
  readonly prefixBytes: number;
  readonly promptTokens: number | null;
  readonly cacheRead: number | null;
  readonly cacheWrite: number | null;
  readonly outputTokens: number | null;
  readonly reasoningTokens: number | null;
  readonly thinkingBlocks: number | null;
  readonly ttftMs: number | null;
  readonly modelMs: number | null;
  readonly toolWallMs: number | null;
  readonly calls: readonly TurnCall[];
  readonly end: string;
}

export interface TurnIdentity {
  readonly run: string;
  readonly arm: string;
  readonly task: string;
  readonly family: string;
  readonly rep: number;
}

export interface BuildTurnsOptions {
  /** SHA-256 of the composed prompt per request (1-based index into this array), or "" when unobservable. */
  readonly promptHashes?: readonly (string | null | undefined)[];
  /** Prompt texts per request; hashed (SHA-256 hex) and byte-counted when the hash arrays are absent. */
  readonly promptTexts?: readonly (string | null | undefined)[];
  readonly toolsHashes?: readonly (string | null | undefined)[];
  /** Static-prefix byte counts per request (UTF-8 bytes); 0 only when a prompt text was measured as empty. */
  readonly prefixBytes?: readonly (number | null | undefined)[];
}

export function hashText(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

// ---------------------------------------------------------------------------
// Secret redaction (strip before persisting; never upload raw conversations)
// ---------------------------------------------------------------------------

const SECRET_KEY = /(?:^|_)(?:API[_-]?KEY|ACCESS[_-]?KEY|SECRET|PASSWORD|PASSWD|TOKEN|AUTHORIZATION|AUTH)$|api[_-]?key|apikey|authorization|bearer/i;
const SECRET_ASSIGNMENT = /\b([A-Za-z_][A-Za-z0-9_]*(?:_KEY|_TOKEN|_SECRET|_PASSWORD)|[A-Za-z_]*API[_-]?KEY[A-Za-z_]*|Authorization)\s*[:=]\s*("[^"]*"|'[^']*'|[^\s,;"]+)/gi;
const SECRET_TOKEN = /\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|AKIA[A-Z0-9]{12,}|xox[baprs]-[A-Za-z0-9-]{8,}|Bearer\s+[A-Za-z0-9._~+\/-]{8,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b/g;

export function redactSecretText(text: string): string {
  return text
    .replace(SECRET_TOKEN, "[REDACTED]")
    .replace(SECRET_ASSIGNMENT, (_m, key: string) => `${key}=[REDACTED]`);
}

/** Deep-redacts `*_KEY`/`*_TOKEN`/`Authorization`-style values and API-key-like tokens. Input is not mutated. */
export function redactSecrets(value: unknown): unknown {
  if (typeof value === "string") {
    return redactSecretText(value);
  }
  if (Array.isArray(value)) {
    return value.map((entry) => redactSecrets(entry));
  }
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      out[key] = SECRET_KEY.test(key) && typeof entry === "string" ? "[REDACTED]" : redactSecrets(entry);
    }
    return out;
  }
  return value;
}

/** Serializes turns as JSONL (one Turn per line, trailing LF), redacting secrets first. */
export function turnsToJsonl(turns: readonly Turn[]): string {
  return turns.map((turn) => `${JSON.stringify(redactSecrets(turn))}\n`).join("");
}

// ---------------------------------------------------------------------------
// Timing: interval union, never sequential sums of parallel work
// ---------------------------------------------------------------------------

export interface TimeInterval {
  readonly start: number;
  readonly end: number;
}

/** Length of the union of the intervals; overlapping/parallel time is counted once. */
export function unionDurationMs(intervals: readonly TimeInterval[]): number {
  const valid = intervals
    .filter((i) => Number.isFinite(i.start) && Number.isFinite(i.end))
    .map((i) => ({ start: i.start, end: Math.max(i.start, i.end) }))
    .sort((a, b) => a.start - b.start);
  if (valid.length === 0) return 0;
  let total = 0;
  let currentStart = valid[0]?.start ?? 0;
  let currentEnd = valid[0]?.end ?? 0;
  for (const interval of valid.slice(1)) {
    if (interval.start <= currentEnd) {
      currentEnd = Math.max(currentEnd, interval.end);
    } else {
      total += currentEnd - currentStart;
      currentStart = interval.start;
      currentEnd = interval.end;
    }
  }
  return total + (currentEnd - currentStart);
}

// ---------------------------------------------------------------------------
// Segment classification, reusing the existing shell parser
// ---------------------------------------------------------------------------

export interface ClassifiedSegment {
  readonly segment: string;
  readonly program: string | null;
  readonly category: SegmentCategory;
}

export interface ToolClassification {
  readonly intent: SegmentCategory;
  readonly categories: readonly SegmentCategory[];
  readonly segments: readonly ClassifiedSegment[];
}

const MUTATION_PROGRAMS = new Set(["tee", "patch", "rm", "mv", "cp", "touch", "mkdir", "rmdir", "truncate", "install", "chmod", "chown", "ln"]);
const SCRIPT_PROGRAMS = new Set(["python", "python3", "node", "perl", "ruby", "deno", "bun", "osascript"]);
const DISCOVERY_PROGRAMS = new Set(["rg", "grep", "find", "ls", "fd", "tree", "locate"]);
const INSPECT_PROGRAMS = new Set(["cat", "head", "tail", "sed", "awk", "wc", "stat", "file", "du", "less", "more", "pwd"]);
const GIT_READ_VERBS = new Set(["log", "show", "blame", "diff", "status", "rev-parse", "ls-files", "describe", "branch", "grep", "cat-file", "rev-list", "shortlog", "whatchanged"]);
const GIT_MUTATE_VERBS = new Set(["apply", "restore", "checkout", "reset", "stash", "rm", "mv", "add", "commit", "merge", "rebase", "cherry-pick", "revert", "push", "pull", "clean", "switch", "worktree"]);
const VALIDATE_PATTERN = /(^|\s)(tsc\b|eslint\b|prettier\b[^\n]*--check|go\s+vet\b|cargo\s+(?:check|clippy)\b|node\s+--check\b|python\d*(?:\.\d+)?\s+-m\s+(?:py_compile|compileall)\b|(?:npm|pnpm|yarn|bun)\s+(?:run\s+|run-script\s+)?(?:typecheck|type-check|lint|build|check)\b|make\s+(?:check|lint|typecheck)\b)/;

/** Program word of one segment, skipping env assignments and transparent wrappers (mirrors metrics.ts). */
function segmentProgram(segment: string): string | null {
  const tokens = segment.trim().split(/\s+/).filter((t) => t.length > 0);
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index] ?? "";
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) { index += 1; continue; }
    if (token === "env" || token === "sudo" || token === "command" || token === "time" || token === "nohup") { index += 1; continue; }
    if (token === "timeout" && tokens[index + 1] !== undefined) { index += 2; continue; }
    break;
  }
  const word = tokens[index];
  if (word === undefined) return null;
  const unquoted = word.replace(/^['"]|['"]$/g, "").replaceAll("\\", "/");
  return unquoted.slice(unquoted.lastIndexOf("/") + 1) || unquoted;
}

function segmentMutates(program: string, segment: string): boolean {
  if (program === "sed") return /(^|\s)(-i|--in-place)/.test(segment);
  if (MUTATION_PROGRAMS.has(program)) return true;
  const redirect = /(^|[^<>])(>>?)\s*([^\s;&|]+)/.exec(segment);
  const target = redirect?.[3];
  return target !== undefined && target.length > 0 && !target.startsWith("/dev/") && !target.startsWith("/tmp/");
}

/** Category of one shell segment. Opaque scripts are `unknown`: intent is never guessed. */
export function classifySegment(segment: string, opaque = false): SegmentCategory {
  const program = segmentProgram(segment);
  if (program === null) return "unknown";
  const lower = segment.toLowerCase();
  if (program === "git") {
    const tokens = segment.trim().split(/\s+/);
    const verb = tokens.slice(1).find((t) => !t.startsWith("-")) ?? "";
    if (GIT_MUTATE_VERBS.has(verb)) return "mutate";
    if (GIT_READ_VERBS.has(verb)) return "history"; // Git reads are history, not file discovery.
    return "unknown";
  }
  if (classifyBenchTestCommand(segment).isTestCommand) return "test";
  if (VALIDATE_PATTERN.test(lower)) return "validate";
  if (segmentMutates(program, segment)) return "mutate";
  if (opaque || SCRIPT_PROGRAMS.has(program)) return "unknown";
  if (DISCOVERY_PROGRAMS.has(program)) return "discovery";
  if (INSPECT_PROGRAMS.has(program)) return "inspect";
  return "unknown";
}

const INTENT_PRIORITY: readonly SegmentCategory[] = ["mutate", "test", "validate", "history", "discovery", "inspect", "deliver", "unknown"];

function primaryIntent(categories: readonly SegmentCategory[]): SegmentCategory {
  for (const category of INTENT_PRIORITY) {
    if (categories.includes(category)) return category;
  }
  return "unknown";
}

/** Classifies a bash command: one call, possibly many segments (`cd x && rg y` is one discovery call with two segments). */
export function classifyBashCommand(command: string): ToolClassification {
  const analysis = analyzeShellCommand(command);
  const segments: ClassifiedSegment[] = analysis.segments.map((segment) => ({
    segment,
    program: segmentProgram(segment),
    category: classifySegment(segment, analysis.opaque),
  }));
  const categories = [...new Set(segments.map((s) => s.category).filter((c) => c !== "unknown"))];
  return { intent: primaryIntent(categories), categories, segments };
}

const TOOL_CATEGORIES: Readonly<Record<string, SegmentCategory>> = {
  read: "inspect",
  cat: "inspect",
  search: "discovery",
  explore: "discovery",
  grep: "discovery",
  find: "discovery",
  glob: "discovery",
  ls: "discovery",
  bash_exploring: "discovery",
  edit: "mutate",
  write: "mutate",
  rewrite: "mutate",
  deliver: "deliver",
  answer: "deliver",
};

/** Classifies one tool call by name and args. Code Mode outer calls carry no inner intent (`unknown`). */
export function classifyToolCall(name: string, args: unknown): ToolClassification {
  const lower = name.toLowerCase();
  const object = typeof args === "object" && args !== null && !Array.isArray(args) ? (args as Record<string, unknown>) : undefined;
  const command = typeof object?.["command"] === "string" ? object["command"] : undefined;
  if (lower === "bash" || lower === "terminal" || lower === "run_command" || lower === "shell") {
    return command === undefined
      ? { intent: "unknown", categories: [], segments: [] }
      : classifyBashCommand(command);
  }
  const category = TOOL_CATEGORIES[lower] ?? "unknown";
  return { intent: category, categories: category === "unknown" ? [] : [category], segments: [] };
}

// ---------------------------------------------------------------------------
// Building turns from observed records
// ---------------------------------------------------------------------------

function objAt(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}
function strAt(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}
function numAt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const part of content) {
    const block = objAt(part);
    if (block !== undefined && strAt(block["type"]) === "text") {
      const text = strAt(block["text"]);
      if (text !== undefined) parts.push(text);
    }
  }
  return parts.join("");
}
function linesOf(text: string): readonly string[] {
  return text.length === 0 ? [] : text.split(/\r?\n/);
}
function normalizePath(path: string): string {
  return path.replace(/^\.\//, "").replace(/\/{2,}/g, "/");
}

function pathsOf(args: unknown): string[] {
  const object = objAt(args);
  if (object === undefined) return [];
  const paths = new Set<string>();
  const add = (value: unknown): void => {
    if (typeof value === "string" && value.length > 0) paths.add(normalizePath(value));
    else {
      const entry = objAt(value);
      const nested = entry === undefined ? undefined : (strAt(entry["path"]) ?? strAt(entry["file"]));
      if (nested !== undefined && nested.length > 0) paths.add(normalizePath(nested));
    }
  };
  add(object["path"]);
  add(object["file"]);
  for (const key of ["paths", "files", "reads"] as const) {
    const value = object[key];
    if (Array.isArray(value)) for (const entry of value) add(entry);
  }
  return [...paths];
}

function rangeLabel(path: string | undefined, start: number, end: number): string {
  return path === undefined ? `${start}-${end}` : `${path}:${start}-${end}`;
}

function rangesOf(args: unknown, paths: readonly string[]): string[] {
  const object = objAt(args);
  if (object === undefined) return [];
  const ranges: string[] = [];
  const mainPath = strAt(object["path"]) !== undefined ? normalizePath(strAt(object["path"]) as string) : paths[0];
  const reads = object["reads"];
  if (Array.isArray(reads)) {
    for (const entry of reads) {
      const item = objAt(entry);
      if (item === undefined) continue;
      const start = numAt(item["offset"]) ?? numAt(item["start"]) ?? numAt(item["line"]) ?? numAt(item["from"]);
      const limit = numAt(item["limit"]);
      const endExplicit = numAt(item["end"]) ?? numAt(item["to"]);
      if (start === undefined) continue;
      const end = endExplicit ?? (limit === undefined ? start : start + limit);
      const itemPath = strAt(item["path"]) !== undefined ? normalizePath(strAt(item["path"]) as string) : mainPath;
      ranges.push(rangeLabel(itemPath, start, end));
    }
  }
  const range = strAt(object["range"]) ?? strAt(object["lineRange"]);
  if (range !== undefined && range.length > 0) ranges.push(range);
  const offset = numAt(object["offset"]) ?? numAt(object["startLine"]);
  if (offset !== undefined && ranges.length === 0) {
    const limit = numAt(object["limit"]);
    ranges.push(rangeLabel(mainPath, offset, limit === undefined ? offset : offset + limit));
  }
  return ranges;
}

function evidenceIdsOf(paths: readonly string[], ranges: readonly string[], text: string): string[] {
  const ids: string[] = [];
  for (const range of ranges) ids.push(range);
  if (ids.length === 0) {
    for (const path of paths) ids.push(path);
  }
  if (ids.length === 0 && text.length > 0) ids.push(`hash:${hashText(text).slice(0, 16)}`);
  return ids;
}

interface CallState {
  id: string;
  parent: string | null;
  name: string;
  intent: string;
  paths: string[];
  ranges: string[];
  status: string;
  truncated: boolean;
  rawBytes: number | null;
  deliveredBytes: number | null;
  newLines: number | null;
  overlappingLines: number | null;
  evidenceIds: string[];
  startedAtMs: number;
  endedAtMs: number | null;
  request: number;
}

interface TurnState {
  request: number;
  startedAtMs: number | null;
  promptTokens: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  thinkingBlocks: number | null;
  ttftMs: number | null;
  modelMs: number | null;
  end: string | null;
  sawAssistant: boolean;
}

/**
 * Groups observed records into per-request turns. A request may carry several tool calls;
 * nested Code Mode calls keep their inner raw bytes but deliver 0 bytes to the model (only the
 * outer result is model-visible). Hashes/prefix bytes come from `options` (host composition is
 * not in these records); absent values stay "" / 0 as the unobservable placeholders of the §3
 * shape, while token/timing fields stay null when the provider reported nothing.
 */
export function buildTurns(
  records: readonly ObservedRecord[],
  identity: TurnIdentity,
  options: BuildTurnsOptions = {},
): Turn[] {
  const turnStates: TurnState[] = [];
  const callStates: CallState[] = [];
  const callsById = new Map<string, CallState>();
  const intervalsByRequest = new Map<number, TimeInterval[]>();
  const seenLines = new Set<string>();
  let current: TurnState | undefined;

  const ensureTurn = (atMs: number): TurnState => {
    if (current === undefined) {
      current = {
        request: turnStates.length + 1,
        startedAtMs: atMs,
        promptTokens: null, cacheRead: null, cacheWrite: null,
        outputTokens: null, reasoningTokens: null, thinkingBlocks: null,
        ttftMs: null, modelMs: null, end: null, sawAssistant: false,
      };
      turnStates.push(current);
    }
    return current;
  };

  for (const observed of records) {
    const record = observed.record;
    switch (record.type) {
      case "turn_start": {
        current = {
          request: turnStates.length + 1,
          startedAtMs: observed.atMs,
          promptTokens: null, cacheRead: null, cacheWrite: null,
          outputTokens: null, reasoningTokens: null, thinkingBlocks: null,
          ttftMs: null, modelMs: null, end: null, sawAssistant: false,
        };
        turnStates.push(current);
        break;
      }
      case "tool_execution_start": {
        const turn = ensureTurn(observed.atMs);
        const name = strAt(record["toolName"]) ?? "unknown";
        const parent = strAt(record["parentToolCallId"]) ?? null;
        const call: CallState = {
          id: strAt(record["toolCallId"]) ?? `call-${callStates.length + 1}`,
          parent,
          name,
          intent: classifyToolCall(name, record["args"]).intent,
          paths: pathsOf(record["args"]),
          ranges: rangesOf(record["args"], pathsOf(record["args"])),
          status: "started",
          truncated: false,
          rawBytes: null,
          deliveredBytes: null,
          newLines: null,
          overlappingLines: null,
          evidenceIds: [],
          startedAtMs: observed.atMs,
          endedAtMs: null,
          request: turn.request,
        };
        callStates.push(call);
        callsById.set(call.id, call);
        break;
      }
      case "tool_execution_end": {
        const turn = ensureTurn(observed.atMs);
        const id = strAt(record["toolCallId"]);
        const call = id === undefined ? undefined : callsById.get(id);
        if (call !== undefined) {
          call.status = record["isError"] === true ? "error" : "completed";
          call.endedAtMs = observed.atMs;
          const result = objAt(record["result"]);
          const text = contentText(result?.["content"]);
          const structured = result?.["structuredContent"];
          const structuredBytes = structured === undefined ? 0 : Buffer.byteLength(JSON.stringify(structured), "utf8");
          const textBytes = Buffer.byteLength(text, "utf8");
          call.rawBytes = textBytes + structuredBytes;
          // Nested results are work inside another call: they were never delivered to the model.
          call.deliveredBytes = call.parent === null ? textBytes : 0;
          const truncatedFlag = result?.["truncated"] === true || objAt(result?.["details"])?.["truncated"] === true || objAt(structured)?.["truncated"] === true;
          call.truncated = truncatedFlag || /truncated/i.test(text);
          if (call.parent === null) {
            const lines = linesOf(text);
            let fresh = 0;
            let overlap = 0;
            for (const line of lines) {
              if (seenLines.has(line)) overlap += 1;
              else { fresh += 1; seenLines.add(line); }
            }
            call.newLines = fresh;
            call.overlappingLines = overlap;
          }
          call.evidenceIds = evidenceIdsOf(call.paths, call.ranges, text);
          const intervals = intervalsByRequest.get(turn.request) ?? [];
          intervals.push({ start: call.startedAtMs, end: observed.atMs });
          intervalsByRequest.set(turn.request, intervals);
        }
        break;
      }
      case "message_end": {
        const message = objAt(record["message"]);
        if (message === undefined || strAt(message["role"]) !== "assistant") break;
        const turn = ensureTurn(observed.atMs);
        turn.sawAssistant = true;
        if (turn.end === null) turn.end = "completed";
        const usage = objAt(message["usage"]);
        if (usage !== undefined) {
          const input = numAt(usage["input"]);
          turn.cacheRead = numAt(usage["cacheRead"]) ?? null;
          turn.cacheWrite = numAt(usage["cacheWrite"]) ?? null;
          turn.promptTokens = input === undefined ? null : input + (turn.cacheRead ?? 0) + (turn.cacheWrite ?? 0);
          turn.outputTokens = numAt(usage["output"]) ?? null;
          turn.reasoningTokens = numAt(usage["reasoning"]) ?? numAt(usage["reasoningTokens"]) ?? null;
          const explicitTtft = numAt(message["ttftMs"]) ?? numAt(usage["ttftMs"]);
          turn.ttftMs = explicitTtft ?? null;
          const explicitModel = numAt(message["modelMs"]) ?? numAt(usage["modelMs"]);
          turn.modelMs = explicitModel ?? (turn.startedAtMs === null ? null : Math.max(0, observed.atMs - turn.startedAtMs));
        }
        const content = message["content"];
        if (Array.isArray(content)) {
          let blocks = 0;
          let known = false;
          for (const part of content) {
            const block = objAt(part);
            const type = block === undefined ? undefined : strAt(block["type"]);
            if (type !== undefined) known = true;
            if (type === "thinking" || type === "redacted_thinking" || type === "reasoning") blocks += 1;
          }
          turn.thinkingBlocks = known ? blocks : numAt(message["thinkingBlocks"]) ?? null;
        } else {
          turn.thinkingBlocks = numAt(message["thinkingBlocks"]) ?? null;
        }
        break;
      }
      case "turn_end": {
        const turn = ensureTurn(observed.atMs);
        turn.end = strAt(record["reason"]) ?? strAt(record["outcome"]) ?? turn.end ?? "completed";
        break;
      }
      default:
        break;
    }
  }

  return turnStates.map((turn) => {
    const calls = callStates
      .filter((call) => call.request === turn.request)
      .map((call): TurnCall => ({
        id: call.id,
        parent: call.parent,
        name: call.name,
        intent: call.intent,
        paths: call.paths,
        ranges: call.ranges,
        status: call.status,
        truncated: call.truncated,
        rawBytes: call.rawBytes,
        deliveredBytes: call.deliveredBytes,
        newLines: call.newLines,
        overlappingLines: call.overlappingLines,
        evidenceIds: call.evidenceIds,
      }));
    const intervals = intervalsByRequest.get(turn.request) ?? [];
    const anyOpen = calls.some((call) => call.status === "started");
    const index = turn.request - 1;
    const promptText = options.promptTexts?.[index] ?? null;
    const promptHash = options.promptHashes?.[index] ?? (promptText === null ? "" : hashText(promptText));
    const prefixBytes = options.prefixBytes?.[index] ?? (promptText === null ? 0 : Buffer.byteLength(promptText, "utf8"));
    return {
      run: identity.run,
      arm: identity.arm,
      task: identity.task,
      family: identity.family,
      rep: identity.rep,
      request: turn.request,
      promptHash: promptHash ?? "",
      toolsHash: options.toolsHashes?.[index] ?? "",
      prefixBytes,
      promptTokens: turn.promptTokens,
      cacheRead: turn.cacheRead,
      cacheWrite: turn.cacheWrite,
      outputTokens: turn.outputTokens,
      reasoningTokens: turn.reasoningTokens,
      thinkingBlocks: turn.thinkingBlocks,
      ttftMs: turn.ttftMs,
      modelMs: turn.modelMs,
      toolWallMs: anyOpen ? null : unionDurationMs(intervals),
      calls,
      end: turn.end ?? (turn.sawAssistant ? "completed" : "unknown"),
    };
  });
}

/**
 * Model-visible bytes: delivered bytes of outer calls only. Nested (Code Mode internal) calls
 * are excluded — their bytes are internal work, measured separately via their own rawBytes.
 * Returns null when any outer call's delivered bytes are unknown, never a fabricated partial sum.
 */
export function outerVisibleBytes(input: Turn | readonly TurnCall[]): number | null {
  const calls: readonly TurnCall[] = "calls" in input ? input.calls : input;
  let total = 0;
  for (const call of calls) {
    if (call.parent !== null) continue;
    if (call.deliveredBytes === null) return null;
    total += call.deliveredBytes;
  }
  return total;
}

// ---------------------------------------------------------------------------
// Evidence metrics over a trajectory
// ---------------------------------------------------------------------------

export interface GoldSpan {
  readonly path: string;
  readonly startLine?: number;
  readonly endLine?: number;
  readonly evidenceId?: string;
}

export interface EvidenceMetricsOptions {
  readonly gold?: readonly GoldSpan[];
}

export interface EvidenceMetrics {
  /** Outer (model-visible) calls before the first call that delivered new evidence; null if none ever did. */
  readonly callsToFirstUsefulEvidence: number | null;
  /** Outer calls before the first `mutate` call; null if no mutate call exists. */
  readonly callsToFirstEdit: number | null;
  /** Every request is a round; this counts requests containing an exploration-category outer call. */
  readonly explorationRounds: number;
  readonly totalRounds: number;
  readonly uniqueFilesRead: number;
  /** Calls whose range (same path) overlaps an earlier call's range. */
  readonly overlappingRanges: number;
  /** Calls returning to already-seen evidenceIds with new text (newLines > 0): same evidence, different text. */
  readonly textuallyDifferentRepeats: number;
  readonly truncatedResults: number;
  /** Outer known calls adding no new lines; null when no outer call reports newLines. */
  readonly stepsAddingNoNewEvidence: number | null;
  /** Outer calls after the gold-sufficient turn and before the first edit; null without a satisfied gold. */
  readonly callsAfterSufficientEvidenceBeforeEdit: number | null;
  /** Cumulative gold coverage after each turn; null without gold input. */
  readonly goldCoveragePerTurn: readonly number[] | null;
  /** First request satisfying every gold obligation; null without gold or when never satisfied. */
  readonly firstSatisfyingTurn: number | null;
}

function parseRangeLabel(label: string): { path: string | null; start: number | null; end: number | null } {
  const match = /^(?:(.+):)?(\d+)-(\d+)$/.exec(label);
  if (match !== null) return { path: match[1] ?? null, start: Number(match[2]), end: Number(match[3]) };
  const lineMatch = /^(?:(.+):)?(\d+)$/.exec(label);
  if (lineMatch !== null) return { path: lineMatch[1] ?? null, start: Number(lineMatch[2]), end: Number(lineMatch[2]) };
  return { path: label.includes(":") ? label.split(":")[0] ?? null : null, start: null, end: null };
}

function goldSatisfiedBy(span: GoldSpan, call: TurnCall): boolean {
  if (span.evidenceId !== undefined) return call.evidenceIds.includes(span.evidenceId);
  if (!call.paths.includes(span.path) && !call.ranges.some((r) => parseRangeLabel(r).path === span.path)) return false;
  const spanStart = span.startLine;
  if (spanStart === undefined) return true;
  const spanEnd = span.endLine ?? spanStart;
  return call.ranges.some((label) => {
    const parsed = parseRangeLabel(label);
    return parsed.path === span.path && parsed.start !== null && parsed.end !== null && parsed.start <= spanEnd && parsed.end >= spanStart;
  });
}

const EXPLORATION_INTENTS = new Set(["discovery", "inspect", "history"]);
const EVIDENCE_INTENTS = new Set(["discovery", "inspect", "history"]);

/**
 * Evidence metrics over built turns. Only outer calls count as delivered evidence; nested calls
 * are internal work. Anything the records do not carry (no gold, no line data, no edit) is
 * reported as null rather than fabricated. Tests/validation after an edit are ordinary steps:
 * they are never counted as waste here.
 */
export function evidenceMetrics(turns: readonly Turn[], options: EvidenceMetricsOptions = {}): EvidenceMetrics {
  const outer: TurnCall[] = [];
  for (const turn of turns) {
    for (const call of turn.calls) if (call.parent === null) outer.push(call);
  }

  let callsToFirstUsefulEvidence: number | null = null;
  let callsToFirstEdit: number | null = null;
  for (let index = 0; index < outer.length; index += 1) {
    const call = outer[index] as TurnCall;
    if (callsToFirstUsefulEvidence === null && EVIDENCE_INTENTS.has(call.intent) && (call.newLines ?? 0) > 0) {
      callsToFirstUsefulEvidence = index;
    }
    if (callsToFirstEdit === null && call.intent === "mutate") callsToFirstEdit = index;
    if (callsToFirstUsefulEvidence !== null && callsToFirstEdit !== null) break;
  }

  let explorationRounds = 0;
  for (const turn of turns) {
    if (turn.calls.some((call) => call.parent === null && EXPLORATION_INTENTS.has(call.intent))) explorationRounds += 1;
  }

  const files = new Set<string>();
  for (const turn of turns) for (const call of turn.calls) for (const path of call.paths) files.add(path);

  const priorRanges: Array<{ path: string; start: number; end: number }> = [];
  let overlappingRanges = 0;
  for (const turn of turns) {
    for (const call of turn.calls) {
      for (const label of call.ranges) {
        const parsed = parseRangeLabel(label);
        const path = parsed.path ?? call.paths[0];
        if (path === undefined || parsed.start === null || parsed.end === null) continue;
        const hit = priorRanges.some((p) => p.path === path && parsed.end !== null && parsed.start !== null && p.start <= parsed.end && p.end >= parsed.start);
        if (hit) overlappingRanges += 1;
        else priorRanges.push({ path, start: parsed.start, end: parsed.end });
      }
    }
  }

  const seenEvidence = new Set<string>();
  let textuallyDifferentRepeats = 0;
  for (const call of outer) {
    const repeats = call.evidenceIds.some((id) => seenEvidence.has(id));
    if (repeats && (call.newLines ?? 0) > 0) textuallyDifferentRepeats += 1;
    for (const id of call.evidenceIds) seenEvidence.add(id);
  }

  const knownLineCalls = outer.filter((call) => call.newLines !== null);
  const stepsAddingNoNewEvidence = knownLineCalls.length === 0
    ? null
    : outer.filter((call) => call.newLines === 0).length;
  const truncatedResults = outer.filter((call) => call.truncated).length;

  let goldCoveragePerTurn: readonly number[] | null = null;
  let firstSatisfyingTurn: number | null = null;
  let callsAfterSufficientEvidenceBeforeEdit: number | null = null;
  const gold = options.gold;
  if (gold !== undefined && gold.length > 0) {
    const satisfied = new Set<number>();
    const coverage: number[] = [];
    for (const turn of turns) {
      for (const call of turn.calls) {
        if (call.parent !== null) continue;
        gold.forEach((span, spanIndex) => {
          if (goldSatisfiedBy(span, call)) satisfied.add(spanIndex);
        });
      }
      coverage.push(satisfied.size / gold.length);
      if (firstSatisfyingTurn === null && satisfied.size === gold.length) firstSatisfyingTurn = turn.request;
    }
    goldCoveragePerTurn = coverage;
    if (firstSatisfyingTurn !== null) {
      let delay = 0;
      let done = false;
      for (const turn of turns) {
        if (done) break;
        for (const call of turn.calls) {
          if (turn.request <= (firstSatisfyingTurn as number)) continue;
          if (call.parent !== null) continue;
          if (call.intent === "mutate") { done = true; break; }
          delay += 1;
        }
      }
      callsAfterSufficientEvidenceBeforeEdit = delay;
    }
  }

  return {
    callsToFirstUsefulEvidence,
    callsToFirstEdit,
    explorationRounds,
    totalRounds: turns.length,
    uniqueFilesRead: files.size,
    overlappingRanges,
    textuallyDifferentRepeats,
    truncatedResults,
    stepsAddingNoNewEvidence,
    callsAfterSufficientEvidenceBeforeEdit,
    goldCoveragePerTurn,
    firstSatisfyingTurn,
  };
}

// ---------------------------------------------------------------------------
// Per-request consumption decomposition (S63) — an accounting identity, not causal attribution
// ---------------------------------------------------------------------------

export interface ConsumptionDecomposition {
  readonly requests: number;
  /** P_1, total input of the first request (input + cacheRead + cacheWrite; cache never added again). */
  readonly prefixFirst: number | null;
  /** n × P_1. */
  readonly nTimesFirst: number | null;
  /** Σ(P_i − P_1): input growth beyond the first request's total input. */
  readonly variableInput: number | null;
  /** Output-bucket tokens (reasoning, when reported, is a subset of output — never added here). */
  readonly output: number | null;
  /** Provider-billed cost as reported; null when unreported, never derived from tokens. */
  readonly billedCost: number | null;
}

/**
 * Decomposes per-request total input P_i (each already = input + cacheRead + cacheWrite).
 * `nTimesFirst + variableInput` reconstructs ΣP_i exactly. Cache tokens live inside P_i;
 * reasoning tokens live inside output; neither is added a second time.
 */
export function decomposeConsumption(
  perRequestPromptTokens: readonly (number | null)[],
  outputTokens: number | null,
  billedCost: number | null,
): ConsumptionDecomposition {
  const known = perRequestPromptTokens.filter((value): value is number => value !== null);
  if (perRequestPromptTokens.length === 0 || known.length !== perRequestPromptTokens.length || known.length === 0) {
    return { requests: perRequestPromptTokens.length, prefixFirst: null, nTimesFirst: null, variableInput: null, output: outputTokens, billedCost };
  }
  const first = known[0] as number;
  const variableInput = known.reduce((sum, value) => sum + (value - first), 0);
  return {
    requests: known.length,
    prefixFirst: first,
    nTimesFirst: known.length * first,
    variableInput,
    output: outputTokens,
    billedCost,
  };
}

export interface ArmDifferenceInput {
  readonly nA: number | null;
  readonly nS: number | null;
  /** Measured static prefix B_A / B_S (a subset of each arm's first-request input). */
  readonly prefixA: number | null;
  readonly prefixS: number | null;
  /** Variable input Σ(P_i − P_1) per arm (cache already inside P_i). */
  readonly variableA: number | null;
  readonly variableS: number | null;
  /** Output-bucket totals per arm (reasoning is a subset of output, never added again). */
  readonly outputA: number | null;
  readonly outputS: number | null;
}

/**
 * Arm difference S − A: n_A×(B_S−B_A) + (n_S−n_A)×B_S + variable-input diff + output diff.
 * Cache and reasoning appear only inside the buckets that already contain them. Any null
 * input makes the difference unknown (null), never a partial sum dressed up as a total.
 */
export function armDifference(input: ArmDifferenceInput): number | null {
  const { nA, nS, prefixA, prefixS, variableA, variableS, outputA, outputS } = input;
  if (nA === null || nS === null || prefixA === null || prefixS === null || variableA === null || variableS === null || outputA === null || outputS === null) {
    return null;
  }
  return nA * (prefixS - prefixA) + (nS - nA) * prefixS + (variableS - variableA) + (outputS - outputA);
}
