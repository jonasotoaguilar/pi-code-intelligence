import assert from "node:assert/strict";
import { test } from "node:test";

import { AUTOTEST_ARMS } from "../../../../benchmarks/agents/arms.ts";
import { AUTOTEST_TASKS } from "../../../../benchmarks/agents/corpus/autotest/tasks.ts";
import { SUITES, SUITE_NAMES, buildPlan } from "../../../../benchmarks/agents/plan.ts";
import { main, type PilotDependencies } from "../../../../benchmarks/agents/runner.ts";

const MODEL = "example/model";

const UNUSED: PilotDependencies = {
  now: () => 0,
  hostVersion: () => "autotest-suite-test",
  prepare: async () => {
    throw new Error("a dry run prepares no worktree");
  },
  indexPrep: async () => ({ ms: 0 }),
  launch: () => {
    throw new Error("a dry run launches no host");
  },
  verify: async () => {
    throw new Error("a dry run verifies no cell");
  },
};

test("the autotest suite is registered with A, R and AT as its default arms", () => {
  assert.ok(SUITE_NAMES.includes("autotest"));
  assert.equal(SUITES.autotest.tasks, AUTOTEST_TASKS);
  assert.equal(AUTOTEST_TASKS.length, 3);
  assert.deepEqual(
    SUITES.autotest.arms.map((arm) => arm.id),
    ["A", "R", "AT"],
    "bare Pi, the replacement surface, and replacement plus autoTest",
  );
  assert.deepEqual(AUTOTEST_ARMS.map((arm) => arm.id), ["AT"]);
  assert.equal(SUITES.autotest.arms[2], AUTOTEST_ARMS[0]);

  const plan = buildPlan({
    tasks: SUITES.autotest.tasks,
    arms: SUITES.autotest.arms,
    model: MODEL,
    suite: "autotest",
  });
  assert.equal(plan.cells.length, 9, "three tasks x three arms by default");
  for (const task of AUTOTEST_TASKS) {
    assert.deepEqual(
      plan.cells.filter((cell) => cell.taskId === task.id).map((cell) => cell.armId).sort(),
      ["A", "AT", "R"],
      `${task.id} sees every arm exactly once`,
    );
  }
});

test("existing suite default counts stay unchanged", () => {
  const counts: Readonly<Record<string, number>> = {
    agents: 64,
    "non-code": 48,
    repos: 52,
    headroom: 12,
    scale: 18,
    arch: 24,
    hard: 12,
  };
  for (const [name, expected] of Object.entries(counts)) {
    const suite = SUITES[name as keyof typeof SUITES];
    assert.ok(suite !== undefined, `${name} exists`);
    const plan = buildPlan({
      tasks: suite.tasks,
      arms: suite.arms,
      model: MODEL,
      suite: suite.name,
    });
    assert.equal(plan.cells.length, expected, `${name} keeps its default cells`);
  }
});

test("the autotest dry run with three repetitions prints 3 x 3 x 3 = 27 cells and starts nothing", async () => {
  const lines: string[] = [];
  const exitCode = await main(
    ["--dry-run", "--suite", "autotest", "--repetitions", "3", "--model", MODEL],
    {
      env: {},
      deps: UNUSED,
      write: (line) => lines.push(line),
      writeError: (line) => lines.push(line),
    },
  );
  const printed = lines.join("\n");
  assert.equal(exitCode, 0, printed);
  assert.ok(
    printed.includes("3 tasks x 3 arms x 3 repetitions = 27 cells, one run per cell"),
    printed,
  );
  assert.ok(printed.includes("estimated attempts: 27"), printed);
  for (const label of [
    "arm A (native-pi)",
    "arm R (replacement-surface)",
    "arm AT (replacement-autotest)",
  ]) {
    assert.ok(printed.includes(label), `${label} planned: ${printed}`);
  }
  for (const task of AUTOTEST_TASKS) {
    assert.ok(printed.includes(task.id), `plan lists ${task.id}`);
  }
  assert.ok(printed.includes("dry run: no process was started"), printed);
});

test("--arms A,R,AT and --arms AT work on the autotest suite", async () => {
  const allLines: string[] = [];
  const allExit = await main(
    ["--dry-run", "--suite", "autotest", "--arms", "A,R,AT", "--model", MODEL],
    {
      env: {},
      deps: UNUSED,
      write: (line) => allLines.push(line),
      writeError: (line) => allLines.push(line),
    },
  );
  const allPrinted = allLines.join("\n");
  assert.equal(allExit, 0, allPrinted);
  assert.ok(allPrinted.includes("3 tasks x 3 arms = 9 cells, one run per cell"), allPrinted);

  const atLines: string[] = [];
  const atExit = await main(
    ["--dry-run", "--suite", "autotest", "--arms", "AT", "--model", MODEL],
    {
      env: {},
      deps: UNUSED,
      write: (line) => atLines.push(line),
      writeError: (line) => atLines.push(line),
    },
  );
  const atPrinted = atLines.join("\n");
  assert.equal(atExit, 0, atPrinted);
  assert.ok(atPrinted.includes("3 tasks x 1 arms = 3 cells, one run per cell"), atPrinted);
  assert.ok(atPrinted.includes("arm AT (replacement-autotest)"), atPrinted);
  assert.equal(atPrinted.includes("arm R (replacement-surface)"), false);
});
