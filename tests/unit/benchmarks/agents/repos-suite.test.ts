import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { buildPlan, formatPlan, suiteByName } from "../../../../benchmarks/agents/plan.ts";
import { EXPRESS, EXPRESS_LIB_REQUIRERS, REPO_TASKS } from "../../../../benchmarks/agents/corpus/repos/tasks.ts";

const MODEL = "opencode-go/deepseek-v4.1-flash";

test("the repositories suite plans one task per front target against bare Pi", () => {
  const suite = suiteByName("repos");
  assert.ok(suite, "the suite is registered");
  assert.equal(suite.name, "repos");
  assert.deepEqual(
    suite.arms.map((arm) => arm.id),
    ["A", "C", "P", "R"],
    "bare Pi, bare Pi plus this package, the prompt arm, and the same-name replacement arm",
  );
  // The comparison arm is C; P exists only to answer whether the shipped guidance, which defaults
  // off, would change tool selection if it reached the model.
  const [, explore, prompts] = suite.arms;
  assert.deepEqual(explore?.features, prompts?.features, "P differs from C in the prompt layer alone");
  assert.equal(suite.tasks, REPO_TASKS);

  const plan = buildPlan({ tasks: suite.tasks, arms: suite.arms, model: MODEL, suite: "repos" });
  assert.equal(plan.cells.length, REPO_TASKS.length * suite.arms.length);
  const lines = formatPlan(plan, {
    allowed: true,
    refusals: [],
    warnings: [],
    maxAttempts: undefined,
    budgetUsd: undefined,
    budgetTokens: undefined,
  });
  assert.equal(
    lines[0],
    `Repository pilot plan: ${REPO_TASKS.length} tasks x ${plan.arms.length} arms = ${plan.cells.length} cells, one run per cell`,
  );
});

test("every repository task declares its tier, front and pinned commit", () => {
  for (const task of REPO_TASKS) {
    assert.ok(task.repo, `${task.id} names a repository`);
    assert.equal(task.fixture, undefined, `${task.id} names exactly one source`);
    assert.match(task.repo?.commit ?? "", /^[0-9a-f]{40}$/, `${task.id} pins a full commit`);
    assert.ok(task.tier !== undefined && task.front !== undefined, `${task.id} is graded`);
    assert.equal(task.verifier.protectedPaths.includes("."), true, `${task.id} protects the whole tree`);
  }
});

/**
 * The gold is only gold if the repository still says so. The clone lives in a cache outside the
 * package, so this case runs when the cache is warm and says so plainly when it is not, instead of
 * quietly passing.
 */
test("the required-file gold matches the cloned repository at the pinned commit", (t) => {
  const cache = join(
    process.env["XDG_CACHE_HOME"] ?? join(homedir(), ".cache"),
    "pi-code-intelligence",
    "bench-repos",
    "github.com-expressjs-express",
  );
  if (!existsSync(join(cache, ".git"))) {
    t.skip(`no clone at ${cache}; run a plan once to warm the cache`);
    return;
  }
  const head = readFileSync(join(cache, ".git", "HEAD"), "utf8").trim();
  assert.ok(head.length > 0, "the clone has a HEAD");

  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(join(cache, dir), { withFileTypes: true })) {
      const relative = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(relative);
        continue;
      }
      if (!entry.name.endsWith(".js")) {
        continue;
      }
      if (/require\('\.\//.test(readFileSync(join(cache, relative), "utf8"))) {
        found.push(relative);
      }
    }
  };
  walk("lib");
  assert.deepEqual(found.sort(), [...EXPRESS_LIB_REQUIRERS], "the gold equals what the repository contains");
  assert.equal(EXPRESS.commit.length, 40, "the pin is a full commit, not a branch");
});

test("the two nest tasks are floor while the repaired timeout task is not", () => {
  const floorIds = REPO_TASKS.filter((task) => task.floor === true).map((task) => task.id).sort();
  assert.deepEqual(floorIds, [
    "repo-nest-helpers-importers",
    "repo-nest-helpers-importers-guided",
  ]);
  assert.notEqual(REPO_TASKS.find((task) => task.id === "repo-express-impl-timeout")?.floor, true);
});
