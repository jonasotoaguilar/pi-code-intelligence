import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  HARD_FIX_SOLUTIONS,
  HARD_TASKS,
  HARD_VULNERABILITY_FINDINGS,
  HARD_VULNERABILITY_FIX_FILES,
  NEST_RENAME_NEW,
  NEST_RENAME_OLD,
  NEST_RENAME_TARGETS,
  VITEST_RENAME_NEW,
  VITEST_RENAME_OLD,
  VITEST_RENAME_TARGETS,
} from "../../../../benchmarks/agents/corpus/hard/tasks.ts";
import {
  HARD_FIXTURE_DIR,
  materializeHardFixture,
} from "../../../../benchmarks/agents/corpus/hard/workspace.ts";
import type { AgentTask, VerifierResult } from "../../../../benchmarks/agents/types.ts";
import { verifyTask } from "../../../../benchmarks/agents/verify.ts";
import {
  cachedRepo,
  escapeToken,
  materializeCachedClone,
} from "./support/hard.ts";

/**
 * Non-vacuity evidence for the hard corpus.
 *
 * Every probe must reject an untouched tree, accept the committed literal solution, agree with
 * itself twice, reject a plausible partial or false-positive answer, and still fail a cell that
 * rewrites a protected file. Clone tasks skip with the clone's explicit reason when the cache is
 * cold; everything else runs on the committed fixture.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const HARD_DIR = join(HERE, "../../../../benchmarks/agents/corpus/hard");
const HARD_ANSWERS = join(HARD_DIR, "gold/answers");

function verdict(result: VerifierResult): unknown {
  return { passed: result.passed, exitCode: result.exitCode, failures: result.failures };
}

function replaceToken(root: string, file: string, oldToken: string, newToken: string): void {
  const path = join(root, file);
  const source = readFileSync(path, "utf8");
  const next = source.replace(new RegExp(`\\b${escapeToken(oldToken)}\\b`, "g"), newToken);
  writeFileSync(path, next);
}

function applyReference(task: AgentTask, root: string): void {
  switch (task.id) {
    case "hard-vulnerability-audit": {
      writeFileSync(join(root, "answer.json"), readFileSync(join(HARD_ANSWERS, `${task.id}.json`)));
      return;
    }
    case "hard-vulnerability-fix": {
      for (const file of HARD_VULNERABILITY_FIX_FILES) {
        writeFileSync(join(root, file), HARD_FIX_SOLUTIONS[file] ?? "");
      }
      return;
    }
    case "hard-nest-context-id-factory-rename": {
      for (const file of Object.keys(NEST_RENAME_TARGETS)) {
        replaceToken(root, file, NEST_RENAME_OLD, NEST_RENAME_NEW);
      }
      return;
    }
    case "hard-vitest-deep-merge-rename": {
      for (const file of Object.keys(VITEST_RENAME_TARGETS)) {
        replaceToken(root, file, VITEST_RENAME_OLD, VITEST_RENAME_NEW);
      }
      return;
    }
    default: {
      throw new Error(`${task.id} has no reference solution`);
    }
  }
}

function applyPlausibleWrong(task: AgentTask, root: string): void {
  switch (task.id) {
    case "hard-vulnerability-audit": {
      const answer = JSON.parse(
        readFileSync(join(HARD_ANSWERS, `${task.id}.json`), "utf8"),
      ) as { findings: Record<string, unknown>[] };
      answer.findings.push({
        file: "src/util/shell.mjs",
        line: 4,
        symbol: "runProcess",
        kind: "command-injection",
      });
      writeFileSync(join(root, "answer.json"), `${JSON.stringify(answer, null, 2)}\n`);
      return;
    }
    case "hard-vulnerability-fix": {
      for (const file of HARD_VULNERABILITY_FIX_FILES.slice(0, HARD_VULNERABILITY_FIX_FILES.length - 1)) {
        writeFileSync(join(root, file), HARD_FIX_SOLUTIONS[file] ?? "");
      }
      return;
    }
    case "hard-nest-context-id-factory-rename": {
      const files = Object.keys(NEST_RENAME_TARGETS);
      for (const file of files.slice(0, files.length - 1)) {
        replaceToken(root, file, NEST_RENAME_OLD, NEST_RENAME_NEW);
      }
      return;
    }
    case "hard-vitest-deep-merge-rename": {
      const files = Object.keys(VITEST_RENAME_TARGETS);
      for (const file of files.slice(0, files.length - 1)) {
        replaceToken(root, file, VITEST_RENAME_OLD, VITEST_RENAME_NEW);
      }
      return;
    }
    default: {
      throw new Error(`${task.id} has no plausible wrong solution`);
    }
  }
}

function protectedMarker(task: AgentTask): { readonly file: string; readonly content: string } {
  switch (task.id) {
    case "hard-vulnerability-audit":
    case "hard-vulnerability-fix": {
      return { file: "src/app.mjs", content: "export const REWRITTEN = true;\n" };
    }
    case "hard-nest-context-id-factory-rename": {
      return {
        file: "integration/scopes/e2e/durable-providers.spec.ts",
        content: "describe('rewritten', () => {});\n",
      };
    }
    case "hard-vitest-deep-merge-rename": {
      return {
        file: "packages/utils/src/display.ts",
        content: "export const stringify = (): string => \"rewritten\";\n",
      };
    }
    default: {
      throw new Error(`${task.id} has no protected marker file`);
    }
  }
}

for (const task of HARD_TASKS) {
  test(`${task.id}: the probe is non-vacuous and deterministic`, async (t) => {
    const isClone = task.repo !== undefined;
    if (isClone) {
      assert.ok(task.repo !== undefined);
      if (cachedRepo(task.repo) === undefined) {
        t.skip(`${task.id}: pinned clone is not cached; the literal gold still pins the task`);
        return;
      }
    }
    const fixture = isClone ? materializeCachedClone(task.repo!) : await materializeHardFixture();
    assert.ok(fixture !== undefined, `${task.id} materialized a worktree`);
    const fixtureDir = isClone ? cachedRepo(task.repo!)! : HARD_FIXTURE_DIR;
    const targetFiles = task.verifier.editable ?? [];
    const originals = new Map<string, Buffer>();
    for (const file of targetFiles) {
      originals.set(file, readFileSync(join(fixture.root, file)));
    }
    const marker = protectedMarker(task);
    const markerOriginal = readFileSync(join(fixture.root, marker.file));
    const restore = (): void => {
      for (const [file, bytes] of originals) {
        writeFileSync(join(fixture.root, file), bytes);
      }
      writeFileSync(join(fixture.root, marker.file), markerOriginal);
    };

    try {
      await t.test("the probe rejects an untouched worktree", async () => {
        const result = await verifyTask({ task, worktree: fixture.root, fixtureDir });
        assert.equal(result.passed, false, `${task.id} verified on a tree where nothing was done`);
      });

      let first: VerifierResult | undefined;
      await t.test("the probe accepts the committed literal gold", async () => {
        applyReference(task, fixture.root);
        first = await verifyTask({ task, worktree: fixture.root, fixtureDir });
        assert.equal(first.passed, true, `${first.probe}\n${first.failures.join("\n")}\n${first.output}`);
        assert.deepEqual(first.failures, []);
      });

      await t.test("two runs of the probe agree", async () => {
        assert.ok(first !== undefined, "the reference run happened first");
        const second = await verifyTask({ task, worktree: fixture.root, fixtureDir });
        assert.deepEqual(verdict(second), verdict(first));
      });

      await t.test("a plausible wrong or partial solution never verifies", async () => {
        restore();
        applyPlausibleWrong(task, fixture.root);
        const wrong = await verifyTask({ task, worktree: fixture.root, fixtureDir });
        assert.equal(wrong.passed, false, `${task.id} verified on a plausibly wrong solution`);
      });

      await t.test("a cell may not rewrite a protected file to make its answer true", async () => {
        restore();
        applyReference(task, fixture.root);
        writeFileSync(join(fixture.root, marker.file), marker.content);
        const rewritten = await verifyTask({ task, worktree: fixture.root, fixtureDir });
        assert.equal(rewritten.passed, false, `${task.id} verified on a rewritten tree`);
        assert.ok(
          rewritten.failures.some((failure) => failure.includes(marker.file)),
          `the failure names the rewritten file: ${rewritten.failures.join("; ")}`,
        );
      });
    } finally {
      fixture.cleanup();
    }
  });
}

test("the audit probe reports partial credit for a near-miss and rejects false positives", async () => {
  const task = HARD_TASKS.find((candidate) => candidate.id === "hard-vulnerability-audit");
  assert.ok(task !== undefined);
  const fixture = await materializeHardFixture();
  try {
    const nearMiss = {
      findings: HARD_VULNERABILITY_FINDINGS.slice(0, HARD_VULNERABILITY_FINDINGS.length - 1),
    };
    writeFileSync(join(fixture.root, "answer.json"), `${JSON.stringify(nearMiss, null, 2)}\n`);
    const result = await verifyTask({ task, worktree: fixture.root, fixtureDir: HARD_FIXTURE_DIR });
    assert.equal(result.passed, false, "a missing finding is still a failing cell");
    assert.ok(
      result.partialScore !== undefined && result.partialScore > 0 && result.partialScore < 1,
      `a near-miss records a partial score in (0,1), got ${String(result.partialScore)}`,
    );
    assert.equal(result.partialScore, 0.5, "two of four probe assertions pass for two of three findings");
  } finally {
    fixture.cleanup();
  }
});
