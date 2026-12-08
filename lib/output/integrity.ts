import type { NormalizedRecord, RenderedResult } from "../../contracts/results.ts";
import { capturePhrase, executionLine, filesTotals, partialStatement, recallLine, testsTotals } from "./labels.ts";

/**
 * Independent checks that a rendered text still carries every fact the parsed record holds:
 * the execution state, every failing test with its exact diagnostic, counts equal to the parsed
 * totals, and commit ids in their original order. A caller that gets problems must fall back to
 * the original output text.
 */

export interface IntegrityInput {
  rendered: RenderedResult;
  record: NormalizedRecord;
  exhaustive: boolean;
}

const EXHAUSTIVE_TOTAL = /\btests \d+ total\b|\btest files \d+ total\b|\b\d+ commits\b|\b\d+ entries\b/;

export function validateRenderedResult(input: IntegrityInput): readonly string[] {
  const problems: string[] = [];
  const { rendered, record, exhaustive } = input;
  const text = rendered.text;

  if (text.trim() === "") {
    problems.push("the rendered text is empty");
  }

  const expectedExecution = executionLine(rendered.execution);
  if (!text.includes(expectedExecution)) {
    problems.push(`the rendered text does not state the execution outcome: missing "${expectedExecution}"`);
  }
  if (text.split("\n").filter((line) => line.startsWith("Execution: ")).length !== 1) {
    problems.push("the rendered text must state the execution outcome exactly once");
  }

  const expectedCapture = capturePhrase(rendered.completeness);
  if (!text.includes(expectedCapture)) {
    problems.push(`the rendered text does not state the capture completeness: missing "${expectedCapture}"`);
  }

  const expectedRecall = recallLine(rendered.recall);
  if (!text.includes(expectedRecall)) {
    problems.push(`the rendered text does not state the recall reference: missing "${expectedRecall}"`);
  }

  if (exhaustive) {
    if (text.includes("Partial: ")) {
      problems.push("an exhaustive capture must not be labeled partial");
    }
  } else {
    if (!text.includes(partialStatement(rendered.completeness))) {
      problems.push(`a capture that is not exhaustive must state "${partialStatement(rendered.completeness)}"`);
    }
    if (EXHAUSTIVE_TOTAL.test(text)) {
      problems.push("a capture that is not exhaustive must not claim exhaustive totals");
    }
  }

  switch (record.kind) {
    case "vitest":
      validateTestReport(record, text, exhaustive, problems);
      break;
    case "git-log":
      validateGitLog(record, text, problems);
      break;
    case "git-status":
      validateGitStatus(record, text, problems);
      break;
  }

  return problems;
}

function validateTestReport(
  record: Extract<NormalizedRecord, { kind: "vitest" }>,
  text: string,
  exhaustive: boolean,
  problems: string[],
): void {
  if (exhaustive && record.tests !== undefined && !text.includes(testsTotals(record.tests))) {
    problems.push(`the rendered text does not state the test totals: missing "${testsTotals(record.tests)}"`);
  }
  if (exhaustive && record.files !== undefined && !text.includes(filesTotals(record.files))) {
    problems.push(`the rendered text does not state the test file totals: missing "${filesTotals(record.files)}"`);
  }
  if (record.reportedStatus === "fail" && text.includes("reported status: PASSED")) {
    problems.push("a failed report must not be rendered as a passed report");
  }
  if (record.reportedStatus === "pass" && text.includes("reported status: FAILED")) {
    problems.push("a passed report must not be rendered as a failed report");
  }

  if (record.failures.length > 0) {
    const header = `Current failures (${record.failures.length}):`;
    if (!text.includes(header)) {
      problems.push(`the rendered text does not list the current failures: missing "${header}"`);
    }
    for (const failure of record.failures) {
      const identity = `${failure.file} > ${failure.name}`;
      if (!text.includes(identity)) {
        problems.push(`the rendered text lost failing test "${identity}"`);
        continue;
      }
      if (!text.includes(failure.diagnostic)) {
        problems.push(`the rendered text lost the diagnostic of "${identity}"`);
      }
    }
  }

  if (record.suiteFailures.length > 0) {
    const header = `Failed test files (${record.suiteFailures.length}):`;
    if (!text.includes(header)) {
      problems.push(`the rendered text does not list the failed test files: missing "${header}"`);
    }
    for (const suiteFailure of record.suiteFailures) {
      if (!text.includes(suiteFailure.file)) {
        problems.push(`the rendered text lost failed test file "${suiteFailure.file}"`);
        continue;
      }
      if (!text.includes(suiteFailure.diagnostic)) {
        problems.push(`the rendered text lost the diagnostic of "${suiteFailure.file}"`);
      }
    }
  }
}

function validateGitLog(
  record: Extract<NormalizedRecord, { kind: "git-log" }>,
  text: string,
  problems: string[],
): void {
  let previous = -1;
  for (const commit of record.commits) {
    const entry = `${commit.id} ${commit.subject}`;
    const position = text.indexOf(entry);
    if (position === -1) {
      problems.push(`the rendered text lost commit "${entry}"`);
      continue;
    }
    if (position < previous) {
      problems.push(`commit order changed: "${entry}" appears out of order`);
    }
    previous = position;
  }
}

function validateGitStatus(
  record: Extract<NormalizedRecord, { kind: "git-status" }>,
  text: string,
  problems: string[],
): void {
  for (const entry of record.entries) {
    const line = `${entry.index}${entry.worktree} ${entry.path}`;
    if (!text.includes(line)) {
      problems.push(`the rendered text lost status entry "${line}"`);
    }
    if (entry.previousPath !== undefined && !text.includes(entry.previousPath)) {
      problems.push(`the rendered text lost the previous path of "${entry.path}"`);
    }
  }
}

/** A fallback is only honest when the caller hands back exactly the bytes it received. */
export function isOriginalPreserved(originalText: string, returnedText: string): boolean {
  return originalText === returnedText;
}
