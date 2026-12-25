import assert from "node:assert/strict";
import { test } from "node:test";

import {
  CONTEXT_GATE_MATRIX_ARMS,
  PRODUCT_SEARCH,
  agentConfigHashForArm,
  armById,
  featureLayerForArm,
} from "../../../../benchmarks/agents/arms.ts";
import { SUITES, buildPlan } from "../../../../benchmarks/agents/plan.ts";
import { resolveConfig, validateConfigLayer } from "../../../../contracts/config.ts";

const EXPECTED = [
  "GPB", "GPC", "GSA", "GCR", "GFL", "GRA", "GTI", "GVC", "GSI", "CPR", "CTE", "CCE",
] as const;

test("matrix arms are separate bench-only definitions and keep S surface/defaults otherwise", () => {
  assert.deepEqual(CONTEXT_GATE_MATRIX_ARMS.map((arm) => arm.id), EXPECTED);
  assert.deepEqual(
    SUITES.workflow.selectableArms?.map((arm) => arm.id).filter((id) => (EXPECTED as readonly string[]).includes(id)),
    EXPECTED,
    "workflow can select every matrix arm without changing its default A,S plan",
  );
  assert.deepEqual(SUITES.workflow.arms.map((arm) => arm.id), ["A", "S"]);
  const stock = armById("S");
  assert.equal(PRODUCT_SEARCH.id, "S");
  for (const arm of CONTEXT_GATE_MATRIX_ARMS) {
    assert.deepEqual(arm.extensions, ["extensions/index.ts"]);
    assert.deepEqual(arm.integration, stock.integration);
    assert.deepEqual(arm.cellEnv, stock.cellEnv);
    assert.equal(arm.baselinePackage, undefined);
    assert.equal(arm.promptsEnabled, undefined);
    assert.equal(arm.features.explore, false);
    assert.equal(arm.features.recall, false);
    assert.equal(arm.features.outputShaping, false);
    assert.equal(arm.features.memoryContext, false);
    assert.equal(arm.features.handoffContext, false);
    const layer = featureLayerForArm(arm);
    assert.equal(layer.features?.memoryContext, false);
    assert.equal(layer.features?.handoffContext, false);
    assert.deepEqual(validateConfigLayer(layer), { ok: true, layer });
    const resolved = resolveConfig({ global: layer, projectTrusted: true });
    assert.equal(resolved.diagnostics.length, 0);
    assert.equal(resolved.config.features.memoryContext, false);
    assert.equal(resolved.config.features.handoffContext, false);
    assert.match(agentConfigHashForArm(arm), /^[0-9a-f]{64}$/);
  }
  const activity = armById("GRA");
  assert.deepEqual(activity.tools, [...stock.tools, "activity_search", "activity_get"]);
  assert.deepEqual(activity.backendTools, ["search", "activity_search", "activity_get"]);
  for (const arm of CONTEXT_GATE_MATRIX_ARMS.filter((candidate) => candidate.id !== "GRA")) {
    assert.deepEqual(arm.tools, stock.tools);
    assert.deepEqual(arm.backendTools, stock.backendTools);
  }
});

test("single-gate matrix layers isolate exactly one gate; combos list their exact gates", () => {
  const singles: Record<string, string> = {
    GPB: "plannerBudgets",
    GPC: "projectContext",
    GSA: "staticAnalysis",
    GCR: "contextReuse",
    GFL: "fieldedLexical",
    GRA: "repositoryActivity",
    GTI: "testIntelligence",
    GVC: "verificationContext",
    GSI: "semanticIntelligence",
  };
  const armFor = (id: string) => {
    const arm = CONTEXT_GATE_MATRIX_ARMS.find((candidate) => candidate.id === id);
    assert.ok(arm, id);
    return arm;
  };
  for (const [id, gate] of Object.entries(singles)) {
    const layer = featureLayerForArm(armFor(id));
    const enabled = Object.entries(layer.features ?? {})
      .filter(([key, value]) => value === true && key !== "memoryContext" && key !== "handoffContext")
      .map(([key]) => key);
    assert.deepEqual(enabled, [gate], `${id} enables only ${gate}`);
    const resolved = resolveConfig({ global: layer, projectTrusted: true }).config.features as unknown as Record<string, unknown>;
    assert.equal(resolved[gate], true);
  }
  const expectGates = (id: string, gates: readonly string[]) => {
    const layer = featureLayerForArm(armFor(id));
    const enabled = Object.entries(layer.features ?? {}).filter(([, value]) => value === true).map(([key]) => key).sort();
    assert.deepEqual(enabled, [...gates].sort(), `${id} exact gates`);
  };
  expectGates("CPR", ["contextReuse", "fieldedLexical"]);
  expectGates("CTE", ["testIntelligence", "verificationContext", "semanticIntelligence"]);
  expectGates("CCE", ["plannerBudgets", "projectContext", "staticAnalysis", "contextReuse", "fieldedLexical"]);
});

test("full screen plan is 4 workflow tasks x 15 arms = 60 cells", () => {
  const arms = [
    armById("S"),
    ...CONTEXT_GATE_MATRIX_ARMS,
    armById("CE"),
    armById("CF"),
  ];
  const plan = buildPlan({
    tasks: SUITES.workflow.tasks,
    arms,
    model: "example/model",
    suite: "workflow",
  });
  assert.equal(plan.cells.length, 60);
  assert.equal(new Set(plan.arms.map((arm) => arm.id)).size, 15);
});
