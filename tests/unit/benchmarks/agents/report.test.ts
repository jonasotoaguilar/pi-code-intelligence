import assert from "node:assert/strict";
import { test } from "node:test";

import { zeroArgumentCounts } from "../../../../benchmarks/agents/metrics.ts";
import {
  REPORT_BOOTSTRAP_RESAMPLES,
  REPORT_BOOTSTRAP_SEED,
  buildReport,
  exactMcNemarPValue,
  formatReportSummary,
} from "../../../../benchmarks/agents/report.ts";
import type {
  ArmId,
  CellOutcome,
  CellResult,
  TaskFront,
  TaskTier,
} from "../../../../benchmarks/agents/types.ts";

/**
 * The paired report: outcome buckets, pass-only distributions, paired differences, exact McNemar
 * and a task-clustered bootstrap whose PRNG seed is fixed so two reports of the same cells are the
 * same bytes.
 */

function cell(overrides: {
  readonly taskId: string;
  readonly armId: ArmId;
  readonly repetition?: number;
  readonly outcome?: CellOutcome;
  readonly turns?: number;
  readonly tokens?: number;
  readonly costUsd?: number;
  readonly wallTimeMs?: number;
  readonly tier?: TaskTier;
  readonly front?: TaskFront;
  readonly floor?: boolean;
  readonly partialScore?: number;
  readonly preMutation?: {
    readonly timeToFirstSuccessfulMutationMs: number;
    readonly toolCallsBeforeMutation: number;
    readonly sourceExposureBytes: number;
    readonly tokens: number;
    readonly costUsd: number;
  };
}): CellResult {
  const outcome = overrides.outcome ?? "verified-pass";
  const turns = overrides.turns ?? 4;
  const tokens = overrides.tokens ?? 100;
  const costUsd = overrides.costUsd ?? 0.01;
  const wallTimeMs = overrides.wallTimeMs ?? 1_000;
  return {
    runId: `${overrides.taskId}-${overrides.armId}`,
    taskId: overrides.taskId,
    taskClass: "structural-edit",
    ...(overrides.floor === true ? { floor: true } : {}),
    ...(overrides.partialScore === undefined ? {} : { partialScore: overrides.partialScore }),
    ...(overrides.tier === undefined ? {} : { tier: overrides.tier }),
    ...(overrides.front === undefined ? {} : { front: overrides.front }),
    armId: overrides.armId,
    repetition: overrides.repetition ?? 0,
    armFeatures: { explore: true, recall: false, outputShaping: false },
    model: "example/model",
    provider: "example",
    thinking: "high",
    hostVersion: "1.0.0",
    fixtureCommit: "0123456789abcdef0123456789abcdef01234567",
    prompt: "prompt",
    limits: { maxTurns: 10, wallTimeMs: 60_000 },
    startedAt: "2026-12-12T00:00:00.000Z",
    finishedAt: "2026-12-12T00:00:01.000Z",
    outcome,
    metrics: {
      turns,
      directToolCalls: 2,
      nestedToolCalls: 0,
      backendCalls: 1,
      commandExecutions: 1,
      timeToFirstEditMs: 500,
      timeToFirstToolMs: 100,
      wallTimeMs,
      indexPrepMs: 0,
      toolCallsByName: { bash: 1 },
      toolSequence: ["bash"],
      filesRead: [],
      argumentCounts: zeroArgumentCounts(),
      usage: {
        input: 100,
        output: 10,
        cacheRead: 50,
        cacheWrite: 0,
        reasoning: 5,
        total: tokens,
        costUsd,
      },
      usageSource: "session-stats",
      costSource: "session-total",
      cacheHitRatio: 50 / 150,
      ...(overrides.preMutation === undefined
        ? {}
        : {
            preMutation: {
              timeToFirstSuccessfulMutationMs: overrides.preMutation.timeToFirstSuccessfulMutationMs,
              toolCallsBeforeMutation: overrides.preMutation.toolCallsBeforeMutation,
              sourceExposureBytes: overrides.preMutation.sourceExposureBytes,
              usage: {
                input: overrides.preMutation.tokens,
                output: 0,
                cacheRead: 0,
                cacheWrite: 0,
                reasoning: undefined,
                total: overrides.preMutation.tokens,
                costUsd: overrides.preMutation.costUsd,
              },
              usageSource: "message-usage" as const,
              costSource: "catalog-estimate" as const,
            },
          }),
    },
    verifier: { passed: outcome === "verified-pass", probe: "p.test.ts", exitCode: 0, failures: [], output: "" },
    ownership: { read: "native", grep: "native", edit: "native", bash: "native" },
    resultTools: [],
    warmCache: false,
    errors: [],
  } as CellResult;
}

test("outcomes are kept in separate buckets per arm x task and arm x tier/front", () => {
  const outcomes: readonly CellOutcome[] = [
    "verified-pass",
    "verified-fail",
    "turn-limit",
    "wall-clock-limit",
    "inactivity-timeout",
    "aborted",
    "error",
  ];
  const cells = outcomes.map((outcome) =>
    cell({ taskId: "t-all", armId: "A", outcome, tier: "small", front: "exploration" }),
  );
  const report = buildReport(cells);
  const task = report.byArmAndTask.find((entry) => entry.armId === "A" && entry.taskId === "t-all");
  assert.ok(task);
  assert.deepEqual(task.outcomes, {
    "verified-pass": 1,
    "verified-fail": 1,
    "turn-limit": 1,
    "wall-clock-limit": 1,
    "inactivity-timeout": 1,
    aborted: 1,
    error: 1,
  });
  assert.equal(task.cells, 7);
  assert.equal(task.passStats.count, 1, "only verified-pass cells enter passStats");
  const group = report.byArmAndTierFront.find((entry) => entry.armId === "A" && entry.key === "small/exploration");
  assert.deepEqual(group?.outcomes, task.outcomes);
});

test("pass statistics are median and p95 over verified-pass cells only", () => {
  const cells = [
    cell({ taskId: "t1", armId: "A", repetition: 0, turns: 4, tokens: 100, costUsd: 0.01, wallTimeMs: 1_000, tier: "small", front: "exploration" }),
    cell({ taskId: "t1", armId: "A", repetition: 1, outcome: "verified-fail", turns: 2, tokens: 20, costUsd: 0.005, wallTimeMs: 500, tier: "small", front: "exploration" }),
    cell({ taskId: "t3", armId: "A", repetition: 0, turns: 8, tokens: 200, costUsd: 0.02, wallTimeMs: 2_000, tier: "medium", front: "exploration" }),
    cell({ taskId: "t3", armId: "A", repetition: 1, turns: 10, tokens: 300, costUsd: 0.03, wallTimeMs: 3_000, tier: "medium", front: "exploration" }),
  ];
  const report = buildReport(cells);
  const smallTask = report.byArmAndTask.find((entry) => entry.armId === "A" && entry.taskId === "t1");
  assert.deepEqual(smallTask?.passStats, {
    count: 1,
    turns: { median: 4, p95: 4 },
    tokens: { median: 100, p95: 100 },
    costUsd: { median: 0.01, p95: 0.01 },
    wallTimeMs: { median: 1_000, p95: 1_000 },
  });
  const medium = report.byArmAndTierFront.find((entry) => entry.armId === "A" && entry.key === "medium/exploration");
  assert.deepEqual(medium?.passStats, {
    count: 2,
    turns: { median: 9, p95: 10 },
    tokens: { median: 250, p95: 300 },
    costUsd: { median: 0.025, p95: 0.03 },
    wallTimeMs: { median: 2_500, p95: 3_000 },
  });
  const unclassified = report.byArmAndTierFront.filter((entry) => entry.key === "unclassified/unclassified");
  assert.equal(unclassified.length, 0, "a task with tier/front lands in its own group");
});

test("exact McNemar is stable for large discordant counts and keeps small exact values", () => {
  assert.equal(exactMcNemarPValue(9, 3), 0.14599609375);
  assert.equal(exactMcNemarPValue(0, 0), 1);
  assert.equal(exactMcNemarPValue(1, 1), 1);
  const large = exactMcNemarPValue(538, 538);
  assert.ok(large >= 0 && large <= 1, `p stays a probability, got ${String(large)}`);
  assert.ok(Math.abs(large - 1) < 1e-12, `(538,538) is ~1, got ${String(large)}`);
  assert.equal(large, exactMcNemarPValue(538, 538), "symmetric inputs agree");
});

test("paired differences discard incomplete pairs, count them and test pass/not-pass with McNemar", () => {
  const cells = [
    cell({ taskId: "t1", armId: "A", repetition: 0, outcome: "verified-pass", turns: 4, tokens: 100, costUsd: 0.01, wallTimeMs: 1_000 }),
    cell({ taskId: "t1", armId: "A", repetition: 1, outcome: "verified-fail", turns: 8, tokens: 100, costUsd: 0.01, wallTimeMs: 1_000 }),
    cell({ taskId: "t2", armId: "A", repetition: 0, outcome: "verified-fail", turns: 8, tokens: 80, costUsd: 0.008, wallTimeMs: 800 }),
    cell({ taskId: "t2", armId: "A", repetition: 1, outcome: "verified-fail", turns: 8, tokens: 80, costUsd: 0.008, wallTimeMs: 800 }),
    cell({ taskId: "t1", armId: "B", repetition: 0, outcome: "verified-pass", turns: 6, tokens: 200, costUsd: 0.02, wallTimeMs: 1_500 }),
    cell({ taskId: "t1", armId: "B", repetition: 1, outcome: "verified-fail", turns: 2, tokens: 20, costUsd: 0.005, wallTimeMs: 500 }),
    cell({ taskId: "t2", armId: "B", repetition: 0, outcome: "verified-pass", turns: 3, tokens: 50, costUsd: 0.003, wallTimeMs: 300 }),
    cell({ taskId: "t2", armId: "B", repetition: 1, outcome: "verified-pass", turns: 3, tokens: 50, costUsd: 0.003, wallTimeMs: 300 }),
    cell({ taskId: "t3", armId: "A", repetition: 0, outcome: "verified-fail" }),
  ];
  const report = buildReport(cells);
  const pair = report.pairs.find((entry) => entry.armA === "A" && entry.armB === "B");
  assert.ok(pair);
  assert.equal(pair.completePairs, 4);
  assert.equal(pair.incompletePairs, 1, "t3/0 has A but no B, so it is discarded and counted");
  assert.deepEqual(pair.outcomes, { bothPass: 1, onlyA: 0, onlyB: 2, bothNotPass: 1 });
  assert.deepEqual(pair.mcnemar, { onlyA: 0, onlyB: 2, discordant: 2, pValue: 0.5 });
  assert.equal(pair.pairedDifferences.turns.mean, -3.5);
  assert.equal(pair.pairedDifferences.turns.median, -5);
  assert.equal(pair.pairedDifferences.tokens.mean, -10);
  assert.equal(pair.pairedDifferences.costUsd.mean, (0.02 - 0.01 + 0.005 - 0.01 + 0.003 - 0.008 + 0.003 - 0.008) / 4);
  assert.equal(pair.pairedDifferences.wallTimeMs.mean, (500 + -500 + -500 + -500) / 4, "wall time paired difference");
  assert.equal(pair.pairedDifferences.passRate.mean, 0.5, "B pass rate minus A pass rate over complete pairs");
});

test("bootstrap confidence intervals are reproducible, clustered by task and exactly constant on constant differences", () => {
  const cells = [
    cell({ taskId: "t1", armId: "A", repetition: 0, turns: 4 }),
    cell({ taskId: "t1", armId: "A", repetition: 1, turns: 4 }),
    cell({ taskId: "t1", armId: "B", repetition: 0, turns: 6 }),
    cell({ taskId: "t1", armId: "B", repetition: 1, turns: 6 }),
    cell({ taskId: "t2", armId: "A", repetition: 0, turns: 5 }),
    cell({ taskId: "t2", armId: "A", repetition: 1, turns: 5 }),
    cell({ taskId: "t2", armId: "B", repetition: 0, turns: 7 }),
    cell({ taskId: "t2", armId: "B", repetition: 1, turns: 7 }),
  ];
  const first = buildReport(cells);
  const second = buildReport(cells);
  assert.deepEqual(first, second, "same input produces the same report bytes");
  assert.equal(first.bootstrap.seed, REPORT_BOOTSTRAP_SEED);
  assert.equal(first.bootstrap.resamples, REPORT_BOOTSTRAP_RESAMPLES);
  assert.equal(first.bootstrap.prng, "mulberry32");

  const pair = first.pairs.find((entry) => entry.armA === "A" && entry.armB === "B");
  assert.ok(pair);
  assert.deepEqual(pair.pairedDifferences.turns.ci95, { lower: 2, upper: 2 });
  assert.equal(pair.pairedDifferences.turns.mean, 2);
});

test("cost per verified success includes failed attempts and is null with zero successes", () => {
  const cells = [
    cell({ taskId: "t1", armId: "A", outcome: "verified-pass", costUsd: 0.01 }),
    cell({ taskId: "t1", armId: "A", outcome: "verified-fail", costUsd: 0.02 }),
    cell({ taskId: "t2", armId: "A", outcome: "verified-pass", costUsd: 0.03 }),
    cell({ taskId: "t1", armId: "C", outcome: "verified-fail", costUsd: 0.04 }),
  ];
  const report = buildReport(cells);
  const armA = report.arms.find((entry) => entry.armId === "A");
  assert.equal(armA?.verifiedSuccesses, 2);
  assert.ok(Math.abs((armA?.totalCostUsd ?? 0) - 0.06) < 1e-12);
  assert.ok(Math.abs((armA?.costPerVerifiedSuccessUsd ?? 0) - 0.03) < 1e-12);
  const armC = report.arms.find((entry) => entry.armId === "C");
  assert.equal(armC?.verifiedSuccesses, 0);
  assert.equal(armC?.costPerVerifiedSuccessUsd, null, "undefined cost per success is null in JSON");
});

test("the printed summary line names each arm's verified success and cost per success", () => {
  const report = buildReport([
    cell({ taskId: "t1", armId: "A", outcome: "verified-pass", costUsd: 0.01 }),
    cell({ taskId: "t2", armId: "A", outcome: "verified-pass", costUsd: 0.01 }),
    cell({ taskId: "t1", armId: "C", outcome: "verified-fail", costUsd: 0.02 }),
  ]);
  const line = formatReportSummary(report);
  assert.ok(line.startsWith("report: "), line);
  assert.match(line, /A 2\/2 verified \$0\.010000\/success/);
  assert.match(line, /C 0\/1 verified \$null\/success/);
  assert.match(line, /A-C 1 complete, 1 incomplete/);
});

test("paired verdicts are computed for allTasks and for decision, which excludes floor tasks", () => {
  const cells = [
    cell({ taskId: "t1", armId: "A", repetition: 0, outcome: "verified-pass" }),
    cell({ taskId: "t1", armId: "A", repetition: 1, outcome: "verified-fail" }),
    cell({ taskId: "t1", armId: "B", repetition: 0, outcome: "verified-fail" }),
    cell({ taskId: "t1", armId: "B", repetition: 1, outcome: "verified-pass" }),
    cell({ taskId: "floor-task", armId: "A", repetition: 0, outcome: "verified-pass", floor: true }),
    cell({ taskId: "floor-task", armId: "B", repetition: 0, outcome: "verified-fail", floor: true }),
    cell({ taskId: "floor-incomplete", armId: "A", repetition: 0, outcome: "verified-pass", floor: true }),
  ];
  const report = buildReport(cells);
  const pair = report.pairs.find((entry) => entry.armA === "A" && entry.armB === "B");
  assert.ok(pair);
  assert.equal(pair.allTasks.completePairs, 3);
  assert.equal(pair.allTasks.incompletePairs, 1);
  assert.deepEqual(pair.allTasks.outcomes, { bothPass: 0, onlyA: 2, onlyB: 1, bothNotPass: 0 });
  assert.equal(pair.decision.completePairs, 2, "the floor task is outside the decision pairs");
  assert.equal(pair.decision.incompletePairs, 0, "a floor task's missing cell is not decision-incomplete");
  assert.deepEqual(pair.decision.outcomes, { bothPass: 0, onlyA: 1, onlyB: 1, bothNotPass: 0 });
  assert.deepEqual(pair.decision.mcnemar, { onlyA: 1, onlyB: 1, discordant: 2, pValue: 1 });
  assert.equal(pair.completePairs, pair.allTasks.completePairs, "top-level fields keep the allTasks verdict");
  assert.deepEqual(pair.outcomes, pair.allTasks.outcomes);

  const floorEntries = report.floor;
  assert.deepEqual(
    floorEntries.map((entry) => [entry.armId, entry.taskId, entry.cells, entry.floor]),
    [
      ["A", "floor-incomplete", 1, true],
      ["A", "floor-task", 1, true],
      ["B", "floor-task", 1, true],
    ],
  );
  assert.equal(report.byArmAndTask.find((entry) => entry.taskId === "t1")?.floor, false);
  assert.equal(report.byArmAndTask.find((entry) => entry.taskId === "floor-task")?.floor, true);

  const line = formatReportSummary(report);
  assert.match(line, /allTasks/);
  assert.match(line, /decision/);
});

test("pre-mutation metrics enter paired differences only when a cell carries them", () => {
  const pre = (time: number, calls: number, bytes: number, tokens: number, costUsd: number) => ({
    timeToFirstSuccessfulMutationMs: time,
    toolCallsBeforeMutation: calls,
    sourceExposureBytes: bytes,
    tokens,
    costUsd,
  });
  const cells = [
    cell({ taskId: "t1", armId: "A", preMutation: pre(1_000, 3, 100, 180, 0.03) }),
    cell({ taskId: "t1", armId: "B", preMutation: pre(1_500, 5, 260, 300, 0.06) }),
  ];
  const pair = buildReport(cells).pairs.find((entry) => entry.armA === "A" && entry.armB === "B");
  assert.ok(pair);
  const diffs = pair.pairedDifferences as unknown as Record<string, { mean: number | null }>;
  assert.equal(diffs["preMutationTimeToFirstSuccessfulMutationMs"]?.mean, 500, "B minus A time to first successful mutation");
  assert.equal(diffs["preMutationToolCalls"]?.mean, 2);
  assert.equal(diffs["preMutationSourceExposureBytes"]?.mean, 160);
  assert.equal(diffs["preMutationTokens"]?.mean, 120);
  assert.ok(Math.abs((diffs["preMutationCostUsd"]?.mean ?? -1) - 0.03) < 1e-12);

  const plain = buildReport([
    cell({ taskId: "t1", armId: "A" }),
    cell({ taskId: "t1", armId: "B" }),
  ]);
  const plainDiffs = plain.pairs[0]?.pairedDifferences as unknown as Record<string, unknown>;
  assert.equal(plainDiffs["preMutationTimeToFirstSuccessfulMutationMs"], undefined, "older cells keep the previous report shape");
});

test("partialScore is rolled up per arm as median among all scored cells and among failures", () => {
  const cells = [
    cell({ taskId: "t1", armId: "A", outcome: "verified-fail", partialScore: 0.25 }),
    cell({ taskId: "t2", armId: "A", outcome: "verified-fail", partialScore: 0.75 }),
    cell({ taskId: "t3", armId: "A", outcome: "verified-pass", partialScore: 1 }),
    cell({ taskId: "t4", armId: "A", outcome: "turn-limit", partialScore: 0.5 }),
    cell({ taskId: "t1", armId: "B", outcome: "verified-fail" }),
  ];
  const report = buildReport(cells);
  const armA = report.arms.find((entry) => entry.armId === "A");
  assert.deepEqual(armA?.partialScore, {
    cells: 4,
    medianAll: 0.625,
    failures: 3,
    medianFailures: 0.5,
  });
  const armB = report.arms.find((entry) => entry.armId === "B");
  assert.deepEqual(armB?.partialScore, {
    cells: 0,
    medianAll: null,
    failures: 0,
    medianFailures: null,
  });
});
