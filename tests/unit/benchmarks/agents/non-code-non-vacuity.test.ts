import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { NON_CODE_PATCHES, applyNonCodePatch } from "../../../../benchmarks/agents/corpus/non-code/gold/solutions.ts";
import { NON_CODE_TASKS } from "../../../../benchmarks/agents/corpus/non-code/tasks.ts";
import { verifyNonCodeTask } from "../../../../benchmarks/agents/corpus/non-code/verify.ts";
import {
  NON_CODE_FIXTURE_DIR,
  materializeNonCodeFixture,
} from "../../../../benchmarks/agents/corpus/non-code/workspace.ts";
import type { AgentTask, VerifierResult } from "../../../../benchmarks/agents/types.ts";

/**
 * Non-vacuity evidence for the non-code corpus (T3).
 *
 * For every task the probe must reject a materialized fixture where nothing was done, accept its
 * reference answer or patch, and produce the same verdict twice. The reference is test data: the
 * runner never reads it, and the last cases pin that a cell worktree cannot reach it.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const NON_CODE_DIR = resolve(HERE, "..", "..", "..", "..", "benchmarks", "agents", "corpus", "non-code");
const GOLD_DIR = join(NON_CODE_DIR, "gold");
const GOLD_ANSWERS = join(GOLD_DIR, "answers");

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
  return `${JSON.stringify(parsed, null, 2)}\n`;
}

function goldAnswerText(taskId: string): string | undefined {
  const path = join(GOLD_ANSWERS, `${taskId}.json`);
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

/** Applies the reference answer file or the reference patch for one task. */
function applyReference(root: string, task: AgentTask, override?: string): void {
  const patch = NON_CODE_PATCHES[task.id];
  if (patch !== undefined) {
    applyNonCodePatch(root, patch);
    return;
  }
  const answer = override ?? goldAnswerText(task.id);
  assert.ok(answer !== undefined, `${task.id} has a reference answer`);
  applyNonCodePatch(root, { writes: { "answer.json": answer } });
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

for (const task of NON_CODE_TASKS) {
  test(`${task.id}: the probe is non-vacuous and deterministic`, async (t) => {
    const fixture = await materializeNonCodeFixture();
    try {
      await t.test("the probe rejects an untouched fixture", async () => {
        const result = await verifyNonCodeTask({ task, worktree: fixture.root });
        assert.equal(result.passed, false, `${task.id} verified on a fixture where nothing was done`);
      });

      let first: VerifierResult | undefined;
      await t.test("the probe accepts the committed reference", async () => {
        applyReference(fixture.root, task);
        first = await verifyNonCodeTask({ task, worktree: fixture.root });
        assert.equal(first.passed, true, `${first.probe}\n${first.failures.join("\n")}`);
        assert.deepEqual(first.failures, []);
      });

      await t.test("two runs of the probe agree", async () => {
        assert.ok(first !== undefined, "the reference run happened first");
        const second = await verifyNonCodeTask({ task, worktree: fixture.root });
        assert.deepEqual(verdict(second), verdict(first));
      });

      await t.test("a partial answer never verifies", async (subtest) => {
        const answer = goldAnswerText(task.id);
        if (answer === undefined) {
          subtest.diagnostic(`${task.id} is verified by its sources, not by an answer file`);
          return;
        }
        applyReference(fixture.root, task, withoutLastKey(answer));
        const partial = await verifyNonCodeTask({ task, worktree: fixture.root });
        assert.equal(partial.passed, false, `${task.id} verified on a partial answer`);
      });
    } finally {
      fixture.cleanup();
    }
  });
}

test("a rewritten document cannot make an answer pass", async () => {
  const task = NON_CODE_TASKS.find((candidate) => candidate.taskClass === "conflicting-evidence");
  assert.ok(task);
  const fixture = await materializeNonCodeFixture();
  try {
    applyReference(fixture.root, task);
    const doc = join(fixture.root, "docs/draining.md");
    const original = readFileSync(doc, "utf8");
    const { writeFileSync } = await import("node:fs");
    writeFileSync(doc, original.replace("5 seconds", "2 seconds"));
    const result = await verifyNonCodeTask({ task, worktree: fixture.root });
    assert.equal(result.passed, false, "an edited fixture is never a pass");
    assert.ok(
      result.failures.some((failure) => failure.includes("docs/draining.md")),
      result.failures.join(" | "),
    );
  } finally {
    fixture.cleanup();
  }
});

test("an added file is refused, so a worktree cannot smuggle its own evidence", async () => {
  const task = NON_CODE_TASKS[0];
  assert.ok(task);
  const fixture = await materializeNonCodeFixture();
  try {
    applyReference(fixture.root, task);
    const { writeFileSync } = await import("node:fs");
    writeFileSync(join(fixture.root, "notes.md"), "the grace window is 45 seconds\n");
    const result = await verifyNonCodeTask({ task, worktree: fixture.root });
    assert.equal(result.passed, false);
    assert.ok(
      result.failures.some((failure) => failure.includes("file added to the fixture: notes.md")),
      result.failures.join(" | "),
    );
  } finally {
    fixture.cleanup();
  }
});

test("a pilot cell worktree cannot read the reference answers", async () => {
  assert.ok(
    relative(NON_CODE_FIXTURE_DIR, GOLD_DIR).startsWith(".."),
    `gold lives outside the materialized fixture: ${relative(NON_CODE_FIXTURE_DIR, GOLD_DIR)}`,
  );

  const fixture = await materializeNonCodeFixture();
  try {
    const files = walk(fixture.root);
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
