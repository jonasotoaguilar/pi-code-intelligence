import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import {
  AUTOTEST_RENAME_FILES,
  AUTOTEST_SOLUTIONS,
  AUTOTEST_TASKS,
} from "../../../../benchmarks/agents/corpus/autotest/tasks.ts";
import {
  AUTOTEST_FIXTURE_DIR,
  materializeAutotestFixture,
} from "../../../../benchmarks/agents/corpus/autotest/workspace.ts";
import { plantDefect } from "../../../../benchmarks/agents/workspace.ts";
import { verifyTask } from "../../../../benchmarks/agents/verify.ts";
import type { AgentTask } from "../../../../benchmarks/agents/types.ts";

/**
 * Non-vacuity evidence for the autotest agent corpus. Every probe rejects an untouched tree,
 * accepts the committed reference solution, rejects a plausible partial/wrong answer, and still
 * fails a cell that rewrites a protected file even when the probe would otherwise pass.
 */

function writeFiles(root: string, files: Readonly<Record<string, string>>): void {
  for (const [path, content] of Object.entries(files)) {
    writeFileSync(join(root, path), content);
  }
}

function wrongSolution(task: AgentTask): Readonly<Record<string, string>> {
  const reference = AUTOTEST_SOLUTIONS[task.id];
  assert.ok(reference !== undefined, `${task.id} has a reference solution`);
  switch (task.id) {
    case "autotest-fix-behavior": {
      const fixed = reference["src/discount.mjs"] ?? "";
      const wrong = fixed.replace(
        "return roundCents(cents - (cents * percent) / 100);",
        "return cents - (cents * percent) / 100;",
      );
      assert.notEqual(wrong, fixed, "the wrong fix removes the rounding step");
      return { "src/discount.mjs": wrong };
    }
    case "autotest-add-feature": {
      const fixed = reference["src/catalog.mjs"] ?? "";
      const wrong = fixed.replace(
        "item.priceCents === best.priceCents && item.sku < best.sku",
        "item.priceCents === best.priceCents && item.sku > best.sku",
      );
      assert.notEqual(wrong, fixed, "the wrong feature breaks the SKU tie-break");
      return { "src/catalog.mjs": wrong };
    }
    case "autotest-refactor-rename": {
      const wrong: Record<string, string> = {};
      for (const file of AUTOTEST_RENAME_FILES) {
        if (file === "src/catalog.mjs") {
          continue;
        }
        wrong[file] = reference[file] ?? "";
      }
      return wrong;
    }
    default: {
      throw new Error(`${task.id} has no wrong solution helper`);
    }
  }
}

function protectedMarker(task: AgentTask): { readonly file: string; readonly content: string } {
  switch (task.id) {
    case "autotest-fix-behavior":
      return { file: "src/cart.mjs", content: "export const REWRITTEN = true;\n" };
    case "autotest-add-feature":
      return { file: "src/money.mjs", content: "export const REWRITTEN = true;\n" };
    case "autotest-refactor-rename":
      return { file: "tests/discount.test.mjs", content: "test('rewritten', () => {});\n" };
    default:
      throw new Error(`${task.id} has no protected marker`);
  }
}

for (const task of AUTOTEST_TASKS) {
  test(`${task.id}: the probe is non-vacuous, deterministic and protects the fixture`, async (t) => {
    await t.test("the untouched task state fails verification", async () => {
      const fixture = await materializeAutotestFixture();
      try {
        if (task.plant !== undefined) {
          await plantDefect(fixture.root, task.plant);
        }
        const result = await verifyTask({ task, worktree: fixture.root, fixtureDir: AUTOTEST_FIXTURE_DIR });
        assert.equal(result.passed, false, `${task.id} verified on an untouched tree`);
      } finally {
        fixture.cleanup();
      }
    });

    await t.test("the committed reference solution verifies", async () => {
      const fixture = await materializeAutotestFixture();
      try {
        if (task.plant !== undefined) {
          await plantDefect(fixture.root, task.plant);
        }
        writeFiles(fixture.root, AUTOTEST_SOLUTIONS[task.id] ?? {});
        const result = await verifyTask({ task, worktree: fixture.root, fixtureDir: AUTOTEST_FIXTURE_DIR });
        assert.equal(result.passed, true, `${result.probe}\n${result.failures.join("\n")}\n${result.output}`);
        assert.deepEqual(result.failures, []);
      } finally {
        fixture.cleanup();
      }
    });

    await t.test("a plausible partial or wrong solution never verifies", async () => {
      const fixture = await materializeAutotestFixture();
      try {
        if (task.plant !== undefined) {
          await plantDefect(fixture.root, task.plant);
        }
        writeFiles(fixture.root, wrongSolution(task));
        const result = await verifyTask({ task, worktree: fixture.root, fixtureDir: AUTOTEST_FIXTURE_DIR });
        assert.equal(result.passed, false, `${task.id} verified on a wrong solution`);
      } finally {
        fixture.cleanup();
      }
    });

    await t.test("editing a protected file fails even when the reference was applied", async () => {
      const fixture = await materializeAutotestFixture();
      try {
        if (task.plant !== undefined) {
          await plantDefect(fixture.root, task.plant);
        }
        writeFiles(fixture.root, AUTOTEST_SOLUTIONS[task.id] ?? {});
        const marker = protectedMarker(task);
        writeFileSync(join(fixture.root, marker.file), marker.content);
        const result = await verifyTask({ task, worktree: fixture.root, fixtureDir: AUTOTEST_FIXTURE_DIR });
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

test("the planted discount bug really fails the shipped autotest fixture tests", async () => {
  const task = AUTOTEST_TASKS.find((candidate) => candidate.id === "autotest-fix-behavior");
  assert.ok(task?.plant !== undefined);
  const fixture = await materializeAutotestFixture();
  try {
    const env = { ...process.env };
    delete env["NODE_TEST_CONTEXT"];
    const baseline = spawnSync(process.execPath, ["--test", "tests/discount.test.mjs"], {
      cwd: fixture.root,
      encoding: "utf8",
      timeout: 30_000,
      env,
    });
    assert.equal(baseline.status, 0, `fixture starts green:\n${baseline.stdout}\n${baseline.stderr}`);
    await plantDefect(fixture.root, task.plant);
    const broken = spawnSync(process.execPath, ["--test", "tests/discount.test.mjs"], {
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
    const source = readFileSync(join(fixture.root, "src/discount.mjs"), "utf8");
    assert.match(source, /return roundCents\(cents \* percent\);/, "the planted source has the bug");
  } finally {
    fixture.cleanup();
  }
});
