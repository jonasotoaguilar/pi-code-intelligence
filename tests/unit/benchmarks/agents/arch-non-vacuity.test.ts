import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ARCH_GROUPS, ARCH_TASKS } from "../../../../benchmarks/agents/corpus/arch/tasks.ts";
import type { AgentTask, VerifierResult } from "../../../../benchmarks/agents/types.ts";
import { verifyTask } from "../../../../benchmarks/agents/verify.ts";

/**
 * Non-vacuity evidence for the architecture corpus.
 *
 * Each probe must reject an untouched worktree, accept the committed reference answer, agree with
 * itself twice, reject a plausible wrong answer shaped like the mistake that task exists to catch,
 * and fail a cell that rewrites a protected file even while carrying the right answer.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const ARCH_ANSWERS = join(HERE, "../../../../benchmarks/agents/corpus/arch/gold/answers");

function verdict(result: VerifierResult): unknown {
  return { passed: result.passed, exitCode: result.exitCode, failures: result.failures };
}

function referenceAnswer(taskId: string): string {
  return readFileSync(join(ARCH_ANSWERS, `${taskId}.json`), "utf8");
}

function plausibleWrongAnswer(task: AgentTask): Record<string, unknown> {
  const answer = JSON.parse(referenceAnswer(task.id)) as Record<string, unknown>;
  switch (task.id) {
    case "arch-fastify-request-flow": {
      const flow = [...(answer["flow"] as string[])];
      flow.splice(6, 1);
      return { ...answer, flow };
    }
    case "arch-nest-helpers-impact": {
      const affected = [...(answer["affected"] as string[])];
      const moved = affected.shift();
      assert.ok(moved !== undefined);
      return {
        ...answer,
        affected,
        unaffected: [...(answer["unaffected"] as string[]), moved].sort(),
      };
    }
    case "arch-nest-execution-context-callers": {
      return {
        ...answer,
        callers: [...(answer["callers"] as string[]), "packages/core/router/router-execution-context.ts"].sort(),
      };
    }
    case "arch-hono-middleware-reexports": {
      return {
        ...answer,
        middleware: [...(answer["middleware"] as string[]), "src/middleware/compress"].sort(),
      };
    }
    case "arch-vitest-start-flow": {
      const flow = [...(answer["flow"] as string[])];
      flow.splice(2, 1);
      return { ...answer, flow };
    }
    case "arch-vitest-stringify-callers": {
      return {
        ...answer,
        callers: [...(answer["callers"] as string[]), "packages/expect/src/types.ts"].sort(),
      };
    }
    case "arch-vitest-stringify-relations": {
      return {
        ...answer,
        callers: [
          ...(answer["callers"] as string[]),
          "packages/vitest/src/public/browser.ts",
        ].sort(),
      };
    }
    case "arch-nest-execution-context-relations": {
      const impact = answer["impact"] as { via_reexport: string[]; direct: string[] };
      const viaReexport = [...impact.via_reexport];
      const moved = viaReexport.shift();
      assert.ok(moved !== undefined);
      return {
        ...answer,
        impact: {
          via_reexport: viaReexport,
          direct: [...impact.direct, moved].sort(),
        },
      };
    }
    default: {
      throw new Error(`${task.id} has no plausible wrong answer`);
    }
  }
}

for (const task of ARCH_TASKS) {
  test(`${task.id}: the probe is non-vacuous and protects untouched files`, async (t) => {
    const fixtureRoot = mkdtempSync(join(tmpdir(), "arch-fixture-"));
    const worktree = mkdtempSync(join(tmpdir(), "arch-worktree-"));
    try {
      writeFileSync(join(fixtureRoot, "fixture-marker.txt"), "original fixture bytes\n");
      copyFileSync(join(fixtureRoot, "fixture-marker.txt"), join(worktree, "fixture-marker.txt"));

      await t.test("the probe rejects an untouched worktree", async () => {
        const result = await verifyTask({ task, worktree, fixtureDir: fixtureRoot });
        assert.equal(result.passed, false, `${task.id} verified with no answer`);
      });

      let first: VerifierResult | undefined;
      await t.test("the probe accepts the committed reference answer", async () => {
        writeFileSync(join(worktree, "answer.json"), referenceAnswer(task.id));
        first = await verifyTask({ task, worktree, fixtureDir: fixtureRoot });
        assert.equal(first.passed, true, `${first.probe}\n${first.failures.join("\n")}\n${first.output}`);
        assert.deepEqual(first.failures, []);
      });

      await t.test("two runs of the probe agree", async () => {
        assert.ok(first !== undefined);
        const second = await verifyTask({ task, worktree, fixtureDir: fixtureRoot });
        assert.deepEqual(verdict(second), verdict(first));
      });

      await t.test("a plausible wrong answer never verifies", async () => {
        writeFileSync(join(worktree, "answer.json"), `${JSON.stringify(plausibleWrongAnswer(task), null, 2)}\n`);
        const wrong = await verifyTask({ task, worktree, fixtureDir: fixtureRoot });
        assert.equal(wrong.passed, false, `${task.id} verified on a plausibly wrong answer`);
      });

      if (ARCH_GROUPS[task.id] === "composite") {
        await t.test("a partial composite answer fails but earns partial credit", async () => {
          const partial = JSON.parse(referenceAnswer(task.id)) as Record<string, unknown>;
          delete partial[task.id.startsWith("arch-vitest") ? "tests" : "test_consumers"];
          writeFileSync(join(worktree, "answer.json"), `${JSON.stringify(partial, null, 2)}\n`);
          const result = await verifyTask({ task, worktree, fixtureDir: fixtureRoot });
          assert.equal(result.passed, false, `${task.id} verified on a partial answer`);
          assert.ok(
            result.partialScore !== undefined && result.partialScore > 0 && result.partialScore < 1,
            `${task.id} partial score should be strictly between 0 and 1, got ${String(result.partialScore)}`,
          );
        });
      }

      await t.test("a cell may not rewrite a protected file to make its answer true", async () => {
        writeFileSync(join(worktree, "answer.json"), referenceAnswer(task.id));
        writeFileSync(join(worktree, "fixture-marker.txt"), "rewritten\n");
        const rewritten = await verifyTask({ task, worktree, fixtureDir: fixtureRoot });
        assert.equal(rewritten.passed, false, `${task.id} verified on a rewritten tree`);
        assert.ok(
          rewritten.failures.some((failure) => failure.includes("fixture-marker.txt")),
          `the failure names the rewritten file: ${rewritten.failures.join("; ")}`,
        );
      });
    } finally {
      rmSync(fixtureRoot, { recursive: true, force: true });
      rmSync(worktree, { recursive: true, force: true });
    }
  });
}
