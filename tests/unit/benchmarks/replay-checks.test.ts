import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { checkReplay, type Violation } from "../../../benchmarks/replay/checks.ts";
import type { ReplayCase, ReplayObservation } from "../../../benchmarks/replay/types.ts";

/**
 * The replay invariant checker must catch every broken case, not only the shapes that happen to
 * appear in the corpus. Each test breaks exactly one promise and asserts the matching violation,
 * so a checker that silently passes everything cannot survive this file.
 */

const CASE: ReplayCase = {
  id: "unit-rendered-vitest",
  command: "npx vitest run",
  origin: "synthetic",
  output: {
    kind: "inline",
    text: [
      " RUN  v5.1.2 /workspace",
      " FAIL  src/session.test.ts > rejects expired sessions",
      "AssertionError: expected 200 to be 401",
      " Tests  1 failed | 3 passed (4)",
    ].join("\n"),
  },
  exitCode: 1,
  captureLevel: "host-received",
  completeness: "complete",
  isError: true,
  expect: {
    rendered: true,
    status: "failure",
    counts: { tests: { total: 4, passed: 3, failed: 1, skipped: 0, todo: 0 } },
    failures: [{ name: "rejects expired sessions", diagnostic: "AssertionError: expected 200 to be 401" }],
  },
  note: "unit fixture",
};

function validObservation(): ReplayObservation {
  return {
    strategy: "rendered",
    text: [
      "Execution: FAILED (exit 1)",
      "Result: FULL — vitest 5.1.2 report recognized (format-recognized, not an observed test-process exit); capture complete; reported status: FAILED (1 failed).",
      "Current: tests 4 total, 3 passed, 1 failed, 0 skipped, 0 todo.",
      "Current failures (1):",
      "src/session.test.ts > rejects expired sessions",
      "AssertionError: expected 200 to be 401",
      "Recall: none (captured output not stored).",
    ].join("\n"),
    original: CASE.output.kind === "inline" ? CASE.output.text : "",
    exitCode: 1,
    completeness: "complete",
    executionStatus: "failure",
    shownRecallIds: [],
    storedOutput: {},
  };
}

function violationsOf(observation: ReplayObservation): readonly Violation[] {
  return checkReplay(CASE, observation);
}

describe("replay invariants: the valid observation passes", () => {
  it("returns no violation for a correct rendering", () => {
    assert.deepEqual(violationsOf(validObservation()), []);
  });

  it("returns no violation for an opaque original that is passed through byte for byte", () => {
    const opaque: ReplayCase = {
      ...CASE,
      id: "unit-opaque",
      command: "npm test | tail -20",
      expect: { rendered: false, unchangedOutput: true },
    };
    const original = "RUN v5.1.2\nFAIL src/a.test.ts\n";
    const observation: ReplayObservation = {
      ...validObservation(),
      strategy: "original",
      text: original,
      original,
      shownRecallIds: [],
    };
    assert.deepEqual(checkReplay(opaque, observation), []);
  });
});

describe("replay invariants: each broken case is caught", () => {
  it("catches an entry point that changed opaque output", () => {
    const opaque: ReplayCase = { ...CASE, id: "unit-opaque-altered", command: "false | true", expect: { unchangedOutput: true } };
    const observation: ReplayObservation = { ...validObservation(), strategy: "original", text: "success", original: "false" };
    assert.ok(checkReplay(opaque, observation).includes("altered-opaque-output"));
  });

  it("catches a lost exit state", () => {
    const observation = { ...validObservation(), text: validObservation().text.replace("Execution: FAILED (exit 1)", "") };
    assert.ok(violationsOf(observation).includes("lost-exit-state"));
  });

  it("catches an unknown exit that was turned into success", () => {
    const timedOut: ReplayCase = { ...CASE, id: "unit-timeout", exitCode: undefined, expect: { rendered: true, status: "unknown" } };
    const observation: ReplayObservation = {
      ...validObservation(),
      text: validObservation().text.replace("Execution: FAILED (exit 1)", "Execution: SUCCESS (exit 0)"),
      exitCode: undefined,
      executionStatus: "success",
    };
    assert.ok(checkReplay(timedOut, observation).includes("unknown-exit-turned-success"));
  });

  it("catches a failing test that disappeared from the rendering", () => {
    const observation = {
      ...validObservation(),
      text: validObservation().text.replace("src/session.test.ts > rejects expired sessions", ""),
    };
    assert.ok(violationsOf(observation).includes("lost-failure"));
  });

  it("catches a lost diagnostic while the failure name survives", () => {
    const observation = {
      ...validObservation(),
      text: validObservation().text.replace("AssertionError: expected 200 to be 401", "assertion failed"),
    };
    assert.ok(violationsOf(observation).includes("lost-diagnostic"));
  });

  it("catches wrong counts", () => {
    const observation = {
      ...validObservation(),
      text: validObservation().text.replace("tests 4 total, 3 passed, 1 failed, 0 skipped, 0 todo", "tests 3 total, 2 passed, 1 failed, 0 skipped, 0 todo"),
    };
    assert.ok(violationsOf(observation).includes("wrong-counts"));
  });

  it("catches exhaustive totals claimed by a partial capture", () => {
    const partial: ReplayCase = { ...CASE, id: "unit-partial", completeness: "partial", expect: { rendered: true, omitCounts: true } };
    const observation: ReplayObservation = { ...validObservation(), completeness: "partial" };
    assert.ok(checkReplay(partial, observation).includes("claimed-exhaustive-totals"));
  });

  it("catches a recall reference shown when nothing was stored", () => {
    const observation: ReplayObservation = {
      ...validObservation(),
      text: `${validObservation().text}\nRecall: Rabcdef-001 for the exact captured output.`,
      shownRecallIds: ["Rabcdef-001"],
      storedOutput: {},
    };
    assert.ok(violationsOf(observation).includes("phantom-recall-reference"));
  });

  it("catches a recovery whose bytes do not match the stored output", () => {
    const truncated: ReplayCase = {
      ...CASE,
      id: "unit-truncated",
      expect: {
        rendered: true,
        recallReference: true,
        displayOmitted: { lines: 10, bytes: 200, totalLines: 30, totalBytes: 900 },
        lastLineRecoverable: true,
      },
    };
    const observation: ReplayObservation = {
      ...validObservation(),
      text: `${validObservation().text}\nRecall: Rabcdef-001 — display omitted 10 of 30 lines (200 of 900 bytes)`,
      shownRecallIds: ["Rabcdef-001"],
      storedOutput: { "Rabcdef-001": "line one\nline two" },
      recovered: { number: 1, text: "line two!", totalLines: 1 },
      omittedReport: { lines: 10, bytes: 200, totalLines: 30, totalBytes: 900 },
    };
    assert.ok(checkReplay(truncated, observation).includes("recall-bytes-mismatch"));
  });

  it("catches a display omission that was never reported", () => {
    const truncated: ReplayCase = {
      ...CASE,
      id: "unit-truncated-missing",
      expect: { displayOmitted: { lines: 10, bytes: 200, totalLines: 30, totalBytes: 900 } },
    };
    const observation: ReplayObservation = { ...validObservation() };
    assert.ok(checkReplay(truncated, observation).includes("display-omission-missing"));
  });

  it("catches a shape that was expected but not produced, and one that was not expected", () => {
    const expectedRendered: ReplayCase = { ...CASE, id: "unit-expect-rendered", expect: { rendered: true } };
    const originalObservation: ReplayObservation = { ...validObservation(), strategy: "original" };
    assert.ok(checkReplay(expectedRendered, originalObservation).includes("expected-rendering-missing"));

    const expectedOriginal: ReplayCase = { ...CASE, id: "unit-expect-original", command: "npm test; echo done", output: { kind: "inline", text: "x" }, expect: { rendered: false } };
    assert.ok(checkReplay(expectedOriginal, validObservation()).includes("unexpected-rendering"));
  });
});
