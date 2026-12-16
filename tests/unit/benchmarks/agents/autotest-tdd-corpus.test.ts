import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  AUTOTEST_TDD_SOLUTIONS,
  AUTOTEST_TDD_TASKS,
} from "../../../../benchmarks/agents/corpus/autotest-tdd/tasks.ts";
import {
  AUTOTEST_TDD_FIXTURE_DIR,
  autotestTddFixtureDigest,
  listAutotestTddFixtureFiles,
  materializeAutotestTddFixture,
} from "../../../../benchmarks/agents/corpus/autotest-tdd/workspace.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const BENCH_DIR = resolve(HERE, "../../../../benchmarks/agents");
const PROBES_DIR = join(BENCH_DIR, "corpus/probes");
const AUTOTEST_TDD_DIR = join(BENCH_DIR, "corpus/autotest-tdd");
const GOLD_SOLUTIONS = join(AUTOTEST_TDD_DIR, "gold/solutions");

const TASK_IDS = [
  "autotest-tdd-fix-normal",
  "autotest-tdd-fix-tdd",
  "autotest-tdd-feature-normal",
  "autotest-tdd-feature-tdd",
  "autotest-tdd-refactor-normal",
  "autotest-tdd-refactor-tdd",
] as const;

function referenceJson(taskId: string): unknown {
  return JSON.parse(readFileSync(join(GOLD_SOLUTIONS, `${taskId}.json`), "utf8")) as unknown;
}

test("the autotest-tdd corpus holds 6 tasks = 3 scenarios x normal/TDD prompt variants", () => {
  assert.deepEqual(
    AUTOTEST_TDD_TASKS.map((task) => task.id),
    [...TASK_IDS],
  );
  assert.equal(new Set(AUTOTEST_TDD_TASKS.map((task) => task.id)).size, 6);
  for (const task of AUTOTEST_TDD_TASKS) {
    assert.equal(task.fixture, "autotest-tdd", `${task.id} runs on the committed autotest-tdd fixture`);
    assert.match(task.verifier.probe, /^autotest-tdd-(fix|feature|refactor)\.test\.ts$/);
    assert.ok(existsSync(join(PROBES_DIR, task.verifier.probe)), `${task.id} has a committed probe`);
    assert.deepEqual(task.verifier.protectedPaths, ["."], `${task.id} protects the whole fixture`);
    assert.ok((task.verifier.editable ?? []).length > 0, `${task.id} declares allowed changed files`);
    for (const path of task.verifier.editable ?? []) {
      assert.ok(
        existsSync(join(AUTOTEST_TDD_FIXTURE_DIR, path)),
        `${task.id} editable file ${path} is committed in the fixture`,
      );
    }
    assert.ok(task.limits.maxTurns >= 12, `${task.id} has a generous turn cap`);
    assert.ok(task.limits.wallTimeMs >= 300_000, `${task.id} has a generous wall-time cap`);
    assert.ok(task.prompt.length > 120, `${task.id} has a fixed prompt naming its deliverable`);
    assert.ok(existsSync(join(GOLD_SOLUTIONS, `${task.id}.json`)), `${task.id} has a gold solution file`);
  }
});

test("normal prompts are plain tasks and TDD prompts require observed RED -> GREEN -> preserve", () => {
  for (const scenario of ["fix", "feature", "refactor"] as const) {
    const normal = AUTOTEST_TDD_TASKS.find((task) => task.id === `autotest-tdd-${scenario}-normal`);
    const tdd = AUTOTEST_TDD_TASKS.find((task) => task.id === `autotest-tdd-${scenario}-tdd`);
    assert.ok(normal, `${scenario} has a normal variant`);
    assert.ok(tdd, `${scenario} has a TDD variant`);
    assert.notEqual(normal.prompt, tdd.prompt, `${scenario} variants carry distinct prompts`);
    assert.match(tdd.prompt, /RED/);
    assert.match(tdd.prompt, /GREEN/);
    assert.match(tdd.prompt, /preserve/i);
    assert.match(tdd.prompt, /Gentle Shell worker style/);
    assert.equal(/\bRED\b/.test(normal.prompt), false, `${scenario} normal prompt stays the plain task`);
    assert.equal(/\bGREEN\b/.test(normal.prompt), false, `${scenario} normal prompt stays the plain task`);
    assert.equal(normal.verifier.probe, tdd.verifier.probe, `${scenario} variants share one probe`);
    assert.deepEqual(normal.verifier.editable, tdd.verifier.editable, `${scenario} variants allow the same files`);
  }
});

test("the fix variants plant the order bug and only src/order.mjs may change", () => {
  const fixTasks = AUTOTEST_TDD_TASKS.filter((task) => task.id.includes("-fix-"));
  assert.equal(fixTasks.length, 2);
  for (const task of fixTasks) {
    assert.equal(task.plant, "autotest-tdd/patches/inject-order-bug.patch");
    assert.ok(existsSync(join(BENCH_DIR, "corpus", task.plant)));
    assert.deepEqual(task.verifier.editable, ["src/order.mjs"]);
    assert.equal(task.taskClass, "test-failure");
  }
});

test("the committed autotest-tdd reference solutions repeat the task constants", () => {
  for (const task of AUTOTEST_TDD_TASKS) {
    const solution = AUTOTEST_TDD_SOLUTIONS[task.id];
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

test("the fixture is a real node --test project with multiple modules and 15-25 tests", () => {
  const files = listAutotestTddFixtureFiles();
  for (const expected of [
    "package.json",
    "README.md",
    "src/money.mjs",
    "src/tax.mjs",
    "src/discount.mjs",
    "src/cart.mjs",
    "src/catalog.mjs",
    "src/order.mjs",
    "src/checksum.mjs",
    "tests/money.test.mjs",
    "tests/catalog.test.mjs",
    "tests/checksum.test.mjs",
  ]) {
    assert.ok(files.includes(expected), `${expected} is committed`);
  }
  const testFiles = files.filter((file) => /^tests\/.*\.test\.mjs$/.test(file));
  assert.ok(testFiles.length >= 2 && testFiles.length <= 3, `2-3 test files, got ${testFiles.join(", ")}`);
  assert.ok(testFiles.includes("tests/checksum.test.mjs"), "a deterministic CPU-work test file exists");
  const testCount = testFiles.reduce((sum, file) => {
    const source = readFileSync(join(AUTOTEST_TDD_FIXTURE_DIR, file), "utf8");
    return sum + (source.match(/\btest\s*\(/g)?.length ?? 0);
  }, 0);
  assert.ok(testCount >= 15 && testCount <= 25, `15-25 shipped tests: got ${testCount}`);
  const checksumSource = readFileSync(join(AUTOTEST_TDD_FIXTURE_DIR, "tests/checksum.test.mjs"), "utf8");
  assert.match(checksumSource, /rollingChecksum/);
  const manifest = JSON.parse(readFileSync(join(AUTOTEST_TDD_FIXTURE_DIR, "package.json"), "utf8")) as {
    scripts?: { test?: string };
  };
  assert.match(manifest.scripts?.test ?? "", /\bnode\s+--test\b/);
  assert.deepEqual(files.filter((file) => /gold|answer\.json|\.pilot-verify/.test(file)), []);
  assert.match(autotestTddFixtureDigest(), /^[0-9a-f]{12}$/);
  assert.equal(autotestTddFixtureDigest(), autotestTddFixtureDigest(), "the fixture digest is stable");
});

test("the materialized autotest-tdd fixture equals the committed tree and its shipped suite passes", async () => {
  const fixture = await materializeAutotestTddFixture();
  try {
    const expected = listAutotestTddFixtureFiles();
    for (const path of expected) {
      assert.deepEqual(
        readFileSync(join(fixture.root, path)),
        readFileSync(join(AUTOTEST_TDD_FIXTURE_DIR, path)),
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
