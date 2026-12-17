import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ARMS,
  AUTOTEST_ARMS,
  SEARCH_WORKFLOW_ARMS,
  armById,
  featureLayerForArm,
} from "../../../../benchmarks/agents/arms.ts";
import { SUITES } from "../../../../benchmarks/agents/plan.ts";
import { resolveConfig } from "../../../../contracts/config.ts";

/**
 * T12 policy arms: ATG adds no-rerun guidance, ATD scopes selection to direct tests and ATC limits
 * the trigger to code/test edits. Each writes only its own `autotest` config fragment; R, A and AT
 * keep byte-identical layers.
 */
test("AT exists and the policy arms are selectable without changing existing arms", () => {
  assert.deepEqual(AUTOTEST_ARMS.map((arm) => arm.id), ["AT"]);
  for (const id of ["ATG", "ATD", "ATC"] as const) {
    assert.ok(
      SEARCH_WORKFLOW_ARMS.some((arm) => arm.id === id),
      `${id} is selectable through SEARCH_WORKFLOW_ARMS`,
    );
    const arm = armById(id);
    const at = armById("AT");
    assert.deepEqual(arm.tools, at.tools, `${id} keeps AT's tool surface`);
    assert.deepEqual(arm.extensions, at.extensions, `${id} keeps AT's extensions`);
    assert.deepEqual(arm.backendTools, at.backendTools, `${id} keeps AT's backend tools`);
    assert.deepEqual(arm.integration, at.integration, `${id} keeps AT's replacement integration`);
    assert.deepEqual(arm.cellEnv, at.cellEnv, `${id} keeps AT's quiet-tools environment`);
    assert.deepEqual(arm.features, { ...at.features, autoTest: true }, `${id} turns autoTest on`);
    assert.equal(arm.trustedWorkspace, true, `${id} runs in a trusted bench workspace`);
  }
  const selectable = [...(SUITES["autotest-tdd"].selectableArms ?? [])].map((arm) => arm.id);
  for (const id of ["ATG", "ATD", "ATC"] as const) {
    assert.ok(selectable.includes(id), `${id} is selectable on autotest-tdd`);
  }
});

test("featureLayerForArm writes each policy arm's autotest fragment and nothing for R, A or AT", () => {
  const atg = featureLayerForArm(armById("ATG")) as { features?: Record<string, unknown>; autotest?: unknown };
  const atd = featureLayerForArm(armById("ATD")) as { features?: Record<string, unknown>; autotest?: unknown };
  const atc = featureLayerForArm(armById("ATC")) as { features?: Record<string, unknown>; autotest?: unknown };
  assert.equal(atg.features?.autoTest, true);
  assert.deepEqual(atg.autotest, { noRerunGuidance: true });
  assert.deepEqual(atd.autotest, { scope: "direct" });
  assert.deepEqual(atc.autotest, { trigger: "code-and-tests-only" });

  for (const arm of [...ARMS, armById("R"), armById("AT")]) {
    const layer = featureLayerForArm(arm) as { features?: Record<string, unknown>; autotest?: unknown };
    assert.equal("autotest" in layer, false, `${arm.id} keeps its layer byte-identical (no autotest section)`);
  }
  for (const arm of [...ARMS, armById("R")]) {
    const layer = featureLayerForArm(arm) as { features?: Record<string, unknown> };
    assert.equal("autoTest" in (layer.features ?? {}), false, `${arm.id} writes no autoTest feature key`);
  }
  assert.equal(
    (featureLayerForArm(armById("AT")) as { features?: Record<string, unknown> }).features?.autoTest,
    true,
    "arm AT keeps its existing autoTest feature key",
  );

  for (const id of ["ATG", "ATD", "ATC"] as const) {
    const resolved = resolveConfig({
      global: featureLayerForArm(armById(id)),
      projectTrusted: false,
    });
    assert.equal(resolved.diagnostics.length, 0, `${id} config resolves cleanly: ${JSON.stringify(resolved.diagnostics)}`);
    assert.equal(resolved.config.features.autoTest, true);
  }
  assert.equal(
    resolveConfig({ global: featureLayerForArm(armById("ATG")), projectTrusted: false }).config.autotest.noRerunGuidance,
    true,
  );
  assert.equal(
    resolveConfig({ global: featureLayerForArm(armById("ATD")), projectTrusted: false }).config.autotest.scope,
    "direct",
  );
  assert.equal(
    resolveConfig({ global: featureLayerForArm(armById("ATC")), projectTrusted: false }).config.autotest.trigger,
    "code-and-tests-only",
  );
});
