import type { DeltaState, ResultDelta } from "../../contracts/comparison.ts";
import type { Completeness, Counts, ExecutionOutcome, ExecutionStatus, RecallReference } from "../../contracts/results.ts";
import type { OutputRecord } from "./adapters/records.ts";

/**
 * The model-visible labels from contracts/TOOL_CONTRACTS.md §3. Rendering writes these and
 * integrity checks re-derive them, so the two can never drift apart.
 */

const STATUS_LABELS: Record<ExecutionStatus, string> = {
  success: "SUCCESS",
  failure: "FAILED",
  cancelled: "CANCELLED",
  timeout: "TIMEOUT",
  unknown: "UNKNOWN",
};

/** Execution state is stated on its own line, and an unknown exit status is never invented. */
export function executionLine(execution: ExecutionOutcome): string {
  const exit = execution.exitCode === undefined ? "exit status unknown" : `exit ${execution.exitCode}`;
  return `Execution: ${STATUS_LABELS[execution.status]} (${exit})`;
}

/** Completeness is stated in every rendered result, not only when it is partial. */
export function capturePhrase(completeness: Completeness): string {
  return `capture ${completeness}`;
}

export function testsTotals(counts: Counts): string {
  return `tests ${counts.total} total, ${counts.passed} passed, ${counts.failed} failed, ${counts.skipped} skipped, ${counts.todo} todo`;
}

export function filesTotals(counts: Counts): string {
  return `test files ${counts.total} total, ${counts.passed} passed, ${counts.failed} failed`;
}

export function errorTotals(errors: number): string {
  return `errors ${errors}`;
}

export function matchesTotals(matches: number, files: number): string {
  return `${matches} matches in ${files} files`;
}

/** Test totals plus, when the format reports them, the test-file totals. */
export function testReportTotals(tests: Counts | undefined, files: Counts | undefined): string | undefined {
  if (tests === undefined) {
    return undefined;
  }
  return `${testsTotals(tests)}${files === undefined ? "" : `; ${filesTotals(files)}`}`;
}

/**
 * The `Current:` body of one record. The full renderer and the incremental renderer both state
 * totals through this function, so a delta can never report a different current total than the
 * full form of the same capture.
 */
export function currentTotals(record: OutputRecord): string | undefined {
  switch (record.kind) {
    case "vitest":
    case "js-test":
      return testReportTotals(record.tests, record.files);
    case "search":
      return matchesTotals(record.matches.length, record.fileCount);
    case "typescript":
      return errorTotals(record.errors);
    case "git-log":
      return `${record.commits.length} commits${record.windowSize === undefined ? "" : ` (requested window ${record.windowSize})`}`;
    case "git-status": {
      const staged = record.entries.filter((entry) => entry.index !== " " && entry.index !== "?").length;
      const unstaged = record.entries.filter((entry) => entry.worktree !== " " && entry.worktree !== "?").length;
      const untracked = record.entries.filter((entry) => entry.index === "?" && entry.worktree === "?").length;
      const renamed = record.entries.filter((entry) => entry.previousPath !== undefined).length;
      return `${record.entries.length} entries: ${staged} staged, ${unstaged} unstaged, ${untracked} untracked, ${renamed} renamed`;
    }
  }
}

/** One failing test, file or diagnostic, identified by everything the record actually holds. */
export function failureIdentity(failure: { file?: string; name?: string }): string {
  if (failure.file !== undefined && failure.name !== undefined) {
    return `${failure.file} > ${failure.name}`;
  }
  return failure.file ?? failure.name ?? "";
}

/** `Partial: ...` is the required label for a capture that cannot support exhaustive totals. */
export function partialLimitation(completeness: Completeness): string {
  const state = completeness === "partial" ? "capture is partial" : "capture completeness is unknown";
  return `${state}; totals are not exhaustive`;
}

export function partialStatement(completeness: Completeness): string {
  return `Partial: ${partialLimitation(completeness)}.`;
}

export function recallLine(recall: RecallReference | undefined): string {
  return recall === undefined
    ? "Recall: none (captured output not stored)."
    : `Recall: ${recall.id} for the exact captured output.`;
}

/**
 * The delta labels of contracts/TOOL_CONTRACTS.md §3. They are written here once so the
 * incremental renderer and its integrity check can never drift apart, and every one of them keeps
 * the three axes (execution, comparison, capture completeness) separate.
 */

const COMPARISON_LABELS: Record<DeltaState, string> = {
  unchanged: "UNCHANGED",
  changed: "CHANGED",
  unknown: "UNKNOWN",
};

/** The comparison state as the model reads it; `UNKNOWN` never means "the same". */
export function comparisonLabel(state: DeltaState): string {
  return COMPARISON_LABELS[state];
}

/** Counters in the family the record shares: failing tests, or the record's own items. */
export function deltaCounts(delta: ResultDelta, family: "failures" | "items"): string {
  if (family === "failures") {
    return `new failures: ${delta.added}, fixed failures: ${delta.removed}, modified failures: ${delta.modified}, unchanged failures: ${delta.unchanged}`;
  }
  return `items added: ${delta.added}, items removed: ${delta.removed}, items modified: ${delta.modified}, items unchanged: ${delta.unchanged}`;
}

/**
 * The sentence that keeps omission disabled (ADR-0010): unlisted content is unchanged, never
 * absent, and the complete stored form stays one call away.
 */
export function notOmittedLine(unchanged: number, recallId: string): string {
  const counted =
    unchanged > 0
      ? `${unchanged} ${unchanged === 1 ? "item is" : "items are"} unchanged and not repeated above; `
      : "";
  return `Not omitted: ${counted}nothing here claims that unlisted content is absent, and the complete captured form is one recall call away (${recallId}).`;
}

/** A repetition this session can prove from its own record of earlier renders. */
export function repetitionLine(renders: number): string {
  return `Repetition: this operation has been rendered ${renders} ${renders === 1 ? "time" : "times"} before in this session.`;
}

/** What the recovery reference may claim, from `output.retainRaw` and `output.retentionDays`. */
export function recoveryLine(durable: boolean, retentionDays: number | undefined): string {
  return durable
    ? `Recovery: the complete captured form is retained for ${retentionDays} days (raw retention is on).`
    : "Recovery: the complete captured form is available for this session only (raw retention is off).";
}

/** A change of execution state is reported beside it, never as a second `Execution:` line. */
export function executionChangeLine(before: ExecutionOutcome, after: ExecutionOutcome): string {
  return `Execution changed: was ${executionSummary(before)}, now ${executionSummary(after)}.`;
}

function executionSummary(execution: ExecutionOutcome): string {
  const exit = execution.exitCode === undefined ? "exit status unknown" : `exit ${execution.exitCode}`;
  return `${STATUS_LABELS[execution.status]} (${exit})`;
}
