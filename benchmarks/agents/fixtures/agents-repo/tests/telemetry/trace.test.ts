import assert from "node:assert/strict";
import { test } from "node:test";

import { tracePlan } from "../../src/telemetry/trace.ts";

test("traces the planned cost and the skipped event", () => {
  assert.deepEqual(tracePlan({ stageCount: 3, retries: 0 }), ["plan cost=6", "event=pipeline.stage.skipped"]);
});
