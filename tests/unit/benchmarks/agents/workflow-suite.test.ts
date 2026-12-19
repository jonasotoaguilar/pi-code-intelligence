import assert from "node:assert/strict";
import { test } from "node:test";

import { ARCH_TASKS } from "../../../../benchmarks/agents/corpus/arch/tasks.ts";
import {
  AUTOTEST_TDD_RENAME_FILES,
  AUTOTEST_TDD_TASKS,
} from "../../../../benchmarks/agents/corpus/autotest-tdd/tasks.ts";
import { REPO_TASKS } from "../../../../benchmarks/agents/corpus/repos/tasks.ts";
import { WORKFLOW_TASKS } from "../../../../benchmarks/agents/corpus/workflow/tasks.ts";
import { SUITES, SUITE_NAMES, buildPlan } from "../../../../benchmarks/agents/plan.ts";

const MODEL = "example/model";

function mustFind(tasks: typeof WORKFLOW_TASKS, id: string) {
  const task = tasks.find((candidate) => candidate.id === id);
  assert.ok(task !== undefined, `${id} exists`);
  return task;
}

test("the workflow suite is registered opt-in with native A and product S by default", () => {
  assert.ok(SUITE_NAMES.includes("workflow"), "workflow is reachable by its own name");
  assert.equal(SUITES.workflow.name, "workflow");
  assert.equal(SUITES.workflow.tasks, WORKFLOW_TASKS, "the registry holds the workflow corpus itself");
  assert.equal(WORKFLOW_TASKS.length, 4, "four cases: feature, refactor, fix, evidence question");
  assert.deepEqual(
    WORKFLOW_TASKS.map((task) => task.id),
    [
      "repo-express-impl-timeout",
      "autotest-tdd-refactor-normal",
      "autotest-tdd-fix-normal",
      "workflow-hono-middleware-split",
    ],
    "the four cases keep their honest identities, in workflow order",
  );
  assert.equal(new Set(WORKFLOW_TASKS.map((task) => task.id)).size, 4, "task ids are unique in the suite");

  assert.deepEqual(
    SUITES.workflow.arms.map((arm) => arm.id),
    ["A", "S"],
    "defaults are native Pi against the shipped product surface, and nothing else",
  );

  const plan = buildPlan({
    tasks: SUITES.workflow.tasks,
    arms: SUITES.workflow.arms,
    model: MODEL,
    suite: "workflow",
  });
  assert.equal(plan.suite, "workflow");
  assert.equal(plan.repetitions, 1);
  assert.equal(plan.cells.length, 8, "four tasks x two arms at one repetition");
  for (const task of WORKFLOW_TASKS) {
    assert.deepEqual(
      plan.cells.filter((cell) => cell.taskId === task.id).map((cell) => cell.armId).sort(),
      ["A", "S"],
      `${task.id} sees every default arm exactly once`,
    );
  }
});

test("the three mutating cases reuse the proven tasks verbatim, probe and materializer included", () => {
  const feature = mustFind(WORKFLOW_TASKS, "repo-express-impl-timeout");
  assert.equal(
    feature,
    mustFind(REPO_TASKS, "repo-express-impl-timeout"),
    "the feature case is the pinned Express task itself, not a copy",
  );
  assert.equal(feature.taskClass, "multi-file-refactor");
  assert.equal(feature.repo?.url, "https://github.com/expressjs/express");
  assert.equal(feature.repo?.install, true, "the pinned clone is installed so the probe can require it");
  assert.deepEqual(feature.verifier.editable, ["lib/utils.js", "lib/application.js", "lib/response.js"]);
  assert.equal(feature.verifier.probe, "repo-express-impl-timeout.test.ts");
  assert.equal(feature.change?.files, 3, "the feature spans three known files");

  const refactor = mustFind(WORKFLOW_TASKS, "autotest-tdd-refactor-normal");
  assert.equal(
    refactor,
    mustFind(AUTOTEST_TDD_TASKS, "autotest-tdd-refactor-normal"),
    "the refactor case is the proven rename task itself, not a copy",
  );
  assert.equal(refactor.taskClass, "multi-file-refactor");
  assert.equal(refactor.fixture, "autotest-tdd", "the committed pricing/order fixture materializes it");
  assert.deepEqual(refactor.verifier.editable, [...AUTOTEST_TDD_RENAME_FILES]);
  assert.equal(refactor.verifier.editable?.length, 7, "seven edited files");
  assert.equal(refactor.verifier.probe, "autotest-tdd-refactor.test.ts");

  const fix = mustFind(WORKFLOW_TASKS, "autotest-tdd-fix-normal");
  assert.equal(
    fix,
    mustFind(AUTOTEST_TDD_TASKS, "autotest-tdd-fix-normal"),
    "the fix case is the proven planted-bug task itself, not a copy",
  );
  assert.equal(fix.taskClass, "test-failure");
  assert.equal(fix.fixture, "autotest-tdd");
  assert.equal(fix.plant, "autotest-tdd/patches/inject-order-bug.patch", "the shipped tests fail on the planted bug");
  assert.deepEqual(fix.verifier.editable, ["src/order.mjs"], "only the buggy source may change");
  assert.equal(fix.verifier.probe, "autotest-tdd-fix.test.ts");
});

test("the evidence case adapts the pinned Hono arch task without giving away paths, symbols or how-to", () => {
  const source = mustFind(ARCH_TASKS, "arch-hono-middleware-reexports");
  const task = mustFind(WORKFLOW_TASKS, "workflow-hono-middleware-split");

  assert.notEqual(task.id, source.id, "a changed prompt carries its own honest task identity");
  assert.notEqual(task.prompt, source.prompt, "the workflow prompt is the less-prescriptive variant");
  assert.deepEqual(task.verifier, source.verifier, "the existing probe still grades this task, unchanged");
  assert.equal(task.verifier.probe, "arch-hono-middleware-reexports.test.ts");
  assert.deepEqual(task.repo, source.repo, "the same pinned Hono clone materializes it");
  assert.equal(task.repo?.url, "https://github.com/honojs/hono");
  assert.deepEqual(task.limits, source.limits);
  assert.deepEqual(task.search, source.search);
  assert.equal(task.tier, source.tier);
  assert.equal(task.front, source.front);

  for (const given of [
    "src/middleware",
    "index.ts",
    "export {",
    "export ",
    "jwk",
    "jwt",
    "language",
    "request-id",
    "secure-headers",
    "timing",
    "re-export",
  ]) {
    assert.ok(!task.prompt.includes(given), `the prompt does not give away ${given}`);
  }

  assert.ok(task.prompt.includes('{"middleware": ['), "the deliverable keeps the probe's exact answer schema");
  assert.ok(task.prompt.includes("sorted"), "the schema still pins the entry order");
  assert.ok(task.prompt.includes("answer.json"), "the deliverable is still the graded answer file");
});

test("existing suites keep their default plans and arms", () => {
  const expectedCells: Readonly<Record<string, number>> = {
    agents: 64,
    "non-code": 48,
    repos: 52,
    headroom: 12,
    scale: 18,
    arch: 24,
    hard: 12,
    autotest: 9,
    "autotest-tdd": 24,
  };
  for (const [name, expected] of Object.entries(expectedCells)) {
    const suite = SUITES[name as keyof typeof SUITES];
    assert.ok(suite !== undefined, `${name} exists`);
    const plan = buildPlan({ tasks: suite.tasks, arms: suite.arms, model: MODEL, suite: suite.name });
    assert.equal(plan.cells.length, expected, `${name} keeps its default cells`);
  }
  assert.deepEqual(SUITES.arch.arms.map((arm) => arm.id), ["A", "C", "R"], "arch arms unchanged");
  assert.deepEqual(
    SUITES["autotest-tdd"].arms.map((arm) => arm.id),
    ["A", "R", "AT", "ATG"],
    "autotest-tdd arms unchanged",
  );
  assert.deepEqual(
    SUITES.repos.arms.map((arm) => arm.id),
    ["A", "C", "P", "R"],
    "repos arms unchanged",
  );
});
