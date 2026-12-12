import assert from "node:assert/strict";
import { test } from "node:test";

import { buildStages, skippedEventName } from "../../src/pipeline/stages.ts";

test("weights stages by their one-based position", () => {
  assert.deepEqual(buildStages(["a", "b"]), [
    { name: "a", weight: 1 },
    { name: "b", weight: 2 },
  ]);
});

test("returns the generated skipped event name", () => {
  assert.equal(skippedEventName(), "pipeline.stage.skipped");
});
