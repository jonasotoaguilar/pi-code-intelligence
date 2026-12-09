import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parseGitLog } from "../../../lib/output/adapters/git-log.ts";
import { parseGitStatus } from "../../../lib/output/adapters/git-status.ts";
import { parseVitestReport } from "../../../lib/output/adapters/vitest.ts";
import { parseExactSearch } from "../../../lib/output/adapters/search.ts";
import { parseJsTestReport } from "../../../lib/output/adapters/js-test.ts";
import { parseTypeScriptDiagnostics } from "../../../lib/output/adapters/typescript.ts";
import { buildLabeledText, renderNormalizedResult, type RenderInput } from "../../../lib/output/rendering.ts";
import type { ExecutionOutcome, RecallReference } from "../../../contracts/results.ts";
import { adapterFixture, fixture } from "./support.ts";

const FAILING = fixture("vitest/failing-5-of-100.txt");
const PASSING = fixture("vitest/passing.txt");
const DUPLICATES = fixture("vitest/duplicate-names.txt");
const LOG_8 = fixture("git/log-oneline-8.txt");
const STATUS = fixture("git/status-short.txt");
const SEARCH = adapterFixture("exact-search/vimgrep.txt");
const TSC_ERRORS = adapterFixture("typescript/errors.txt");
const TAP_MIXED = adapterFixture("node-test/mixed-results.tap.txt");

const exit = (code: number): ExecutionOutcome => ({ executed: true, status: code === 0 ? "success" : "failure", exitCode: code });

function record<T>(outcome: { kind: string; record?: T }): T {
  assert.ok(outcome.record !== undefined, "expected a normalized record");
  return outcome.record;
}

function input(overrides: Partial<RenderInput> & Pick<RenderInput, "record" | "originalText">): RenderInput {
  return {
    execution: exit(1),
    completeness: "complete",
    exhaustive: true,
    ...overrides,
  };
}

describe("renderNormalizedResult: test report", () => {
  const failingRecord = () => record(parseVitestReport({ outputText: FAILING, hint: { words: ["npx", "vitest"] } }));

  test("a large failing report renders separate execution and content labels", () => {
    const outcome = renderNormalizedResult(input({ record: failingRecord(), originalText: FAILING }));
    assert.equal(outcome.kind, "rendered");
    if (outcome.kind !== "rendered") {
      throw new Error("unreachable");
    }
    const { result } = outcome;
    assert.match(result.text, /^Execution: FAILED \(exit 1\)$/m);
    assert.match(result.text, /^Result: FULL — vitest 5\.1\.2 report recognized/m);
    assert.match(result.text, /reported status: FAILED \(5 failed\)/);
    assert.match(result.text, /^Current: tests 100 total, 95 passed, 5 failed, 0 skipped, 0 todo; test files 5 total, 0 passed, 5 failed\.$/m);
    assert.match(result.text, /^Current failures \(5\):$/m);
    assert.match(result.text, /^Recall: none \(captured output not stored\)\.$/m);
    assert.equal(result.contentState, "full");
    assert.equal(result.completeness, "complete");
    assert.equal(result.attribution, "format-recognized");
    assert.deepEqual(result.limitations, []);
    assert.equal(result.execution.exitCode, 1);
    assert.ok(result.text.length < FAILING.length);
  });

  test("every failing test id and its exact diagnostic text survive verbatim", () => {
    const source = failingRecord();
    const outcome = renderNormalizedResult(input({ record: source, originalText: FAILING }));
    assert.equal(outcome.kind, "rendered");
    if (outcome.kind !== "rendered") {
      throw new Error("unreachable");
    }
    for (const failure of source.failures) {
      assert.ok(outcome.result.text.includes(`${failure.file} > ${failure.name}`));
      assert.ok(outcome.result.text.includes(failure.diagnostic));
    }
  });

  test("duplicate test names stay attached to their own file and diagnostic", () => {
    const source = record(parseVitestReport({ outputText: DUPLICATES, hint: { words: ["vitest"] } }));
    const outcome = renderNormalizedResult(input({ record: source, originalText: DUPLICATES }));
    assert.equal(outcome.kind, "rendered");
    if (outcome.kind !== "rendered") {
      throw new Error("unreachable");
    }
    assert.ok(outcome.result.text.includes("src/panel-a.test.ts > renders the panel"));
    assert.ok(outcome.result.text.includes("src/panel-b.test.ts > renders the panel"));
    assert.ok(outcome.result.text.includes(`expected 'a' to be 'A'`));
    assert.ok(outcome.result.text.includes(`expected 'b' to be 'B'`));
  });

  test("a failed report under a zero shell exit is never rendered as success", () => {
    const outcome = renderNormalizedResult(
      input({ record: failingRecord(), originalText: FAILING, execution: exit(0) }),
    );
    assert.equal(outcome.kind, "rendered");
    if (outcome.kind !== "rendered") {
      throw new Error("unreachable");
    }
    assert.match(outcome.result.text, /^Execution: SUCCESS \(exit 0\)$/m);
    assert.match(outcome.result.text, /reported status: FAILED \(5 failed\)/);
    assert.match(outcome.result.text, /^Current failures \(5\):$/m);
    assert.doesNotMatch(outcome.result.text, /reported status: PASSED/);
  });

  test("an unknown exit code stays unknown", () => {
    const unknown: ExecutionOutcome = { executed: true, status: "unknown" };
    const outcome = renderNormalizedResult(
      input({ record: failingRecord(), originalText: FAILING, execution: unknown }),
    );
    assert.equal(outcome.kind, "rendered");
    if (outcome.kind !== "rendered") {
      throw new Error("unreachable");
    }
    assert.match(outcome.result.text, /^Execution: UNKNOWN \(exit status unknown\)$/m);
    assert.equal(outcome.result.execution.exitCode, undefined);
  });

  test("a non-exhaustive capture states the limit and claims no totals", () => {
    const outcome = renderNormalizedResult(
      input({ record: failingRecord(), originalText: FAILING, completeness: "partial", exhaustive: false }),
    );
    assert.equal(outcome.kind, "rendered");
    if (outcome.kind !== "rendered") {
      throw new Error("unreachable");
    }
    assert.match(outcome.result.text, /^Partial: capture is partial; totals are not exhaustive\.$/m);
    assert.doesNotMatch(outcome.result.text, /\b\d+ total\b/);
    assert.match(outcome.result.text, /^Current failures \(5\):$/m);
    assert.equal(outcome.result.completeness, "partial");
    assert.ok(outcome.result.limitations.length > 0);
  });

  test("a recall reference is stated when one exists", () => {
    const recall: RecallReference = { id: "R042" };
    const outcome = renderNormalizedResult(input({ record: failingRecord(), originalText: FAILING, recall }));
    assert.equal(outcome.kind, "rendered");
    if (outcome.kind !== "rendered") {
      throw new Error("unreachable");
    }
    assert.match(outcome.result.text, /^Recall: R042 for the exact captured output\.$/m);
    assert.deepEqual(outcome.result.recall, { id: "R042" });
  });

  test("a report that is already compact is not rendered at a loss", () => {
    const passing = record(parseVitestReport({ outputText: PASSING, hint: { words: ["vitest"] } }));
    const outcome = renderNormalizedResult(
      input({ record: passing, originalText: PASSING, execution: exit(0) }),
    );
    assert.equal(outcome.kind, "rejected");
    if (outcome.kind !== "rejected") {
      throw new Error("unreachable");
    }
    assert.equal(outcome.reason, "not-smaller-than-original");
  });
});

describe("renderNormalizedResult: git reports", () => {
  test("git output that is already minimal is returned as the original", () => {
    const source = record(parseGitLog({ outputText: LOG_8, hint: { words: ["git", "log", "--oneline", "-8"] } }));
    const outcome = renderNormalizedResult(input({ record: source, originalText: LOG_8, execution: exit(0) }));
    assert.equal(outcome.kind, "rejected");
    if (outcome.kind !== "rejected") {
      throw new Error("unreachable");
    }
    assert.equal(outcome.reason, "not-smaller-than-original");
  });

  test("git status output that is already minimal is returned as the original", () => {
    const source = record(parseGitStatus({ outputText: STATUS, hint: { words: ["git", "status", "--short"] } }));
    const outcome = renderNormalizedResult(input({ record: source, originalText: STATUS, execution: exit(0) }));
    assert.equal(outcome.kind, "rejected");
  });
});

describe("buildLabeledText: git reports", () => {
  test("git log keeps every commit id, subject and their order", () => {
    const source = record(parseGitLog({ outputText: LOG_8, hint: { words: ["git", "log", "--oneline", "-8"] } }));
    const text = buildLabeledText(source, { execution: exit(0), completeness: "complete", exhaustive: true });
    assert.match(text, /^Execution: SUCCESS \(exit 0\)$/m);
    assert.match(text, /^Current: 8 commits \(requested window 8\)\.$/m);
    let previous = -1;
    for (const commit of source.commits) {
      const index = text.indexOf(`${commit.id} ${commit.subject}`);
      assert.ok(index > previous, `commit ${commit.id} must appear in order`);
      previous = index;
    }
  });

  test("git status keeps path and staged/unstaged state", () => {
    const source = record(parseGitStatus({ outputText: STATUS, hint: { words: ["git", "status", "--short"] } }));
    const text = buildLabeledText(source, { execution: exit(0), completeness: "complete", exhaustive: true });
    assert.match(text, /^Execution: SUCCESS \(exit 0\)$/m);
    assert.match(text, /^Current: 7 entries: 3 staged, 4 unstaged, 1 untracked, 1 renamed\.$/m);
    for (const entry of source.entries) {
      const line = `${entry.index}${entry.worktree} ${entry.path}`;
      assert.ok(text.includes(line), `entry "${line}" must be preserved`);
    }
    assert.ok(text.includes("renamed.txt (from file2.txt)"));
  });

  test("a branch line is stated", () => {
    const sb = fixture("git/status-sb.txt");
    const source = record(parseGitStatus({ outputText: sb, hint: { words: ["git", "status", "-sb"] } }));
    const text = buildLabeledText(source, { execution: exit(0), completeness: "complete", exhaustive: true });
    assert.match(text, /branch main/);
    assert.match(text, /^Current: 7 entries: /m);
  });
});

describe("renderNormalizedResult: exact search and compiler diagnostics", () => {
  const searchRecord = () => record(parseExactSearch({ outputText: SEARCH, hint: { words: ["rg", "--vimgrep"] } }));
  const tscRecord = () =>
    record(parseTypeScriptDiagnostics({ outputText: TSC_ERRORS, hint: { words: ["tsc"] }, exitCode: 1 }));

  test("a search rendering states the match totals and keeps every match with its column", () => {
    const source = searchRecord();
    const text = buildLabeledText(source, { execution: exit(0), completeness: "complete", exhaustive: true });
    assert.match(text, /^Current: 3 matches in 2 files\.$/m);
    for (const match of source.matches) {
      assert.ok(text.includes(`  ${match.path}:${match.line}:${match.column}:${match.text}`));
    }
    const outcome = renderNormalizedResult(input({ record: source, originalText: SEARCH, execution: exit(0) }));
    assert.equal(outcome.kind, "rejected");
    if (outcome.kind !== "rejected") {
      throw new Error("unreachable");
    }
    assert.equal(outcome.reason, "not-smaller-than-original");
  });

  test("an empty search is rendered as an honest zero", () => {
    const source = record(parseExactSearch({ outputText: "", hint: { words: ["rg"] }, exitCode: 1 }));
    const text = buildLabeledText(source, { execution: exit(1), completeness: "complete", exhaustive: true });
    assert.match(text, /^Current: 0 matches in 0 files\.$/m);
    assert.match(text, /^Evidence: no matches were reported\.$/m);
  });

  test("a compiler rendering states the error count and every exact identifier and message", () => {
    const source = tscRecord();
    const text = buildLabeledText(source, { execution: exit(1), completeness: "complete", exhaustive: true });
    assert.match(text, /^Current: errors 3\.$/m);
    for (const diagnostic of source.diagnostics) {
      assert.ok(text.includes(diagnostic.id));
      assert.ok(text.includes(diagnostic.message));
    }
    const outcome = renderNormalizedResult(input({ record: source, originalText: TSC_ERRORS }));
    assert.equal(outcome.kind, "rejected");
  });

  test("a non-exhaustive compiler rendering claims no totals", () => {
    const source = tscRecord();
    const text = buildLabeledText(source, { execution: exit(1), completeness: "partial", exhaustive: false });
    assert.match(text, /^Partial: capture is partial; totals are not exhaustive\.$/m);
    assert.doesNotMatch(text, /^Current:/m);
    assert.doesNotMatch(text, /\berrors \d+\b/);
    assert.ok(text.includes("a.ts(2,3) TS2322"));
  });

  test("a node:test TAP report renders its counts and keeps its exact failing test", () => {
    const source = record(parseJsTestReport({ outputText: TAP_MIXED, hint: { words: ["node", "--test"] } }));
    const outcome = renderNormalizedResult(input({ record: source, originalText: TAP_MIXED }));
    assert.equal(outcome.kind, "rendered");
    if (outcome.kind !== "rendered") {
      throw new Error("unreachable");
    }
    assert.match(outcome.result.text, /^Current: tests 4 total, 1 passed, 1 failed, 1 skipped, 1 todo\.$/m);
    assert.match(outcome.result.text, /node:test TAP report recognized/);
    assert.ok(outcome.result.text.includes("/workspace/tap/sum.test.mjs > subtracts"));
    assert.ok(outcome.result.text.length < TAP_MIXED.length);
  });
});
