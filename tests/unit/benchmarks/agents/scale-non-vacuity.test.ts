import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { SCALE_TASKS } from "../../../../benchmarks/agents/corpus/scale/tasks.ts";
import {
  HEADROOM_FIXTURE_DIR,
  materializeHeadroomFixture,
} from "../../../../benchmarks/agents/corpus/headroom/workspace.ts";
import type { AgentTask, VerifierResult } from "../../../../benchmarks/agents/types.ts";
import { verifyTask } from "../../../../benchmarks/agents/verify.ts";

/**
 * Non-vacuity evidence for the scale corpus: every probe rejects an untouched fixture, accepts the
 * committed reference answer or the reference edit bytes, rejects a plausible wrong answer or a
 * partially applied edit, and still fails a cell that rewrites a protected source file.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SCALE_ANSWERS = join(HERE, "../../../../benchmarks/agents/corpus/scale/gold/answers");

const IMPORT_EDIT_FILES = [
  "src/http/handlers/asset.ts",
  "src/http/handlers/avatar.ts",
  "src/http/handlers/export.ts",
  "src/http/handlers/post-entry.ts",
  "src/http/handlers/search.ts",
  "src/http/handlers/status.ts",
] as const;
const IMPORT_OLD = 'import type { Request, Response } from "../../contracts/http.ts";';
const IMPORT_NEW = 'import type { Request, Response } from "../../contracts/index.ts";';

const REVISION_EDIT_FILES = [
  "src/contracts/http.ts",
  "src/contracts/index.ts",
  "src/contracts/ledger.ts",
  "src/contracts/policy.ts",
] as const;
const REVISION_LINE = "export const CONTRACT_REVISION = 4;\n";

const CONTRACT_MARKER_FILES = [
  "src/cli/import.ts",
  "src/db/store.ts",
  "src/domain/ledger/append.ts",
  "src/domain/ledger/list.ts",
  "src/domain/ledger/projection.ts",
  "src/http/handlers/search.ts",
  "src/http/handlers/status.ts",
  "src/observability/metrics.ts",
] as const;
const CONTRACT_MARKER = "// imports-contract\n";

function referenceAnswer(taskId: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(SCALE_ANSWERS, `${taskId}.json`), "utf8")) as Record<string, unknown>;
}

function replaceExact(root: string, file: string, oldText: string, newText: string): void {
  const path = join(root, file);
  const source = readFileSync(path, "utf8");
  assert.ok(source.includes(oldText), `${file} contains the exact text to replace`);
  writeFileSync(path, source.replace(oldText, newText));
}

function appendLine(root: string, file: string, line: string): void {
  const path = join(root, file);
  writeFileSync(path, `${readFileSync(path, "utf8")}${line}`);
}

function applyReference(task: AgentTask, root: string): void {
  switch (task.id) {
    case "scale-handler-imports-edit": {
      for (const file of IMPORT_EDIT_FILES) {
        replaceExact(root, file, IMPORT_OLD, IMPORT_NEW);
      }
      return;
    }
    case "scale-contract-revision-edit": {
      for (const file of REVISION_EDIT_FILES) {
        appendLine(root, file, REVISION_LINE);
      }
      return;
    }
    case "scale-contract-impact-edit": {
      writeFileSync(join(root, "answer.json"), `${JSON.stringify(referenceAnswer(task.id), null, 2)}\n`);
      for (const file of CONTRACT_MARKER_FILES) {
        appendLine(root, file, CONTRACT_MARKER);
      }
      return;
    }
    default: {
      const answer = referenceAnswer(task.id);
      writeFileSync(join(root, "answer.json"), `${JSON.stringify(answer, null, 2)}\n`);
    }
  }
}

function plausibleWrong(task: AgentTask, root: string): void {
  switch (task.id) {
    case "scale-handler-routes-read": {
      const answer = referenceAnswer(task.id);
      const routes = (answer["routes"] as Record<string, unknown>[]).map((row) =>
        row["path"] === "/ledger/entries" ? { ...row, queryKeys: ["id"] } : row,
      );
      writeFileSync(join(root, "answer.json"), `${JSON.stringify({ ...answer, routes }, null, 2)}\n`);
      return;
    }
    case "scale-handler-operations-read": {
      const answer = referenceAnswer(task.id);
      const routes = (answer["routes"] as Record<string, unknown>[]).map((row) =>
        row["path"] === "/status" ? { ...row, operation: "runStatement" } : row,
      );
      writeFileSync(join(root, "answer.json"), `${JSON.stringify({ ...answer, routes }, null, 2)}\n`);
      return;
    }
    case "scale-single-constant-control": {
      writeFileSync(
        join(root, "answer.json"),
        `${JSON.stringify({ ...referenceAnswer(task.id), value: "ledger/2" }, null, 2)}\n`,
      );
      return;
    }
    case "scale-handler-imports-edit": {
      for (const file of IMPORT_EDIT_FILES.slice(0, IMPORT_EDIT_FILES.length - 1)) {
        replaceExact(root, file, IMPORT_OLD, IMPORT_NEW);
      }
      return;
    }
    case "scale-contract-revision-edit": {
      for (const file of REVISION_EDIT_FILES.slice(0, REVISION_EDIT_FILES.length - 1)) {
        appendLine(root, file, REVISION_LINE);
      }
      return;
    }
    case "scale-contract-impact-edit": {
      writeFileSync(join(root, "answer.json"), `${JSON.stringify(referenceAnswer(task.id), null, 2)}\n`);
      for (const file of CONTRACT_MARKER_FILES.slice(0, CONTRACT_MARKER_FILES.length - 1)) {
        appendLine(root, file, CONTRACT_MARKER);
      }
      return;
    }
    default: {
      throw new Error(`${task.id} has no plausible wrong solution`);
    }
  }
}

function verdict(result: VerifierResult): unknown {
  return { passed: result.passed, exitCode: result.exitCode, failures: result.failures };
}

for (const task of SCALE_TASKS) {
  test(`${task.id}: the probe is non-vacuous and deterministic`, async (t) => {
    const fixture = await materializeHeadroomFixture();
    try {
      await t.test("the probe rejects an untouched fixture", async () => {
        const result = await verifyTask({ task, worktree: fixture.root, fixtureDir: HEADROOM_FIXTURE_DIR });
        assert.equal(result.passed, false, `${task.id} verified on a fixture where nothing was done`);
      });

      let first: VerifierResult | undefined;
      await t.test("the probe accepts the committed reference answer or edit bytes", async () => {
        applyReference(task, fixture.root);
        first = await verifyTask({ task, worktree: fixture.root, fixtureDir: HEADROOM_FIXTURE_DIR });
        assert.equal(first.passed, true, `${first.probe}\n${first.failures.join("\n")}\n${first.output}`);
        assert.deepEqual(first.failures, []);
      });

      await t.test("two runs of the probe agree", async () => {
        assert.ok(first !== undefined, "the reference run happened first");
        const second = await verifyTask({ task, worktree: fixture.root, fixtureDir: HEADROOM_FIXTURE_DIR });
        assert.deepEqual(verdict(second), verdict(first));
      });

      await t.test("a plausible wrong answer or partial edit never verifies", async () => {
        const wrongFixture = await materializeHeadroomFixture();
        try {
          plausibleWrong(task, wrongFixture.root);
          const wrong = await verifyTask({
            task,
            worktree: wrongFixture.root,
            fixtureDir: HEADROOM_FIXTURE_DIR,
          });
          assert.equal(wrong.passed, false, `${task.id} verified on a plausibly wrong solution`);
        } finally {
          wrongFixture.cleanup();
        }
      });

      await t.test("a cell may not rewrite a protected fixture file", async () => {
        const rewrittenFixture = await materializeHeadroomFixture();
        try {
          applyReference(task, rewrittenFixture.root);
          writeFileSync(join(rewrittenFixture.root, "src/http/router.ts"), "export const ROUTES = [];\n");
          const rewritten = await verifyTask({
            task,
            worktree: rewrittenFixture.root,
            fixtureDir: HEADROOM_FIXTURE_DIR,
          });
          assert.equal(rewritten.passed, false, `${task.id} verified on a rewritten source tree`);
          assert.ok(
            rewritten.failures.some((failure) => failure.includes("src/http/router.ts")),
            `the failure names the rewritten file: ${rewritten.failures.join("; ")}`,
          );
        } finally {
          rewrittenFixture.cleanup();
        }
      });
    } finally {
      fixture.cleanup();
    }
  });
}

test("a partial multi-file edit records the fraction of files that are byte-correct", async () => {
  const task = SCALE_TASKS.find((candidate) => candidate.id === "scale-contract-revision-edit");
  assert.ok(task, "the four-file revision task is in the corpus");
  const fixture = await materializeHeadroomFixture();
  try {
    for (const file of REVISION_EDIT_FILES.slice(0, REVISION_EDIT_FILES.length - 1)) {
      appendLine(fixture.root, file, REVISION_LINE);
    }
    const result = await verifyTask({ task, worktree: fixture.root, fixtureDir: HEADROOM_FIXTURE_DIR });
    assert.equal(result.passed, false, "a partial edit is still a failing cell");
    assert.equal(result.partialScore, 0.75, "three of the four files are byte-correct, not zero");
  } finally {
    fixture.cleanup();
  }
});
