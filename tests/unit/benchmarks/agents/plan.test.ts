import assert from "node:assert/strict";
import { test } from "node:test";

import { ARMS } from "../../../../benchmarks/agents/arms.ts";
import { TASKS } from "../../../../benchmarks/agents/corpus/tasks.ts";
import {
  APPROVAL_ENV,
  MAX_REPETITIONS,
  SUITE_NAMES,
  SUITES,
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

/* -------------------------------------------------------------------------- */
/* Repetitions: a paired run from one command                                 */
/* -------------------------------------------------------------------------- */

function noDecision(maxAttempts: number | undefined, budgetUsd: number | undefined) {
  return { allowed: true, refusals: [], warnings: [], maxAttempts, budgetUsd, budgetTokens: undefined };
}

test("repetitions multiply the plan and every cell carries its 0-based index", () => {
  const tasks = TASKS.slice(0, 2);
  const arms = ARMS.slice(0, 2);
  const plan = buildPlan({ tasks, arms, model: MODEL, repetitions: 3 });

  assert.equal(plan.repetitions, 3);
  assert.equal(plan.cells.length, tasks.length * arms.length * 3);
  const keys = new Set(plan.cells.map((cell) => `${cell.taskId}/${cell.armId}/${cell.repetition}`));
  assert.equal(keys.size, plan.cells.length, "every task x arm x repetition is its own cell");

  for (const task of tasks) {
    const cells = plan.cells.filter((cell) => cell.taskId === task.id);
    assert.deepEqual(
      cells.map((cell) => cell.repetition),
      [0, 0, 1, 1, 2, 2],
      `task ${task.id} groups its repetitions and keeps each arm set complete`,
    );
    for (const repetition of [0, 1, 2]) {
      const paired = cells.filter((cell) => cell.repetition === repetition);
      assert.deepEqual(
        paired.map((cell) => cell.armId).sort(),
        arms.map((arm) => arm.id).sort(),
        `task ${task.id} repetition ${repetition} sees every arm once`,
      );
      assert.deepEqual(
        paired.map((cell) => cell.order),
        [0, 1],
        `task ${task.id} repetition ${repetition} keeps the rotated arm order`,
      );
    }
  }
});

test("the default repetition count is one and every suite's plan ids and order are unchanged", () => {
  for (const name of SUITE_NAMES) {
    const suite = SUITES[name];
    const implicit = buildPlan({ tasks: suite.tasks, arms: suite.arms, model: MODEL, suite: name });
    const explicit = buildPlan({ tasks: suite.tasks, arms: suite.arms, model: MODEL, suite: name, repetitions: 1 });

    assert.equal(implicit.repetitions, 1, `${name} plans one repetition when none is asked for`);
    assert.deepEqual(
      explicit.cells.map((cell) => ({ taskId: cell.taskId, armId: cell.armId, order: cell.order })),
      implicit.cells.map((cell) => ({ taskId: cell.taskId, armId: cell.armId, order: cell.order })),
      `${name} keeps the same cell ids in the same order at one repetition`,
    );
    assert.deepEqual(
      implicit.cells.map((cell) => cell.repetition),
      implicit.cells.map(() => 0),
      `${name} records repetition 0 for every cell of a one-repetition plan`,
    );
    for (const [taskIndex, task] of suite.tasks.entries()) {
      const arms = implicit.cells.filter((cell) => cell.taskId === task.id).map((cell) => cell.armId);
      assert.deepEqual(
        arms,
        suite.arms.map((_, order) => suite.arms[(taskIndex + order) % suite.arms.length]?.id),
        `${name} task ${task.id} keeps the pre-repetition rotation at one repetition`,
      );
    }
  }
});

test("arm order rotates per task and repetition, so repetitions do not all start with the same arm", () => {
  const tasks = TASKS.slice(0, 2);
  const arms = ARMS.slice(0, 3);
  const plan = buildPlan({ tasks, arms, model: MODEL, repetitions: 3 });

  for (const [taskIndex, task] of tasks.entries()) {
    for (let repetition = 0; repetition < 3; repetition += 1) {
      const cells = plan.cells.filter((cell) => cell.taskId === task.id && cell.repetition === repetition);
      const rotation = (taskIndex + repetition) % arms.length;
      assert.deepEqual(
        cells.map((cell) => cell.armId),
        arms.map((_, order) => arms[(rotation + order) % arms.length]?.id),
        `${task.id} repetition ${repetition} starts at arm index ${rotation}`,
      );
      assert.deepEqual(
        cells.map((cell) => cell.order),
        arms.map((_, order) => order),
        `${task.id} repetition ${repetition} records each cell's rotated order`,
      );
    }
  }
});

test("a repeated plan prints the cell count, the repetition count and the scope of the caps", () => {
  const plan = buildPlan({ tasks: TASKS, arms: ARMS, model: MODEL, repetitions: 3 });
  const lines = formatPlan(plan, noDecision(192, 10));
  const text = lines.join("\n");

  assert.equal(lines[0], "Stage B pilot plan: 16 tasks x 4 arms x 3 repetitions = 192 cells, one run per cell");
  assert.ok(lines.includes("repetitions: 3 (indices 0..2, grouped per task)"), text);
  assert.ok(lines.includes("estimated attempts: 192"), text);
  assert.match(
    text,
    /caps: attempts 192, budget \$10 \(per run: one cap across every cell and every repetition, never per repetition\)/,
  );
  assert.ok(
    plan.cells.every((cell) => text.includes(`order ${cell.order} repetition ${cell.repetition}`)),
    "every planned cell line names its repetition, so a reader can pair them",
  );
});

test("a one-repetition plan keeps its heading and still says how the caps apply", () => {
  const plan = buildPlan({ tasks: TASKS, arms: ARMS, model: MODEL });
  const lines = formatPlan(plan, noDecision(64, 10));
  const text = lines.join("\n");

  assert.equal(lines[0], "Stage B pilot plan: 16 tasks x 4 arms = 64 cells, one run per cell");
  assert.ok(lines.includes("repetitions: 1 (indices 0..0, grouped per task)"), text);
  assert.match(
    text,
    /caps: attempts 64, budget \$10 \(per run: one cap across every cell and every repetition, never per repetition\)/,
  );
});

test("choice-v1 defaults stay the C1 arms while the GXP cycle-2 arms are selectable only", () => {
  const suite = SUITES["choice-v1"];
  assert.deepEqual(suite.arms.map((a) => a.id), ["A", "S", "SP", "L0S", "LD", "LG", "L1S", "LP", "LE", "LN"]);
  const selectable = (suite.selectableArms ?? []).map((a) => a.id);
  for (const id of ["A", "GR0", "GR3", "GR3N", "GR3E", "GR4", "GR4N", "GR4E"]) {
    assert.ok(selectable.includes(id as never), `choice-v1 selectable includes ${id}`);
  }
  for (const id of ["GR1", "GR2", "GR5", "GR3F", "GR4F"]) {
    assert.equal(selectable.includes(id as never), false, `choice-v1 selectable excludes ${id}`);
  }
  assert.equal(suite.firstBatch, true);
});

test("a repetition count below one or above the cap is refused instead of planned", () => {
  for (const repetitions of [0, -1, 1.5, Number.NaN, MAX_REPETITIONS + 1]) {
    assert.throws(
      () => buildPlan({ tasks: TASKS, arms: ARMS, model: MODEL, repetitions }),
      /--repetitions/,
      `repetitions ${String(repetitions)} is not a plan`,
    );
  }

  const capped = buildPlan({ tasks: TASKS.slice(0, 1), arms: ARMS.slice(0, 1), model: MODEL, repetitions: MAX_REPETITIONS });
  assert.equal(capped.cells.length, MAX_REPETITIONS, "the cap itself is allowed");
  assert.match(
    (() => {
      try {
        buildPlan({ tasks: TASKS, arms: ARMS, model: MODEL, repetitions: MAX_REPETITIONS + 1 });
        return "";
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    })(),
    new RegExp(`capped at ${MAX_REPETITIONS}`),
    "the refusal states the cap",
  );
});
