import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { applySolution } from "../../../../benchmarks/agents/corpus/solutions.ts";
import { TASKS, TASK_GROUPS } from "../../../../benchmarks/agents/corpus/tasks.ts";
import type { AgentTask, VerifierResult } from "../../../../benchmarks/agents/types.ts";
import { verifyTask } from "../../../../benchmarks/agents/verify.ts";
import { FIXTURE_DIR, materializeFixture } from "../../../../benchmarks/agents/workspace.ts";
import { referenceWrites } from "./support/reference.ts";

/**
 * Non-vacuity evidence for the whole pilot corpus (T3).
 *
 * For every task, the probe must reject an untouched fixture, accept the reference solution and
 * produce the same verdict twice. The reference solutions under `corpus/gold/` (answers) and
 * `corpus/solutions.ts` (edits) are test fixtures: the pilot runner never reads them, never
 * applies them and never shows them to an agent. The last cases pin that a materialized cell
 * worktree cannot reach them.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const AGENTS_DIR = resolve(HERE, "..", "..", "..", "..", "benchmarks", "agents");
const GOLD_DIR = join(AGENTS_DIR, "corpus", "gold");
const GOLD_ANSWERS = join(GOLD_DIR, "answers");
const PROBES_DIR = join(AGENTS_DIR, "corpus", "probes");

/** The files a task's reference solution writes, read from the committed fixtures. */

/** The observable part of a verification result; durations and output text differ per run. */
function verdict(result: VerifierResult): unknown {
  return { passed: result.passed, exitCode: result.exitCode, failures: result.failures };
}

/** One answer file with its last top-level key removed: a partial answer, never a full one. */
function withoutLastKey(content: string): string {
  const parsed = JSON.parse(content) as Record<string, unknown>;
  const keys = Object.keys(parsed);
  const last = keys[keys.length - 1];
  assert.ok(last !== undefined, "the reference answer has at least one key");
  delete parsed[last];
  return `${JSON.stringify(parsed)}\n`;
}

function walk(directory: string, prefix = ""): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const next = prefix.length === 0 ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      files.push(...walk(join(directory, entry.name), next));
      continue;
    }
    if (entry.isFile()) {
      files.push(next);
    }
  }
  return files.sort();
}

for (const task of TASKS) {
  test(`${task.id}: the probe is non-vacuous and deterministic`, async (t) => {
    const fixture = await materializeFixture();
    try {
      await t.test("the probe rejects an untouched fixture", async () => {
        const result = await verifyTask({ task, worktree: fixture.root });
        assert.equal(result.passed, false, `${task.id} verified on a fixture where nothing was done`);
      });

      let first: VerifierResult | undefined;
      await t.test("the probe accepts the committed reference solution", async () => {
        applySolution(fixture.root, { writes: referenceWrites(task.id) });
        first = await verifyTask({ task, worktree: fixture.root });
        assert.equal(first.passed, true, `${first.probe}\n${first.failures.join("\n")}`);
        assert.deepEqual(first.failures, []);
      });

      await t.test("two runs of the probe agree", async () => {
        assert.ok(first !== undefined, "the reference run happened first");
        const second = await verifyTask({ task, worktree: fixture.root });
        assert.deepEqual(verdict(second), verdict(first));
      });

      await t.test("a partial answer never verifies", async (subtest) => {
        const writes = referenceWrites(task.id);
        const answer = writes["answer.json"];
        if (answer === undefined) {
          subtest.diagnostic(`${task.id} is verified by its sources, not by an answer file`);
          return;
        }
        applySolution(fixture.root, { writes: { "answer.json": withoutLastKey(answer) } });
        const partial = await verifyTask({ task, worktree: fixture.root });
        assert.equal(partial.passed, false, `${task.id} verified on a partial answer`);
      });
    } finally {
      fixture.cleanup();
    }
  });
}

test("the corpus holds sixteen tasks, four of them held out, one probe and one group each", () => {
  const ids = TASKS.map((task) => task.id);
  assert.equal(TASKS.length, 16);
  assert.equal(new Set(ids).size, TASKS.length, "task ids are unique");
  assert.equal(ids.filter((id) => id.startsWith("holdout-")).length, 4);

  for (const task of TASKS) {
    assert.equal(task.verifier.probe, `${task.id}.test.ts`, `${task.id} follows the probe naming`);
    assert.ok(existsSync(join(PROBES_DIR, task.verifier.probe)), `${task.id} has a committed probe`);
    assert.ok(TASK_GROUPS[task.id] !== undefined, `${task.id} records its BENCHMARKS §2 group`);
  }
  const groups = new Set(Object.values(TASK_GROUPS));
  for (const group of ["flow", "impact", "tool-selection", "context", "workspace"] as const) {
    assert.ok(groups.has(group), `the corpus covers the ${group} group`);
  }

  const goldAnswers = readdirSync(GOLD_ANSWERS).map((file) => file.replace(/\.json$/, ""));
  for (const taskId of goldAnswers) {
    assert.ok(ids.includes(taskId), `${taskId}.json belongs to a corpus task`);
  }
});

test("a pilot cell worktree cannot read the reference solutions", async () => {
  const fromFixture = relative(FIXTURE_DIR, GOLD_DIR);
  assert.ok(fromFixture.startsWith(".."), `gold lives outside the fixture: ${fromFixture}`);

  const fixture = await materializeFixture();
  try {
    const files = walk(fixture.root).filter((path) => !path.startsWith(".git/"));
    assert.deepEqual(
      files.filter((path) => path.includes("gold")),
      [],
      "no gold path is copied into the cell worktree",
    );
    assert.equal(existsSync(join(fixture.root, "corpus")), false);

    for (const file of readdirSync(GOLD_ANSWERS)) {
      const gold = readFileSync(join(GOLD_ANSWERS, file), "utf8");
      const leaks = files.filter((path) => {
        const full = join(fixture.root, path);
        return statSync(full).isFile() && readFileSync(full, "utf8").includes(gold);
      });
      assert.deepEqual(leaks, [], `${file} is not present in the cell worktree`);
    }
  } finally {
    fixture.cleanup();
  }
});

/** Every reference answer must be a JSON document, so a probe can compare it field by field. */
test("every committed reference answer parses as one JSON object", () => {
  for (const file of readdirSync(GOLD_ANSWERS)) {
    const parsed = JSON.parse(readFileSync(join(GOLD_ANSWERS, file), "utf8")) as unknown;
    assert.equal(typeof parsed, "object", `${file} is a JSON object`);
    assert.notEqual(parsed, null, `${file} is not null`);
    assert.equal(Array.isArray(parsed), false, `${file} is not an array`);
  }
});

/** The tasks whose verifier runs against sources rather than an answer file, for the record. */
test("the source-verified tasks are the ones the reference patches cover", () => {
  const sourceVerified = TASKS.filter((task) => referenceWrites(task.id)["answer.json"] === undefined);
  assert.deepEqual(
    sourceVerified.map((task: AgentTask) => task.id).sort(),
    ["multi-file-refactor", "structural-edit"],
  );
});
