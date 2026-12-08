import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { HISTORY } from "../../../../benchmarks/agents/corpus/history.ts";
import {
  FIXTURE_DIR,
  assertTempPath,
  materializeFixture,
} from "../../../../benchmarks/agents/workspace.ts";
import { TASKS } from "../../../../benchmarks/agents/corpus/tasks.ts";

/**
 * The pilot fixture must be deterministic history plus the committed tree, created in a
 * disposable copy. These tests pin the history subjects the git-history task asks about and
 * prove that HEAD is byte-identical to the committed fixture.
 */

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

function git(root: string, args: readonly string[]): string {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" });
}

test("the fixture tree is committed exactly and the history is scripted", async () => {
  const fixture = await materializeFixture();
  try {
    const subjects = git(fixture.root, ["log", "--reverse", "--format=%s"])
      .trim()
      .split("\n");
    assert.deepEqual(
      subjects,
      HISTORY.map((commit) => commit.subject),
    );
    assert.match(fixture.fixtureCommit, /^[0-9a-f]{40}$/);
    assert.equal(git(fixture.root, ["status", "--porcelain"]).trim(), "");
  } finally {
    fixture.cleanup();
  }
});

test("the materialized worktree equals the committed fixture byte for byte", async () => {
  const fixture = await materializeFixture();
  try {
    const expected = walk(FIXTURE_DIR);
    const actual = walk(fixture.root).filter((path) => !path.startsWith(".git/"));
    assert.deepEqual(actual, expected);
    for (const path of expected) {
      assert.deepEqual(
        readFileSync(join(fixture.root, path)),
        readFileSync(join(FIXTURE_DIR, path)),
        path,
      );
    }
  } finally {
    fixture.cleanup();
  }
});

test("the fixture holds the structure the corpus tasks address", async () => {
  const fixture = await materializeFixture();
  try {
    for (const path of [
      "src/pipeline/dispatch.ts",
      "src/pipeline/retry.ts",
      "src/pipeline/plan.ts",
      "src/session/token.ts",
      "src/generated/events.generated.ts",
      "config/pipeline.json",
      "codegraph.json",
      "tests/pipeline/retry.test.ts",
    ]) {
      assert.ok(statSync(join(fixture.root, path)).isFile(), path);
    }
    const excluded = JSON.parse(readFileSync(join(fixture.root, "codegraph.json"), "utf8")) as {
      exclude: string[];
    };
    assert.deepEqual(excluded.exclude, ["src/generated/"]);
  } finally {
    fixture.cleanup();
  }
});

test("cleanup removes the copy it created", async () => {
  const fixture = await materializeFixture();
  assert.ok(existsSync(fixture.root));
  fixture.cleanup();
  assert.equal(existsSync(fixture.root), false);
  fixture.cleanup();
});

test("the temp guard refuses any path outside the OS temp directory", async () => {
  assert.throws(() => assertTempPath(FIXTURE_DIR), /outside the OS temp directory/);
  const fixture = await materializeFixture();
  try {
    assert.doesNotThrow(() => assertTempPath(fixture.root));
  } finally {
    fixture.cleanup();
  }
});

test("the committed fixture has no answer file and every task id is unique", () => {
  const ids = TASKS.map((task) => task.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(existsSync(join(FIXTURE_DIR, "answer.json")), false);
});
