import assert from "node:assert/strict";
import { test } from "node:test";

import { ARMS } from "../../../../benchmarks/agents/arms.ts";
import { TASKS } from "../../../../benchmarks/agents/corpus/tasks.ts";
import {
  APPROVAL_ENV,
  buildPlan,
  evaluateLaunch,
  formatPlan,
  type LaunchOptions,
} from "../../../../benchmarks/agents/plan.ts";

/**
 * The plan is the whole Stage B screen: 16 tasks x 4 arms, one run per cell, counterbalanced order.
 * The launch guard is the only thing standing between this repository and a paid run, so every
 * refusal below is a hard promise and is asserted individually.
 */

const MODEL = "example/model";
const REQUIRED_CLASSES = [
  "structural-edit",
  "caller-impact",
  "literal",
  "unindexed",
  "no-result",
  "test-failure",
  "git-history",
  "multi-file-refactor",
] as const;

function liveOptions(overrides: Partial<LaunchOptions> = {}): LaunchOptions {
  return {
    dryRun: false,
    model: MODEL,
    maxAttempts: 64,
    budgetUsd: 10,
    ...overrides,
  };
}

const APPROVAL_ONLY = { [APPROVAL_ENV]: "1" };
const APPROVED_ENV = { ...APPROVAL_ONLY, PI_PILOT_CODEGRAPH_EXTENSION: "/opt/codegraph/extension.ts" };

test("the corpus holds sixteen tasks over the eight required task classes", () => {
  assert.equal(TASKS.length, 16);
  assert.deepEqual(
    [...new Set(TASKS.map((task) => task.taskClass))].sort(),
    [...REQUIRED_CLASSES].sort(),
  );
  const ids = new Set(TASKS.map((task) => task.id));
  assert.equal(ids.size, TASKS.length, "task ids are unique");
  for (const task of TASKS) {
    assert.ok(task.prompt.length > 40, `${task.id} has a fixed prompt`);
    assert.ok(task.limits.maxTurns > 0, `${task.id} has a turn limit`);
    assert.ok(task.limits.wallTimeMs > 0, `${task.id} has a time limit`);
    assert.ok(task.verifier.probe.endsWith(".test.ts"), `${task.id} has a probe`);
  }
});

test("the plan has one cell per task and arm pair", () => {
  const plan = buildPlan({ tasks: TASKS, arms: ARMS, model: MODEL });
  assert.equal(plan.cells.length, 64);
  const seen = new Set<string>();
  for (const cell of plan.cells) {
    const key = `${cell.taskId}/${cell.armId}`;
    assert.equal(seen.has(key), false, `duplicate cell ${key}`);
    seen.add(key);
  }
  assert.equal(seen.size, 64);
});

test("each task's cells are rotated so no arm always runs first", () => {
  const plan = buildPlan({ tasks: TASKS, arms: ARMS, model: MODEL });
  for (const [index, task] of TASKS.entries()) {
    const cells = plan.cells.filter((cell) => cell.taskId === task.id);
    assert.equal(cells.length, 4);
    assert.deepEqual(
      cells.map((cell) => cell.armId).sort(),
      ["A", "B", "C", "D"],
    );
    assert.equal(cells[0]?.armId, ARMS[index % ARMS.length]?.id, `task ${task.id} rotation`);
    assert.deepEqual(
      cells.map((cell) => cell.order),
      [0, 1, 2, 3],
    );
  }
});

test("the printed plan names the model, the cells and the estimated attempts", () => {
  const plan = buildPlan({ tasks: TASKS, arms: ARMS, model: MODEL });
  const lines = formatPlan(plan, {
    allowed: true,
    refusals: [],
    warnings: [],
    maxAttempts: undefined,
    budgetUsd: undefined,
    budgetTokens: undefined,
  }).join("\n");
  assert.match(lines, /example\/model/);
  assert.match(lines, /64 cells/);
  assert.match(lines, /16 tasks x 4 arms/);
  assert.match(lines, /estimated attempts: 64/);
  for (const task of TASKS) {
    assert.ok(lines.includes(task.id), `plan lists ${task.id}`);
  }
  assert.ok(lines.includes("order: rotated per task"));
});

test("a live run without the approval variable is refused", () => {
  const plan = buildPlan({ tasks: TASKS, arms: ARMS, model: MODEL });
  const decision = evaluateLaunch({ plan, options: liveOptions(), env: {} });
  assert.equal(decision.allowed, false);
  assert.ok(
    decision.refusals.some((reason) => reason.includes(APPROVAL_ENV)),
    decision.refusals.join(" | "),
  );
});

test("a live run without an attempt cap or a budget is refused", () => {
  const plan = buildPlan({ tasks: TASKS, arms: ARMS, model: MODEL });
  const missingCap = evaluateLaunch({
    plan,
    options: liveOptions({ maxAttempts: undefined }),
    env: APPROVED_ENV,
  });
  assert.equal(missingCap.allowed, false);
  assert.ok(missingCap.refusals.some((reason) => reason.includes("--max-attempts")));

  const missingBudget = evaluateLaunch({
    plan,
    options: liveOptions({ budgetUsd: undefined }),
    env: APPROVED_ENV,
  });
  assert.equal(missingBudget.allowed, false);
  assert.ok(missingBudget.refusals.some((reason) => reason.includes("--budget-usd")));

  const tokenBudget = evaluateLaunch({
    plan,
    options: liveOptions({ budgetUsd: undefined, budgetTokens: 500_000 }),
    env: APPROVED_ENV,
  });
  assert.equal(tokenBudget.allowed, true, tokenBudget.refusals.join(" | "));
});

test("a live run without an explicit model is refused", () => {
  const plan = buildPlan({ tasks: TASKS, arms: ARMS, model: MODEL });
  const decision = evaluateLaunch({ plan, options: liveOptions({ model: undefined }), env: APPROVED_ENV });
  assert.equal(decision.allowed, false);
  assert.ok(decision.refusals.some((reason) => reason.includes("--model")));
});

test("a plan that does not fit the attempt cap is refused, not trimmed", () => {
  const plan = buildPlan({ tasks: TASKS, arms: ARMS, model: MODEL });
  const decision = evaluateLaunch({ plan, options: liveOptions({ maxAttempts: 8 }), env: APPROVED_ENV });
  assert.equal(decision.allowed, false);
  assert.ok(
    decision.refusals.some((reason) => reason.includes("64 attempts") && reason.includes("8")),
    decision.refusals.join(" | "),
  );
});

test("invalid caps are refused", () => {
  const plan = buildPlan({ tasks: TASKS, arms: ARMS, model: MODEL });
  for (const options of [
    liveOptions({ maxAttempts: 0 }),
    liveOptions({ maxAttempts: 1.5 }),
    liveOptions({ budgetUsd: 0 }),
    liveOptions({ budgetTokens: -1 }),
  ]) {
    const decision = evaluateLaunch({ plan, options, env: APPROVED_ENV });
    assert.equal(decision.allowed, false, JSON.stringify(options));
  }
});

test("the approved live run is allowed and carries its caps", () => {
  const plan = buildPlan({ tasks: TASKS, arms: ARMS, model: MODEL });
  const decision = evaluateLaunch({ plan, options: liveOptions(), env: APPROVED_ENV });
  assert.equal(decision.allowed, true, decision.refusals.join(" | "));
  assert.equal(decision.maxAttempts, 64);
  assert.equal(decision.budgetUsd, 10);
});

test("arm B is refused until the conventional CodeGraph extension is supplied", () => {
  const plan = buildPlan({ tasks: TASKS, arms: ARMS, model: MODEL });
  const refused = evaluateLaunch({ plan, options: liveOptions(), env: APPROVAL_ONLY });
  assert.equal(refused.allowed, false);
  assert.ok(
    refused.refusals.some((reason) => reason.includes("PI_PILOT_CODEGRAPH_EXTENSION")),
    refused.refusals.join(" | "),
  );

  const supplied = evaluateLaunch({
    plan,
    options: liveOptions(),
    env: { ...APPROVED_ENV, PI_PILOT_CODEGRAPH_EXTENSION: "/opt/codegraph/extension.ts" },
  });
  assert.equal(supplied.allowed, true, supplied.refusals.join(" | "));
});

test("a dry run needs only the explicit model and warns instead of refusing", () => {
  const plan = buildPlan({ tasks: TASKS, arms: ARMS, model: MODEL });
  const decision = evaluateLaunch({
    plan,
    options: { dryRun: true, model: MODEL },
    env: {},
  });
  assert.equal(decision.allowed, true, decision.refusals.join(" | "));
  assert.ok(decision.warnings.some((warning) => warning.includes(APPROVAL_ENV)));

  const noModel = evaluateLaunch({ plan, options: { dryRun: true }, env: {} });
  assert.equal(noModel.allowed, false);
  assert.ok(noModel.refusals.some((reason) => reason.includes("--model")));
});
