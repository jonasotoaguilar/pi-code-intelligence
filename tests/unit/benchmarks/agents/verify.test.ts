import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { TASKS } from "../../../../benchmarks/agents/corpus/tasks.ts";
import {
  applySolution,
  badSolution,
  goodSolution,
} from "../../../../benchmarks/agents/corpus/solutions.ts";
import { PROBE_DIRECTORY, verifyTask } from "../../../../benchmarks/agents/verify.ts";
import { materializeFixture } from "../../../../benchmarks/agents/workspace.ts";

/**
 * Every task's verifier is proved twice: it accepts a known-good worktree and it rejects both the
 * untouched worktree and a deliberately wrong one. A verifier that merely looks for a file name
 * cannot pass this file.
 */

for (const task of TASKS) {
  test(`${task.id}: accepts the known-good worktree`, async () => {
    const fixture = await materializeFixture();
    try {
      applySolution(fixture.root, goodSolution(task.id));
      const result = await verifyTask({ task, worktree: fixture.root });
      assert.equal(result.passed, true, `${result.probe}\n${result.output}`);
      assert.deepEqual(result.failures, []);
    } finally {
      fixture.cleanup();
    }
  });

  test(`${task.id}: rejects the untouched worktree`, async () => {
    const fixture = await materializeFixture();
    try {
      const result = await verifyTask({ task, worktree: fixture.root });
      assert.equal(result.passed, false, "an untouched worktree must not verify");
    } finally {
      fixture.cleanup();
    }
  });

  test(`${task.id}: rejects the known-bad worktree`, async () => {
    const fixture = await materializeFixture();
    try {
      applySolution(fixture.root, badSolution(task.id));
      const result = await verifyTask({ task, worktree: fixture.root });
      assert.equal(result.passed, false, `${result.probe}\n${result.output}`);
    } finally {
      fixture.cleanup();
    }
  });
}

test("the probe directory never survives verification", async () => {
  const task = TASKS[0];
  assert.ok(task);
  const fixture = await materializeFixture();
  try {
    applySolution(fixture.root, goodSolution(task.id));
    await verifyTask({ task, worktree: fixture.root });
    assert.equal(existsSync(join(fixture.root, PROBE_DIRECTORY)), false);
  } finally {
    fixture.cleanup();
  }
});

test("changing a protected path fails the task even when the probe passes", async () => {
  const task = TASKS.find((candidate) => candidate.verifier.protectedPaths.length > 0);
  assert.ok(task);
  const fixture = await materializeFixture();
  try {
    applySolution(fixture.root, goodSolution(task.id));
    const protectedPath = task.verifier.protectedPaths[0];
    assert.ok(protectedPath);
    applySolution(fixture.root, {
      writes: {
        "tests/pipeline/retry.test.ts": "import { test } from \"node:test\";\ntest(\"weakened\", () => {});\n",
      },
    });
    const result = await verifyTask({ task, worktree: fixture.root });
    assert.equal(result.passed, false);
    assert.ok(
      result.failures.some((failure) => failure.includes("protected path")),
      result.failures.join(" | "),
    );
  } finally {
    fixture.cleanup();
  }
});
