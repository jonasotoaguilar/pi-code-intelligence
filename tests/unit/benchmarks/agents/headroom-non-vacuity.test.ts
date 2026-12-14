import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dirname } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { HEADROOM_TASKS } from "../../../../benchmarks/agents/corpus/headroom/tasks.ts";
import {
  HEADROOM_FIXTURE_DIR,
  materializeHeadroomFixture,
} from "../../../../benchmarks/agents/corpus/headroom/workspace.ts";
import type { AgentTask, VerifierResult } from "../../../../benchmarks/agents/types.ts";
import { verifyTask } from "../../../../benchmarks/agents/verify.ts";

/**
 * Non-vacuity evidence for the headroom corpus.
 *
 * For every task the probe must reject an untouched fixture, accept the committed reference answer,
 * produce the same verdict twice, and reject an answer a careful reader could plausibly write: the
 * classification one role off, the decoy caller, the executor's defined name instead of its local
 * alias, and the benign sink reported as a finding. Without the last case a detection task can pass
 * by reporting everything that looks dangerous, which is the failure mode the hard negatives exist
 * for.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const HEADROOM_ANSWERS = join(HERE, "../../../../benchmarks/agents/corpus/headroom/gold/answers");

/** The observable part of a verification result; durations and output text differ per run. */
function verdict(result: VerifierResult): unknown {
  return { passed: result.passed, exitCode: result.exitCode, failures: result.failures };
}

function referenceAnswer(taskId: string): string {
  return readFileSync(join(HEADROOM_ANSWERS, `${taskId}.json`), "utf8");
}

/**
 * One plausible wrong answer per task, each the mistake the task is built to separate from the right
 * one: a role assigned to the wrong list, a decoy counted as a caller, the declared name instead of
 * the local alias, and a safe sink reported as the vulnerability.
 */
function plausibleWrongAnswer(task: AgentTask): Record<string, unknown> {
  const answer = JSON.parse(referenceAnswer(task.id)) as Record<string, unknown>;
  switch (task.id) {
    case "headroom-impact-contract-barrel": {
      const barrel = answer["barrelImporters"] as string[];
      const moved = barrel[0] as string;
      return {
        ...answer,
        barrelImporters: barrel.filter((path) => path !== moved),
        directImporters: [...(answer["directImporters"] as string[]), moved].sort(),
      };
    }
    case "headroom-callers-aliased": {
      return {
        ...answer,
        callers: [...(answer["callers"] as string[]), "src/legacy/append.ts"].sort(),
      };
    }
    case "headroom-flow-report-request": {
      return { ...answer, executionAlias: "runShell" };
    }
    case "headroom-vulnerability-chains": {
      return {
        vulnerabilities: [
          ...(answer["vulnerabilities"] as Record<string, unknown>[]),
          { file: "src/util/shell.ts", line: 17, method: "runShell", class: "command-injection" },
        ],
      };
    }
    default: {
      throw new Error(`${task.id} has no plausible wrong answer; a task without one is not graded`);
    }
  }
}

for (const task of HEADROOM_TASKS) {
  test(`${task.id}: the probe is non-vacuous and deterministic`, async (t) => {
    const fixture = await materializeHeadroomFixture();
    try {
      await t.test("the probe rejects an untouched fixture", async () => {
        const result = await verifyTask({ task, worktree: fixture.root, fixtureDir: HEADROOM_FIXTURE_DIR });
        assert.equal(result.passed, false, `${task.id} verified on a fixture where nothing was done`);
      });

      let first: VerifierResult | undefined;
      await t.test("the probe accepts the committed reference answer", async () => {
        writeFileSync(join(fixture.root, "answer.json"), referenceAnswer(task.id));
        first = await verifyTask({ task, worktree: fixture.root, fixtureDir: HEADROOM_FIXTURE_DIR });
        assert.equal(first.passed, true, `${first.probe}\n${first.failures.join("\n")}\n${first.output}`);
        assert.deepEqual(first.failures, []);
      });

      await t.test("two runs of the probe agree", async () => {
        assert.ok(first !== undefined, "the reference run happened first");
        const second = await verifyTask({ task, worktree: fixture.root, fixtureDir: HEADROOM_FIXTURE_DIR });
        assert.deepEqual(verdict(second), verdict(first));
      });

      await t.test("a plausible wrong answer never verifies", async () => {
        writeFileSync(join(fixture.root, "answer.json"), `${JSON.stringify(plausibleWrongAnswer(task), null, 2)}\n`);
        const wrong = await verifyTask({ task, worktree: fixture.root, fixtureDir: HEADROOM_FIXTURE_DIR });
        assert.equal(wrong.passed, false, `${task.id} verified on a plausibly wrong answer`);
      });

      await t.test("a cell may not rewrite the fixture to make its answer true", async () => {
        writeFileSync(join(fixture.root, "answer.json"), referenceAnswer(task.id));
        writeFileSync(join(fixture.root, "src/contracts/ledger.ts"), "export const STORE_VERSION = \"rewritten\";\n");
        const rewritten = await verifyTask({ task, worktree: fixture.root, fixtureDir: HEADROOM_FIXTURE_DIR });
        assert.equal(rewritten.passed, false, `${task.id} verified on a rewritten source tree`);
        assert.ok(
          rewritten.failures.some((failure) => failure.includes("src/contracts/ledger.ts")),
          `the failure names the rewritten file: ${rewritten.failures.join("; ")}`,
        );
      });
    } finally {
      fixture.cleanup();
    }
  });
}
