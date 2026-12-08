import assert from "node:assert/strict";
import { test } from "node:test";

import { estimateCost } from "../../src/pipeline/plan.ts";

test("charges one unit per stage and per retry", () => {
  assert.equal(estimateCost({ stageCount: 3, retries: 0 }), 3);
  assert.equal(estimateCost({ stageCount: 2, retries: 4 }), 6);
});
