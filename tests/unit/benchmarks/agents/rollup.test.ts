import assert from "node:assert/strict";
import { test } from "node:test";

import { rollupByTierAndFront } from "../../../../benchmarks/agents/rollup.ts";
import type { CellResult } from "../../../../benchmarks/agents/types.ts";

function cell(overrides: Partial<CellResult> & { taskId: string }): CellResult {
  return {
    runId: "run",
    taskClass: "docs-question",
    armId: "K0",
    armFeatures: { explore: true, recall: false, outputShaping: false },
    model: "model",
    provider: undefined,
    thinking: undefined,
    hostVersion: "1.8.0",
    fixtureCommit: "abc",
    prompt: "p",
    limits: { maxTurns: 10, wallTimeMs: 1000 },
    startedAt: "2026-12-12T00:00:00.000Z",
    finishedAt: "2026-12-12T00:00:01.000Z",
    outcome: "verified-pass",
    metrics: {
      turns: 4,
      directToolCalls: 4,
      nestedToolCalls: 0,
      backendCalls: 1,
      commandExecutions: 1,
      wallTimeMs: 1000,
      indexPrepMs: 0,
      toolCallsByName: { bash: 2, explore: 1 },
      usage: { input: 100, output: 10, cacheRead: 50, cacheWrite: 0, reasoning: 5, total: 165, costUsd: 0.001 },
    },
    verifier: { passed: true, failures: [], output: "" },
    errors: [],
    ...overrides,
  } as CellResult;
}

test("cells are summed per tier and per front, and the totals add up to the run", () => {
  const cells = [
    cell({ taskId: "s1", tier: "small", front: "exploration" }),
    cell({ taskId: "s2", tier: "small", front: "exploration", outcome: "verified-fail" }),
    cell({ taskId: "m1", tier: "medium", front: "implementation" }),
  ];
  const rollup = rollupByTierAndFront(cells);

  assert.deepEqual(rollup.map((entry) => entry.key), ["medium/implementation", "small/exploration"]);
  const small = rollup.find((entry) => entry.tier === "small");
  assert.ok(small, "the small tier is one entry");
  assert.equal(small.cells, 2);
  assert.equal(small.verified, 1);
  assert.equal(small.failed, 1, "a failed cell is counted, not hidden");
  assert.equal(small.turns, 8);
  assert.equal(small.wallTimeMs, 2000);
  assert.equal(small.costUsd, 0.002);
  assert.deepEqual(small.tokens, { input: 200, output: 20, cacheRead: 100, cacheWrite: 0, reasoning: 10, total: 330 });
  assert.deepEqual(small.toolCalls, { bash: 4, explore: 2 });

  const summed = rollup.reduce((total, entry) => total + entry.cells, 0);
  assert.equal(summed, cells.length, "every cell lands in exactly one entry");
});

test("a task that declares no tier or front is counted as unclassified, never dropped", () => {
  const rollup = rollupByTierAndFront([cell({ taskId: "old" }), cell({ taskId: "new", tier: "large", front: "verification" })]);
  assert.deepEqual(rollup.map((entry) => entry.key), ["large/verification", "unclassified/unclassified"]);
  const unclassified = rollup.find((entry) => entry.tier === "unclassified");
  assert.ok(unclassified);
  assert.equal(unclassified.cells, 1);
  assert.equal(rollup.reduce((total, entry) => total + entry.cells, 0), 2);
});

test("a run with no cells has an empty rollup rather than a fabricated row", () => {
  assert.deepEqual(rollupByTierAndFront([]), []);
});
