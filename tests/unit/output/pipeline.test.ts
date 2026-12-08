import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { shapeBashResult, type ShapeBashInput } from "../../../lib/output/pipeline.ts";
import { fixture } from "./support.ts";

const FAILING = fixture("vitest/failing-5-of-100.txt");
const PASSING = fixture("vitest/passing.txt");
const LOG_8 = fixture("git/log-oneline-8.txt");
const STATUS = fixture("git/status-short.txt");

function shape(overrides: Partial<ShapeBashInput> & Pick<ShapeBashInput, "command" | "outputText">) {
  return shapeBashResult({
    exitCode: 0,
    captureLevel: "host-received",
    completeness: "complete",
    isError: false,
    ...overrides,
  });
}

describe("shapeBashResult: adapted standalone commands", () => {
  test("a large failing test report is rendered with both states and every failure", () => {
    const outcome = shape({ command: "npx vitest run", outputText: FAILING, exitCode: 1, isError: true });
    assert.equal(outcome.strategy, "rendered");
    assert.equal(outcome.reason, "rendered");
    assert.match(outcome.text, /^Execution: FAILED \(exit 1\)$/m);
    assert.match(outcome.text, /^Result: FULL — vitest 5\.1\.2 report recognized/m);
    assert.match(outcome.text, /^Current: tests 100 total, 95 passed, 5 failed, 0 skipped, 0 todo; test files 5 total, 0 passed, 5 failed\.$/m);
    for (const id of [
      "src/suite-1.test.ts > case 1-07 rejects expired sessions",
      "src/suite-2.test.ts > case 2-13 compares records",
      "src/suite-3.test.ts > case 3-09 throws on invalid input",
      "src/suite-4.test.ts > case 4-02 builds the greeting",
      "src/suite-5.test.ts > case 5-18 resolves the token",
    ]) {
      assert.ok(outcome.text.includes(id), `missing failure id ${id}`);
    }
    assert.ok(outcome.text.includes("AssertionError: expected 200 to be 401 // Object.is equality"));
    assert.ok(outcome.text.length < FAILING.length);
  });

  test("a failing report under shell exit 0 is rendered with the report status, not as success", () => {
    const outcome = shape({ command: "vitest run", outputText: FAILING, exitCode: 0 });
    assert.equal(outcome.strategy, "rendered");
    assert.match(outcome.text, /^Execution: SUCCESS \(exit 0\)$/m);
    assert.match(outcome.text, /reported status: FAILED \(5 failed\)/);
    assert.doesNotMatch(outcome.text, /reported status: PASSED/);
  });

  test("an all-passing report is already compact, so the original text is returned", () => {
    const outcome = shape({ command: "npx vitest run", outputText: PASSING });
    assert.equal(outcome.strategy, "original");
    assert.equal(outcome.reason, "not-smaller-than-original");
    assert.equal(outcome.text, PASSING);
  });

  test("git log output is already minimal, so the original text is returned", () => {
    const outcome = shape({ command: "git log --oneline -8", outputText: LOG_8 });
    assert.equal(outcome.strategy, "original");
    assert.equal(outcome.reason, "not-smaller-than-original");
    assert.equal(outcome.text, LOG_8);
  });

  test("git status output is already minimal, so the original text is returned", () => {
    const outcome = shape({ command: "git status --short", outputText: STATUS });
    assert.equal(outcome.strategy, "original");
    assert.equal(outcome.text, STATUS);
  });

  test("a recall reference reaches the rendered text", () => {
    const outcome = shape({ command: "npx vitest run", outputText: FAILING, exitCode: 1, recallId: "R042" });
    assert.equal(outcome.strategy, "rendered");
    assert.match(outcome.text, /^Recall: R042 for the exact captured output\.$/m);
  });
});

describe("shapeBashResult: execution state", () => {
  test("an unknown exit code stays unknown", () => {
    const outcome = shape({ command: "npx vitest run", outputText: FAILING, exitCode: undefined, isError: true });
    assert.equal(outcome.strategy, "rendered");
    assert.match(outcome.text, /^Execution: UNKNOWN \(exit status unknown\)$/m);
    assert.doesNotMatch(outcome.text, /exit 0/);
  });

  test("a partial capture is labeled partial and claims no exhaustive totals", () => {
    const outcome = shape({
      command: "npx vitest run",
      outputText: FAILING,
      exitCode: 1,
      captureLevel: "partial",
      completeness: "partial",
      isError: true,
    });
    assert.equal(outcome.strategy, "rendered");
    assert.match(outcome.text, /^Partial: /m);
    assert.doesNotMatch(outcome.text, /\b\d+ total\b/);
    assert.match(outcome.text, /src\/suite-1\.test\.ts > case 1-07 rejects expired sessions/);
  });

  test("an unknown completeness is treated as a limitation, never as complete", () => {
    const outcome = shape({ command: "npx vitest run", outputText: FAILING, exitCode: 1, completeness: "unknown" });
    assert.equal(outcome.strategy, "rendered");
    assert.doesNotMatch(outcome.text, /\b\d+ total\b/);
  });
});

describe("shapeBashResult: fallbacks", () => {
  test("a mixed list stays original in this slice", () => {
    const command = "npm test; git status --short";
    const outcome = shape({ command, outputText: FAILING, exitCode: 0 });
    assert.equal(outcome.strategy, "original");
    assert.equal(outcome.reason, "shape:list");
    assert.equal(outcome.text, FAILING);
  });

  test("a pipeline stays original", () => {
    const outcome = shape({ command: "rg -n 'timeout' src | head -20", outputText: "src/a.ts:1:timeout\n" });
    assert.equal(outcome.strategy, "original");
    assert.equal(outcome.reason, "shape:pipeline");
  });

  test("a redirection stays opaque and original", () => {
    const command = "npm test > test.log 2>&1; tail -80 test.log";
    const outcome = shape({ command, outputText: FAILING });
    assert.equal(outcome.strategy, "original");
    assert.equal(outcome.reason, "shape:opaque");
  });

  test("a mixed script stays original", () => {
    const outcome = shape({ command: "npm test; rg -n x src | head -3", outputText: FAILING });
    assert.equal(outcome.strategy, "original");
    assert.equal(outcome.reason, "shape:mixed");
  });

  test("a simple command without a matching adapter stays original", () => {
    const outcome = shape({ command: "ls -la", outputText: "total 0\n" });
    assert.equal(outcome.strategy, "original");
    assert.equal(outcome.reason, "command-not-adapted");
  });

  test("an unadapted test runner is not guessed", () => {
    const outcome = shape({ command: "npm test", outputText: FAILING, exitCode: 1 });
    assert.equal(outcome.strategy, "original");
    assert.equal(outcome.reason, "command-not-adapted");
  });

  test("unrecognized output is returned byte identical", () => {
    const output = "some runner output\nthat is not a report\n";
    const outcome = shape({ command: "npx vitest run", outputText: output, exitCode: 1 });
    assert.equal(outcome.strategy, "original");
    assert.match(outcome.reason, /^adapter-not-recognized: /);
    assert.equal(outcome.text, output);
  });

  test("empty output is returned unchanged", () => {
    const outcome = shape({ command: "npx vitest run", outputText: "" });
    assert.equal(outcome.strategy, "original");
    assert.equal(outcome.reason, "empty-output");
    assert.equal(outcome.text, "");
  });

  test("a capture level of none keeps the original text", () => {
    const outcome = shape({ command: "npx vitest run", outputText: FAILING, captureLevel: "none" });
    assert.equal(outcome.strategy, "original");
    assert.equal(outcome.reason, "capture:none");
    assert.equal(outcome.text, FAILING);
  });

  test("every original fallback preserves the text byte for byte", () => {
    const cases: ShapeBashInput[] = [
      { command: "npm test; git status --short", outputText: FAILING, exitCode: 0, captureLevel: "host-received", completeness: "complete", isError: false },
      { command: "git log --oneline -8", outputText: LOG_8, exitCode: 0, captureLevel: "host-received", completeness: "complete", isError: false },
      { command: "npx vitest run", outputText: PASSING, exitCode: 0, captureLevel: "host-received", completeness: "complete", isError: false },
      { command: "ls", outputText: "x\n", exitCode: 0, captureLevel: "host-received", completeness: "complete", isError: false },
    ];
    for (const input of cases) {
      const outcome = shapeBashResult(input);
      assert.equal(outcome.strategy, "original");
      assert.equal(outcome.text, input.outputText);
    }
  });
});
