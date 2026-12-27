import assert from "node:assert/strict";
import { test } from "node:test";

import { zeroArgumentCounts } from "../../../../benchmarks/agents/metrics.ts";
import { buildReport, formatReportSummary } from "../../../../benchmarks/agents/report.ts";
import { rollupByRepetition, rollupByTierAndFront } from "../../../../benchmarks/agents/rollup.ts";
import type { CellResult, TokenUsage } from "../../../../benchmarks/agents/types.ts";

function cell(overrides: {
  readonly taskId?: string;
  readonly armId?: "A" | "B";
  readonly repetition?: number;
  readonly usage?: TokenUsage;
  readonly reported?: boolean;
}): CellResult {
  const reported = overrides.reported ?? true;
  const usage: TokenUsage = overrides.usage ?? {
    input: 1000,
    output: 200,
    cacheRead: 8000,
    cacheWrite: 500,
    // reasoning is a subset of output (200); it must never be added again.
    reasoning: 50,
    total: 9700,
    costUsd: 0.01,
  };
  return {
    runId: "run",
    taskId: overrides.taskId ?? "t1",
    taskClass: "structural-edit",
    tier: "small",
    front: "exploration",
    armId: overrides.armId ?? "A",
    repetition: overrides.repetition ?? 0,
    armFeatures: { explore: true, recall: false, outputShaping: false },
    model: "example/model",
    provider: "example",
    thinking: "high",
    hostVersion: "1.0.0",
    fixtureCommit: "abc",
    prompt: "p",
    limits: { maxTurns: 10, wallTimeMs: 60_000 },
    startedAt: "2026-12-12T00:00:00.000Z",
    finishedAt: "2026-12-12T00:00:01.000Z",
    outcome: "verified-pass",
    metrics: {
      turns: 4,
      directToolCalls: 1,
      nestedToolCalls: 0,
      backendCalls: 0,
      commandExecutions: 0,
      timeToFirstEditMs: undefined,
      timeToFirstToolMs: undefined,
      wallTimeMs: 1000,
      indexPrepMs: 0,
      toolCallsByName: {},
      toolSequence: [],
      filesRead: [],
      argumentCounts: zeroArgumentCounts(),
      usage,
      usageSource: reported ? "message-usage" : "unreported",
      costSource: reported ? "provider-billed" : "unreported",
      cacheHitRatio: reported ? 8000 / 9500 : undefined,
    },
    verifier: { passed: true, probe: "p.test.ts", exitCode: 0, failures: [], output: "" },
    ownership: { read: "native", grep: "native", edit: "native", bash: "native" },
    resultTools: [],
    warmCache: false,
    errors: [],
  } as unknown as CellResult;
}

const noUsage: TokenUsage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  reasoning: undefined,
  total: 0,
  costUsd: undefined,
};

test("a reported cell splits into input+output headline, cache separately, and hit ratio", () => {
  const entry = rollupByTierAndFront([cell({})])[0];
  assert.ok(entry);
  assert.equal(entry.tokenSplit.inputOutputTokens, 1200, "1000 uncached input + 200 output; reasoning 50 already inside output");
  assert.equal(entry.tokenSplit.cacheRead, 8000);
  assert.equal(entry.tokenSplit.cacheWrite, 500);
  assert.equal(entry.tokenSplit.cacheHitRatio, 8000 / 9500);
  // Existing fields keep their meaning.
  assert.equal(entry.tokens.total, 9700);
  assert.equal(entry.tokens.cacheRead, 8000);

  const byRep = rollupByRepetition([cell({})])[0];
  assert.equal(byRep?.tokenSplit.inputOutputTokens, 1200);
  assert.equal(byRep?.tokenSplit.cacheHitRatio, 8000 / 9500);

  const report = buildReport([cell({})]);
  const arm = report.arms[0];
  assert.equal(arm?.adoption.tokens.inputOutputTokens, 1200);
  assert.equal(arm?.adoption.tokens.cacheRead, 8000);
  assert.equal(arm?.adoption.tokens.cacheWrite, 500);
  assert.equal(arm?.adoption.tokens.cacheHitRatio, 8000 / 9500);
  assert.equal(arm?.adoption.tokens.total, 9700, "legacy total unchanged");

  const task = report.byArmAndTask[0];
  assert.equal(task?.tokenSplit.inputOutputTokens?.median, 1200);
  assert.equal(task?.tokenSplit.cacheRead?.median, 8000);
  assert.equal(task?.tokenSplit.cacheHitRatio?.median, 8000 / 9500);
  const tier = report.byArmAndTierFront[0];
  assert.equal(tier?.tokenSplit.inputOutputTokens?.median, 1200);
});

test("a cell without reported usage is unknown/null, never zeros", () => {
  const unknownCell = cell({ usage: noUsage, reported: false });
  const entry = rollupByTierAndFront([unknownCell])[0];
  assert.deepEqual(entry?.tokenSplit, {
    inputOutputTokens: null,
    cacheRead: null,
    cacheWrite: null,
    cacheHitRatio: null,
  });
  const report = buildReport([unknownCell]);
  assert.equal(report.arms[0]?.adoption.tokens.inputOutputTokens, null);
  assert.equal(report.arms[0]?.adoption.tokens.cacheHitRatio, null);
  assert.equal(report.byArmAndTask[0]?.tokenSplit.inputOutputTokens, null);
  assert.equal(report.byArmAndTask[0]?.tokenSplit.cacheHitRatio, null);
  const line = formatReportSummary(report);
  assert.match(line, /inputOutputTokens=null/);
  assert.match(line, /cacheHitRatio=null/);
});

test("rollup sums and report medians use input+output", () => {
  const cells = [
    cell({}),
    cell({
      repetition: 1,
      usage: { input: 3000, output: 600, cacheRead: 1000, cacheWrite: 0, reasoning: undefined, total: 4600, costUsd: 0.02 },
    }),
  ];
  const entry = rollupByTierAndFront(cells)[0];
  assert.equal(entry?.tokenSplit.inputOutputTokens, 4800);
  assert.equal(entry?.tokenSplit.cacheRead, 9000);
  assert.equal(entry?.tokenSplit.cacheWrite, 500);
  assert.equal(entry?.tokenSplit.cacheHitRatio, 9000 / (4000 + 9000 + 500));

  const report = buildReport(cells);
  assert.equal(report.arms[0]?.adoption.tokens.inputOutputTokens, 4800);
  assert.equal(report.byArmAndTask[0]?.tokenSplit.inputOutputTokens?.median, 2400);
  assert.equal(rollupByRepetition(cells)[1]?.tokenSplit.inputOutputTokens, 3600);
});

test("the printed report line shows the split and the hit ratio", () => {
  const line = formatReportSummary(buildReport([cell({})]));
  assert.match(line, /inputOutputTokens=1200/);
  assert.match(line, /cacheRead=8000/);
  assert.match(line, /cacheWrite=500/);
  assert.match(line, /cacheHitRatio=0\.842105/);
});
