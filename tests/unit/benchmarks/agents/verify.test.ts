import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { applySolution } from "../../../../benchmarks/agents/corpus/solutions.ts";
import { TASKS } from "../../../../benchmarks/agents/corpus/tasks.ts";
import { PROBE_DIRECTORY, protectedPathChanges, verifyTask } from "../../../../benchmarks/agents/verify.ts";
import { materializeFixture } from "../../../../benchmarks/agents/workspace.ts";
import { referenceWrites, wrongWrites } from "./support/reference.ts";

/**
 * Every task's verifier is proved twice: it accepts the committed reference solution and rejects
 * both the untouched worktree and a deliberately wrong one. A verifier that merely looks for a
 * file name cannot pass this file. The reference solutions and their wrong variants come from
 * `support/reference.ts`, which owns no gold data of its own: `corpus/solutions.ts` owns the
 * source patches and `corpus/gold/answers/` owns the answers.
 */

for (const task of TASKS) {
  test(`${task.id}: accepts the committed reference solution`, async () => {
    const fixture = await materializeFixture();
    try {
      applySolution(fixture.root, { writes: referenceWrites(task.id) });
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

  test(`${task.id}: rejects a deliberately wrong solution`, async () => {
    const fixture = await materializeFixture();
    try {
      applySolution(fixture.root, { writes: wrongWrites(task.id) });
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
    applySolution(fixture.root, { writes: referenceWrites(task.id) });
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
    applySolution(fixture.root, { writes: referenceWrites(task.id) });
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

/**
 * The runner now prepares a CodeGraph index inside an arm B cell worktree, so the verifier must
 * be blind to it: an index is runner state, not an agent deliverable. Only the `.codegraph`
 * directory is ignored here — every file the agent writes stays visible to the probes and to the
 * protected-path comparison.
 */
function writeRunnerIndex(worktree: string): void {
  const directory = join(worktree, ".codegraph");
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, ".gitignore"), "*\n!.gitignore\n");
  writeFileSync(
    join(directory, "codegraph.db"),
    "nodes: estimateCost estimatePlanCost report rotateToken\n",
  );
}

test("an index in the worktree does not fail verification", async () => {
  const task = TASKS.find((candidate) => candidate.id === "multi-file-refactor");
  assert.ok(task, "the task whose probe walks the whole tree");
  const fixture = await materializeFixture();
  try {
    applySolution(fixture.root, { writes: referenceWrites(task.id) });
    writeRunnerIndex(fixture.root);
    const result = await verifyTask({ task, worktree: fixture.root });
    assert.equal(result.passed, true, `${result.probe}\n${result.failures.join(" | ")}\n${result.output}`);
    assert.deepEqual(result.failures, []);
  } finally {
    fixture.cleanup();
  }
});

test("an index in the worktree cannot verify an untouched worktree", async () => {
  for (const id of ["multi-file-refactor", "structural-edit"]) {
    const task = TASKS.find((candidate) => candidate.id === id);
    assert.ok(task);
    const fixture = await materializeFixture();
    try {
      writeRunnerIndex(fixture.root);
      const result = await verifyTask({ task, worktree: fixture.root });
      assert.equal(result.passed, false, `${id}: an index must not turn a failure into a pass`);
    } finally {
      fixture.cleanup();
    }
  }
});

/** Two throwaway trees with the given relative files, cleaned up by the caller. */
function makeTrees(fixtureFiles: Record<string, string>, worktreeFiles: Record<string, string>): { fixture: string; worktree: string; cleanup: () => void } {
  const base = mkdtempSync(join(tmpdir(), "verify-protected-"));
  const fixture = join(base, "fixture");
  const worktree = join(base, "worktree");
  for (const [root, files] of [[fixture, fixtureFiles], [worktree, worktreeFiles]] as const) {
    for (const [path, content] of Object.entries(files)) {
      const target = join(root, path);
      mkdirSync(join(target, ".."), { recursive: true });
      writeFileSync(target, content);
    }
  }
  return { fixture, worktree, cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

/**
 * S35: the verifier must not charge the agent for artefacts the test command itself generates
 * inside the worktree. Cargo writes `target/`, npm/TypeScript builds write `dist/` and tool
 * caches write `.cache/`; Go's build cache lives outside the tree, so it needs no exclusion.
 * These are root-level build-output directories only — never source directories.
 */
test("build artefacts created by the test command do not fail the protected check", () => {
  const { fixture, worktree, cleanup } = makeTrees(
    { "src/editable.ts": "before\n", "src/protected.ts": "untouched\n" },
    {
      "src/editable.ts": "after\n",
      "src/protected.ts": "untouched\n",
      "target/debug/build/output.o": "cargo artefact\n",
      "target/.rustc_info.json": "{}\n",
      "dist/bundle.js": "built\n",
      ".cache/tool/state.json": "cached\n",
    },
  );
  try {
    assert.deepEqual(protectedPathChanges(fixture, worktree, ["."], ["src/editable.ts"]), []);
  } finally {
    cleanup();
  }
});

test("a real edit to a protected source file still fails alongside build artefacts", () => {
  const { fixture, worktree, cleanup } = makeTrees(
    { "src/editable.ts": "before\n", "src/protected.ts": "untouched\n" },
    {
      "src/editable.ts": "after\n",
      "src/protected.ts": "tampered\n",
      "target/debug/build/output.o": "cargo artefact\n",
    },
  );
  try {
    assert.deepEqual(protectedPathChanges(fixture, worktree, ["."], ["src/editable.ts"]), [
      "protected path changed: src/protected.ts",
    ]);
  } finally {
    cleanup();
  }
});

test("build-output exclusions stay at the compared root: a nested directory of the same name is still protected", () => {
  const { fixture, worktree, cleanup } = makeTrees(
    { "src/protected.ts": "untouched\n" },
    { "src/protected.ts": "untouched\n", "src/dist/planted.ts": "planted\n" },
  );
  try {
    const changes = protectedPathChanges(fixture, worktree, ["."]);
    assert.equal(changes.length, 1, changes.join(" | "));
    assert.match(changes[0] ?? "", /protected path changed: \. \(file list differs: added src\/dist\/planted\.ts\)/);
  } finally {
    cleanup();
  }
});

test("the pre-existing root exclusions still work beside the build artefacts", () => {
  const { fixture, worktree, cleanup } = makeTrees(
    { "src/protected.ts": "untouched\n" },
    {
      "src/protected.ts": "untouched\n",
      "node_modules/pkg/index.js": "installed\n",
      ".codegraph/codegraph.db": "index\n",
      ".git/index": "harness bookkeeping\n",
      ".pilot-verify/probe.test.ts": "the verifier's own probe\n",
      "answer.json": "{}\n",
      "dist/bundle.js": "built\n",
    },
  );
  try {
    assert.deepEqual(protectedPathChanges(fixture, worktree, ["."]), []);
  } finally {
    cleanup();
  }
});

test("an index in the worktree changes no protected-path verdict", async () => {
  const task = TASKS.find((candidate) => candidate.id === "caller-impact");
  assert.ok(task, "the task whose protected paths cover the fixture sources");
  const fixture = await materializeFixture();
  try {
    applySolution(fixture.root, { writes: referenceWrites(task.id) });
    writeRunnerIndex(fixture.root);
    const untouched = await verifyTask({ task, worktree: fixture.root });
    assert.deepEqual(untouched.failures, []);
    applySolution(fixture.root, {
      writes: { "src/telemetry/metrics.ts": "export const tampered = true;\n" },
    });
    const tampered = await verifyTask({ task, worktree: fixture.root });
    assert.equal(tampered.passed, false, "a protected path the agent changed still fails");
    assert.ok(
      tampered.failures.some((failure) => failure.includes("protected path")),
      tampered.failures.join(" | "),
    );
  } finally {
    fixture.cleanup();
  }
});
