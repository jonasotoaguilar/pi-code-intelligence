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
    // Arm C alone moved `explore` to the front for the first-listed position experiment; P keeps
    // the order it was recorded with, so the shared claim is the tool set, not its order.
    assert.deepEqual([...p.tools].sort(), [...c.tools].sort());
    assert.deepEqual(p.backendTools, c.backendTools);
  });
});
