import assert from "node:assert/strict";
import { test } from "node:test";

import { ARCH_TASKS } from "../../../../benchmarks/agents/corpus/arch/tasks.ts";
import { SUITES, SUITE_NAMES, buildPlan } from "../../../../benchmarks/agents/plan.ts";
import { main, type PilotDependencies } from "../../../../benchmarks/agents/runner.ts";

const UNUSED: PilotDependencies = {
  now: () => 0,
  hostVersion: () => "arch-suite-test",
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

test("the registry plans the arch suite and every other suite keeps its cells", () => {
  assert.equal(SUITES.arch.tasks, ARCH_TASKS);
  assert.ok(SUITE_NAMES.includes("arch"), "the suite is reachable by its own name");
  assert.deepEqual(
    SUITES.arch.arms.map((arm) => arm.id),
    ["A", "C", "R"],
    "bare Pi, explore declared and the same-name replacement surface",
  );
  const plan = buildPlan({ tasks: SUITES.arch.tasks, arms: SUITES.arch.arms, model: "example/model", suite: "arch" });
  assert.equal(plan.cells.length, ARCH_TASKS.length * SUITES.arch.arms.length);
  assert.equal(plan.cells.length, 24, "eight tasks x three arms");
  for (const task of ARCH_TASKS) {
    assert.deepEqual(
      plan.cells.filter((cell) => cell.taskId === task.id).map((cell) => cell.armId).sort(),
      ["A", "C", "R"],
      `${task.id} sees every arm exactly once`,
    );
  }
  assert.equal(buildPlan({ tasks: SUITES.agents.tasks, arms: SUITES.agents.arms, model: "m", suite: "agents" }).cells.length, 64);
  assert.equal(buildPlan({ tasks: SUITES["non-code"].tasks, arms: SUITES["non-code"].arms, model: "m", suite: "non-code" }).cells.length, 48);
  assert.equal(buildPlan({ tasks: SUITES.repos.tasks, arms: SUITES.repos.arms, model: "m", suite: "repos" }).cells.length, 52);
  assert.equal(buildPlan({ tasks: SUITES.headroom.tasks, arms: SUITES.headroom.arms, model: "m", suite: "headroom" }).cells.length, 12);
  assert.equal(buildPlan({ tasks: SUITES.scale.tasks, arms: SUITES.scale.arms, model: "m", suite: "scale" }).cells.length, 18);
});

test("the arch dry run with A,C,R and five repetitions prints the plan and starts nothing", async () => {
  const lines: string[] = [];
  const exitCode = await main(
    ["--dry-run", "--suite", "arch", "--arms", "A,C,R", "--repetitions", "5", "--model", "example/model"],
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
    printed.includes("Architecture pilot plan: 8 tasks x 3 arms x 5 repetitions = 120 cells, one run per cell"),
    printed,
  );
  assert.ok(printed.includes("repetitions: 5 (indices 0..4, grouped per task)"), printed);
  assert.ok(printed.includes("estimated attempts: 120"), printed);
  assert.ok(printed.includes("arm A (native-pi)"), printed);
  assert.ok(printed.includes("arm C (explore)"), printed);
  assert.ok(printed.includes("arm R (replacement-surface)"), printed);
  assert.ok(printed.includes("dry run: no process was started"), printed);
});

test("the plain arch dry run prints the twenty-four-cell plan", async () => {
  const lines: string[] = [];
  const exitCode = await main(["--dry-run", "--suite", "arch", "--model", "example/model"], {
    env: {},
    deps: UNUSED,
    write: (line) => lines.push(line),
    writeError: (line) => lines.push(line),
  });
  const printed = lines.join("\n");
  assert.equal(exitCode, 0, printed);
  assert.ok(printed.includes("Architecture pilot plan: 8 tasks x 3 arms = 24 cells, one run per cell"), printed);
  assert.ok(printed.includes("dry run: no process was started"), printed);
});

test("the arch dry run with A,U,C and three repetitions prints 8 tasks x 3 arms x 3 reps = 72 cells", async () => {
  const lines: string[] = [];
  const exitCode = await main(
    ["--dry-run", "--suite", "arch", "--arms", "A,U,C", "--repetitions", "3", "--model", "example/model"],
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
    printed.includes("Architecture pilot plan: 8 tasks x 3 arms x 3 repetitions = 72 cells, one run per cell"),
    printed,
  );
  assert.ok(printed.includes("estimated attempts: 72"), printed);
  assert.ok(printed.includes("dry run: no process was started"), printed);
});
