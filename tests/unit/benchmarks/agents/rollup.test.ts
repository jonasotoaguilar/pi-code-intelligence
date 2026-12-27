import assert from "node:assert/strict";
import { test } from "node:test";

import { rollupByRepetition, rollupByTierAndFront } from "../../../../benchmarks/agents/rollup.ts";
import { zeroArgumentCounts } from "../../../../benchmarks/agents/metrics.ts";
import type { CellResult } from "../../../../benchmarks/agents/types.ts";

function cell(overrides: Partial<CellResult> & { taskId: string }): CellResult {
  return {
    runId: "run",
    taskClass: "docs-question",
    armId: "K0",
    armFeatures: { explore: true, recall: false, outputShaping: false },
    model: "model",
    repetition: 0,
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
      argumentCounts: zeroArgumentCounts(),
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

test("argument shapes are summed per tier and front, zeros included", () => {
  const rollup = rollupByTierAndFront([
    cell({
      taskId: "s1",
      tier: "small",
      front: "exploration",
      metrics: {
        argumentCounts: {
          reads: { calls: 2, ranges: 5 },
          files: { calls: 1, files: 3 },
          selectors: { section: 1, key: 0, symbol: 2, pattern: 3, glob: 0 },
          commandTokens: { cat: 2, sed: 1 },
        },
      } as never,
    }),
    cell({ taskId: "s2", tier: "small", front: "exploration" }),
  ]);

  const small = rollup[0];
  assert.ok(small);
  assert.deepEqual(small.argumentCounts.reads, { calls: 2, ranges: 5 });
  assert.deepEqual(small.argumentCounts.files, { calls: 1, files: 3 });
  assert.deepEqual(small.argumentCounts.selectors, { section: 1, key: 0, symbol: 2, pattern: 3, glob: 0 });
  assert.deepEqual(small.argumentCounts.commandTokens, { cat: 2, sed: 1 });

  const zeros = rollupByTierAndFront([cell({ taskId: "s3", tier: "small", front: "exploration" })]);
  assert.deepEqual(zeros[0]?.argumentCounts, zeroArgumentCounts(), "a cell with no such call adds zeros");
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

test("cost is reported for successful cells alone, so a cheap failure cannot look like a saving", () => {
  const rollup = rollupByTierAndFront([
    cell({ taskId: "a", tier: "small", front: "implementation", outcome: "turn-limit", metrics: { turns: 3, wallTimeMs: 1_000, usage: { costUsd: 0.001 } } as never }),
    cell({ taskId: "a", tier: "small", front: "implementation", outcome: "verified-pass", metrics: { turns: 10, wallTimeMs: 2_000, usage: { costUsd: 0.01 } } as never }),
    cell({ taskId: "a", tier: "small", front: "implementation", outcome: "verified-pass", metrics: { turns: 14, wallTimeMs: 2_000, usage: { costUsd: 0.02 } } as never }),
  ]);

  const entry = rollup[0];
  assert.equal(entry?.cells, 3);
  assert.equal(entry?.verified, 2);
  assert.equal(entry?.costUsd, 0.031, "the aggregate still counts the failure");
  assert.deepEqual(entry?.onSuccess, { cells: 2, turns: 12, wallTimeMs: 2_000, costUsd: 0.015 });
});

test("cells are grouped by repetition without changing the tier and front report", () => {
  const cells = [
    cell({ taskId: "s1", tier: "small", front: "exploration", repetition: 0 }),
    cell({ taskId: "s1", tier: "small", front: "exploration", repetition: 0, outcome: "verified-fail" }),
    cell({
      taskId: "s1",
      tier: "small",
      front: "exploration",
      repetition: 1,
      metrics: { turns: 6, wallTimeMs: 3_000, usage: { costUsd: 0.003 } } as never,
    }),
  ];

  const byRepetition = rollupByRepetition(cells);
  assert.deepEqual(byRepetition.map((entry) => entry.repetition), [0, 1], "one entry per repetition, in index order");
  assert.equal(byRepetition[0]?.cells, 2);
  assert.equal(byRepetition[0]?.verified, 1);
  assert.equal(byRepetition[0]?.failed, 1, "a failure inside a repetition is counted, not hidden");
  assert.equal(byRepetition[0]?.turns, 8);
  assert.equal(byRepetition[0]?.costUsd, 0.002);
  assert.deepEqual(byRepetition[0]?.onSuccess, { cells: 1, turns: 4, wallTimeMs: 1_000, costUsd: 0.001 });
  assert.equal(byRepetition[1]?.cells, 1);

  const byTier = rollupByTierAndFront(cells);
  assert.equal(byTier.length, 1, "the tier and front report keeps one entry for the whole run");
  assert.equal(byTier[0]?.cells, 3);
  assert.equal(byTier[0]?.turns, 14);
  assert.deepEqual(
    rollupByRepetition([cell({ taskId: "s1", tier: "small", front: "exploration" })]),
    [
      {
        repetition: 0,
        cells: 1,
        verified: 1,
        failed: 0,
        turns: 4,
        wallTimeMs: 1_000,
        costUsd: 0.001,
        onSuccess: { cells: 1, turns: 4, wallTimeMs: 1_000, costUsd: 0.001 },
        tokenSplit: { inputOutputTokens: 110, cacheRead: 50, cacheWrite: 0, cacheHitRatio: 1 / 3 },
      },
    ],
    "a one-repetition run reports exactly one repetition block",
  );
});
