import { createHash } from "node:crypto";

import { extractAutoTestSummarySignals, zeroAutoTestMetrics } from "./autotest-metrics.ts";
import { classifyBenchTestCommand } from "./test-commands.ts";
import type {
  ArgumentCounts,
  ArgumentSelector,
  CellMetrics,
  ContextGrowth,
  CostSource,
  ObservedRecord,
  PreMutationMetrics,
  SearchAdoptionMetrics,
  TokenSplit,
  TokenUsage,
  ToolResultSummary,
} from "./types.ts";

/**
 * Metric extraction from the RPC event stream, per IMPLEMENTATION_PLAN §12 and BENCHMARKS §5.
 *
 * Counts come from the documented session events: `turn_start` is one turn, each
 * `tool_execution_start` is one tool call (nested when it carries `parentToolCallId`), `bash`
 * calls are command executions, and the arm's backend tools are the retrieval calls. Usage comes
 * from assistant `message_end` records and is replaced by the session totals when the host
 * reports them, because those include nested tool usage. Nothing here estimates tokens: when the
 * provider reports no usage the metrics say so instead of inventing a number.
 *
 * A name count cannot say which arguments a call passed, and the same-name surface is only
 * measurable through its arguments: `reads` and `files` are the batched forms, `section`, `key`,
 * `symbol`, `pattern` and `glob` are the selectors, and the first token of a `bash` command is the
 * shell habit itself. All of them arrive in the `args` the stream already carries, so they are read
 * here rather than captured separately.
 *
 * The reported wall time is the prompt-to-settle window plus the index preparation the cell paid
 * for before that window opened, which is also kept as its own field. Decomposition (never sum
 * `wallTimeMs` + `indexPrepMs`): `wallTimeMs = activeWallTimeMs + indexPrepMs`.
 *
 * Per-request prompt sizes (`input + cacheRead + cacheWrite`, the cache semantics documented on
 * `cacheHitRatio`) are kept as `contextGrowth`; a cell with no reported usage records nothing.
 * Delivered tool results repeating an already-delivered identical text (same hash in
 * `summarizeToolResults`) are counted as `repeatedResultCount`.
 *
 * When a mutation first succeeds, a snapshot of the spend at that call's decision point is kept as
 * `preMutation`: calls started before it, non-mutation result bytes shown before it, and the
 * usage/cost reported before it. A mutation is a completed `edit`, `write` or applied `rewrite`
 * (batch, range, symbol and `replace_all` edits are still `edit`) whose result is not an error
 * and does not report that nothing changed; a `rewrite` preview lands nothing and never counts.
 */

export interface MetricInput {
  readonly records: readonly ObservedRecord[];
  readonly startedAtMs: number;
  readonly finishedAtMs: number;
  /**
   * Index preparation that happened before `startedAtMs` and is added to the wall time, so the
   * reported duration covers the whole cell instead of hiding the preparation.
   */
  readonly indexPrepMs?: number;
  readonly backendTools: readonly string[];
}

/** Tool names whose successful completion is a mutation of the worktree. */
export const MUTATION_TOOL_NAMES: readonly string[] = ["edit", "write", "rewrite"];

/** Result text our own mutation tools use when a call changed nothing; such a call never counts. */
const NO_CHANGE_RESULT = /nothing was (changed|applied|scanned)|produced no change/i;

interface UsageAccumulator {
  input: number;
  output: number;
  /** Sum of strict `tokensIO` over complete requests only; read with the request counts. */
  tokensIO: number;
  tokensIoCompleteRequests: number;
  tokensIoIncompleteRequests: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
  reasoningReported: boolean;
  total: number;
  cost: number;
  costFromProvider: boolean;
  /** A cost total was actually reported; token counts alone do not set this. */
  costReported: boolean;
  reported: boolean;
}

/**
 * The repository-relative path a tool call asked for, when it asked for one. `read`, `write` and
 * `edit` carry it as `path`; a call that names no file is not a file read and adds nothing.
 */
function pathArgument(args: unknown): string | undefined {
  const object = objectAt(args);
  const path = object === undefined ? undefined : stringAt(object["path"]);
  if (path === undefined || path.length === 0) {
    return undefined;
  }
  const normalized = path.replace(/^\.\//, "").replace(/\/+/g, "/");
  return normalized.startsWith("/") ? undefined : normalized;
}

/** The selector arguments, in one place so a new selector can never be counted in only one reader. */
export const ARGUMENT_SELECTORS: readonly ArgumentSelector[] = [
  "section",
  "key",
  "symbol",
  "pattern",
  "glob",
];

/** Every selector at zero, written once so a new selector cannot default differently in two places. */
function zeroSelectors(): Record<ArgumentSelector, number> {
  return { section: 0, key: 0, symbol: 0, pattern: 0, glob: 0 };
}

/** Tool names that count as a discovery call when the model invokes them by name. */
export const DISCOVERY_TOOL_NAMES: readonly string[] = ["search", "explore", "grep", "find", "ls", "bash_exploring"];

/** First bash command word that makes a bash call a discovery call (shell habits, not builds/tests/git). */
export const BASH_DISCOVERY_TOKENS: readonly string[] = ["cat", "grep", "rg", "find", "ls", "sed", "awk"];

/** Adoption counters at zero, so an unsearched cell records zeros instead of a missing object. */
export function zeroSearchAdoption(): SearchAdoptionMetrics {
  return {
    searchCalls: 0,
    discoveryCalls: 0,
    bashDiscoveryCalls: 0,
    searchShareOfDiscovery: undefined,
    searchByResolvedMode: {},
    searchByArgMode: {},
    searchByCommand: {},
    searchMultiIntentCalls: 0,
    searchResolvedUnreported: 0,
  };
}

/** The state of a cell that exercised none of these options: zeros, never missing fields. */
export function zeroArgumentCounts(): ArgumentCounts {
  return {
    reads: { calls: 0, ranges: 0 },
    files: { calls: 0, files: 0 },
    selectors: zeroSelectors(),
    commandTokens: {},
    commandCd: { calls: 0, first: 0 },
  };
}

/** The array a batched call passed, when it passed a non-empty one. */

function arrayArgument(args: unknown, key: string): readonly unknown[] {
  const object = objectAt(args);
  const value = object === undefined ? undefined : object[key];
  return Array.isArray(value) && value.length > 0 ? value : [];
}

/**
 * The first token of a `bash` command: the shell's own answer to "which program did the model run"
 * (`cat`, `sed`, `grep`, `python`, `cd`). A compound command therefore counts by its first program,
 * which is what makes the habit visible without guessing at intent.
 */
/** Programs that rewrite files on their own, so running one is a mutation signal. `sed` is special
 * (`sed -i` mutates, plain `sed` is a read habit) and is handled beside the set. */
const MUTATION_PROGRAMS = new Set([
  "tee",
  "patch",
  "rm",
  "mv",
  "cp",
  "touch",
  "mkdir",
  "rmdir",
  "truncate",
  "install",
  "chmod",
  "chown",
  "ln",
]);

/** Programs that run an arbitrary script; their intent cannot be read from the command line. */
const SCRIPT_PROGRAMS = new Set(["python", "python3", "node", "perl", "ruby", "deno", "bun", "osascript"]);

const NON_EXECUTING_SCRIPT = /(^|\s)(--version|-v|-V|--help|-h)(\s|$)/;
const NON_MUTATING_SCRIPT = /(^|\s)(--test|-m\s+(?:pytest|unittest))(?=\s|$)/;

/** One shell segment, split on unquoted `;`, newline, `&&`, `||`, single `&` and pipes. */
function splitShellSegments(command: string): { readonly segments: readonly string[]; readonly balanced: boolean } {
  const segments: string[] = [];
  let current = "";
  let quote: string | undefined;
  let escaped = false;
  const push = (): void => {
    const trimmed = current.trim();
    if (trimmed.length > 0) {
      segments.push(trimmed);
    }
    current = "";
  };
  for (let index = 0; index < command.length; index += 1) {
    const character = command[index] ?? "";
    if (escaped) {
      current += character;
      escaped = false;
      continue;
    }
    if (character === "\\" && quote !== "'") {
      current += character;
      escaped = true;
      continue;
    }
    if (quote !== undefined) {
      current += character;
      if (character === quote) {
        quote = undefined;
      }
      continue;
    }
    if (character === "'" || character === '"' || character === "`") {
      quote = character;
      current += character;
      continue;
    }
    if (character === ";" || character === "\n") {
      push();
      continue;
    }
    if (character === "&") {
      const previous = command[index - 1];
      const next = command[index + 1];
      // `2>&1` and `&>` are redirections, not separators.
      if (previous === ">" || next === ">") {
        current += character;
        continue;
      }
      push();
      if (next === "&") {
        index += 1;
      }
      continue;
    }
    if (character === "|") {
      const next = command[index + 1];
      push();
      if (next === "|" || next === "&") {
        index += 1;
      }
      continue;
    }
    if (character === "(" || character === ")") {
      push();
      continue;
    }
    current += character;
  }
  push();
  return { segments, balanced: quote === undefined && !escaped };
}

/** The program word of a segment, skipping env assignments and transparent wrappers. */
function segmentProgram(segment: string): string | undefined {
  const tokens = segment.trim().split(/\s+/);
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index] ?? "";
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) {
      index += 1;
      continue;
    }
    if (token === "env" || token === "sudo" || token === "command" || token === "time" || token === "nohup") {
      index += 1;
      continue;
    }
    if (token === "timeout" && tokens[index + 1] !== undefined) {
      index += 2;
      continue;
    }
    break;
  }
  const word = tokens[index];
  if (word === undefined || word.length === 0) {
    return undefined;
  }
  const unquoted = word.replace(/^['"]|['"]$/g, "");
  const normalized = unquoted.replaceAll("\\", "/");
  return normalized.slice(normalized.lastIndexOf("/") + 1) || normalized;
}

function segmentMutates(program: string, segment: string): boolean {
  if (program === "sed") {
    return /(^|\s)(-i|--in-place)/.test(segment);
  }
  if (MUTATION_PROGRAMS.has(program)) {
    return true;
  }
  if (program === "git") {
    return /(^|\s)(apply|restore|checkout|reset|stash|rm|mv)(\s|$)/.test(segment);
  }
  // A redirect that writes a repository-relative target is a mutation; `/dev/null` and temp files are not.
  const redirect = /(^|[^<>])(>>?)\s*([^\s;&|]+)/.exec(segment);
  const target = redirect?.[3];
  if (target !== undefined && target.length > 0 && !target.startsWith("/dev/") && !target.startsWith("/tmp/")) {
    return true;
  }
  return false;
}

/**
 * What a bash command is made of, conservatively.
 *
 * The shell habit is per segment, not per line: `cd repo && rg x` is a discovery call, `rg x | head`
 * too, and `sed -i` is a mutation rather than a read. Anything whose intent cannot be read from the
 * command line (an inline script, a heredoc, an unterminated quote) is marked opaque instead of being
 * guessed into a bucket.
 */
export interface ShellSegmentAnalysis {
  readonly segments: readonly string[];
  readonly programs: Readonly<Record<string, number>>;
  readonly opaque: boolean;
  /** A definite mutation signal: `sed -i`, `tee`, `patch`, a file redirect, a mutating git verb. */
  readonly mutation: boolean;
  /** An opaque script that could write anything, so it is never counted as a landed mutation. */
  readonly possibleMutation: boolean;
  readonly discovery: boolean;
}

export function analyzeShellCommand(command: string): ShellSegmentAnalysis {
  const split = splitShellSegments(command);
  const programs: Record<string, number> = {};
  let opaque = !split.balanced || command.includes("$(");
  let mutation = false;
  let possibleMutation = false;
  let discovery = false;
  for (const segment of split.segments) {
    const program = segmentProgram(segment);
    if (program === undefined) {
      continue;
    }
    programs[program] = (programs[program] ?? 0) + 1;
    const mutates = segmentMutates(program, segment);
    if (mutates) {
      mutation = true;
    }
    if (SCRIPT_PROGRAMS.has(program)) {
      if (!NON_EXECUTING_SCRIPT.test(segment)) {
        opaque = true;
        if (!NON_MUTATING_SCRIPT.test(segment)) {
          possibleMutation = true;
        }
      }
    }
    if (BASH_DISCOVERY_TOKENS.includes(program) && !(program === "sed" && mutates)) {
      discovery = true;
    }
  }
  return { segments: split.segments, programs, opaque, mutation, possibleMutation, discovery };
}
/** A `cd` shell command word anywhere in a command line (start, after a separator or a preamble). */
const CD_COMMAND = /(^|[\s;&|(])cd(\s|$)/;

function commandToken(args: unknown): string | undefined {
  const object = objectAt(args);
  const command = object === undefined ? undefined : stringAt(object["command"]);
  if (command === undefined) {
    return undefined;
  }
  return command.trim().split(/\s+/)[0] || undefined;
}

function numberAt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function objectAt(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function stringAt(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** The model-visible text of a tool result: a string or its text content blocks, joined in order. */
function contentText(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  const parts: string[] = [];
  for (const part of content) {
    const block = objectAt(part);
    if (block !== undefined && stringAt(block["type"]) === "text") {
      const text = stringAt(block["text"]);
      if (text !== undefined) {
        parts.push(text);
      }
    }
  }
  return parts.join("");
}

function tokenUsageOf(usage: UsageAccumulator): TokenUsage {
  return {
    input: usage.input,
    output: usage.output,
    cacheRead: usage.cacheRead,
    cacheWrite: usage.cacheWrite,
    reasoning: usage.reasoningReported ? usage.reasoning : undefined,
    total: usage.total,
    costUsd: usage.costReported ? usage.cost : undefined,
  };
}

function costSourceOf(usage: UsageAccumulator): CostSource {
  if (!usage.costReported) {
    return "unreported";
  }
  return usage.costFromProvider ? "provider-billed" : "catalog-estimate";
}

/**
 * Whether a finalized tool result is a mutation that landed: a mutation tool, not an error, and
 * no report that nothing changed. An applied `rewrite` says so in its structured outcome; a
 * preview (structured outcome or an unapplied scope/text form) mutated nothing.
 */
/**
 * Whether a finalized tool result is a mutation that landed: a mutation tool or a bash command that
 * rewrites files, not an error, and no report that nothing changed. An applied `rewrite` says so in
 * its structured outcome; a preview (structured outcome or an unapplied scope/text form) mutated
 * nothing.
 */
function landedMutation(record: Record<string, unknown>, startArgs: unknown): boolean {
  const toolName = stringAt(record["toolName"]);
  if (toolName === undefined) {
    return false;
  }
  if (record["isError"] === true) {
    return false;
  }
  if (toolName === "bash") {
    const command = stringAt(objectAt(startArgs)?.["command"]);
    return command !== undefined && analyzeShellCommand(command).mutation;
  }
  if (!MUTATION_TOOL_NAMES.includes(toolName)) {
    return false;
  }
  const result = objectAt(record["result"]);
  const text = contentText(result?.["content"]);
  if (NO_CHANGE_RESULT.test(text)) {
    return false;
  }
  if (toolName === "rewrite") {
    const outcome = stringAt(objectAt(result?.["structuredContent"])?.["outcome"]);
    if (outcome !== undefined) {
      return outcome === "applied";
    }
    const args = objectAt(startArgs);
    const isApplyForm = stringAt(args?.["planRef"]) !== undefined;
    const isPreviewForm =
      args !== undefined &&
      ("scope" in args || "oldText" in args || "newText" in args || "pattern" in args || "replacement" in args);
    if (isPreviewForm && !isApplyForm) {
      return false;
    }
  }
  return true;
}

export function cacheHitRatioFor(input: number, cacheRead: number, cacheWrite: number): number | undefined {
  const promptTokens = input + cacheRead + cacheWrite;
  return promptTokens > 0 ? cacheRead / promptTokens : undefined;
}

/**
 * The derived token split for one usage record: headline `input + output` (`input` is uncached
 * input per the cache semantics above; `reasoning` is a subset of `output`, already included,
 * and is never added again), with cache tokens separate and the hit ratio over prompt tokens.
 * Unknown usage yields nulls, never zeros.
 */
export function tokenSplitOfUsage(usage: TokenUsage | undefined, reported = true): TokenSplit {
  if (!reported || usage === undefined) {
    return { inputOutputTokens: null, cacheRead: null, cacheWrite: null, cacheHitRatio: null };
  }
  const input = numberAt(usage.input) ?? 0;
  const cacheRead = numberAt(usage.cacheRead) ?? 0;
  const cacheWrite = numberAt(usage.cacheWrite) ?? 0;
  return {
    inputOutputTokens: input + (numberAt(usage.output) ?? 0),
    cacheRead,
    cacheWrite,
    cacheHitRatio: cacheHitRatioFor(input, cacheRead, cacheWrite) ?? null,
  };
}

/** Provider usage as reported on the wire, before any zero-defaulting. */
export interface Usage {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  totalTokens?: number;
}

/**
 * GXP §8 primary per-request token metric: `input + output`, cache tokens excluded.
 * Returns `null` when either field is missing, not a safe integer, or negative — unknown is
 * never rebuilt from `totalTokens` and never defaulted to 0. Reasoning that is part of
 * `output` is already inside the sum and is never added again.
 */
export function tokensIO(u: Usage): number | null {
  const { input, output } = u;
  if (input == null || output == null ||
      !Number.isSafeInteger(input) || !Number.isSafeInteger(output) ||
      input < 0 || output < 0) return null;
  return input + output;
}

/** One cell's strict tokensIO coverage: the (possibly partial) sum plus completeness counts. */
export interface TokensIoCoverage {
  readonly tokensIO: number | null;
  readonly tokensIoComplete: boolean;
  readonly tokensIoCompleteRequests: number;
  readonly tokensIoIncompleteRequests: number;
}

/**
 * A cell's tokensIO coverage without inventing data. Cells recorded by `extractMetrics`
 * carry the per-request counts. Legacy cells have none: the strict helper is applied to
 * their reported usage (the report fallback, before any zero-default split), and
 * completeness stays unverified (`false`, counts 0) because per-request coverage was
 * never recorded for them. Unreported cells are unknown/null, never 0.
 */
export function tokensIoForCell(metrics: CellMetrics): TokensIoCoverage {
  if (
    metrics.tokensIO !== undefined ||
    metrics.tokensIoCompleteRequests !== undefined ||
    metrics.tokensIoIncompleteRequests !== undefined
  ) {
    return {
      tokensIO: metrics.tokensIO ?? null,
      tokensIoComplete: metrics.tokensIoComplete ?? false,
      tokensIoCompleteRequests: metrics.tokensIoCompleteRequests ?? 0,
      tokensIoIncompleteRequests: metrics.tokensIoIncompleteRequests ?? 0,
    };
  }
  if (!hasReportedUsage(metrics)) {
    return { tokensIO: null, tokensIoComplete: false, tokensIoCompleteRequests: 0, tokensIoIncompleteRequests: 0 };
  }
  return {
    tokensIO: tokensIO(metrics.usage),
    tokensIoComplete: false,
    tokensIoCompleteRequests: 0,
    tokensIoIncompleteRequests: 0,
  };
}

/**
 * Sum strict tokensIO over cells: a cell with unknown tokensIO contributes nothing (not 0),
 * and the aggregate is complete only when every cell is complete. The sum is `null` when no
 * cell has a known tokensIO.
 */
export function aggregateTokensIO(cells: readonly CellMetrics[]): TokensIoCoverage {
  let tokensIOsum = 0;
  let known = false;
  let completeRequests = 0;
  let incompleteRequests = 0;
  let allComplete = cells.length > 0;
  for (const metrics of cells) {
    const coverage = tokensIoForCell(metrics);
    if (coverage.tokensIO !== null) {
      tokensIOsum += coverage.tokensIO;
      known = true;
    }
    completeRequests += coverage.tokensIoCompleteRequests;
    incompleteRequests += coverage.tokensIoIncompleteRequests;
    if (!coverage.tokensIoComplete) allComplete = false;
  }
  return {
    tokensIO: known ? tokensIOsum : null,
    tokensIoComplete: known && allComplete,
    tokensIoCompleteRequests: completeRequests,
    tokensIoIncompleteRequests: incompleteRequests,
  };
}

/** Whether a cell's metrics carry provider-reported usage (`usageSource` is the marker; legacy records without it count only when token fields are present). */
export function hasReportedUsage(metrics: CellMetrics): boolean {
  const usage = metrics.usage as TokenUsage | undefined;
  if (usage === undefined || metrics.usageSource === "unreported") {
    return false;
  }
  return [usage.input, usage.output, usage.cacheRead, usage.cacheWrite, usage.total].some(
    (value) => numberAt(value) !== undefined,
  );
}

/** The token split of one cell; nulls when its usage was not reported. */
export function tokenSplitForCell(metrics: CellMetrics): TokenSplit {
  return tokenSplitOfUsage(metrics.usage, hasReportedUsage(metrics));
}

/**
 * Sum the split over reported cells only: an unreported cell contributes absent/unknown, not 0.
 * All fields are null when no cell reported usage; the ratio is null when summed prompt tokens
 * are zero, never 0 as a stand-in for unknown.
 */
export function aggregateTokenSplit(cells: readonly CellMetrics[]): TokenSplit {
  let input = 0;
  let output = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  let reported = 0;
  for (const metrics of cells) {
    if (!hasReportedUsage(metrics)) continue;
    reported += 1;
    input += numberAt(metrics.usage.input) ?? 0;
    output += numberAt(metrics.usage.output) ?? 0;
    cacheRead += numberAt(metrics.usage.cacheRead) ?? 0;
    cacheWrite += numberAt(metrics.usage.cacheWrite) ?? 0;
  }
  if (reported === 0) {
    return { inputOutputTokens: null, cacheRead: null, cacheWrite: null, cacheHitRatio: null };
  }
  return {
    // `reasoning` is inside `output` already; never add it again.
    inputOutputTokens: input + output,
    cacheRead,
    cacheWrite,
    cacheHitRatio: cacheHitRatioFor(input, cacheRead, cacheWrite) ?? null,
  };
}

/**
 * Summarize every finalized tool result as model-visible text bytes and a 16-hex SHA-256 prefix.
 * The list preserves arrival order; per-tool totals are the sums of `bytes` for entries of that
 * tool, so repeated results can be spotted without keeping the transcripts.
 */
export function summarizeToolResults(records: readonly ObservedRecord[]): readonly ToolResultSummary[] {
  const summaries: ToolResultSummary[] = [];
  for (const observed of records) {
    if (observed.record.type !== "tool_execution_end") {
      continue;
    }
    const tool = stringAt(observed.record["toolName"]) ?? "unknown";
    const result = objectAt(observed.record["result"]);
    const text = contentText(result?.["content"]);
    const bytes = Buffer.byteLength(text, "utf8");
    const hash = createHash("sha256").update(text, "utf8").digest("hex").slice(0, 16);
    const nested = stringAt(observed.record["parentToolCallId"]) !== undefined;
    const structured = result?.["structuredContent"];
    const structuredBytes =
      structured === undefined ? undefined : Buffer.byteLength(JSON.stringify(structured), "utf8");
    summaries.push({
      tool,
      bytes,
      hash,
      nested,
      ...(structuredBytes === undefined ? {} : { structuredBytes }),
    });
  }
  return summaries;
}

/**
 * Results repeating an already-delivered identical text: every summary after the first with a
 * given hash (RESULTS, not distinct hashes), so 3 identical deliveries count 2 repeats.
 */
export function countRepeatedResults(summaries: readonly ToolResultSummary[]): number {
  const seen = new Set<string>();
  let repeated = 0;
  for (const summary of summaries) {
    if (seen.has(summary.hash)) repeated += 1;
    else seen.add(summary.hash);
  }
  return repeated;
}

/** Prompt tokens of one reported usage record, or undefined when it reports no token counts at all (mirrors `accumulate`). */
function promptTokensOf(usage: Record<string, unknown>): number | undefined {
  const input = numberAt(usage["input"]);
  const output = numberAt(usage["output"]);
  const total = numberAt(usage["totalTokens"]);
  if (input === undefined && output === undefined && total === undefined) {
    return undefined;
  }
  return (input ?? 0) + (numberAt(usage["cacheRead"]) ?? 0) + (numberAt(usage["cacheWrite"]) ?? 0);
}

function accumulate(target: UsageAccumulator, usage: Record<string, unknown>): void {
  const input = numberAt(usage["input"]);
  const output = numberAt(usage["output"]);
  const cacheRead = numberAt(usage["cacheRead"]);
  const cacheWrite = numberAt(usage["cacheWrite"]);
  const total = numberAt(usage["totalTokens"]);
  // Strict tokensIO coverage first, before the historical zero-defaulting below: a request
  // that reported no usable input/output pair is incomplete, never a silent 0.
  const io = tokensIO({ input, output });
  if (io !== null) {
    target.tokensIO += io;
    target.tokensIoCompleteRequests += 1;
  } else {
    target.tokensIoIncompleteRequests += 1;
  }
  if (input === undefined && output === undefined && total === undefined) {
    return;
  }
  target.reported = true;
  target.input += input ?? 0;
  target.output += output ?? 0;
  target.cacheRead += cacheRead ?? 0;
  target.cacheWrite += cacheWrite ?? 0;
  target.total += total ?? (input ?? 0) + (cacheRead ?? 0) + (cacheWrite ?? 0) + (output ?? 0);
  const reasoning = numberAt(usage["reasoning"]);
  if (reasoning !== undefined) {
    target.reasoningReported = true;
    target.reasoning += reasoning;
  }
  const cost = objectAt(usage["cost"]);
  if (cost !== undefined) {
    const costTotal = numberAt(cost["total"]);
    if (costTotal !== undefined) {
      target.costReported = true;
      target.cost += costTotal;
    }
    if (cost["totalFromProvider"] === true) {
      target.costFromProvider = true;
    }
  }
}

/**
 * The tool names the host declared to the model in its leading system message.
 *
 * `--tools` is an allowlist over registered tools: Pi silently drops a name that no extension
 * registers, so this declaration is the only in-band record of what the model can actually call.
 * Returns `undefined` when the stream carries no system message.
 */
export function declaredTools(records: readonly ObservedRecord[]): string[] | undefined {
  for (const observed of records) {
    if (observed.record.type !== "message_end") {
      continue;
    }
    const message = objectAt(observed.record["message"]);
    if (message === undefined || stringAt(message["role"]) !== "system") {
      continue;
    }
    const added = message["toolsAdded"];
    if (!Array.isArray(added)) {
      continue;
    }
    const names: string[] = [];
    for (const tool of added) {
      const entry = objectAt(tool);
      const name = entry === undefined ? undefined : stringAt(entry["name"]);
      if (name !== undefined) {
        names.push(name);
      }
    }
    if (names.length > 0) {
      return names;
    }
  }
  return undefined;
}

/**
 * Serializes observed records for `--keep-raw` JSONL. Every line keeps the RPC record fields at the
 * top level and adds when it occurred (`atMs`, `at`); a tool start/end pair also carries its
 * paired `durationMs`, so raw transcripts can be re-analyzed without the runner's memory state.
 */
export function serializeRawTranscript(records: readonly ObservedRecord[]): string {
  const starts = new Map<string, number>();
  const durations = new Map<string, number>();
  for (const observed of records) {
    if (observed.record.type === "tool_execution_start") {
      const callId = stringAt(observed.record["toolCallId"]);
      if (callId !== undefined) starts.set(callId, observed.atMs);
      continue;
    }
    if (observed.record.type === "tool_execution_end") {
      const callId = stringAt(observed.record["toolCallId"]);
      const startedAt = callId === undefined ? undefined : starts.get(callId);
      if (callId !== undefined && startedAt !== undefined) {
        durations.set(callId, Math.max(0, observed.atMs - startedAt));
      }
    }
  }
  return records
    .map((observed) => {
      const callId = stringAt(observed.record["toolCallId"]);
      const durationMs =
        callId !== undefined &&
        (observed.record.type === "tool_execution_start" || observed.record.type === "tool_execution_end")
          ? durations.get(callId)
          : undefined;
      const line: Record<string, unknown> = {
        ...observed.record,
        atMs: observed.atMs,
        at: new Date(observed.atMs).toISOString(),
        ...(durationMs === undefined ? {} : { durationMs }),
      };
      return `${JSON.stringify(line)}\n`;
    })
    .join("");
}

function unionDurationMs(intervals: readonly { readonly start: number; readonly end: number }[]): number {
  if (intervals.length === 0) return 0;
  const sorted = [...intervals].sort((left, right) => left.start - right.start);
  let total = 0;
  let currentStart = sorted[0]?.start ?? 0;
  let currentEnd = sorted[0]?.end ?? 0;
  for (const interval of sorted.slice(1)) {
    if (interval.start <= currentEnd) {
      currentEnd = Math.max(currentEnd, interval.end);
    } else {
      total += Math.max(0, currentEnd - currentStart);
      currentStart = interval.start;
      currentEnd = interval.end;
    }
  }
  total += Math.max(0, currentEnd - currentStart);
  return total;
}

export function extractMetrics(input: MetricInput): CellMetrics {
  const usage: UsageAccumulator = {
    input: 0,
    output: 0,
    tokensIO: 0,
    tokensIoCompleteRequests: 0,
    tokensIoIncompleteRequests: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    reasoningReported: false,
    total: 0,
    cost: 0,
    costFromProvider: false,
    costReported: false,
    reported: false,
  };
  const toolCallsByName: Record<string, number> = {};
  const toolSequence: string[] = [];
  const filesRead = new Set<string>();
  const readCounts = { calls: 0, ranges: 0 };
  const fileCounts = { calls: 0, files: 0 };
  const selectors = zeroSelectors();
  const commandTokens: Record<string, number> = {};
  const commandCd = { calls: 0, first: 0 };
  let turns = 0;
  const promptTokenSizes: number[] = [];
  let currentTurn = 0;
  let directToolCalls = 0;
  let nestedToolCalls = 0;
  let backendCalls = 0;
  let commandExecutions = 0;
  let timeToFirstEditMs: number | undefined;
  let timeToFirstToolMs: number | undefined;
  let testCommandsFull = 0;
  let testCommandsFiltered = 0;
  let testCommandsUnknown = 0;
  let testCommandsAfterEdit = 0;
  let testCommandsSameTurnAfterEdit = 0;
  let hasSeenEdit = false;
  let lastEditTurn = 0;
  const testCommandTurns = new Set<number>();
  const testCommandCounts = new Map<string, number>();
  const pendingTestStarts = new Map<string, number>();
  const testCommandIntervals: Array<{ readonly start: number; readonly end: number }> = [];
  // Pre-mutation snapshot state: every tool start counted, non-mutation result bytes shown, and
  // one decision-point snapshot per mutation call still in flight (matched by id on its end).
  let toolStarts = 0;
  let sourceExposureBytes = 0;
  let preMutation: PreMutationMetrics | undefined;
  const adoption = {
    searchCalls: 0,
    discoveryCalls: 0,
    bashDiscoveryCalls: 0,
    searchByResolvedMode: {} as Record<string, number>,
    searchByArgMode: {} as Record<string, number>,
    searchByCommand: {} as Record<string, number>,
    searchMultiIntentCalls: 0,
    searchResolvedUnreported: 0,
  };
  const pendingSearchMulti = new Map<string, boolean>();
  const shellCommands = {
    segments: 0,
    programs: {} as Record<string, number>,
    opaqueCalls: 0,
    mutationCalls: 0,
    possibleMutationCalls: 0,
  };
  let sawBashCall = false;
  // Final-response dedup state (GXP §8): a duplicated `message_end` for a provider response
  // already counted must not count twice. Responses carrying an id dedup by it for the whole
  // cell; otherwise only an immediately repeated identical assistant message (no intervening
  // record, e.g. the next `turn_start`) counts as a duplicate.
  const seenFinalResponseIds = new Set<string>();
  let lastAssistantSignature: string | undefined;
  const pendingMutations: Array<{
    readonly callId: string | undefined;
    readonly toolName: string;
    readonly toolCallsBefore: number;
    readonly sourceExposureBytes: number;
    readonly usage: UsageAccumulator;
    readonly args: unknown;
  }> = [];

  for (const observed of input.records) {
    const record = observed.record;
    if (record.type !== "message_end") {
      lastAssistantSignature = undefined;
    }
    switch (record.type) {
      case "turn_start":
        turns += 1;
        currentTurn = turns;
        break;
      case "tool_execution_start": {
        if (timeToFirstToolMs === undefined) {
          timeToFirstToolMs = Math.max(0, observed.atMs - input.startedAtMs);
        }
        const toolName = stringAt(record["toolName"]) ?? "unknown";
        const startArguments = objectAt(record["args"]);
        const startCommand = startArguments === undefined ? undefined : stringAt(startArguments["command"]);
        const shellAnalysis =
          toolName === "bash" && startCommand !== undefined ? analyzeShellCommand(startCommand) : undefined;
        const mutationCandidate = MUTATION_TOOL_NAMES.includes(toolName) || shellAnalysis?.mutation === true;
        if (preMutation === undefined && mutationCandidate) {
          pendingMutations.push({
            callId: stringAt(record["toolCallId"]),
            toolName,
            toolCallsBefore: toolStarts,
            sourceExposureBytes,
            usage: { ...usage },
            args: record["args"],
          });
        }
        toolStarts += 1;
        if (toolName === "edit" || toolName === "write" || shellAnalysis?.mutation === true) {
          hasSeenEdit = true;
          lastEditTurn = currentTurn;
        }
        toolCallsByName[toolName] = (toolCallsByName[toolName] ?? 0) + 1;
        // Order matters for diagnosis: two arms can make the same number of calls and differ on
        // whether they inspected the repository before editing or went straight to the write.
        toolSequence.push(toolName);
        // Exploration quality is not how many times a file was opened but how many distinct files
        // were needed: two arms can both fail on turns and differ entirely on whether they read two
        // files or twenty. The path is whatever the tool was asked for, normalised to the worktree.
        const argumentPath = pathArgument(record["args"]);
        if (argumentPath !== undefined) {
          filesRead.add(argumentPath);
        }
        // The same-name replacements take `reads` and `files` instead of one path, and the
        // selectors instead of a range. Counting them here is what lets a run say whether the
        // batched or selected form was used at all; `filesRead` above keeps its old meaning.
        const reads = arrayArgument(record["args"], "reads");
        if (reads.length > 0) {
          readCounts.calls += 1;
          readCounts.ranges += reads.length;
        }
        const files = arrayArgument(record["args"], "files");
        if (files.length > 0) {
          fileCounts.calls += 1;
          fileCounts.files += files.length;
        }
        const callArguments = objectAt(record["args"]);
        if (callArguments !== undefined) {
          for (const selector of ARGUMENT_SELECTORS) {
            const value = stringAt(callArguments[selector]);
            if (value !== undefined && value.length > 0) {
              selectors[selector] += 1;
            }
          }
          const token = commandToken(callArguments);
          if (token !== undefined) {
            commandTokens[token] = (commandTokens[token] ?? 0) + 1;
          }
          // Search adoption: a named discovery tool is one discovery call; a bash call with any
          // discovery segment is too (counted on its own as well).
          if (DISCOVERY_TOOL_NAMES.includes(toolName)) {
            adoption.discoveryCalls += 1;
          }
          if (shellAnalysis !== undefined) {
            sawBashCall = true;
            shellCommands.segments += shellAnalysis.segments.length;
            for (const [program, count] of Object.entries(shellAnalysis.programs)) {
              shellCommands.programs[program] = (shellCommands.programs[program] ?? 0) + count;
            }
            if (shellAnalysis.opaque) shellCommands.opaqueCalls += 1;
            if (shellAnalysis.mutation) shellCommands.mutationCalls += 1;
            if (shellAnalysis.possibleMutation) shellCommands.possibleMutationCalls += 1;
            if (shellAnalysis.discovery) {
              adoption.discoveryCalls += 1;
              adoption.bashDiscoveryCalls += 1;
            }
          }
          if (toolName === "search") {
            adoption.searchCalls += 1;
            const argMode = stringAt(callArguments["mode"]);
            if (argMode !== undefined && argMode.length > 0) {
              adoption.searchByArgMode[argMode] = (adoption.searchByArgMode[argMode] ?? 0) + 1;
            }
            const commandValue = callArguments["command"];
            const commands = [
              ...(typeof commandValue === "string" && commandValue.length > 0 ? [commandValue] : []),
              ...(Array.isArray(commandValue)
                ? commandValue.filter((entry): entry is string => typeof entry === "string" && entry.length > 0)
                : []),
            ];
            for (const command of commands) {
              adoption.searchByCommand[command] = (adoption.searchByCommand[command] ?? 0) + 1;
            }
            const callId = stringAt(record["toolCallId"]);
            if (callId !== undefined) {
              pendingSearchMulti.set(callId, commands.length > 1);
            }
          }
          const command = stringAt(callArguments["command"]);
          if (command !== undefined && CD_COMMAND.test(command)) {
            commandCd.calls += 1;
            if (/^cd(\s|$)/.test(command.trim())) {
              commandCd.first += 1;
            }
          }
          if (toolName === "bash" && command !== undefined && shellAnalysis !== undefined) {
            // Classify each segment: `cd repo && node --test` is a test run, not an unknown line.
            for (const segment of shellAnalysis.segments) {
              const assessment = classifyBenchTestCommand(segment);
              if (!assessment.isTestCommand) {
                continue;
              }
              if (assessment.category === "full") testCommandsFull += 1;
              else if (assessment.category === "filtered") testCommandsFiltered += 1;
              else testCommandsUnknown += 1;
              testCommandTurns.add(currentTurn);
              testCommandCounts.set(
                assessment.normalizedCommand,
                (testCommandCounts.get(assessment.normalizedCommand) ?? 0) + 1,
              );
              if (hasSeenEdit) {
                testCommandsAfterEdit += 1;
                if (lastEditTurn === currentTurn) testCommandsSameTurnAfterEdit += 1;
              }
              const callId = stringAt(record["toolCallId"]);
              if (callId !== undefined) pendingTestStarts.set(callId, observed.atMs);
            }
          }
        }
        if (stringAt(record["parentToolCallId"]) === undefined) {
          directToolCalls += 1;
        } else {
          nestedToolCalls += 1;
        }
        if (input.backendTools.includes(toolName)) {
          backendCalls += 1;
        }
        if (toolName === "bash") {
          commandExecutions += 1;
        }
        if (timeToFirstEditMs === undefined && (toolName === "edit" || toolName === "write")) {
          timeToFirstEditMs = Math.max(0, observed.atMs - input.startedAtMs);
        }
        break;
      }
      case "tool_execution_end": {
        const callId = stringAt(record["toolCallId"]);
        if (stringAt(record["toolName"]) === "search") {
          const result = objectAt(record["result"]);
          const details = objectAt(result?.["details"]);
          const text = contentText(result?.["content"]);
          const header = /\[search: mode=([A-Za-z_]+)(?: intents=([A-Za-z_+]+))?\]/.exec(text);
          const resolvedMode = stringAt(details?.["mode"]) ?? header?.[1];
          const detailIntents = details?.["intents"];
          const resolvedIntents = Array.isArray(detailIntents)
            ? detailIntents.filter((entry): entry is string => typeof entry === "string")
            : header?.[2] !== undefined
              ? header[2].split("+")
              : [];
          if (resolvedMode !== undefined && resolvedMode.length > 0) {
            adoption.searchByResolvedMode[resolvedMode] =
              (adoption.searchByResolvedMode[resolvedMode] ?? 0) + 1;
          } else {
            adoption.searchResolvedUnreported += 1;
          }
          const argMulti = callId === undefined ? false : (pendingSearchMulti.get(callId) ?? false);
          if (callId !== undefined) {
            pendingSearchMulti.delete(callId);
          }
          if (resolvedIntents.length > 1 || argMulti) {
            adoption.searchMultiIntentCalls += 1;
          }
        }
        const startedAt = callId === undefined ? undefined : pendingTestStarts.get(callId);
        if (callId !== undefined && startedAt !== undefined) {
          testCommandIntervals.push({ start: startedAt, end: observed.atMs });
          pendingTestStarts.delete(callId);
        }
        const endToolName = stringAt(record["toolName"]);
        const pendingBashMutation =
          endToolName === "bash" && callId !== undefined
            ? pendingMutations.some((pending) => pending.callId === callId && pending.toolName === "bash")
            : false;
        if (
          endToolName !== undefined &&
          (MUTATION_TOOL_NAMES.includes(endToolName) || pendingBashMutation)
        ) {
          const pendingIndex = pendingMutations.findIndex(
            (pending) =>
              (callId !== undefined && pending.callId === callId) ||
              (callId === undefined && pending.toolName === endToolName),
          );
          const pending = pendingIndex >= 0 ? pendingMutations.splice(pendingIndex, 1)[0] : undefined;
          if (preMutation === undefined && landedMutation(record, pending?.args)) {
            // An end with no matching start falls back to the accumulators as they stand now:
            // every start seen so far is a prior call, and no mutation call was among them.
            const snapshot =
              pending ?? { toolCallsBefore: toolStarts, sourceExposureBytes, usage: { ...usage } };
            preMutation = {
              timeToFirstSuccessfulMutationMs: Math.max(0, observed.atMs - input.startedAtMs),
              toolCallsBeforeMutation: snapshot.toolCallsBefore,
              sourceExposureBytes: snapshot.sourceExposureBytes,
              usage: tokenUsageOf(snapshot.usage),
              usageSource: snapshot.usage.reported ? "message-usage" : "unreported",
              costSource: costSourceOf(snapshot.usage),
            };
            pendingMutations.length = 0;
          }
        } else if (preMutation === undefined && record["isError"] !== true) {
          const result = objectAt(record["result"]);
          sourceExposureBytes += Buffer.byteLength(contentText(result?.["content"]), "utf8");
        }
        break;
      }
      case "message_end": {
        const message = objectAt(record["message"]);
        if (message !== undefined && stringAt(message["role"]) === "assistant") {
          const responseId = message["id"] ?? message["messageId"] ?? message["responseId"];
          const signature =
            typeof responseId === "string" || typeof responseId === "number"
              ? `id:${responseId}`
              : JSON.stringify(message);
          const duplicate =
            (typeof responseId === "string" || typeof responseId === "number"
              ? seenFinalResponseIds.has(signature)
              : signature === lastAssistantSignature);
          if (!duplicate) {
            if (typeof responseId === "string" || typeof responseId === "number") {
              seenFinalResponseIds.add(signature);
            }
            lastAssistantSignature = signature;
            const reported = objectAt(message["usage"]);
            if (reported !== undefined) {
              accumulate(usage, reported);
              const promptTokens = promptTokensOf(reported);
              if (promptTokens !== undefined) {
                promptTokenSizes.push(promptTokens);
              }
            } else {
              // An emitted request with no usage at all: incomplete for tokensIO, never 0.
              usage.tokensIoIncompleteRequests += 1;
            }
          }
        }
        break;
      }
      default:
        break;
    }
  }

  const repeatedGroups = [...testCommandCounts.values()].filter((count) => count > 1).length;
  const repeatedTestCommands = Math.max(0, [...testCommandCounts.values()].reduce((sum, count) => sum + (count - 1), 0));
  const summarySignals = extractAutoTestSummarySignals(input.records);
  const autoTest = summarySignals.total > 0 ? zeroAutoTestMetrics(summarySignals, false) : undefined;

  const totals: TokenUsage = tokenUsageOf(usage);
  const costSource: CostSource = costSourceOf(usage);
  const indexPrepMs = input.indexPrepMs ?? 0;
  const wallTimeMs = Math.max(0, input.finishedAtMs - input.startedAtMs) + indexPrepMs;
  const firstPromptTokens = promptTokenSizes[0];
  const lastPromptTokens = promptTokenSizes[promptTokenSizes.length - 1];
  const contextGrowth: ContextGrowth | undefined =
    firstPromptTokens === undefined || lastPromptTokens === undefined
      ? undefined
      : {
          requests: promptTokenSizes.length,
          firstPromptTokens,
          lastPromptTokens,
          deltaTokens: lastPromptTokens - firstPromptTokens,
        };
  const repeatedResultCount = countRepeatedResults(summarizeToolResults(input.records));

  return {
    turns,
    directToolCalls,
    nestedToolCalls,
    backendCalls,
    commandExecutions,
    timeToFirstEditMs,
    timeToFirstToolMs,
    wallTimeMs,
    activeWallTimeMs: Math.max(0, wallTimeMs - indexPrepMs),
    indexPrepMs,
    ...(contextGrowth === undefined ? {} : { contextGrowth }),
    repeatedResultCount,
    toolCallsByName,
    toolSequence,
    filesRead: [...filesRead].sort(),
    argumentCounts: {
      reads: readCounts,
      files: fileCounts,
      selectors,
      commandTokens,
      commandCd,
    },
    ...(sawBashCall ? { shellCommands } : {}),
    usage: totals,
    tokensIO: usage.tokensIoCompleteRequests > 0 ? usage.tokensIO : null,
    tokensIoComplete:
      usage.tokensIoCompleteRequests > 0 && usage.tokensIoIncompleteRequests === 0,
    tokensIoCompleteRequests: usage.tokensIoCompleteRequests,
    tokensIoIncompleteRequests: usage.tokensIoIncompleteRequests,
    usageSource: usage.reported ? "message-usage" : "unreported",
    costSource,
    cacheHitRatio: cacheHitRatioFor(usage.input, usage.cacheRead, usage.cacheWrite),
    testCommandsTotal: testCommandsFull + testCommandsFiltered + testCommandsUnknown,
    testCommandsFull,
    testCommandsFiltered,
    testCommandsUnknown,
    testCommandTurns: testCommandTurns.size,
    testCommandWallMs: unionDurationMs(testCommandIntervals),
    testCommandsAfterEdit,
    testCommandsSameTurnAfterEdit,
    repeatedTestCommands,
    repeatedTestCommandGroups: repeatedGroups,
    ...(autoTest === undefined ? {} : { autoTest }),
    ...(preMutation === undefined ? {} : { preMutation }),
    searchAdoption: {
      ...adoption,
      searchShareOfDiscovery:
        adoption.discoveryCalls > 0 ? adoption.searchCalls / adoption.discoveryCalls : undefined,
    },
  };
}

/** Session totals include nested tool usage, so they replace the per-message sums when present. */
export function withSessionStats(metrics: CellMetrics, stats: unknown): CellMetrics {
  const data = objectAt(stats);
  const tokens = data === undefined ? undefined : objectAt(data["tokens"]);
  const total = tokens === undefined ? undefined : numberAt(tokens["total"]);
  if (tokens === undefined || total === undefined) {
    return metrics;
  }
  const cost = data === undefined ? undefined : numberAt(data["cost"]);
  const input = numberAt(tokens["input"]) ?? 0;
  const cacheRead = numberAt(tokens["cacheRead"]) ?? 0;
  const cacheWrite = numberAt(tokens["cacheWrite"]) ?? 0;
  return {
    ...metrics,
    // Session totals are aggregates, not per-request usages: the strict helper still runs
    // on them (null when a field is absent/unsafe), but per-request completeness is unknown.
    tokensIO: tokensIO({ input: numberAt(tokens["input"]), output: numberAt(tokens["output"]) }),
    tokensIoComplete: false,
    tokensIoCompleteRequests: undefined,
    tokensIoIncompleteRequests: undefined,
    usage: {
      input,
      output: numberAt(tokens["output"]) ?? 0,
      cacheRead,
      cacheWrite,
      reasoning: metrics.usage.reasoning,
      total,
      costUsd: cost,
    },
    usageSource: "session-stats",
    costSource: "session-total",
    cacheHitRatio: cacheHitRatioFor(input, cacheRead, cacheWrite),
  };
}
