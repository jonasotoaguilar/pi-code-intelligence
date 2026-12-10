import assert from "node:assert/strict";
import { test } from "node:test";

import { runPipeline } from "../../src/pipeline/runner.ts";

test("normalizes stage names before dispatching", () => {
  const run = runPipeline([" Alpha ", " beta"]);
  assert.deepEqual(run.stages, [
    { name: "alpha", weight: 1 },
    { name: "beta", weight: 2 },
  ]);
  assert.deepEqual(run.executed, ["alpha:run", "beta:run"]);
});

test("emits the skipped event for every skipped stage", () => {
  const run = runPipeline([""]);
  assert.deepEqual(run.skipped, [""]);
  assert.deepEqual(run.events, ["pipeline.stage.skipped"]);
});
