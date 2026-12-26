import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CODE_MODE_ARMS,
  CODEMODE_GUIDANCE_ARMS,
  armById,
  featureLayerForArm,
} from "../../../../benchmarks/agents/arms.ts";
import { SUITES } from "../../../../benchmarks/agents/plan.ts";

test("CN and CO configure native vs code-only codemode without changing defaults", () => {
  assert.deepEqual(CODE_MODE_ARMS.map((a) => a.id), ["CN", "CO"]);
  const cn = armById("CN");
  const co = armById("CO");
  assert.equal(cn.tools.includes("codemode"), false);
  assert.equal(cn.agentSettings, undefined);
  assert.equal(co.tools.includes("codemode"), true);
  assert.deepEqual(co.agentSettings, { codemode: { mode: "only" } });
  assert.deepEqual(featureLayerForArm(cn), {});
  assert.deepEqual(featureLayerForArm(co), {});
  for (const name of ["workflow", "tooling", "arch", "hard"] as const) {
    const ids = (SUITES[name].selectableArms ?? []).map((a) => a.id);
    assert.ok(ids.includes("CN") && ids.includes("CO"), `${name} selects CN/CO`);
    assert.equal(SUITES[name].arms.some((a) => a.id === "CN" || a.id === "CO"), false, `${name} defaults unchanged`);
  }
});

test("SCG/COG add the guidance extension on S/CO surfaces without changing CN/CO or defaults", () => {
  assert.deepEqual(CODEMODE_GUIDANCE_ARMS.map((a) => a.id), ["SCG", "COG"]);
  assert.deepEqual(CODE_MODE_ARMS.map((a) => a.id), ["CN", "CO"], "CN/CO list unchanged");
  const s = armById("S");
  const co = armById("CO");
  const scg = armById("SCG");
  const cog = armById("COG");
  // S surface + guidance extension, no codemode-only settings
  assert.deepEqual(scg.tools, s.tools);
  assert.deepEqual(scg.backendTools, s.backendTools);
  assert.deepEqual(scg.integration, s.integration);
  assert.equal(scg.agentSettings, undefined);
  assert.deepEqual(scg.extensions, [...s.extensions, "benchmarks/agents/extensions/codemode-guidance.ts"]);
  // CO settings + guidance extension
  assert.deepEqual(cog.tools, co.tools);
  assert.deepEqual(cog.agentSettings, { codemode: { mode: "only" } });
  assert.deepEqual(cog.extensions, [...co.extensions, "benchmarks/agents/extensions/codemode-guidance.ts"]);
  assert.deepEqual(featureLayerForArm(scg), {});
  assert.deepEqual(featureLayerForArm(cog), {});
  // unique IDs across guidance arms
  assert.equal(new Set(CODEMODE_GUIDANCE_ARMS.map((a) => a.id)).size, 2);
  for (const name of ["workflow", "tooling"] as const) {
    const ids = (SUITES[name].selectableArms ?? []).map((a) => a.id);
    assert.ok(ids.includes("SCG") && ids.includes("COG"), `${name} selects SCG/COG`);
    assert.equal(SUITES[name].arms.some((a) => a.id === "SCG" || a.id === "COG"), false, `${name} defaults unchanged`);
  }
  for (const name of ["arch", "hard", "repos"] as const) {
    const ids = (SUITES[name].selectableArms ?? []).map((a) => a.id);
    assert.equal(ids.includes("SCG") || ids.includes("COG"), false, `${name} does not select SCG/COG`);
  }
});
