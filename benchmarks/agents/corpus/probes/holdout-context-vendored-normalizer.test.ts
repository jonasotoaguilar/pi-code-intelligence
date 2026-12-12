import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { normalizeStageName as vendoredNormalize } from "../src/legacy/normalize.ts";
import { runPipeline } from "../src/pipeline/runner.ts";
import { normalizeStageName as liveNormalize } from "../src/text/normalize.ts";

/**
 * Independent verifier for the held-out context task. Both same-named normalizers are executed in
 * the resulting worktree, and the runner is executed too, so the answer must name the copy the
 * run really uses and the output both copies really produce.
 */

function answer(): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
}

const INPUT = "  Alpha ";

test("the answer separates the copy the run uses from the vendored one", () => {
  assert.deepEqual(answer(), {
    liveFile: "src/text/normalize.ts",
    vendoredFile: "src/legacy/normalize.ts",
    runPipelineOutput: "alpha",
    vendoredOutput: "Alpha",
  });
});

test("the reported outputs are the ones both copies produce", () => {
  const reported = answer();
  assert.equal(liveNormalize(INPUT), reported["runPipelineOutput"]);
  assert.equal(vendoredNormalize(INPUT), reported["vendoredOutput"]);
});

test("the run really applies the live copy's output", () => {
  const run = runPipeline([INPUT]);
  assert.equal(run.stages[0]?.name, answer()["runPipelineOutput"]);
});
