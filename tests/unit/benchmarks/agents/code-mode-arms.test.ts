import assert from "node:assert/strict";
import { test } from "node:test";
import { CODE_MODE_ARMS, armById, featureLayerForArm } from "../../../../benchmarks/agents/arms.ts";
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
