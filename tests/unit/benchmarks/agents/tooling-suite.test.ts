import assert from "node:assert/strict";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import {
  TOOLING_READ_LARGE_ANSWER,
  TOOLING_RENAME_FILES,
  TOOLING_TASKS,
} from "../../../../benchmarks/agents/corpus/tooling/tasks.ts";
import {
  TOOLING_FIXTURE_DIR,
  listToolingFixtureFiles,
  materializeToolingFixture,
} from "../../../../benchmarks/agents/corpus/tooling/workspace.ts";
import { TASKS } from "../../../../benchmarks/agents/corpus/tasks.ts";
import { SUITES, SUITE_NAMES, buildPlan } from "../../../../benchmarks/agents/plan.ts";
import { createLiveDependencies, main, type PilotDependencies } from "../../../../benchmarks/agents/runner.ts";

/**
 * The tooling suite: git-history (reused verbatim), a 19-file bulk rename that rewrite should
 * win, and a precise-read task over a large module, nested config and a docs section. Default
 * arms are A and S; every other suite keeps its recorded counts.
 */

const UNUSED: PilotDependencies = {
  now: () => 0,
  hostVersion: () => "tooling-suite-test",
  prepare: async () => {
    throw new Error("a dry run prepares no worktree");
  },
  indexPrep: async () => ({ ms: 0 }),
  launch: () => {
    throw new Error("a dry run launches no host");
  },
  verify: async () => {
    throw new Error("a dry run verifies no cell");
  },
};

test("the registry plans the tooling suite with A and S, reusing git-history verbatim", () => {
  assert.ok(SUITE_NAMES.includes("tooling"));
  assert.equal(SUITES.tooling.tasks, TOOLING_TASKS);
  assert.deepEqual(
    SUITES.tooling.arms.map((arm) => arm.id),
    ["A", "S"],
  );
  assert.equal(TOOLING_TASKS.length, 3);
  assert.deepEqual(
    TOOLING_TASKS.map((task) => task.id),
    ["git-history", "tooling-rewrite-bulk", "tooling-read-large"],
  );
  assert.equal(
    TOOLING_TASKS[0],
    TASKS.find((task) => task.id === "git-history"),
    "git-history is the agents corpus task object, on the default agents fixture",
  );
  assert.equal(TOOLING_TASKS[0]?.fixture, undefined);
  for (const task of TOOLING_TASKS.slice(1)) {
    assert.equal(task.fixture, "tooling", `${task.id} carries the tooling fixture`);
    assert.ok(task.verifier.probe.startsWith("tooling-"), `${task.id} probe is tooling-scoped`);
  }

  const plan = buildPlan({ tasks: TOOLING_TASKS, arms: SUITES.tooling.arms, model: "m", suite: "tooling" });
  assert.equal(plan.cells.length, 6, "3 tasks x 2 arms by default");
});

test("the tooling dry run with --arms S plans 3 cells and starts nothing", async () => {
  const lines: string[] = [];
  const exitCode = await main(
    ["--dry-run", "--suite", "tooling", "--arms", "S", "--model", "example/model"],
    { env: {}, deps: UNUSED, write: (line) => lines.push(line), writeError: (line) => lines.push(line) },
  );
  const printed = lines.join("\n");
  assert.equal(exitCode, 0, printed);
  assert.ok(printed.includes("3 tasks x 1 arms = 3 cells, one run per cell"), printed);
  for (const task of TOOLING_TASKS) {
    assert.ok(printed.includes(task.id), `${task.id} planned`);
  }
  assert.ok(printed.includes("dry run: no process was started"), printed);
});

test("the fixture has >16 legacyFee files, a >150-line ledger and the nested facts", () => {
  const files = listToolingFixtureFiles();
  const modules = files.filter((file) => /^src\/modules\/mod-\d+\.mjs$/.test(file));
  assert.ok(modules.length > 16, `${modules.length} module files`);
  assert.equal(TOOLING_RENAME_FILES.length, 19, "18 modules plus shared.mjs exceed one 8-file edit batch");
  for (const file of TOOLING_RENAME_FILES) {
    const text = readFileSync(join(TOOLING_FIXTURE_DIR, file), "utf8");
    assert.ok(text.includes("legacyFee"), `${file} mentions legacyFee`);
  }
  const ledger = readFileSync(join(TOOLING_FIXTURE_DIR, "src/ledger.ts"), "utf8").split("\n");
  assert.ok(ledger.length > 150, `ledger.ts has ${ledger.length} lines`);
  const { startLine, endLine } = TOOLING_READ_LARGE_ANSWER.computeInvoiceTotal;
  assert.ok(ledger[startLine - 1]?.includes("export function computeInvoiceTotal"));
  assert.equal(ledger[endLine - 1], "}");
  const config = JSON.parse(readFileSync(join(TOOLING_FIXTURE_DIR, "config/service.json"), "utf8")) as {
    service: { retry: { limit: number } };
  };
  assert.equal(config.service.retry.limit, TOOLING_READ_LARGE_ANSWER.retryLimit);
  assert.ok(
    readFileSync(join(TOOLING_FIXTURE_DIR, "docs/operations.md"), "utf8").includes(
      `## Retry Policy\n\n${TOOLING_READ_LARGE_ANSWER.retryPolicyFact}`,
    ),
  );
});

test("materialized tooling tasks verify: gold passes, untouched/wrong trees fail", async () => {
  const rewriteTask = TOOLING_TASKS.find((task) => task.id === "tooling-rewrite-bulk");
  const readTask = TOOLING_TASKS.find((task) => task.id === "tooling-read-large");
  assert.ok(rewriteTask !== undefined && readTask !== undefined);
  const verify = createLiveDependencies().verify;

  // Untouched fixture must fail the rewrite probe (non-vacuity).
  const untouched = await materializeToolingFixture();
  try {
    const result = await verify(rewriteTask, untouched.root);
    assert.equal(result.passed, false, "untouched fixture must not pass the rename probe");
  } finally {
    untouched.cleanup();
  }

  // Gold rename passes, and the gold read answer passes on the same materialization.
  const gold = await materializeToolingFixture();
  try {
    for (const file of readdirSync(join(gold.root, "src"), { recursive: true, withFileTypes: true })) {
      if (!file.isFile()) continue;
      const path = join(file.parentPath ?? join(gold.root, "src"), file.name);
      const text = readFileSync(path, "utf8");
      if (text.includes("legacyFee")) {
        writeFileSync(path, text.replaceAll("legacyFee", "serviceFee"));
      }
    }
    const rewriteResult = await verify(rewriteTask, gold.root);
    assert.equal(rewriteResult.passed, true, `${rewriteResult.failures.join("\n")}\n${rewriteResult.output}`);

    writeFileSync(join(gold.root, "answer.json"), `${JSON.stringify(TOOLING_READ_LARGE_ANSWER, null, 2)}\n`);
    const readResult = await verify(readTask, gold.root);
    assert.equal(readResult.passed, true, `${readResult.failures.join("\n")}\n${readResult.output}`);

    writeFileSync(join(gold.root, "answer.json"), '{"computeInvoiceTotal": {"startLine": 1, "endLine": 2}, "retryLimit": 1, "retryPolicyFact": "wrong"}\n');
    const wrongResult = await verify(readTask, gold.root);
    assert.equal(wrongResult.passed, false, "a wrong answer must not pass the read probe");
  } finally {
    gold.cleanup();
  }
});
