import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { SCALE_TASKS } from "../../../../benchmarks/agents/corpus/scale/tasks.ts";
import { materializeHeadroomFixture } from "../../../../benchmarks/agents/corpus/headroom/workspace.ts";
import { SUITES, SUITE_NAMES, buildPlan } from "../../../../benchmarks/agents/plan.ts";
import { createLiveDependencies, main, type PilotDependencies } from "../../../../benchmarks/agents/runner.ts";
import type { AgentTask } from "../../../../benchmarks/agents/types.ts";

/**
 * The scale suite as a plan and as a cell. It is a separate suite so the four recorded suites keep
 * their cells, and its cells run on the same committed headroom fixture through the existing loader.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SCALE_ANSWERS = join(HERE, "../../../../benchmarks/agents/corpus/scale/gold/answers");

const UNUSED: PilotDependencies = {
  now: () => 0,
  hostVersion: () => "scale-suite-test",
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

test("the registry plans the scale suite, and the four recorded suites keep their cells", () => {
  assert.equal(SUITES.scale.tasks, SCALE_TASKS);
  assert.ok(SUITE_NAMES.includes("scale"), "the suite is reachable by its own name");
  assert.deepEqual(
    SUITES.scale.arms.map((arm) => arm.id),
    ["A", "C", "R"],
    "the scale suite plans baseline, explore and replacement arms",
  );

  const plan = buildPlan({
    tasks: SUITES.scale.tasks,
    arms: SUITES.scale.arms,
    model: "example/model",
    suite: "scale",
  });
  assert.equal(plan.cells.length, SCALE_TASKS.length * SUITES.scale.arms.length);
  for (const task of SCALE_TASKS) {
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
});

test("the scale dry run with A,R and three repetitions plans the cells and starts nothing", async () => {
  const lines: string[] = [];
  const exitCode = await main(
    ["--dry-run", "--suite", "scale", "--arms", "A,R", "--repetitions", "3", "--model", "example/model"],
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
    printed.includes(
      `Scale pilot plan: ${SCALE_TASKS.length} tasks x 2 arms x 3 repetitions = ${SCALE_TASKS.length * 2 * 3} cells`,
    ),
    printed,
  );
  assert.ok(printed.includes("repetitions: 3 (indices 0..2, grouped per task)"), printed);
  assert.ok(printed.includes("arm R (replacement-surface)"), printed);
  assert.ok(printed.includes("arm A"), printed);
  assert.ok(printed.includes("dry run: no process was started"), printed);
});

test("a scale task is materialized and verified against the headroom fixture", async () => {
  const task = SCALE_TASKS.find((candidate) => candidate.id === "scale-handler-routes-read") as AgentTask;
  const fixture = await materializeHeadroomFixture();
  try {
    writeFileSync(join(fixture.root, "answer.json"), readFileSync(join(SCALE_ANSWERS, `${task.id}.json`), "utf8"));
    const result = await createLiveDependencies().verify(task, fixture.root);
    assert.equal(result.passed, true, `${result.probe}\n${result.failures.join("\n")}\n${result.output}`);
    assert.deepEqual(result.failures, []);
  } finally {
    fixture.cleanup();
  }
});
