import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ARMS, PROMPT_ARMS, armById, featureLayerForArm } from "../../../../benchmarks/agents/arms.ts";

describe("the prompt-layer arm", () => {
  it("stays out of the gate plan so the four-arm contract holds", () => {
    assert.deepEqual(
      ARMS.map((arm) => arm.id),
      ["A", "B", "C", "D"],
    );
    assert.deepEqual(
      PROMPT_ARMS.map((arm) => arm.id),
      ["P"],
    );
  });

  it("writes the prompt layer only for itself", () => {
    const layer = featureLayerForArm(armById("P"));
    assert.deepEqual(layer.prompts, { enabled: true, globalGuidelines: true, roleGuidelines: true });
    assert.equal(featureLayerForArm(armById("C")).prompts, undefined, "arm C keeps the shipped layer");
  });

  it("otherwise measures the same package as arm C", () => {
    const c = armById("C");
    const p = armById("P");
    assert.deepEqual(p.features, c.features);
    assert.deepEqual(p.tools, c.tools);
    assert.deepEqual(p.backendTools, c.backendTools);
  });
});
