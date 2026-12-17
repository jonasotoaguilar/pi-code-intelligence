import assert from "node:assert/strict";
import { test } from "node:test";

import { zeroArgumentCounts } from "../../../../benchmarks/agents/metrics.ts";
import { buildReport } from "../../../../benchmarks/agents/report.ts";
import { rollupByTierAndFront } from "../../../../benchmarks/agents/rollup.ts";
import type { ArmId, AutoTestMetrics, CellResult } from "../../../../benchmarks/agents/types.ts";

function autoTestMetrics(overrides: Partial<AutoTestMetrics> = {}): AutoTestMetrics {
  return {
    dbPresent: true,
    runsTotal: 1,
    runsBySource: { hook: 1, bash: 0, unknown: 0 },
    hookRuns: 1,
    completeRuns: 0,
    filteredRuns: 1,
    hookCompleteRuns: 0,
    hookFilteredRuns: 1,
    recycledTests: 1,
    recycledRuns: 1,
    widenRuns: 0,
    widenReasons: {},
    timeoutRuns: 0,
    timeoutReasons: {},
    failureReasons: {},
    selectedTests: 2,
    executedTests: 1,
    hookSelectedTests: 2,
    hookExecutedTests: 1,
    hookDurationSumMs: 50,
    hookDurationMaxMs: 50,
    hookDurationSamples: 1,
    summaries: {
      total: 1,
      transitive: 1,
      testChanged: 0,
      passed: 1,
      failed: 0,
      recycledTests: 1,
      refs: ["AT-1"],
    },
    ...overrides,
  };
}

function cell(overrides: {
  readonly armId: ArmId;
  readonly testCommandsTotal: number;
  readonly testCommandsFiltered: number;
  readonly testCommandWallMs: number;
  readonly autoTest: AutoTestMetrics;
}): CellResult {
  return {
    runId: `t1-${overrides.armId}`,
    taskId: "t1",
    taskClass: "structural-edit",
    armId: overrides.armId,
    repetition: 0,
    armFeatures: { explore: false, recall: false, outputShaping: false },
    model: "example/model",
    provider: undefined,
    thinking: undefined,
    hostVersion: "1.0.0",
    fixtureCommit: "digest",
    prompt: "prompt",
    limits: { maxTurns: 10, wallTimeMs: 60_000 },
    startedAt: "2026-12-12T00:00:00.000Z",
    finishedAt: "2026-12-12T00:00:01.000Z",
    outcome: "verified-pass",
    metrics: {
      turns: 2,
      directToolCalls: 1,
      nestedToolCalls: 0,
      backendCalls: 0,
      commandExecutions: 1,
      timeToFirstEditMs: 100,
      timeToFirstToolMs: 50,
      wallTimeMs: 1_000,
      indexPrepMs: 0,
      toolCallsByName: { bash: 1 },
      toolSequence: ["bash"],
      filesRead: [],
      argumentCounts: zeroArgumentCounts(),
      usage: {
        input: 10,
        output: 5,
        cacheRead: 0,
        cacheWrite: 0,
        reasoning: undefined,
        total: 15,
        costUsd: 0.001,
      },
      usageSource: "message-usage",
      costSource: "catalog-estimate",
      cacheHitRatio: 0,
      testCommandsTotal: overrides.testCommandsTotal,
      testCommandsFull: 0,
      testCommandsFiltered: overrides.testCommandsFiltered,
      testCommandsUnknown: 0,
      testCommandTurns: 1,
      testCommandWallMs: overrides.testCommandWallMs,
      testCommandsAfterEdit: 1,
      testCommandsSameTurnAfterEdit: 1,
      repeatedTestCommands: 0,
      repeatedTestCommandGroups: 0,
      autoTest: overrides.autoTest,
    },
    verifier: { passed: true, probe: "p.test.ts", exitCode: 0, failures: [], output: "" },
    ownership: { read: "native", grep: "native", edit: "native", bash: "native" },
    resultTools: [],
    warmCache: false,
    errors: [],
  } as CellResult;
}

test("report arms and paired differences expose the T10 counters", () => {
  const cells = [
    cell({
      armId: "A",
      testCommandsTotal: 2,
      testCommandsFiltered: 1,
      testCommandWallMs: 100,
      autoTest: autoTestMetrics(),
    }),
    cell({
      armId: "B",
      testCommandsTotal: 4,
      testCommandsFiltered: 3,
      testCommandWallMs: 200,
      autoTest: autoTestMetrics({
        runsTotal: 2,
        runsBySource: { hook: 2, bash: 0, unknown: 0 },
        hookRuns: 2,
        filteredRuns: 2,
        hookFilteredRuns: 2,
        recycledTests: 2,
        recycledRuns: 2,
        selectedTests: 4,
        executedTests: 3,
        hookSelectedTests: 4,
        hookExecutedTests: 3,
        hookDurationSumMs: 130,
        hookDurationMaxMs: 80,
        hookDurationSamples: 2,
      }),
    }),
  ];
  const report = buildReport(cells, { resamples: 50 });
  const armA = report.arms.find((arm) => arm.armId === "A");
  const armB = report.arms.find((arm) => arm.armId === "B");
  assert.equal(armA?.testCommands?.testCommandsTotal, 2);
  assert.equal(armA?.testCommands?.testCommandsFiltered, 1);
  assert.equal(armA?.testCommands?.testCommandWallMs, 100);
  assert.equal(armA?.autoTest?.hookRuns, 1);
  assert.equal(armA?.autoTest?.recycledTests, 1);
  assert.equal(armA?.autoTest?.summaries.total, 1);
  assert.equal(armB?.testCommands?.testCommandsTotal, 4);
  assert.equal(armB?.autoTest?.executedTests, 3);
  assert.equal(armB?.autoTest?.hookDurationMaxMs, 80);

  const pair = report.pairs.find((entry) => entry.armA === "A" && entry.armB === "B");
  assert.ok(pair);
  assert.equal(pair.pairedDifferences.testCommandsTotal?.mean, 2);
  assert.equal(pair.pairedDifferences.testCommandsFiltered?.mean, 2);
  assert.equal(pair.pairedDifferences.testCommandWallMs?.mean, 100);
  assert.equal(pair.pairedDifferences.autoTestHookRuns?.mean, 1);
  assert.equal(pair.pairedDifferences.autoTestRecycledTests?.mean, 1);
  assert.equal(pair.pairedDifferences.autoTestExecutedTests?.mean, 2);
  assert.equal(pair.pairedDifferences.autoTestHookDurationMs?.mean, 80);
});

test("rollup exposes the same per-entry sums and preserves old shapes when absent", () => {
  const cells = [
    cell({
      armId: "A",
      testCommandsTotal: 2,
      testCommandsFiltered: 1,
      testCommandWallMs: 100,
      autoTest: autoTestMetrics(),
    }),
    cell({
      armId: "B",
      testCommandsTotal: 4,
      testCommandsFiltered: 3,
      testCommandWallMs: 200,
      autoTest: autoTestMetrics({ hookRuns: 2, filteredRuns: 2, hookFilteredRuns: 2 }),
    }),
  ];
  const rollup = rollupByTierAndFront(cells);
  assert.equal(rollup.length, 1);
  assert.equal(rollup[0]?.testCommands?.testCommandsTotal, 6);
  assert.equal(rollup[0]?.testCommands?.testCommandWallMs, 300);
  assert.equal(rollup[0]?.autoTest?.hookRuns, 3);
  assert.equal(rollup[0]?.autoTest?.cellsWithAutoTest, 2);

  const legacy = cell({
    armId: "A",
    testCommandsTotal: 0,
    testCommandsFiltered: 0,
    testCommandWallMs: 0,
    autoTest: autoTestMetrics(),
  });
  const legacyMetrics = { ...legacy.metrics } as Record<string, unknown>;
  for (const key of [
    "testCommandsTotal",
    "testCommandsFull",
    "testCommandsFiltered",
    "testCommandsUnknown",
    "testCommandTurns",
    "testCommandWallMs",
    "testCommandsAfterEdit",
    "testCommandsSameTurnAfterEdit",
    "repeatedTestCommands",
    "repeatedTestCommandGroups",
    "autoTest",
  ]) {
    delete legacyMetrics[key];
  }
  const legacyCell = { ...legacy, metrics: legacyMetrics } as unknown as CellResult;
  const legacyReport = buildReport([legacyCell]);
  assert.equal("testCommands" in (legacyReport.arms[0] ?? {}), false);
  assert.equal("autoTest" in (legacyReport.arms[0] ?? {}), false);
  assert.equal("testCommands" in (rollupByTierAndFront([legacyCell])[0] ?? {}), false);
});
