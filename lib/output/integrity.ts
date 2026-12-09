import type { ResultDelta } from "../../contracts/comparison.ts";
import { DELTA_STATES } from "../../contracts/comparison.ts";
import type { Counts, RenderedResult } from "../../contracts/results.ts";
import type { OutputRecord } from "./adapters/records.ts";
import type { ComparisonDetail } from "./comparison.ts";
import {
  capturePhrase,
  comparisonLabel,
  currentTotals,
  deltaCounts,
  errorTotals,
  executionLine,
  failureIdentity,
  filesTotals,
  matchesTotals,
  notOmittedLine,
  partialStatement,
  recallLine,
  testsTotals,
} from "./labels.ts";

/**
 * Independent checks that a rendered text still carries every fact the parsed record holds:
 * the execution state, every failing test with its exact diagnostic, counts equal to the parsed
 * totals, and commit ids in their original order. A caller that gets problems must fall back to
 * the original output text.
 */

export interface IntegrityInput {
  rendered: RenderedResult;
  record: OutputRecord;
  exhaustive: boolean;
}

const EXHAUSTIVE_TOTAL =
  /\btests \d+ total\b|\btest files \d+ total\b|\b\d+ commits\b|\b\d+ entries\b|\b\d+ matches\b|\berrors \d+, warnings \d+\b/;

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
    case "js-test":
      validateTestReport(record, text, exhaustive, problems);
      break;
    case "search":
      validateSearch(record, text, exhaustive, problems);
      break;
    case "typescript":
      validateTypeScript(record, text, exhaustive, problems);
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

/** Every test-like record states the same facts, so one check covers vitest, Jest and TAP. */
interface TestFacts {
  tests?: Counts;
  files?: Counts;
  failures: ReadonlyArray<{ file?: string; name?: string; diagnostic: string }>;
  suiteFailures: ReadonlyArray<{ file?: string; name?: string; diagnostic: string }>;
  reportedStatus: "pass" | "fail";
}

function validateTestReport(record: TestFacts, text: string, exhaustive: boolean, problems: string[]): void {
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
      const identity = failureIdentity(failure);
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
      const identity = failureIdentity(suiteFailure);
      if (!text.includes(identity)) {
        problems.push(`the rendered text lost failed test file "${identity}"`);
        continue;
      }
      if (!text.includes(suiteFailure.diagnostic)) {
        problems.push(`the rendered text lost the diagnostic of "${identity}"`);
      }
    }
  }
}

function validateSearch(
  record: Extract<OutputRecord, { kind: "search" }>,
  text: string,
  exhaustive: boolean,
  problems: string[],
): void {
  const totals = matchesTotals(record.matches.length, record.fileCount);
  if (exhaustive && !text.includes(totals)) {
    problems.push(`the rendered text does not state the match totals: missing "${totals}"`);
  }
  for (const match of record.matches) {
    const identity = `  ${match.path}:${match.line}${match.column === undefined ? "" : `:${match.column}`}:${match.text}`;
    if (!text.includes(identity)) {
      problems.push(`the rendered text lost match "${identity.trim()}"`);
    }
  }
}

function validateTypeScript(
  record: Extract<OutputRecord, { kind: "typescript" }>,
  text: string,
  exhaustive: boolean,
  problems: string[],
): void {
  const totals = errorTotals(record.errors);
  if (exhaustive && !text.includes(totals)) {
    problems.push(`the rendered text does not state the diagnostic totals: missing "${totals}"`);
  }
  for (const diagnostic of record.diagnostics) {
    if (!text.includes(diagnostic.id)) {
      problems.push(`the rendered text lost diagnostic "${diagnostic.id}"`);
      continue;
    }
    if (!text.includes(diagnostic.message)) {
      problems.push(`the rendered text lost the message of "${diagnostic.id}"`);
    }
  }
}

function validateGitLog(
  record: Extract<OutputRecord, { kind: "git-log" }>,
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
  record: Extract<OutputRecord, { kind: "git-status" }>,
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

/** One incremental rendering and the comparison it claims to present. */
export interface IncrementalIntegrityInput {
  rendered: RenderedResult;
  record: OutputRecord;
  delta: ResultDelta;
  detail: ComparisonDetail;
  exhaustive: boolean;
  baselineId: string;
}

/**
 * The incremental counterpart of {@link validateRenderedResult}. A delta legitimately leaves
 * unchanged items out, so it cannot be checked for every record item; it is checked for every fact
 * it does claim: the execution outcome, the capture completeness, the comparison state with its
 * counters, every changed item it names, the not-omitted sentence, and the recovery reference.
 * A caller that gets problems must keep the full form.
 */
export function validateIncrementalResult(input: IncrementalIntegrityInput): readonly string[] {
  const problems: string[] = [];
  const { rendered, delta, detail, exhaustive } = input;
  const text = rendered.text;

  if (text.trim() === "") {
    problems.push("the rendered text is empty");
  }

  const expectedExecution = executionLine(rendered.execution);
  if (!text.includes(expectedExecution)) {
    problems.push(`the rendered delta does not state the execution outcome: missing "${expectedExecution}"`);
  }
  if (text.split("\n").filter((line) => line.startsWith("Execution: ")).length !== 1) {
    problems.push("the rendered delta must state the execution outcome exactly once");
  }

  const expectedCapture = capturePhrase(rendered.completeness);
  if (!text.includes(expectedCapture)) {
    problems.push(`the rendered delta does not state the capture completeness: missing "${expectedCapture}"`);
  }

  if (rendered.recall === undefined) {
    problems.push("a delta must carry the recovery reference of the capture it presents");
  } else {
    const expectedRecall = recallLine(rendered.recall);
    if (!text.includes(expectedRecall)) {
      problems.push(`the rendered delta does not state the recall reference: missing "${expectedRecall}"`);
    }
    if (!text.includes(notOmittedLine(delta.unchanged, rendered.recall.id))) {
      problems.push("a delta must state that unchanged items are not repeated and are not absent");
    }
  }

  if (rendered.contentState !== delta.state) {
    problems.push(
      `the typed content state "${rendered.contentState}" does not match the comparison state "${delta.state}"`,
    );
  }
  const stated = comparisonLabel(delta.state);
  if (!text.includes(`Result: ${stated}`)) {
    problems.push(`the rendered delta does not state the comparison state: missing "Result: ${stated}"`);
  }
  for (const other of DELTA_STATES) {
    if (other !== delta.state && text.includes(`Result: ${comparisonLabel(other)}`)) {
      problems.push(
        `the rendered delta claims the comparison state "${comparisonLabel(other)}" but the comparison is "${stated}"`,
      );
    }
  }

  if (!exhaustive) {
    problems.push("a delta must not present a capture that is not exhaustive");
  }
  if (text.includes("Partial: ")) {
    problems.push("a delta must not present an exhaustive capture as partial or the reverse");
  }
  if (!text.includes("Recovery: ")) {
    problems.push("a delta must state what the recovery reference may claim");
  }
  const counters = deltaCounts(delta, detail.family);
  if (!text.includes(counters)) {
    problems.push(`the rendered delta does not state its counters: missing "${counters}"`);
  }
  const totals = currentTotals(input.record);
  if (exhaustive && totals !== undefined && !text.includes(`Current: ${totals}.`)) {
    problems.push(`the rendered delta does not state the current total: missing "Current: ${totals}."`);
  }

  for (const item of [...detail.added, ...detail.modified]) {
    if (!text.includes(item.label)) {
      problems.push(`the rendered delta lost changed item "${item.label}"`);
    }
    if (!text.includes(item.value)) {
      problems.push(`the rendered delta lost the content of changed item "${item.label}"`);
    }
  }
  // Departures are named only when every one of them is attributed; the count is checked above.
  if (detail.removed.length === delta.removed) {
    for (const item of detail.removed) {
      if (!text.includes(item.label)) {
        problems.push(`the rendered delta lost removed item "${item.label}"`);
      }
    }
  }

  return problems;
}
