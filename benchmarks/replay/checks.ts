import { testsTotals } from "../../lib/output/labels.ts";
import type { ReplayCase, ReplayObservation } from "./types.ts";

/**
 * The hard assertions of the replay benchmark.
 *
 * Every violation below must count zero in a valid run: a lost or invented exit state, a lost
 * failing test or diagnostic, wrong totals, a changed opaque output, a recall reference that
 * points at nothing, or a display-omission claim whose omitted bytes cannot be recovered.
 */

export const VIOLATIONS = [
  "expected-rendering-missing",
  "unexpected-rendering",
  "lost-exit-state",
  "unknown-exit-turned-success",
  "lost-failure",
  "lost-diagnostic",
  "lost-suite-failure",
  "wrong-counts",
  "claimed-exhaustive-totals",
  "altered-opaque-output",
  "phantom-recall-reference",
  "recall-reference-missing",
  "display-omission-missing",
  "recall-bytes-mismatch",
] as const;

export type Violation = (typeof VIOLATIONS)[number];

const EXECUTION = /^Execution: (SUCCESS|FAILED|CANCELLED|TIMEOUT|UNKNOWN) \(exit (\d+|status unknown)\)$/m;
const RECALL_REFERENCE = /Recall: (R[a-z0-9]{6}-\d+)/g;
const OMITTED = /display omitted (\d+) of (\d+) lines \((\d+) of (\d+) bytes\)/;
const TOTALS_LINE = /^Current: tests \d+ total/m;

export function parseExecutionStatus(text: string): "success" | "failure" | "unknown" | undefined {
  const match = EXECUTION.exec(text);
  if (match === null) {
    return undefined;
  }
  switch (match[1]) {
    case "SUCCESS":
      return "success";
    case "UNKNOWN":
      return "unknown";
    default:
      return "failure";
  }
}

export function parseRecallIds(text: string): string[] {
  return [...text.matchAll(RECALL_REFERENCE)].map((match) => match[1] ?? "");
}

export function parseOmitted(
  text: string,
): { lines: number; bytes: number; totalLines: number; totalBytes: number } | undefined {
  const match = OMITTED.exec(text);
  if (match === null) {
    return undefined;
  }
  const [, lines, totalLines, bytes, totalBytes] = match;
  return {
    lines: Number(lines),
    totalLines: Number(totalLines),
    bytes: Number(bytes),
    totalBytes: Number(totalBytes),
  };
}

function lastLineOf(text: string): { line: string; number: number } {
  const parts = text.split("\n");
  if (parts.length > 0 && parts[parts.length - 1] === "") {
    parts.pop();
  }
  const line = parts[parts.length - 1] ?? "";
  return { line, number: parts.length };
}

/** All violated invariants for one replayed case; empty means the case passed. */
export function checkReplay(replayCase: ReplayCase, observation: ReplayObservation): Violation[] {
  const violations: Violation[] = [];
  const expect = replayCase.expect;
  const add = (violation: Violation): void => {
    if (!violations.includes(violation)) {
      violations.push(violation);
    }
  };

  if (expect.rendered === true && observation.strategy !== "rendered") {
    add("expected-rendering-missing");
  }
  if (expect.rendered === false && observation.strategy === "rendered") {
    add("unexpected-rendering");
  }

  if (expect.unchangedOutput === true && observation.text !== observation.original) {
    add("altered-opaque-output");
  }

  if (observation.strategy === "rendered" && expect.status !== undefined) {
    const parsed = observation.executionStatus ?? parseExecutionStatus(observation.text);
    if (observation.exitCode === undefined && parsed === "success") {
      add("unknown-exit-turned-success");
    } else if (parsed !== expect.status) {
      add("lost-exit-state");
    }
  }
  if (observation.strategy === "rendered" && EXECUTION.test(observation.text) === false) {
    add("lost-exit-state");
  }

  if (expect.counts?.tests !== undefined && observation.completeness === "complete") {
    if (!observation.text.includes(testsTotals(expect.counts.tests))) {
      add("wrong-counts");
    }
  }
  if (expect.omitCounts === true && TOTALS_LINE.test(observation.text)) {
    add("claimed-exhaustive-totals");
  }

  for (const failure of expect.failures ?? []) {
    if (!observation.text.includes(failure.name)) {
      add("lost-failure");
      continue;
    }
    if (!observation.text.includes(failure.diagnostic)) {
      add("lost-diagnostic");
    }
  }
  for (const suiteFailure of expect.suiteFailures ?? []) {
    if (!observation.text.includes(suiteFailure.name)) {
      add("lost-suite-failure");
      continue;
    }
    if (!observation.text.includes(suiteFailure.diagnostic)) {
      add("lost-diagnostic");
    }
  }

  const shown = [...new Set([...observation.shownRecallIds, ...parseRecallIds(observation.text)])].filter(
    (id) => id.length > 0,
  );
  const phantom = shown.some((id) => observation.storedOutput[id] === undefined);
  if (phantom) {
    add("phantom-recall-reference");
  }
  if (expect.recallReference === true && shown.length === 0) {
    add("recall-reference-missing");
  }

  if (expect.displayOmitted !== undefined) {
    const reported = parseOmitted(observation.text);
    if (reported === undefined) {
      add("display-omission-missing");
    } else if (
      reported.lines !== expect.displayOmitted.lines ||
      reported.bytes !== expect.displayOmitted.bytes ||
      reported.totalLines !== expect.displayOmitted.totalLines ||
      reported.totalBytes !== expect.displayOmitted.totalBytes
    ) {
      add("display-omission-missing");
    }
  }

  if (expect.lastLineRecoverable === true) {
    const storedId = shown[0];
    const stored = storedId === undefined ? undefined : observation.storedOutput[storedId];
    const recovered = observation.recovered;
    if (stored === undefined || recovered === undefined) {
      add("recall-bytes-mismatch");
    } else {
      const expected = lastLineOf(stored);
      if (recovered.text !== expected.line || recovered.number !== expected.number || recovered.totalLines !== expected.number) {
        add("recall-bytes-mismatch");
      }
    }
  }

  return violations;
}

export function passed(violations: readonly Violation[]): boolean {
  return violations.length === 0;
}
