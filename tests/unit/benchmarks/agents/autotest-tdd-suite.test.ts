import assert from "node:assert/strict";
import { test } from "node:test";

import { AUTOTEST_TDD_TASKS } from "../../../../benchmarks/agents/corpus/autotest-tdd/tasks.ts";
import { SUITES, SUITE_NAMES, buildPlan } from "../../../../benchmarks/agents/plan.ts";
import { main, type PilotDependencies } from "../../../../benchmarks/agents/runner.ts";

const MODEL = "example/model";

const UNUSED: PilotDependencies = {
  now: () => 0,
  hostVersion: () => "autotest-tdd-suite-test",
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

test("the autotest-tdd suite is registered with its own defaults", () => {
  assert.ok(SUITE_NAMES.includes("autotest-tdd"));
  assert.equal(SUITES["autotest-tdd"].tasks, AUTOTEST_TDD_TASKS);
  assert.equal(AUTOTEST_TDD_TASKS.length, 6);
  assert.deepEqual(
    SUITES["autotest-tdd"].arms.map((arm) => arm.id),
    ["A", "R", "AT", "ATG"],
    "bare Pi, replacement, replacement plus autoTest, and plus no-rerun guidance",
  );
  const plan = buildPlan({
    tasks: SUITES["autotest-tdd"].tasks,
    arms: SUITES["autotest-tdd"].arms,
    model: MODEL,
    suite: "autotest-tdd",
  });
  assert.equal(plan.cells.length, 24, "six tasks x four arms by default at one repetition");
  for (const task of AUTOTEST_TDD_TASKS) {
    assert.deepEqual(
      plan.cells.filter((cell) => cell.taskId === task.id).map((cell) => cell.armId).sort(),
      ["A", "AT", "ATG", "R"],
      `${task.id} sees every default arm exactly once`,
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
    autotest: 9,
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

test("the dry run with six arms and three repetitions prints 6 x 6 x 3 = 108 cells", async () => {
  const lines: string[] = [];
  const exitCode = await main(
    [
      "--dry-run",
      "--suite",
      "autotest-tdd",
      "--arms",
      "A,R,AT,ATG,ATD,ATC",
      "--repetitions",
      "3",
      "--model",
      MODEL,
    ],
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
    printed.includes("6 tasks x 6 arms x 3 repetitions = 108 cells, one run per cell"),
    printed,
  );
  assert.ok(printed.includes("estimated attempts: 108"), printed);
  for (const label of [
    "arm A (native-pi)",
    "arm R (replacement-surface)",
    "arm AT (replacement-autotest)",
    "arm ATG (replacement-autotest-guidance)",
    "arm ATD (replacement-autotest-direct)",
    "arm ATC (replacement-autotest-code-trigger)",
  ]) {
    assert.ok(printed.includes(label), `${label} planned: ${printed}`);
  }
  for (const task of AUTOTEST_TDD_TASKS) {
    assert.ok(printed.includes(task.id), `plan lists ${task.id}`);
  }
  assert.ok(printed.includes("dry run: no process was started"), printed);
});

test("--arms ATG,ATD,ATC selects the policy arms on the new suite", async () => {
  const lines: string[] = [];
  const exitCode = await main(
    ["--dry-run", "--suite", "autotest-tdd", "--arms", "ATG,ATD,ATC", "--model", MODEL],
    {
      env: {},
      deps: UNUSED,
      write: (line) => lines.push(line),
      writeError: (line) => lines.push(line),
    },
  );
  const printed = lines.join("\n");
  assert.equal(exitCode, 0, printed);
  assert.ok(printed.includes("6 tasks x 3 arms = 18 cells, one run per cell"), printed);
  for (const label of [
    "arm ATG (replacement-autotest-guidance)",
    "arm ATD (replacement-autotest-direct)",
    "arm ATC (replacement-autotest-code-trigger)",
  ]) {
    assert.ok(printed.includes(label), printed);
  }
  assert.equal(printed.includes("arm R (replacement-surface)"), false);
});

test("the default autotest-tdd dry run prints 24 cells", async () => {
  const lines: string[] = [];
  const exitCode = await main(["--dry-run", "--suite", "autotest-tdd", "--model", MODEL], {
    env: {},
    deps: UNUSED,
    write: (line) => lines.push(line),
    writeError: (line) => lines.push(line),
  });
  const printed = lines.join("\n");
  assert.equal(exitCode, 0, printed);
  assert.ok(printed.includes("6 tasks x 4 arms = 24 cells, one run per cell"), printed);
});
