/**
 * Static-analysis producer (Context Engine evolution slice 3, T3).
 *
 * Produces generic normalized diagnostics from (a) already-captured output text
 * or (b) a repo-configured command run through the injected `CommandRunner`
 * port (explicit argv, explicit cwd, bounded time/output — never a shell, never
 * a mandatory analyzer suite). Static diagnostics are labelled `static` and are
 * never presented as executed tests; test-failure captures are labelled
 * `executed-test`. An unrecognized, missing or failed producer is honest
 * `unknown`/`unavailable` — never a fabricated clean result. This module adds no
 * dependency, model call or storage: the captured-evidence store is a bounded
 * in-memory session record feeding the widened claim gate.
 */

import type { CommandRunner } from "../../../contracts/ports.ts";
import {
  dedupeDiagnostics,
  parseStaticAnalysisText,
  type StaticAnalysisFormat,
  type StaticAnalysisResult,
  type StaticDiagnostic,
} from "./static-analysis.ts";
import type { TestOutcomeInput } from "./verification.ts";

export type StaticProducerStatus = "complete" | "partial" | "unknown" | "unavailable";
export type StaticProducerMode = "static" | "executed-test" | "unknown";

export interface StaticProducerResult {
  readonly status: StaticProducerStatus;
  readonly mode: StaticProducerMode;
  readonly format: StaticAnalysisFormat | "unknown";
  readonly recognized: boolean;
  readonly diagnostics: StaticAnalysisResult;
  readonly provenance: string;
  readonly limits: readonly string[];
}

const PRODUCER_TIMEOUT_MS = 30_000;
const PRODUCER_HARD_TIMEOUT_MS = 60_000;
const PRODUCER_MAX_OUTPUT_BYTES = 1_048_576;

const TSC_LINE = /(?:\(|\s|:)error TS\d+:/;
const ESLINT_UNIX_LINE = /:\d+:\d+:\s+(?:error|warning|info|note)\b/i;
const ESLINT_STYLISH_LINE = /^\s+\d+:\d+\s+(?:error|warning|info|note)\b/i;
const ESLINT_COMPACT_LINE = /: line \d+, col \d+, (?:Error|Warning|Info|Note) - /;
const TEST_FAIL_LINE = /^FAIL\s+\S+/m;

function emptyResult(
  tool: string,
  status: StaticProducerStatus,
  limits: readonly string[],
): StaticAnalysisResult {
  const parsed = parseStaticAnalysisText("unknown" as StaticAnalysisFormat, "", {});
  void tool;
  return { ...parsed, status: status === "unavailable" ? "unknown" : parsed.status, limits: [...parsed.limits, ...limits] };
}

function wrap(
  format: StaticAnalysisFormat | "unknown",
  diagnostics: StaticAnalysisResult,
  provenance: string,
  extraLimits: readonly string[] = [],
): StaticProducerResult {
  const mode: StaticProducerMode =
    format === "test-failures" ? "executed-test" : format === "unknown" ? "unknown" : "static";
  const status: StaticProducerStatus =
    diagnostics.status === "complete" ? "complete" : diagnostics.status === "partial" ? "partial" : "unknown";
  return {
    status,
    mode,
    format,
    recognized: format !== "unknown",
    diagnostics,
    provenance,
    limits: [...new Set([...diagnostics.limits, ...extraLimits])],
  };
}

/** Detects the captured format from the text itself (JSON first, then line shapes). */
export function detectCapturedFormat(text: string): StaticAnalysisFormat | "unknown" {
  const trimmed = text.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        const looksEslint = parsed.every(
          (entry) => entry !== null && typeof entry === "object" && "messages" in (entry as Record<string, unknown>),
        );
        return looksEslint && parsed.length > 0 ? "eslint-json" : "unknown";
      }
      if (parsed !== null && typeof parsed === "object") {
        const doc = parsed as Record<string, unknown>;
        if (Array.isArray(doc["runs"])) return "sarif";
      }
      return "unknown";
    } catch {
      return "unknown";
    }
  }
  if (TEST_FAIL_LINE.test(text)) return "test-failures";
  const lines = text.split("\n");
  let tsc = 0;
  let eslint = 0;
  for (const line of lines.slice(0, 200)) {
    if (TSC_LINE.test(line)) tsc += 1;
    if (ESLINT_UNIX_LINE.test(line) || ESLINT_STYLISH_LINE.test(line) || ESLINT_COMPACT_LINE.test(line)) eslint += 1;
  }
  if (tsc > 0 && tsc >= eslint) return "tsc";
  if (eslint > 0) return "eslint-text";
  return "unknown";
}

const TRUNCATED_LIMIT = "truncated:captured-output-truncated";

/**
 * Produces normalized diagnostics from captured text. An explicit `format`
 * wins; `auto` (default) sniffs the capture. Unrecognized text is `unknown`,
 * never clean; empty text is a clean zero only for a known format with exit 0.
 * A truncated capture (`truncated: true`) is never a clean complete zero:
 * recognized truncated captures are `partial` with a named limit, whatever
 * the parsed counts say.
 */
export function produceFromCaptured(input: {
  readonly text: string;
  readonly exitCode?: number;
  readonly format?: StaticAnalysisFormat | "auto";
  readonly workspaceRoot?: string;
  readonly tool?: string;
  readonly maxDiagnostics?: number;
  readonly truncated?: boolean;
}): StaticProducerResult {
  const format = input.format === undefined || input.format === "auto" ? detectCapturedFormat(input.text) : input.format;
  const options = {
    ...(input.exitCode === undefined ? {} : { exitCode: input.exitCode }),
    ...(input.workspaceRoot === undefined ? {} : { workspaceRoot: input.workspaceRoot }),
    ...(input.tool === undefined ? {} : { tool: input.tool }),
    ...(input.maxDiagnostics === undefined ? {} : { maxDiagnostics: input.maxDiagnostics }),
  };
  if (format === "unknown") {
    const limits = [
      input.text.trim() === ""
        ? "format-unknown:empty capture cannot confirm a clean run"
        : "format-unrecognized:unknown capture format",
    ];
    const parsed = parseStaticAnalysisText("unknown" as StaticAnalysisFormat, input.text, options);
    const allLimits = [...new Set([...parsed.limits, ...limits, ...(input.truncated === true ? [TRUNCATED_LIMIT] : [])])];
    const diagnostics = input.truncated === true ? { ...parsed, truncated: true, limits: allLimits } : { ...parsed, limits: allLimits };
    return {
      status: "unknown",
      mode: "unknown",
      format: "unknown",
      recognized: false,
      diagnostics,
      provenance: "captured-output:format-unknown",
      limits: allLimits,
    };
  }
  const parsed = parseStaticAnalysisText(format, input.text, options);
  const diagnostics = input.truncated === true
    ? {
        ...parsed,
        status: parsed.status === "unknown" ? parsed.status : "partial" as const,
        truncated: true,
        limits: [...new Set([...parsed.limits, TRUNCATED_LIMIT])],
      }
    : parsed;
  return wrap(format, diagnostics, `captured-output:${format}`);
}

const SHELL_METACHARS = /[\s;|&$`<>(){}\[\]*?!~\\]/;

/**
 * Runs one repo-configured analyzer/test command through the injected runner
 * and normalizes its captured output. argv is validated (non-empty, no shell
 * metacharacters in the executable token); timeouts, spawn failures and
 * cancellations are `unavailable`, never clean. A configured test command
 * (`kind: "executed-test"`, normally `test-failures` format) is labelled as
 * executed evidence, distinct from static diagnostics.
 */
export async function produceFromConfiguredCommand(input: {
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly runner: CommandRunner;
  readonly format: StaticAnalysisFormat | "auto";
  readonly kind?: "static" | "executed-test";
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
  readonly signal?: AbortSignal;
  readonly workspaceRoot?: string;
  readonly tool?: string;
  readonly maxDiagnostics?: number;
}): Promise<StaticProducerResult> {
  const unavailable = (reason: string): StaticProducerResult => ({
    status: "unavailable",
    mode: input.kind ?? (input.format === "test-failures" ? "executed-test" : "static"),
    format: input.format === "auto" ? "unknown" : input.format,
    recognized: false,
    diagnostics: emptyResult(input.tool ?? input.format, "unavailable", [reason]),
    provenance: `configured-command:${input.argv.join(" ")}`,
    limits: [reason],
  });
  const [executable, ...args] = input.argv;
  if (executable === undefined || executable === "" || SHELL_METACHARS.test(executable)) {
    return unavailable("configured-command:invalid-argv");
  }
  if (input.cwd.trim() === "") return unavailable("configured-command:missing-cwd");
  const timeoutMs = Math.max(
    1,
    Math.min(PRODUCER_HARD_TIMEOUT_MS, Math.floor(input.timeoutMs ?? PRODUCER_TIMEOUT_MS) || PRODUCER_TIMEOUT_MS),
  );
  const maxOutputBytes = Math.max(
    1024,
    Math.min(8_388_608, Math.floor(input.maxOutputBytes ?? PRODUCER_MAX_OUTPUT_BYTES) || PRODUCER_MAX_OUTPUT_BYTES),
  );
  let result;
  try {
    result = await input.runner.run(executable, {
      args,
      cwd: input.cwd,
      timeoutMs,
      maxOutputBytes,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    });
  } catch {
    return unavailable("configured-command:runner-failed");
  }
  if (result.timedOut) return unavailable(`configured-command:timeout:${timeoutMs}ms`);
  if (result.cancelled) return unavailable("configured-command:cancelled");
  if (result.spawnErrorCode !== undefined) return unavailable(`configured-command:spawn:${result.spawnErrorCode}`);
  // Combined-stream sniffing: producers split progress banners (stdout) from
  // real diagnostics (stderr) and vice versa. Try combined, stdout-only and
  // stderr-only captures and keep the best by (diagnostics, recognized,
  // status) — a banner alone must never force `unknown` over a real
  // diagnostic, and wholly unrecognized output stays `unknown`, never clean.
  const combined = [result.stdout, result.stderr].filter((t) => t.trim() !== "").join("\n");
  const candidates = [...new Set([combined, result.stdout, result.stderr].filter((t) => t.trim() !== ""))];
  const statusRank = (s: StaticProducerResult["status"]): number => (s === "complete" ? 0 : s === "partial" ? 1 : 2);
  let produced: StaticProducerResult | undefined;
  for (const text of candidates) {
    const candidate = produceFromCaptured({
      text,
      format: input.format,
      truncated: result.truncated,
      ...(result.exitCode === null ? {} : { exitCode: result.exitCode }),
      ...(input.workspaceRoot === undefined ? {} : { workspaceRoot: input.workspaceRoot }),
      ...(input.tool === undefined ? {} : { tool: input.tool }),
      ...(input.maxDiagnostics === undefined ? {} : { maxDiagnostics: input.maxDiagnostics }),
    });
    if (
      produced === undefined ||
      candidate.diagnostics.diagnostics.length > produced.diagnostics.diagnostics.length ||
      (candidate.diagnostics.diagnostics.length === produced.diagnostics.diagnostics.length &&
        ((candidate.recognized && !produced.recognized) ||
          (candidate.recognized === produced.recognized && statusRank(candidate.status) < statusRank(produced.status))))
    ) {
      produced = candidate;
    }
  }
  produced ??= produceFromCaptured({
    text: "",
    format: input.format,
    truncated: result.truncated,
    ...(result.exitCode === null ? {} : { exitCode: result.exitCode }),
    ...(input.workspaceRoot === undefined ? {} : { workspaceRoot: input.workspaceRoot }),
    ...(input.tool === undefined ? {} : { tool: input.tool }),
    ...(input.maxDiagnostics === undefined ? {} : { maxDiagnostics: input.maxDiagnostics }),
  });
  const mode: StaticProducerMode = input.kind ?? produced.mode;
  const limits = [...new Set([...produced.limits, ...(result.truncated ? ["configured-command:output-truncated"] : [])])];
  return {
    ...produced,
    // A truncated run is partial even if a stream candidate parsed clean:
    // the missing tail may hold diagnostics the counts never saw.
    status: result.truncated && produced.status !== "unknown" && produced.status !== "unavailable" ? "partial" : produced.status,
    diagnostics: result.truncated
      ? { ...produced.diagnostics, status: produced.diagnostics.status === "unknown" ? produced.diagnostics.status : "partial" as const, truncated: true, limits: [...new Set([...produced.diagnostics.limits, TRUNCATED_LIMIT])] }
      : produced.diagnostics,
    mode,
    provenance: `configured-command:${input.argv.join(" ")}`,
    limits,
  };
}

/** The honest result when neither captured output nor a configured command exists. */
export function unavailableProducer(reason: string): StaticProducerResult {
  return {
    status: "unavailable",
    mode: "unknown",
    format: "unknown",
    recognized: false,
    diagnostics: emptyResult("unknown", "unavailable", [reason]),
    provenance: "producer-unavailable",
    limits: [reason],
  };
}

/**
 * One bounded annotation's lines for a producer result: mode, format, counts
 * and the leading diagnostics with provenance. Static lines say explicitly that
 * they are not executed tests; executed-test lines say so the other way.
 */
export function renderStaticEvidenceLines(
  result: StaticProducerResult,
  options: { readonly maxLines?: number; readonly maxMessageChars?: number } = {},
): readonly string[] {
  const maxLines = Math.max(1, Math.min(20, Math.floor(options.maxLines ?? 8) || 8));
  const maxMessageChars = Math.max(40, Math.floor(options.maxMessageChars ?? 160) || 160);
  const diagnostics = result.diagnostics;
  const lines: string[] = [];
  if (result.status === "unavailable") {
    lines.push(`Static analysis unavailable (${result.provenance}): ${result.limits[0] ?? "producer unavailable"}. Not clean — unknown.`);
    return lines;
  }
  // Producer-level limits (e.g. runner truncation) count for rendering too:
  // a truncated partial capture must never read as a clean complete zero.
  const allLimits = [...new Set([...diagnostics.limits, ...result.limits])];
  const isTruncated = diagnostics.truncated || allLimits.some((l) => l.includes("truncated"));
  const truncatedNote = isTruncated
    ? "; partial — capture truncated, counts incomplete (not a clean zero)"
    : result.status === "partial"
      ? "; partial — counts incomplete"
      : "";
  if (result.mode === "executed-test") {
    lines.push(`Executed test evidence (captured run, format ${result.format}; ${diagnostics.counts.errors} failure(s)${truncatedNote}, provenance ${result.provenance}):`);
  } else if (result.mode === "static") {
    lines.push(
      `Static analysis (static diagnostics, not executed tests; format ${result.format}; ` +
        `${diagnostics.counts.errors} error(s), ${diagnostics.counts.warnings} warning(s)${truncatedNote}, provenance ${result.provenance}):`,
    );
  } else {
    lines.push(`Evidence unknown (format unrecognized; provenance ${result.provenance}):`);
  }
  for (const diagnostic of diagnostics.diagnostics.slice(0, Math.max(0, maxLines - 1))) {
    const where = diagnostic.file === undefined
      ? ""
      : `${diagnostic.file}${diagnostic.range !== undefined ? `:${diagnostic.range.startLine}:${diagnostic.range.startColumn}` : ""} `;
    const message = diagnostic.message.length > maxMessageChars ? `${diagnostic.message.slice(0, maxMessageChars)}…` : diagnostic.message;
    lines.push(`${where}${diagnostic.severity} ${diagnostic.code || diagnostic.kind}: ${message}`);
  }
  if (allLimits.length > 0 && lines.length < maxLines) {
    lines.push(`Limits: ${allLimits.slice(0, 2).join("; ")}`);
  }
  return lines;
}

/* -------------------------------------------------------------------------- */
/* Captured-evidence store (bounded, in-memory, session-scoped)               */
/* -------------------------------------------------------------------------- */

export interface CapturedDiagnosticsStore {
  record(result: StaticProducerResult): void;
  diagnostics(): readonly StaticDiagnostic[];
  testOutcomes(): readonly TestOutcomeInput[];
  clear(): void;
  readonly size: number;
}

/**
 * Bounded FIFO record of the newest producer runs this session. Snapshots are
 * deduped/sorted via the existing normalizers; executed-test failures become
 * verification-shaped failed test outcomes (passes are never fabricated).
 */
export function createCapturedDiagnosticsStore(options: { readonly maxRuns?: number; readonly maxDiagnostics?: number } = {}): CapturedDiagnosticsStore {
  const maxRuns = Math.max(1, Math.min(64, Math.floor(options.maxRuns ?? 16) || 16));
  const maxDiagnostics = Math.max(1, Math.min(5000, Math.floor(options.maxDiagnostics ?? 500) || 500));
  const runs: StaticProducerResult[] = [];
  return {
    get size() { return runs.length; },
    record(result) {
      if (!result.recognized && result.diagnostics.diagnostics.length === 0) return;
      runs.push(result);
      while (runs.length > maxRuns) runs.shift();
    },
    diagnostics() {
      const all = runs.flatMap((run) => [...run.diagnostics.diagnostics]);
      return dedupeDiagnostics(all).slice(0, maxDiagnostics);
    },
    testOutcomes() {
      const outcomes: TestOutcomeInput[] = [];
      for (const run of runs) {
        if (run.mode !== "executed-test") continue;
        for (const diagnostic of run.diagnostics.diagnostics) {
          if (diagnostic.kind !== "test" || diagnostic.severity !== "error") continue;
          outcomes.push({
            id: `${run.diagnostics.runHash.slice(0, 12)}:${diagnostic.key.slice(0, 24)}`,
            status: "failed",
            ...(diagnostic.file === undefined ? {} : { file: diagnostic.file }),
            ...(diagnostic.range === undefined ? {} : { range: { startLine: diagnostic.range.startLine, endLine: diagnostic.range.endLine } }),
            ...(diagnostic.code === "" ? {} : { target: diagnostic.code }),
          });
        }
      }
      return outcomes.slice(0, maxDiagnostics);
    },
    clear() { runs.length = 0; },
  };
}
