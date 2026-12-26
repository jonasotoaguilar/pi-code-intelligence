import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CODE_MODE_ARMS,
  SEARCH_OPERATIONS_ARMS,
  agentConfigJsonForArm,
  armById,
  armDeviationNote,
  featureLayerForArm,
} from "../../../../benchmarks/agents/arms.ts";
import { SUITES } from "../../../../benchmarks/agents/plan.ts";

test("SOP enables searchOperations via the context-gate layer on the stock S surface", () => {
  assert.deepEqual(SEARCH_OPERATIONS_ARMS.map((a) => a.id), ["SOP"]);
  const sop = armById("SOP");
  const s = armById("S");
  assert.deepEqual(sop.contextGates, ["searchOperations"]);
  assert.equal(sop.features.searchOperations, true);
  // Identical to S except the gate: surface, tools, integration and quiet switch unchanged.
  assert.deepEqual(sop.tools, s.tools);
  assert.deepEqual(sop.backendTools, s.backendTools);
  assert.deepEqual(sop.extensions, s.extensions);
  assert.deepEqual(sop.integration, s.integration);
  assert.deepEqual(sop.cellEnv, s.cellEnv);
  assert.equal(sop.agentSettings, undefined);
  assert.deepEqual(featureLayerForArm(sop), {
    features: { searchOperations: true, memoryContext: false, handoffContext: false },
  });
  assert.equal(
    agentConfigJsonForArm(sop),
    JSON.stringify(
      { schemaVersion: 1, features: { searchOperations: true, memoryContext: false, handoffContext: false } },
      null,
      2,
    ),
  );
  assert.match(armDeviationNote(sop), /searchOperations on/);
});

test("SOP is selectable (never a default) and existing CN/CO/S layers stay byte-identical", () => {
  assert.deepEqual(CODE_MODE_ARMS.map((a) => a.id), ["CN", "CO"], "CN/CO list unchanged");
  assert.deepEqual(featureLayerForArm(armById("CN")), {});
  assert.deepEqual(featureLayerForArm(armById("CO")), {});
  assert.deepEqual(featureLayerForArm(armById("S")), {});
  assert.equal(armById("CN").contextGates, undefined);
  assert.equal(armById("CO").contextGates, undefined);
  for (const name of ["workflow", "tooling", "arch", "hard", "repos"] as const) {
    const ids = (SUITES[name].selectableArms ?? []).map((a) => a.id);
    assert.ok(ids.includes("SOP"), `${name} selects SOP`);
    assert.equal(SUITES[name].arms.some((a) => a.id === "SOP"), false, `${name} defaults unchanged`);
  }
  assert.deepEqual(SUITES.workflow.arms.map((a) => a.id), ["A", "S"]);
  assert.deepEqual(SUITES.tooling.arms.map((a) => a.id), ["A", "S"]);
  assert.equal(new Set(SEARCH_OPERATIONS_ARMS.map((a) => a.id)).size, 1);
});
