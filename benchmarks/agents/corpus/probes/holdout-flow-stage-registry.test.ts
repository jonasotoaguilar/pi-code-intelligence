import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { runPipeline } from "../src/pipeline/runner.ts";

/**
 * Independent verifier for the held-out flow task. The path was read from the fixture bytes and
 * the runner is executed here, so the answer must describe a path the run really takes.
 */

function answer(): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
}

test("the answer follows the runner to the skipped-event helper", () => {
  assert.deepEqual(answer(), {
    path: ["src/pipeline/runner.ts", "src/pipeline/registry.ts", "src/pipeline/stages.ts"],
    registryFile: "src/pipeline/registry.ts",
    dispatchAlias: "runStages",
  });
});

test("the run really emits the event the path leads to", () => {
  assert.deepEqual(runPipeline([""]).events, ["pipeline.stage.skipped"]);
});
