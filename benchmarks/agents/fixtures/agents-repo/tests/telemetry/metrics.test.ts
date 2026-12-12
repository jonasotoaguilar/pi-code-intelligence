import assert from "node:assert/strict";
import { test } from "node:test";

import { recordPlanCost } from "../../src/telemetry/metrics.ts";

test("applies the telemetry factor to the planned cost", () => {
  assert.equal(recordPlanCost({ stageCount: 3, retries: 0 }), 6);
});
