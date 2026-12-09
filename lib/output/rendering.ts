import type { Counts, Completeness, ExecutionOutcome, RenderedResult, RecallReference } from "../../contracts/results.ts";
import type { OutputRecord } from "./adapters/records.ts";
import {
  capturePhrase,
  errorTotals,
  executionLine,
  failureIdentity,
  filesTotals,
  matchesTotals,
  partialLimitation,
  partialStatement,
  recallLine,
  testsTotals,
} from "./labels.ts";
import { validateRenderedResult } from "./integrity.ts";

/**
 * FULL rendering only: no deltas and no baseline in this slice. A rendered result always states
 * the execution outcome, the content state, completeness and current totals separately, and
 * keeps every failing record with its exact diagnostic. Rendering is refused when it would not be
 * cheaper than the original text or when an integrity check fails, so a caller can never get a
 * lossy or cost-negative result from this module.
 */

export interface RenderOptions {
  execution: ExecutionOutcome;
  completeness: Completeness;
  /** False when the capture may be incomplete: totals are then omitted instead of guessed. */
  exhaustive: boolean;
  recall?: RecallReference;
}

export interface RenderInput extends RenderOptions {
  record: OutputRecord;
  originalText: string;
}

export type RenderOutcome =
  | { kind: "rendered"; result: RenderedResult }
  | { kind: "rejected"; reason: string };

export function buildLabeledText(record: OutputRecord, options: RenderOptions): string {
  const lines: string[] = [executionLine(options.execution)];
  switch (record.kind) {
    case "vitest":
      lines.push(
        ...testReportLines(
          {
            label: record.version === undefined ? "vitest report" : `vitest ${record.version} report`,
            tests: record.tests,
            files: record.files,
            failures: record.failures,
            suiteFailures: record.suiteFailures,
            reportedStatus: record.reportedStatus,
          },
          options,
        ),
      );
      break;
    case "js-test":
      lines.push(
        ...testReportLines(
          {
            label: record.format === "jest" ? "jest report" : "node:test TAP report",
            tests: record.tests,
            files: record.files,
            failures: record.failures,
            suiteFailures: record.suiteFailures,
            reportedStatus: record.reportedStatus,
          },
          options,
        ),
      );
      break;
    case "search":
      lines.push(...searchLines(record, options));
      break;
    case "typescript":
      lines.push(...typeScriptLines(record, options));
      break;
    case "git-log":
      lines.push(...gitLogLines(record, options));
      break;
    case "git-status":
      lines.push(...gitStatusLines(record, options));
      break;
  }
  if (!options.exhaustive) {
    lines.push(partialStatement(options.completeness));
  }
  lines.push(recallLine(options.recall));
  return lines.join("\n") + "\n";
}

/** Every test-like record states the same facts, so one renderer covers vitest, Jest and TAP. */
interface TestReportView {
  label: string;
  tests: Counts | undefined;
  files: Counts | undefined;
  failures: ReadonlyArray<{ file?: string; name?: string; diagnostic: string }>;
  suiteFailures: ReadonlyArray<{ file?: string; name?: string; diagnostic: string }>;
  reportedStatus: "pass" | "fail";
}

function testReportLines(record: TestReportView, options: RenderOptions): string[] {
  const lines: string[] = [];
  const reported =
    record.reportedStatus === "pass"
      ? "PASSED"
      : `FAILED (${[
          ...(record.failures.length > 0 ? [`${record.failures.length} failed`] : []),
          ...(record.suiteFailures.length > 0
            ? [`${record.suiteFailures.length} test files failed to load`]
            : []),
        ].join(", ")})`;
  const totalsKnown = options.exhaustive && record.tests !== undefined;
  const totalsNote = totalsKnown ? "" : " Totals are unavailable in this capture.";
  lines.push(
    `Result: FULL — ${record.label} recognized (format-recognized, not an observed test-process exit); ${capturePhrase(options.completeness)}; reported status: ${reported}.${totalsNote}`,
  );
  if (totalsKnown) {
    const files = record.files === undefined ? "" : `; ${filesTotals(record.files)}`;
    lines.push(`Current: ${testsTotals(record.tests as Counts)}${files}.`);
  }
  if (record.failures.length > 0) {
    lines.push(`Current failures (${record.failures.length}):`);
    for (const failure of record.failures) {
      lines.push(failureIdentity(failure), failure.diagnostic);
    }
  }
  if (record.suiteFailures.length > 0) {
    lines.push(`Failed test files (${record.suiteFailures.length}):`);
    for (const suiteFailure of record.suiteFailures) {
      lines.push(failureIdentity(suiteFailure), suiteFailure.diagnostic);
    }
  }
  return lines;
}

function searchLines(
  record: Extract<OutputRecord, { kind: "search" }>,
  options: RenderOptions,
): string[] {
  const scope = options.exhaustive
    ? matchesTotals(record.matches.length, record.fileCount)
    : "capture may be incomplete, so the match count is unknown";
  const lines = [
    `Result: FULL — exact search report recognized (format-recognized); ${capturePhrase(options.completeness)}; ${scope}.`,
    options.exhaustive ? `Current: ${matchesTotals(record.matches.length, record.fileCount)}.` : "",
    record.matches.length === 0 ? "Evidence: no matches were reported." : "Evidence:",
    ...record.matches.map(
      (match) =>
        `  ${match.path}:${match.line}${match.column === undefined ? "" : `:${match.column}`}:${match.text}`,
    ),
  ];
  return lines.filter((line) => line !== "");
}

function typeScriptLines(
  record: Extract<OutputRecord, { kind: "typescript" }>,
  options: RenderOptions,
): string[] {
  const scope = options.exhaustive
    ? errorTotals(record.errors)
    : "capture may be incomplete, so the diagnostic count is unknown";
  const lines = [
    `Result: FULL — TypeScript diagnostics recognized (format-recognized); ${capturePhrase(options.completeness)}; ${scope}.`,
    options.exhaustive ? `Current: ${errorTotals(record.errors)}.` : "",
    record.diagnostics.length === 0 ? "Evidence: no diagnostics were reported." : "Evidence:",
    ...record.diagnostics.flatMap((diagnostic) => [diagnostic.id, diagnostic.message]),
  ];
  return lines.filter((line) => line !== "");
}

function gitLogLines(record: Extract<OutputRecord, { kind: "git-log" }>, options: RenderOptions): string[] {
  const window = record.windowSize;
  const scope = !options.exhaustive
    ? "capture may be incomplete, so the commit window is unknown"
    : window === undefined
      ? `${record.commits.length} commits`
      : `${record.commits.length} commits in the requested window of ${window}`;
  const lines = [
    `Result: FULL — git log report recognized (format-recognized); ${capturePhrase(options.completeness)}; ${scope}.`,
    options.exhaustive
      ? `Current: ${record.commits.length} commits${window === undefined ? "" : ` (requested window ${window})`}.`
      : "",
    "Evidence:",
    ...record.commits.map((commit) => `  ${commit.id} ${commit.subject}`),
  ];
  return lines.filter((line) => line !== "");
}

function gitStatusLines(
  record: Extract<OutputRecord, { kind: "git-status" }>,
  options: RenderOptions,
): string[] {
  const staged = record.entries.filter((entry) => entry.index !== " " && entry.index !== "?").length;
  const unstaged = record.entries.filter((entry) => entry.worktree !== " " && entry.worktree !== "?").length;
  const untracked = record.entries.filter((entry) => entry.index === "?" && entry.worktree === "?").length;
  const renamed = record.entries.filter((entry) => entry.previousPath !== undefined).length;
  const branch = record.branch === undefined ? "" : ` on branch ${record.branch}`;
  const scope = options.exhaustive
    ? `${record.entries.length} entries`
    : "capture may be incomplete, so the entry list is not exhaustive";
  const lines = [
    `Result: FULL — git status report recognized (format-recognized); ${capturePhrase(options.completeness)}; ${scope}${branch}.`,
    options.exhaustive
      ? `Current: ${record.entries.length} entries: ${staged} staged, ${unstaged} unstaged, ${untracked} untracked, ${renamed} renamed.`
      : "",
    "Evidence:",
    ...record.entries.map(
      (entry) =>
        `  ${entry.index}${entry.worktree} ${entry.path}${entry.previousPath === undefined ? "" : ` (from ${entry.previousPath})`}`,
    ),
  ];
  return lines.filter((line) => line !== "");
}

export function renderNormalizedResult(input: RenderInput): RenderOutcome {
  const text = buildLabeledText(input.record, input);
  const result: RenderedResult = {
    text,
    execution: input.execution,
    contentState: "full",
    completeness: input.completeness,
    attribution: "format-recognized",
    limitations: input.exhaustive ? [] : [partialLimitation(input.completeness)],
    ...(input.recall === undefined ? {} : { recall: input.recall }),
  };

  const problems = validateRenderedResult({ rendered: result, record: input.record, exhaustive: input.exhaustive });
  if (problems.length > 0) {
    return { kind: "rejected", reason: `integrity: ${problems[0] as string}` };
  }

  // Token cost is approximate but monotone in bytes: a longer rendering is never chosen.
  if (byteLength(text) >= byteLength(input.originalText)) {
    return { kind: "rejected", reason: "not-smaller-than-original" };
  }

  return { kind: "rendered", result };
}

export function byteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}
