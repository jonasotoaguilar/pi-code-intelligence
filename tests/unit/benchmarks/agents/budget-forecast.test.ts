import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { ARMS, armById } from "../../../../benchmarks/agents/arms.ts";
import { TASKS } from "../../../../benchmarks/agents/corpus/tasks.ts";
import { buildPlan } from "../../../../benchmarks/agents/plan.ts";
import type { RpcRecord } from "../../../../benchmarks/agents/rpc.ts";
import {
  BUDGET_FORECAST_MARGIN,
  budgetForecastExceedsBudget,
  runPilot,
  type PilotDependencies,
  type PilotOptions,
} from "../../../../benchmarks/agents/runner.ts";
import { createFakeLauncher } from "./support/fake-rpc.ts";

/**
 * Predictive budget stop (S66 C0/C1, S67, S32): the forecast must use the MEAN cost per
 * completed cell (with a safety margin), not the single most expensive observed cell,
 * while the hard stop on actual spend stays in force.
 */

const MODEL = "example/model";

function task() {
  const found = TASKS.find((candidate) => candidate.taskClass === "structural-edit");
  assert.ok(found);
  return found;
}

function usageRecord(costTotal: number): RpcRecord {
  return {
    type: "message_end",
    message: {
      role: "assistant",
      content: [],
      usage: {
        input: 100,
        output: 20,
        cacheRead: 40,
        cacheWrite: 5,
        reasoning: 3,
        totalTokens: 165,
        cost: { input: 0.001, output: 0.002, cacheRead: 0.001, cacheWrite: 0.001, total: costTotal },
      },
    },
  };
}

function recordsFor(costTotal: number): readonly RpcRecord[] {
  return [
    { type: "agent_start" },
    { type: "turn_start" },
    usageRecord(costTotal),
    { type: "turn_end", message: { role: "assistant", content: [] }, toolResults: [] },
    { type: "agent_end", messages: [], willRetry: false },
    { type: "agent_settled", aborted: false },
  ];
}

function statsResponse(costTotal: number): RpcRecord {
  return {
    type: "response",
    command: "get_session_stats",
    success: true,
    data: {
      tokens: { input: 100, output: 20, cacheRead: 40, cacheWrite: 5, total: 165 },
      cost: costTotal,
    },
  };
}

function harness(costs: readonly number[]) {
  const { launch, launches } = createFakeLauncher({
    prompt: (_message, call) => recordsFor(costs[call] ?? 0.01),
    stats: (call) => statsResponse(costs[call] ?? 0.01),
  });
  let clock = 1_000;
  const deps: PilotDependencies = {
    now: () => {
      clock += 100;
      return clock;
    },
    hostVersion: () => "1.8.0-test",
    prepare: async () => {
      const root = mkdtempSync(join(tmpdir(), "pilot-budget-forecast-test-"));
      const worktree = join(root, "worktree");
      const agentDir = join(root, "agent");
      mkdirSync(worktree, { recursive: true });
      mkdirSync(agentDir, { recursive: true });
      return {
        worktree,
        agentDir,
        fixtureCommit: "0123456789abcdef0123456789abcdef01234567",
        cleanup: () => {
          rmSync(root, { recursive: true, force: true });
        },
      };
    },
    indexPrep: async () => ({ ms: 0 }),
    launch,
    verify: async (verifiedTask) => ({
      passed: true,
      probe: verifiedTask.verifier.probe,
      exitCode: 0,
      failures: [],
      output: "",
    }),
  };
  return { deps, launches };
}

function optionsFor(t: TestContext, overrides: Partial<PilotOptions>): PilotOptions {
  const outDir = mkdtempSync(join(tmpdir(), "pilot-budget-forecast-out-"));
  t.after(() => {
    rmSync(outDir, { recursive: true, force: true });
  });
  return {
    plan: buildPlan({ tasks: [task()], arms: ARMS, model: MODEL }),
    maxAttempts: 64,
    budgetUsd: 100,
    outDir,
    env: { PI_BIN: "/nonexistent/pi" },
    ...overrides,
  };
}

test("forecast units: mean plus margin, zero-cell start is inert", () => {
  assert.equal(BUDGET_FORECAST_MARGIN, 1.2);
  // Zero completed cells: no mean exists, so no NaN/Infinity stop and the first cell runs.
  assert.equal(budgetForecastExceedsBudget(0, 0, 10, 1), false);
  assert.equal(budgetForecastExceedsBudget(5, 0, 10, 1), false);
  assert.equal(budgetForecastExceedsBudget(0, 0, 0, 0), false);
  // No budget: never stops.
  assert.equal(budgetForecastExceedsBudget(100, 2, 10, undefined), false);
  // Mean-based: spent 0.068 over 2 cells (mean 0.034), 18 remaining.
  // forecast = 0.068 + 0.034 * 18 * 1.2 = 0.8024. Max-based would be 0.068 + 0.06 * 18 = 1.148.
  assert.equal(budgetForecastExceedsBudget(0.068, 2, 18, 1.0), false, "mean fits a $1.00 budget");
  assert.equal(budgetForecastExceedsBudget(0.068, 2, 18, 0.81), false, "0.8024 forecast fits $0.81");
  assert.equal(budgetForecastExceedsBudget(0.068, 2, 18, 0.8), true, "0.8024 forecast exceeds $0.80");
});

test("a single expensive early cell no longer stops a run whose mean fits", async (t) => {
  // 20 cells (4 arms x 5 reps): cheap, expensive, then cheap. Actual total = $0.212.
  // After cell 2: old forecast 0.068 + 0.06*18 = $1.148 > $1.00 would stop;
  // new forecast 0.068 + 0.034*18*1.2 = $0.8024 < $1.00 lets the run continue.
  const costs = [0.008, 0.06, ...Array.from({ length: 18 }, () => 0.008)];
  const { deps, launches } = harness(costs);
  const plan = buildPlan({ tasks: [task()], arms: ARMS, model: MODEL, repetitions: 5 });
  assert.equal(plan.cells.length, 20);
  const pilot = optionsFor(t, { plan, maxAttempts: 20, budgetUsd: 1.0 });
  const summary = await runPilot(pilot, deps);

  assert.equal(summary.stopped, "completed");
  assert.equal(summary.exitCode, 0);
  assert.equal(summary.cells.length, 20);
  assert.equal(launches.length, 20);
});

test("a forecast above the budget still stops with exit 3 before starting another cell", async (t) => {
  const costs = Array.from({ length: 4 }, () => 0.4);
  const { deps, launches } = harness(costs);
  const pilot = optionsFor(t, { budgetUsd: 0.5 });
  const summary = await runPilot(pilot, deps);

  // After cell 1: spent $0.40 (below the $0.50 hard cap), forecast
  // 0.40 + 0.40 * 3 * 1.2 = $1.84 > $0.50, so the predictive stop fires.
  assert.equal(launches.length, 1, "no further cell is started once the forecast exceeds the budget");
  assert.equal(summary.cells.length, 1);
  assert.equal(summary.stopped, "budget");
  assert.equal(summary.exitCode, 3);
});

test("the hard stop on actual spend still stops even when the prior forecast fit", async (t) => {
  // Cell 2 costs $0.60 against a $0.50 budget. Before it, the forecast
  // (0.01 + 0.01 * 3 * 1.2 = $0.046) fits, so the cell starts; actual spend
  // $0.61 then hard-stops the run before cell 3.
  const costs = [0.01, 0.6, 0.01, 0.01];
  const { deps, launches } = harness(costs);
  const pilot = optionsFor(t, { budgetUsd: 0.5 });
  const summary = await runPilot(pilot, deps);

  assert.equal(launches.length, 2, "the cell that breaches the cap ran, no later cell did");
  assert.equal(summary.cells.length, 2);
  assert.equal(summary.stopped, "budget");
  assert.equal(summary.exitCode, 3);
});

test("repetitions preserve the previous behaviour: a fitting budget completes every cell", async (t) => {
  const costs = Array.from({ length: 2 }, () => 0.01);
  const { deps, launches } = harness(costs);
  const plan = buildPlan({ tasks: [task()], arms: [armById("A")], model: MODEL, repetitions: 2 });
  const pilot = optionsFor(t, { plan, maxAttempts: 2, budgetUsd: 100 });
  const summary = await runPilot(pilot, deps);

  assert.equal(summary.exitCode, 0);
  assert.equal(summary.stopped, "completed");
  assert.equal(launches.length, 2);
  assert.equal(plan.cells.length, 2);
});
