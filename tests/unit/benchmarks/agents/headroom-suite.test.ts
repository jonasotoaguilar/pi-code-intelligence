import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dirname } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { HEADROOM_TASKS } from "../../../../benchmarks/agents/corpus/headroom/tasks.ts";
import { materializeHeadroomFixture } from "../../../../benchmarks/agents/corpus/headroom/workspace.ts";
import { SUITES, SUITE_NAMES, buildPlan } from "../../../../benchmarks/agents/plan.ts";
import { createLiveDependencies, main, type PilotDependencies } from "../../../../benchmarks/agents/runner.ts";
import { materializeWorkspace } from "../../../../benchmarks/agents/workspace.ts";
import type { AgentTask } from "../../../../benchmarks/agents/types.ts";

/**
 * The headroom suite as a plan and as a cell.
 *
 * Three claims are pinned here, and each of them is a way the corpus could exist and measure
 * nothing: the suite is not registered, so no cell is ever planned; the plan carries no arm that
 * runs this package's replacement surface, so a cell cannot say whether replacing beats adding; and a
 * headroom cell is verified against another suite's fixture, so every protected path reads as a
 * changed tree and the probe's verdict is never the one recorded.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const HEADROOM_ANSWERS = join(HERE, "../../../../benchmarks/agents/corpus/headroom/gold/answers");

/** A dependency set no dry run may reach: each of these throwing is the assertion that it did not. */
const UNUSED: PilotDependencies = {
  now: () => 0,
  hostVersion: () => "headroom-suite-test",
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

test("the registry plans the headroom suite, and every other suite keeps its cells", () => {
  assert.equal(SUITES.headroom.tasks, HEADROOM_TASKS);
  assert.ok(SUITE_NAMES.includes("headroom"), "the suite is reachable by its own name");

  const plan = buildPlan({
    tasks: SUITES.headroom.tasks,
    arms: SUITES.headroom.arms,
    model: "example/model",
    suite: "headroom",
  });
  assert.equal(plan.cells.length, HEADROOM_TASKS.length * SUITES.headroom.arms.length);
  assert.equal(plan.cells.length, 12, "four tasks x three arms");
  for (const task of HEADROOM_TASKS) {
    const cells = plan.cells.filter((cell) => cell.taskId === task.id);
    assert.deepEqual(
      cells.map((cell) => cell.armId).sort(),
      SUITES.headroom.arms.map((arm) => arm.id).sort(),
      `${task.id} sees every arm exactly once`,
    );
  }

  // The other three suites keep the numbers every recorded run was taken with.
  assert.equal(buildPlan({ tasks: SUITES.agents.tasks, arms: SUITES.agents.arms, model: "m", suite: "agents" }).cells.length, 64);
  assert.equal(
    buildPlan({ tasks: SUITES["non-code"].tasks, arms: SUITES["non-code"].arms, model: "m", suite: "non-code" }).cells.length,
    48,
  );
  assert.equal(buildPlan({ tasks: SUITES.repos.tasks, arms: SUITES.repos.arms, model: "m", suite: "repos" }).cells.length, 52);
});

test("one planned arm runs the replacement surface, so a cell can say what answered", () => {
  const arms = SUITES.headroom.arms;
  assert.deepEqual(arms.map((arm) => arm.id), ["A", "C", "R"]);
  const replacement = arms.filter((arm) => arm.integration?.mode === "replacement");
  assert.equal(replacement.length, 1, "exactly one arm asks this package to own a native name");
  const [arm] = replacement;
  assert.deepEqual(arm?.integration?.replaceTools, ["grep", "read", "edit", "bash"]);
  assert.equal(arm?.extensions.length, 1, "the replacement arm loads this package");
  assert.ok(arm?.cellEnv !== undefined, "the arm states the environment registration depends on");
  assert.equal(arms[0]?.extensions.length, 0, "the baseline stays bare Pi");
});

test("the dry run plans twelve cells and starts nothing", async () => {
  const lines: string[] = [];
  const exitCode = await main(["--dry-run", "--model", "example/model", "--suite", "headroom"], {
    env: {},
    deps: UNUSED,
    write: (line) => lines.push(line),
    writeError: (line) => lines.push(line),
  });
  const printed = lines.join("\n");
  assert.equal(exitCode, 0, printed);
  assert.ok(printed.includes("4 tasks x 3 arms = 12 cells"), printed);
  assert.ok(printed.includes("arm R (replacement-surface)"), printed);
  assert.ok(printed.includes("dry run: no process was started"), printed);
});

test("a headroom task is materialized from the headroom fixture", async () => {
  const fixture = await materializeWorkspace({ fixture: "headroom" });
  try {
    assert.ok(readFileSync(join(fixture.root, "README.md"), "utf8").includes("Ledger Gateway"));
    assert.ok(readFileSync(join(fixture.root, "src/http/router.ts"), "utf8").includes("loadHandler"));
    assert.match(fixture.fixtureCommit, /^[0-9a-f]{12}$/, "the cell records the content it ran against");
  } finally {
    fixture.cleanup();
  }
});

test("a headroom cell is verified against the headroom fixture, not another suite's", async () => {
  const task = HEADROOM_TASKS.find((candidate) => candidate.id === "headroom-callers-aliased") as AgentTask;
  const fixture = await materializeHeadroomFixture();
  try {
    writeFileSync(join(fixture.root, "answer.json"), readFileSync(join(HEADROOM_ANSWERS, `${task.id}.json`), "utf8"));
    const result = await createLiveDependencies().verify(task, fixture.root);
    assert.equal(result.passed, true, `${result.probe}\n${result.failures.join("\n")}\n${result.output}`);
    assert.deepEqual(result.failures, []);
  } finally {
    fixture.cleanup();
  }
});
