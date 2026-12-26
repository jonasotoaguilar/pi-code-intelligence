import assert from "node:assert/strict";
import { test } from "node:test";

import { main, type PilotDependencies } from "../../../../benchmarks/agents/runner.ts";

/**
 * `--tasks <id,id>` narrows a suite plan to the named tasks only (T27/T28 smoke runs):
 * the dry-run cell count and attempt estimate must follow, an unknown id must be refused
 * loudly before anything launches, and the default (no filter) plan stays unchanged.
 */

const MODEL = "example/model";
const ONE_TASK = "large-zoekt-replacement-char";

function stubDeps(): PilotDependencies {
  const fail = (): never => {
    throw new Error("dry-run/refused runs must not prepare, launch or verify");
  };
  return {
    now: () => 0,
    hostVersion: () => "test-host",
    prepare: fail,
    indexPrep: fail,
    launch: fail,
    verify: fail,
  };
}

async function runDryRun(argv: readonly string[]): Promise<{ exitCode: number; text: string }> {
  const lines: string[] = [];
  const exitCode = await main(argv, {
    env: {},
    deps: stubDeps(),
    write: (line) => lines.push(line),
    writeError: (line) => lines.push(line),
  });
  return { exitCode, text: lines.join("\n") };
}

test("--tasks selects only the named task: dry-run count reflects the filter", async () => {
  const { exitCode, text } = await runDryRun([
    "--dry-run",
    "--suite",
    "large-v1",
    "--tasks",
    ONE_TASK,
    "--arms",
    "A,LPR",
    "--repetitions",
    "1",
    "--model",
    MODEL,
  ]);
  assert.equal(exitCode, 0, text);
  assert.match(text, /1 tasks x 2 arms = 2 cells/, text);
  assert.match(text, /estimated attempts: 2/, text);
  assert.ok(text.includes(ONE_TASK), text);
  // No other large-v1 task is planned.
  assert.ok(!text.includes("large-zoekt-bm25-regexp-terms"), text);
  assert.ok(!text.includes("large-fastify-query-empty-body"), text);
  assert.ok(!text.includes("large-astgrep-outline-signature"), text);
});

test("--tasks accepts several comma-separated ids", async () => {
  const { exitCode, text } = await runDryRun([
    "--dry-run",
    "--suite",
    "large-v1",
    "--tasks",
    `${ONE_TASK},large-fastify-error-status-clamp`,
    "--arms",
    "A",
    "--repetitions",
    "1",
    "--model",
    MODEL,
  ]);
  assert.equal(exitCode, 0, text);
  assert.match(text, /2 tasks x 1 arms = 2 cells/, text);
  assert.ok(text.includes(ONE_TASK), text);
  assert.ok(text.includes("large-fastify-error-status-clamp"), text);
  assert.ok(!text.includes("large-zoekt-bm25-regexp-terms"), text);
});

test("an unknown --tasks id is refused loudly and exits 2", async () => {
  const { exitCode, text } = await runDryRun([
    "--dry-run",
    "--suite",
    "large-v1",
    "--tasks",
    "large-no-such-task",
    "--arms",
    "A,LPR",
    "--model",
    MODEL,
  ]);
  assert.equal(exitCode, 2, text);
  assert.match(text, /unknown task/, text);
  assert.ok(text.includes("large-no-such-task"), text);
  assert.ok(text.includes(ONE_TASK), `refusal names the known ids: ${text}`);
});

test("an unknown id mixed with a known one is still refused", async () => {
  const { exitCode, text } = await runDryRun([
    "--dry-run",
    "--suite",
    "large-v1",
    "--tasks",
    `${ONE_TASK},bogus-task`,
    "--model",
    MODEL,
  ]);
  assert.equal(exitCode, 2, text);
  assert.ok(text.includes("bogus-task"), text);
});

test("the default plan without --tasks is unchanged (all six large-v1 tasks)", async () => {
  const { exitCode, text } = await runDryRun([
    "--dry-run",
    "--suite",
    "large-v1",
    "--arms",
    "A,LPR",
    "--repetitions",
    "1",
    "--model",
    MODEL,
  ]);
  assert.equal(exitCode, 0, text);
  assert.match(text, /6 tasks x 2 arms = 12 cells/, text);
  assert.match(text, /estimated attempts: 12/, text);
});

test("--tasks with no usable id is refused", async () => {
  const { exitCode, text } = await runDryRun([
    "--dry-run",
    "--suite",
    "large-v1",
    "--tasks",
    "",
    "--model",
    MODEL,
  ]);
  assert.equal(exitCode, 2, text);
  assert.ok(text.includes("--tasks"), text);
});

test("a live run whose filtered plan exceeds --max-attempts is refused by the attempt cap", async () => {
  const lines: string[] = [];
  const exitCode = await main(
    [
      "--suite",
      "large-v1",
      "--tasks",
      ONE_TASK,
      "--arms",
      "A,LPR",
      "--repetitions",
      "2",
      "--model",
      MODEL,
      "--max-attempts",
      "2",
      "--budget-usd",
      "1",
    ],
    {
      env: { PI_CI_PILOT_APPROVED: "1" },
      deps: stubDeps(),
      write: (line) => lines.push(line),
      writeError: (line) => lines.push(line),
    },
  );
  const text = lines.join("\n");
  assert.equal(exitCode, 2, text);
  assert.match(text, /needs 4 attempts/, text);
});
