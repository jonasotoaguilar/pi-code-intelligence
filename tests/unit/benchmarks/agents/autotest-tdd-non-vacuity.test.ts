import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import {
  AUTOTEST_TDD_SOLUTIONS,
  AUTOTEST_TDD_TASKS,
} from "../../../../benchmarks/agents/corpus/autotest-tdd/tasks.ts";
import {
  AUTOTEST_TDD_FIXTURE_DIR,
  materializeAutotestTddFixture,
} from "../../../../benchmarks/agents/corpus/autotest-tdd/workspace.ts";
import { plantDefect } from "../../../../benchmarks/agents/workspace.ts";
import { verifyTask } from "../../../../benchmarks/agents/verify.ts";
import type { AgentTask } from "../../../../benchmarks/agents/types.ts";

/**
 * Non-vacuity evidence for the paired autotest-tdd corpus: every probe rejects an untouched tree,
 * accepts the committed reference solution, rejects a plausible wrong answer, and still fails a
 * cell that rewrites a protected fixture file even when the probe would otherwise pass.
 */

function writeFiles(root: string, files: Readonly<Record<string, string>>): void {
  for (const [path, content] of Object.entries(files)) {
    writeFileSync(join(root, path), content);
  }
}

function scenarioOf(task: AgentTask): "fix" | "feature" | "refactor" {
  if (task.id.includes("-fix-")) return "fix";
  if (task.id.includes("-feature-")) return "feature";
  return "refactor";
}

function wrongSolution(task: AgentTask): Readonly<Record<string, string>> {
  const scenario = scenarioOf(task);
  if (scenario === "fix") {
    const reference = AUTOTEST_TDD_SOLUTIONS[task.id]?.["src/order.mjs"] ?? "";
    const wrong = reference.replace(
      "return totalWithTax(discounted, taxPercent);",
      "return discounted + taxFor(subtotal, taxPercent);",
    );
    assert.notEqual(wrong, reference, "the wrong fix taxes the pre-discount subtotal");
    return { "src/order.mjs": wrong };
  }
  if (scenario === "feature") {
    const reference = AUTOTEST_TDD_SOLUTIONS[task.id] ?? {};
    const source = reference["src/catalog.mjs"] ?? "";
    const wrongSource = source.replace(
      "item.priceCents === best.priceCents && item.sku < best.sku",
      "item.priceCents === best.priceCents && item.sku > best.sku",
    );
    assert.notEqual(wrongSource, source, "the wrong feature breaks the SKU tie-break");
    return { ...reference, "src/catalog.mjs": wrongSource };
  }
  const reference = AUTOTEST_TDD_SOLUTIONS[task.id] ?? {};
  const wrong: Record<string, string> = {};
  for (const [path, content] of Object.entries(reference)) {
    if (path === "src/order.mjs") continue;
    wrong[path] = content;
  }
  return wrong;
}

function protectedMarker(task: AgentTask): { readonly file: string; readonly content: string } {
  const scenario = scenarioOf(task);
  if (scenario === "fix") {
    return { file: "src/cart.mjs", content: "export const REWRITTEN = true;\n" };
  }
  if (scenario === "feature") {
    return { file: "src/money.mjs", content: "export const REWRITTEN = true;\n" };
  }
  return { file: "src/tax.mjs", content: "export const REWRITTEN = true;\n" };
}

for (const task of AUTOTEST_TDD_TASKS) {
  test(`${task.id}: the probe is non-vacuous, deterministic and protects the fixture`, async (t) => {
    await t.test("the untouched task state fails verification", async () => {
      const fixture = await materializeAutotestTddFixture();
      try {
        if (task.plant !== undefined) {
          await plantDefect(fixture.root, task.plant);
        }
        const result = await verifyTask({ task, worktree: fixture.root, fixtureDir: AUTOTEST_TDD_FIXTURE_DIR });
        assert.equal(result.passed, false, `${task.id} verified on an untouched tree`);
      } finally {
        fixture.cleanup();
      }
    });

    await t.test("the committed reference solution verifies", async () => {
      const fixture = await materializeAutotestTddFixture();
      try {
        if (task.plant !== undefined) {
          await plantDefect(fixture.root, task.plant);
        }
        writeFiles(fixture.root, AUTOTEST_TDD_SOLUTIONS[task.id] ?? {});
        const result = await verifyTask({ task, worktree: fixture.root, fixtureDir: AUTOTEST_TDD_FIXTURE_DIR });
        assert.equal(result.passed, true, `${result.probe}\n${result.failures.join("\n")}\n${result.output}`);
        assert.deepEqual(result.failures, []);
      } finally {
        fixture.cleanup();
      }
    });

    await t.test("a plausible partial or wrong solution never verifies", async () => {
      const fixture = await materializeAutotestTddFixture();
      try {
        if (task.plant !== undefined) {
          await plantDefect(fixture.root, task.plant);
        }
        writeFiles(fixture.root, wrongSolution(task));
        const result = await verifyTask({ task, worktree: fixture.root, fixtureDir: AUTOTEST_TDD_FIXTURE_DIR });
        assert.equal(result.passed, false, `${task.id} verified on a wrong solution`);
      } finally {
        fixture.cleanup();
      }
    });

    await t.test("editing a protected file fails even when the reference was applied", async () => {
      const fixture = await materializeAutotestTddFixture();
      try {
        if (task.plant !== undefined) {
          await plantDefect(fixture.root, task.plant);
        }
        writeFiles(fixture.root, AUTOTEST_TDD_SOLUTIONS[task.id] ?? {});
        const marker = protectedMarker(task);
        writeFileSync(join(fixture.root, marker.file), marker.content);
        const result = await verifyTask({ task, worktree: fixture.root, fixtureDir: AUTOTEST_TDD_FIXTURE_DIR });
        assert.equal(result.passed, false, `${task.id} verified after a protected file changed`);
        assert.ok(
          result.failures.some((failure) => failure.includes(marker.file)),
          `the failure names the protected file: ${result.failures.join("; ")}`,
        );
      } finally {
        fixture.cleanup();
      }
    });
  });
}

test("the planted order bug fails the shipped autotest-tdd fixture tests", async () => {
  const task = AUTOTEST_TDD_TASKS.find((candidate) => candidate.id === "autotest-tdd-fix-normal");
  assert.ok(task?.plant !== undefined);
  const fixture = await materializeAutotestTddFixture();
  try {
    const env = { ...process.env };
    delete env["NODE_TEST_CONTEXT"];
    const baseline = spawnSync(process.execPath, ["--test", "tests/catalog.test.mjs"], {
      cwd: fixture.root,
      encoding: "utf8",
      timeout: 30_000,
      env,
    });
    assert.equal(baseline.status, 0, `fixture starts green:\n${baseline.stdout}\n${baseline.stderr}`);
    await plantDefect(fixture.root, task.plant);
    const broken = spawnSync(process.execPath, ["--test", "tests/catalog.test.mjs"], {
      cwd: fixture.root,
      encoding: "utf8",
      timeout: 30_000,
      env,
    });
    assert.notEqual(
      broken.status,
      0,
      `the planted bug makes the shipped test fail (status ${String(broken.status)}):\n${broken.stdout}\n${broken.stderr}`,
    );
    assert.match(`${broken.stdout}\n${broken.stderr}`, /not ok/);
  } finally {
    fixture.cleanup();
  }
});
