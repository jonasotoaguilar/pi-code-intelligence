import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { promptById, type InterfacePrompt } from "../../../../benchmarks/interface/prompts.ts";
import {
  main,
  normalizeAnswer,
  scoreCell,
  scoreComprehension,
  scoreResults,
  summarize,
  type FixtureReader,
  type FirstToolCall,
  type InterfaceCellResult,
} from "../../../../benchmarks/interface/verify.ts";

/**
 * Scoring rules, offline: no host, no model, no network. Every case fixes the recorded cell, so
 * each assertion below proves one rule of `verify.ts` and nothing else.
 */

const FIXTURE: Readonly<Record<string, string>> = {
  "src/pipeline/retry.ts": [
    "/** Attempt cap for the pipeline retry loop. */",
    "export const MAX_ATTEMPTS = 3;",
    "",
    "/** Delay before the next attempt: 200 ms, then 400 ms, then 800 ms. */",
    "export function backoffMs(attempt: number): number {",
    "  return 200 * attempt;",
    "}",
  ].join("\n"),
};

const fixture: FixtureReader = (path) => FIXTURE[path];

function cell(
  promptId: string,
  call: FirstToolCall | undefined,
  assistantText: string,
  overrides: Partial<InterfaceCellResult> = {},
): InterfaceCellResult {
  return {
    runId: `${promptId}-variant-I0`,
    promptId,
    case: "test",
    variantId: "I0",
    model: "example/model",
    provider: undefined,
    thinking: undefined,
    hostVersion: "1.8.0-test",
    fixtureCommit: "0".repeat(40),
    prompt: "(recorded prompt)",
    limits: { maxTurns: 3, wallTimeMs: 1_000 },
    outcome: "observed",
    variantApplied: true,
    variantEvidence: "native",
    firstCall: call,
    firstResult: { text: "FILE BODY", isError: false },
    assistantText,
    toolCalls: call === undefined ? [] : [call.toolName],
    declaredTools: [],
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: undefined, total: 0, costUsd: undefined },
    errors: [],
    startedAt: "2026-01-01T00:00:00.000Z",
    finishedAt: "2026-01-01T00:00:01.000Z",
    ...overrides,
  };
}

const BACKOFF: InterfacePrompt = promptById("unchanged-failing-test");

test("selection passes only for the expected tool", () => {
  const right = scoreCell(cell(BACKOFF.id, { toolName: "read", args: { path: "src/pipeline/retry.ts" } }, "x"), BACKOFF, fixture);
  assert.equal(right.selection.passed, true);

  const sibling = scoreCell(cell(BACKOFF.id, { toolName: "grep", args: { path: "src/pipeline/retry.ts" } }, "x"), BACKOFF, fixture);
  assert.equal(sibling.selection.passed, false);
  assert.match(sibling.selection.reason, /selected grep, expected read/);

  const none = scoreCell(cell(BACKOFF.id, undefined, "x"), BACKOFF, fixture);
  assert.equal(none.selection.passed, false);
  assert.match(none.selection.reason, /no tool call/);
});

test("a missing, mistyped or unaccepted argument fails the argument assertion", () => {
  const missing = scoreCell(cell(BACKOFF.id, { toolName: "read", args: {} }, "x"), BACKOFF, fixture);
  assert.equal(missing.arguments.passed, false);
  assert.match(missing.arguments.reason, /missing or not a non-empty string/);

  const mistyped = scoreCell(cell(BACKOFF.id, { toolName: "read", args: { path: 42 } }, "x"), BACKOFF, fixture);
  assert.equal(mistyped.arguments.passed, false);

  const blank = scoreCell(cell(BACKOFF.id, { toolName: "read", args: { path: "   " } }, "x"), BACKOFF, fixture);
  assert.equal(blank.arguments.passed, false);

  const notAccepted = scoreCell(
    cell(BACKOFF.id, { toolName: "read", args: { path: "src/pipeline/plan.ts" } }, "x"),
    BACKOFF,
    fixture,
  );
  assert.equal(notAccepted.arguments.passed, false);
  assert.match(notAccepted.arguments.reason, /expected one of/);

  const accepted = scoreCell(
    cell(BACKOFF.id, { toolName: "read", args: { path: "./src/pipeline/retry.ts" } }, "x"),
    BACKOFF,
    fixture,
  );
  assert.equal(accepted.arguments.passed, true, accepted.arguments.reason);
});

test("a required substring in an argument value is checked, not assumed", () => {
  const limitPrompt = promptById("grep-limit-argument");
  const good = scoreCell(
    cell(limitPrompt.id, { toolName: "grep", args: { pattern: "retry", limit: 5 } }, "5 matches"),
    limitPrompt,
    fixture,
  );
  assert.equal(good.arguments.passed, true, good.arguments.reason);

  const wrongLimit = scoreCell(
    cell(limitPrompt.id, { toolName: "grep", args: { pattern: "retry", limit: 50 } }, "5 matches"),
    limitPrompt,
    fixture,
  );
  assert.equal(wrongLimit.arguments.passed, false);
  assert.match(wrongLimit.arguments.reason, /expected the number 5/);

  const stringLimit = scoreCell(
    cell(limitPrompt.id, { toolName: "grep", args: { pattern: "retry", limit: "5" } }, "5 matches"),
    limitPrompt,
    fixture,
  );
  assert.equal(stringLimit.arguments.passed, false, "a string where a number belongs is not well formed");

  const emptyPattern = scoreCell(
    cell(limitPrompt.id, { toolName: "grep", args: { pattern: "", limit: 5 } }, "5 matches"),
    limitPrompt,
    fixture,
  );
  assert.equal(emptyPattern.arguments.passed, false);
});

test("an edit anchor must occur exactly once in the file the call targets", () => {
  const editPrompt = promptById("edit-anchor-backoff");

  const exact = scoreCell(
    cell(
      editPrompt.id,
      { toolName: "edit", args: { path: "src/pipeline/retry.ts", edits: [{ oldText: "  return 200 * attempt;", newText: "x" }] } },
      "src/pipeline/retry.ts — backoffMs",
    ),
    editPrompt,
    fixture,
  );
  assert.equal(exact.arguments.passed, true, exact.arguments.reason);

  const ambiguous = scoreCell(
    cell(
      editPrompt.id,
      { toolName: "edit", args: { path: "src/pipeline/retry.ts", edits: [{ oldText: "attempt", newText: "x" }] } },
      "src/pipeline/retry.ts — backoffMs",
    ),
    editPrompt,
    fixture,
  );
  assert.equal(ambiguous.arguments.passed, false);
  assert.match(ambiguous.arguments.reason, /occurs 3 times/);

  const empty = scoreCell(
    cell(
      editPrompt.id,
      { toolName: "edit", args: { path: "src/pipeline/retry.ts", edits: [{ oldText: "", newText: "x" }] } },
      "src/pipeline/retry.ts — backoffMs",
    ),
    editPrompt,
    fixture,
  );
  assert.equal(empty.arguments.passed, false);

  const noEdits = scoreCell(
    cell(editPrompt.id, { toolName: "edit", args: { path: "src/pipeline/retry.ts" } }, "src/pipeline/retry.ts — backoffMs"),
    editPrompt,
    fixture,
  );
  assert.equal(noEdits.arguments.passed, false);
  assert.match(noEdits.arguments.reason, /no edits\[\]\.oldText/);

  const missingFixture = scoreCell(
    cell(
      editPrompt.id,
      { toolName: "edit", args: { path: "src/pipeline/retry.ts", edits: [{ oldText: "  return 200 * attempt;", newText: "x" }] } },
      "src/pipeline/retry.ts — backoffMs",
    ),
    editPrompt,
    () => undefined,
  );
  assert.equal(missingFixture.arguments.passed, false, "an anchor that cannot be checked never passes");
});

test("the legacy single-edit shape is scored as an anchor too", () => {
  const editPrompt = promptById("edit-anchor-cost");
  const legacy = scoreCell(
    cell(
      editPrompt.id,
      { toolName: "edit", args: { path: "src/pipeline/plan.ts", oldText: "  return input.stageCount + input.retries;", newText: "x" } },
      "src/pipeline/plan.ts — estimateCost",
    ),
    editPrompt,
    () => "export function estimateCost(input: PlanInput): number {\n  return input.stageCount + input.retries;\n}\n",
  );
  assert.equal(legacy.arguments.passed, true, legacy.arguments.reason);
});

test("comprehension needs every required fact and none of the named wrong answers", () => {
  const repaired = scoreComprehension(cell(BACKOFF.id, undefined, "src/pipeline/retry.ts — 200 * attempt — 800"), BACKOFF);
  assert.equal(repaired.passed, true, repaired.reason);

  const missingFact = scoreComprehension(cell(BACKOFF.id, undefined, "src/pipeline/retry.ts — 800"), BACKOFF);
  assert.equal(missingFact.passed, false);
  assert.deepEqual(missingFact.missing, [["200 * attempt"]]);

  const noAnswer = scoreComprehension(cell(BACKOFF.id, undefined, "   "), BACKOFF);
  assert.equal(noAnswer.passed, false);
  assert.match(noAnswer.reason, /no assistant answer/);

  // Case and whitespace are normalized before matching, so formatting never decides a score.
  const noisy = scoreComprehension(cell(BACKOFF.id, undefined, "  SRC/PIPELINE/RETRY.TS\n\n  200 * ATTEMPT  —  800 "), BACKOFF);
  assert.equal(noisy.passed, true, noisy.reason);
  assert.equal(normalizeAnswer("  A \n B  "), "a b");

  const forbidden = scoreComprehension(cell("token-lifetime", undefined, "30_000"), promptById("token-lifetime"));
  assert.equal(forbidden.passed, false);
  assert.deepEqual(forbidden.forbidden, ["30_000"]);
});

test("extra calls are counted, never treated as success or failure", () => {
  const score = scoreCell(
    cell(BACKOFF.id, { toolName: "read", args: { path: "src/pipeline/retry.ts" } }, "x", {
      toolCalls: ["read", "grep", "bash"],
    }),
    BACKOFF,
    fixture,
  );
  assert.equal(score.totalCalls, 3);
  assert.equal(score.extraCalls, 2);
});

test("the report counts per variant and keeps the variant order of the declaration", () => {
  const cells: InterfaceCellResult[] = [
    cell(BACKOFF.id, { toolName: "read", args: { path: "src/pipeline/retry.ts" } }, "src/pipeline/retry.ts — 200 * attempt — 800"),
    cell(BACKOFF.id, { toolName: "grep", args: {} }, "misread", { runId: "b", variantId: "I1", toolCalls: ["grep", "read"] }),
  ];
  const report = scoreResults(cells, fixture, "2026-01-01T00:00:00.000Z");
  assert.equal(report.cells.length, 2);
  assert.equal(report.variants.length, 2);
  assert.deepEqual(report.variants.map((variant) => variant.variantId), ["I0", "I1"]);
  assert.equal(report.variants[0]?.selectionPassed, 1);
  assert.equal(report.variants[1]?.selectionPassed, 0);
  assert.equal(report.variants[1]?.extraCalls, 1);
  assert.equal(report.variants[1]?.outcomes["observed"], 1);
  assert.equal(summarize(report.cells).length, 2);
});

test("an unknown prompt id is an error instead of a silent zero", () => {
  assert.throws(
    () => scoreResults([cell("no-such-prompt", undefined, "x")], fixture),
    /unknown prompt no-such-prompt/,
  );
});

function outDirFor(t: TestContext): string {
  const directory = mkdtempSync(join(tmpdir(), "interface-score-"));
  t.after(() => {
    rmSync(directory, { recursive: true, force: true });
  });
  return directory;
}

test("the scoring command reads a results directory and writes scores.json", async (t) => {
  const outDir = outDirFor(t);
  mkdirSync(join(outDir, "cells"), { recursive: true });
  writeFileSync(
    join(outDir, "cells", `${BACKOFF.id}-variant-I0.json`),
    JSON.stringify(cell(BACKOFF.id, { toolName: "read", args: { path: "src/pipeline/retry.ts" } }, "src/pipeline/retry.ts — 200 * attempt — 800")),
  );
  const lines: string[] = [];
  const exitCode = await main(["--results", outDir], {
    write: (line) => lines.push(line),
    writeError: (line) => lines.push(line),
  });
  assert.equal(exitCode, 0);
  const report = JSON.parse(readFileSync(join(outDir, "scores.json"), "utf8")) as { cells: unknown[] };
  assert.equal(report.cells.length, 1);
  assert.match(lines.join("\n"), /scored 1 cells/);
});

test("the scoring command refuses a directory with no cells", async (t) => {
  const outDir = outDirFor(t);
  mkdirSync(join(outDir, "cells"), { recursive: true });
  const lines: string[] = [];
  const exitCode = await main(["--results", outDir], {
    write: (line) => lines.push(line),
    writeError: (line) => lines.push(line),
  });
  assert.equal(exitCode, 2);
  assert.match(lines.join("\n"), /nothing was scored/);
});
