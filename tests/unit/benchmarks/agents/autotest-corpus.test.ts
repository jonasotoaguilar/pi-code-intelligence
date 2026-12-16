import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  AUTOTEST_ADD_FEATURE_FILES,
  AUTOTEST_FIX_BEHAVIOR_FILES,
  AUTOTEST_RENAME_FILES,
  AUTOTEST_RENAME_NEW,
  AUTOTEST_RENAME_OLD,
  AUTOTEST_SOLUTIONS,
  AUTOTEST_TASKS,
} from "../../../../benchmarks/agents/corpus/autotest/tasks.ts";
import {
  AUTOTEST_FIXTURE_DIR,
  autotestFixtureDigest,
  listAutotestFixtureFiles,
  materializeAutotestFixture,
} from "../../../../benchmarks/agents/corpus/autotest/workspace.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const BENCH_DIR = resolve(HERE, "../../../../benchmarks/agents");
const PROBES_DIR = join(BENCH_DIR, "corpus/probes");
const AUTOTEST_DIR = join(BENCH_DIR, "corpus/autotest");
const GOLD_SOLUTIONS = join(AUTOTEST_DIR, "gold/solutions");

function referenceJson(taskId: string): unknown {
  return JSON.parse(readFileSync(join(GOLD_SOLUTIONS, `${taskId}.json`), "utf8")) as unknown;
}

test("the autotest corpus has three deterministic tasks with committed probes and gold", () => {
  const ids = AUTOTEST_TASKS.map((task) => task.id);
  assert.deepEqual(ids, ["autotest-fix-behavior", "autotest-add-feature", "autotest-refactor-rename"]);
  assert.equal(new Set(ids).size, ids.length, "task ids are unique");
  for (const task of AUTOTEST_TASKS) {
    assert.equal(task.fixture, "autotest", `${task.id} runs on the committed autotest fixture`);
    assert.equal(task.verifier.probe, `${task.id}.test.ts`, `${task.id} follows probe naming`);
    assert.ok(existsSync(join(PROBES_DIR, task.verifier.probe)), `${task.id} has a committed probe`);
    assert.deepEqual(task.verifier.protectedPaths, ["."], `${task.id} protects the whole fixture`);
    assert.ok((task.verifier.editable ?? []).length > 0, `${task.id} declares allowed changed files`);
    for (const path of task.verifier.editable ?? []) {
      assert.ok(
        existsSync(join(AUTOTEST_FIXTURE_DIR, path)),
        `${task.id} editable file ${path} is committed in the fixture`,
      );
    }
    assert.ok(task.limits.maxTurns >= 12, `${task.id} has a generous turn cap`);
    assert.ok(task.limits.wallTimeMs >= 300_000, `${task.id} has a generous wall-time cap`);
    assert.ok(task.prompt.length > 120, `${task.id} has a fixed prompt naming its deliverable`);
    assert.ok(existsSync(join(GOLD_SOLUTIONS, `${task.id}.json`)), `${task.id} has a gold solution file`);
  }

  const fix = AUTOTEST_TASKS.find((task) => task.id === "autotest-fix-behavior");
  assert.ok(fix);
  assert.deepEqual(fix.verifier.editable, [...AUTOTEST_FIX_BEHAVIOR_FILES]);
  assert.equal(fix.plant, "autotest/patches/inject-discount-bug.patch");
  assert.ok(
    existsSync(join(BENCH_DIR, "corpus", fix.plant)),
    "the bug-planting patch is committed under the autotest corpus",
  );

  const add = AUTOTEST_TASKS.find((task) => task.id === "autotest-add-feature");
  assert.ok(add);
  assert.deepEqual(add.verifier.editable, [...AUTOTEST_ADD_FEATURE_FILES]);

  const rename = AUTOTEST_TASKS.find((task) => task.id === "autotest-refactor-rename");
  assert.ok(rename);
  assert.equal(rename.taskClass, "multi-file-refactor");
  assert.deepEqual(rename.verifier.editable, [...AUTOTEST_RENAME_FILES]);
  assert.equal(AUTOTEST_RENAME_OLD, "formatCents");
  assert.equal(AUTOTEST_RENAME_NEW, "formatMoney");
});

test("the committed autotest reference solutions repeat the task constants", () => {
  for (const task of AUTOTEST_TASKS) {
    const solution = AUTOTEST_SOLUTIONS[task.id];
    assert.ok(solution !== undefined, `${task.id} has reference solution bytes`);
    assert.deepEqual(referenceJson(task.id), solution);
    assert.deepEqual(
      Object.keys(solution).sort(),
      [...(task.verifier.editable ?? [])].sort(),
      `${task.id} reference solution covers exactly its editable files`,
    );
    for (const [path, content] of Object.entries(solution)) {
      assert.ok(content.length > 0, `${task.id} solution ${path} is non-empty`);
    }
  }
});

test("the fixture is a real node --test project with multiple modules and tests", () => {
  const files = listAutotestFixtureFiles();
  for (const expected of [
    "package.json",
    "README.md",
    "src/money.mjs",
    "src/discount.mjs",
    "src/cart.mjs",
    "src/catalog.mjs",
    "tests/money.test.mjs",
    "tests/discount.test.mjs",
    "tests/cart.test.mjs",
    "tests/catalog.test.mjs",
  ]) {
    assert.ok(files.includes(expected), `${expected} is committed`);
  }
  const manifest = JSON.parse(readFileSync(join(AUTOTEST_FIXTURE_DIR, "package.json"), "utf8")) as {
    scripts?: { test?: string };
  };
  assert.match(manifest.scripts?.test ?? "", /\bnode\s+--test\b/);
  assert.deepEqual(files.filter((file) => /gold|answer\.json|\.pilot-verify/.test(file)), []);
  assert.match(autotestFixtureDigest(), /^[0-9a-f]{12}$/);
  assert.equal(autotestFixtureDigest(), autotestFixtureDigest(), "the fixture digest is stable");
});

test("the materialized fixture equals the committed tree and its shipped suite passes", async () => {
  const fixture = await materializeAutotestFixture();
  try {
    const expected = listAutotestFixtureFiles();
    for (const path of expected) {
      assert.deepEqual(
        readFileSync(join(fixture.root, path)),
        readFileSync(join(AUTOTEST_FIXTURE_DIR, path)),
        path,
      );
    }
    const env = { ...process.env };
    delete env["NODE_TEST_CONTEXT"];
    const run = spawnSync(process.execPath, ["--test"], {
      cwd: fixture.root,
      encoding: "utf8",
      timeout: 30_000,
      env,
    });
    assert.equal(run.status, 0, `shipped tests pass:\n${run.stdout}\n${run.stderr}`);
  } finally {
    fixture.cleanup();
  }
});
