import assert from "node:assert/strict";
import { test } from "node:test";

import {
  HIDE_TOOLS_ARMS,
  PRODUCT_SEARCH,
  agentConfigHashForArm,
  armById,
  armDeviationNote,
  featureLayerForArm,
} from "../../../../benchmarks/agents/arms.ts";
import { TASKS } from "../../../../benchmarks/agents/corpus/tasks.ts";
import { SUITES, buildPlan } from "../../../../benchmarks/agents/plan.ts";
import { resolveConfig } from "../../../../contracts/config.ts";

/**
 * T7 selectable arm SH: stock S plus only `integration.hideTools: [grep, find, ls]`, gated
 * default-off and never in a default plan. Every other arm's layer stays byte-identical.
 */
test("SH is S plus hideTools only, through the arm's global integration layer", () => {
  assert.deepEqual(HIDE_TOOLS_ARMS.map((a) => a.id), ["SH"]);
  const sh = armById("SH");
  assert.deepEqual(sh.tools, PRODUCT_SEARCH.tools);
  assert.deepEqual(sh.backendTools, PRODUCT_SEARCH.backendTools);
  assert.deepEqual(sh.integration, {
    mode: "replacement",
    replaceTools: ["read", "edit", "bash"],
    hideTools: ["grep", "find", "ls"],
  });
  const layer = featureLayerForArm(sh);
  assert.deepEqual(layer, {
    integration: { mode: "replacement", replaceTools: ["read", "edit", "bash"], hideTools: ["grep", "find", "ls"] },
  });
  const resolved = resolveConfig({ global: layer, projectTrusted: false });
  assert.deepEqual(resolved.diagnostics, []);
  assert.deepEqual(resolved.config.integration.hideTools, ["grep", "find", "ls"]);
  assert.match(armDeviationNote(sh), /hideTools/);
});

test("no default plan selects SH and S keeps its exact layer", () => {
  assert.deepEqual(featureLayerForArm(PRODUCT_SEARCH), {});
  for (const name of ["agents", "non-code", "repos", "headroom", "scale", "arch", "hard", "autotest", "autotest-tdd", "workflow", "tooling"] as const) {
    assert.equal(SUITES[name].arms.some((a) => a.id === "SH"), false, `${name} default arms must not include SH`);
  }
  const firstTask = TASKS[0];
  assert.ok(firstTask !== undefined);
  const plan = buildPlan({ tasks: [firstTask], arms: [armById("SH")], model: "example/model" });
  assert.deepEqual(plan.cells.map((c) => c.armId), ["SH"]);
  for (const name of ["repos", "arch", "hard", "workflow", "tooling"] as const) {
    assert.ok(SUITES[name].selectableArms?.some((a) => a.id === "SH"), `SH is selectable on ${name}`);
  }
});

test("the SH config hash differs from S (the layer is recorded per cell)", () => {
  assert.notEqual(agentConfigHashForArm(armById("SH")), agentConfigHashForArm(PRODUCT_SEARCH));
});
