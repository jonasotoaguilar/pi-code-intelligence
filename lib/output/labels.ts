import type { Completeness, Counts, ExecutionOutcome, ExecutionStatus, RecallReference } from "../../contracts/results.ts";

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
