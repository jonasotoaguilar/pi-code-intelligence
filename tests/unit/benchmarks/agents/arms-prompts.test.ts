import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  ARMS,
  PROMPT_ARMS,
  SEARCH_WORKFLOW_ARMS,
  WORKFLOW_ENV,
  armById,
  featureLayerForArm,
} from "../../../../benchmarks/agents/arms.ts";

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

describe("the workflow playbook arms", () => {
  it("keeps W and UW out of the gate list and selects a prompt only through their env", () => {
    assert.deepEqual(
      ARMS.map((arm) => arm.id),
      ["A", "B", "C", "D"],
    );
    assert.deepEqual(
      SEARCH_WORKFLOW_ARMS.map((arm) => arm.id),
      ["U", "F", "W", "UW", "N", "I", "DS", "EX", "G", "AR", "V", "ATG", "ATD", "ATC"],
    );
    assert.deepEqual(armById("W").cellEnv, { [WORKFLOW_ENV]: "explore" });
    assert.deepEqual(armById("UW").cellEnv, { [WORKFLOW_ENV]: "unified" });
    assert.equal(armById("U").cellEnv, undefined, "U runs without the playbook env");
    assert.equal(armById("F").cellEnv?.[WORKFLOW_ENV], undefined, "F selects no playbook");
    assert.equal(armById("N").cellEnv, undefined, "N nudges without a playbook prompt file");
    assert.deepEqual(armById("I").cellEnv, {
      PI_BENCH_INTERCEPT_SYMBOLS: "1",
      PI_BENCH_INTERCEPT_TIMEOUT_MS: "8000",
    }, "I bounds its augmentation without a playbook prompt file");
    assert.equal(armById("DS").cellEnv, undefined, "DS mutates prompt metadata without a prompt file");
    assert.equal(armById("EX").cellEnv, undefined, "EX emits a conditional section without a prompt file");
    assert.equal(armById("G").cellEnv, undefined, "G guards context without a prompt file or env");
    assert.equal(armById("AR").cellEnv, undefined, "AR routes by argument shape without a prompt file or env");
    assert.equal(armById("V").cellEnv, undefined, "V writes tool-local guidelines without a prompt file or env");
    assert.equal(
      armById("EX").extensions.includes("benchmarks/agents/extensions/workflow-playbook.ts"),
      false,
      "EX emits its own conditional section, not the playbook prompt file",
    );
    assert.equal(
      armById("DS").extensions.includes("benchmarks/agents/extensions/workflow-playbook.ts"),
      false,
      "DS uses systemPromptOptions metadata, not the playbook prompt section",
    );
    assert.equal(
      armById("I").extensions.includes("benchmarks/agents/extensions/workflow-playbook.ts"),
      false,
      "I uses result interception, not a prompt section",
    );
    assert.equal(
      armById("N").extensions.includes("benchmarks/agents/extensions/workflow-playbook.ts"),
      false,
      "N uses the drift nudge, not the playbook prompt",
    );
    assert.equal(
      armById("G").extensions.includes("benchmarks/agents/extensions/workflow-playbook.ts"),
      false,
      "G uses the cross-tool context guard, not a prompt section",
    );
    assert.equal(
      armById("AR").extensions.includes("benchmarks/agents/extensions/workflow-playbook.ts"),
      false,
      "AR routes search without a playbook prompt file",
    );
    assert.equal(
      armById("V").extensions.includes("benchmarks/agents/extensions/workflow-playbook.ts"),
      false,
      "V writes toolGuidelines only, not the playbook prompt section",
    );
  });

  it("injects the playbook through the extension list without touching the shipped prompt layer", () => {
    for (const id of ["W", "UW"] as const) {
      const arm = armById(id);
      assert.ok(
        arm.extensions.includes("benchmarks/agents/extensions/workflow-playbook.ts"),
        `${id} loads the playbook extension`,
      );
      assert.equal(featureLayerForArm(arm).prompts, undefined, `${id} keeps prompts.enabled off`);
    }
    assert.ok(armById("W").extensions.includes("extensions/index.ts"), "W keeps arm C's package extension");
    assert.ok(
      armById("UW").extensions.includes("benchmarks/agents/extensions/unified-search.ts"),
      "UW keeps arm U's search extension",
    );
  });
});

describe("the routing and workflow-contract arms", () => {
  it("stay out of the recorded lists and write no configuration layer difference", () => {
    assert.deepEqual(
      ARMS.map((arm) => arm.id),
      ["A", "B", "C", "D"],
    );
    const recorded = new Set([...ARMS, ...PROMPT_ARMS].map((arm) => arm.id));
    for (const id of ["AR", "V"] as const) {
      const arm = armById(id);
      assert.equal(recorded.has(arm.id), false, `${id} stays out of the recorded arm lists`);
      assert.equal(featureLayerForArm(arm).prompts, undefined, `${id} keeps the shipped prompt layer off`);
    }
  });

  it("loads only the routing extension on AR and U plus the contract extension on V", () => {
    assert.deepEqual(armById("AR").extensions, [
      "extensions/index.ts",
      "benchmarks/agents/extensions/unified-search-routing.ts",
    ]);
    assert.equal(
      armById("AR").extensions.includes("benchmarks/agents/extensions/unified-search.ts"),
      false,
      "AR registers its own search tool without the U extension",
    );
    assert.deepEqual(armById("V").extensions, [
      "extensions/index.ts",
      "benchmarks/agents/extensions/unified-search.ts",
      "benchmarks/agents/extensions/workflow-contract.ts",
    ]);
  });
});
