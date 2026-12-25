import assert from "node:assert/strict";
import { test } from "node:test";

import {
  CONTEXT_GATE_MATRIX_ARMS,
  PRODUCT_SEARCH,
  TOOL_GUIDANCE_MATRIX_ARMS,
  armById,
  featureLayerForArm,
} from "../../../../benchmarks/agents/arms.ts";
import { SUITES, buildPlan } from "../../../../benchmarks/agents/plan.ts";
import {
  ACTIVITY_ROUTING_LINE,
  TOOL_ROUTING_SECTION_KEY,
  TOOL_ROUTING_TEXT,
  toolRoutingExtension,
  toolRoutingTextFor,
} from "../../../../benchmarks/agents/extensions/tool-routing.ts";
import { resolveConfig, validateConfigLayer } from "../../../../contracts/config.ts";

const GUIDANCE_IDS = ["QB", "TG", "CFB", "CFQ", "CFTG"] as const;

function fakeHost() {
  const handlers: Array<(event: unknown) => unknown> = [];
  return {
    handlers,
    pi: {
      on(name: string, handler: (event: unknown) => unknown) {
        if (name === "before_agent_start") handlers.push(handler);
        return () => undefined;
      },
    },
  };
}

function event(selectedTools: string[], sections: Record<string, string> = {}) {
  return {
    type: "before_agent_start",
    systemPrompt: "base",
    systemPromptOptions: {
      sections: { ...sections },
      selectedTools: [...selectedTools],
      hiddenTools: [],
      toolSnippets: {},
      toolGuidelines: {},
      promptGuidelines: [],
      appendSystemPrompt: "",
      cwd: "/repo",
      contextFiles: [],
      skills: [],
    },
  };
}

test("tool-routing guidance arms are bench-only, selectable, and preserve stock/gates semantics", () => {
  assert.deepEqual(TOOL_GUIDANCE_MATRIX_ARMS.map((arm) => arm.id), GUIDANCE_IDS);
  assert.deepEqual(CONTEXT_GATE_MATRIX_ARMS.map((arm) => arm.id).slice(0, 3), ["GPB", "GPC", "GSA"]);
  const selectable = SUITES.workflow.selectableArms?.map((arm) => arm.id) ?? [];
  for (const id of GUIDANCE_IDS) assert.ok(selectable.includes(id), `${id} selectable on workflow`);
  for (const id of GUIDANCE_IDS) {
    const arm = armById(id);
    assert.equal(arm.extensions.includes("extensions/index.ts"), true);
    assert.equal(arm.extensions.includes("benchmarks/agents/extensions/tool-routing.ts"), id === "TG" || id === "CFTG");
    assert.ok(arm.tools.includes("rewrite"), `${id} selects rewrite`);
    assert.ok(arm.tools.includes("search"), `${id} selects search`);
    const layer = featureLayerForArm(arm);
    assert.deepEqual(validateConfigLayer(layer), { ok: true, layer });
    const resolved = resolveConfig({ global: layer, projectTrusted: true });
    assert.equal(resolved.config.features.rewrite, true);
    assert.equal(resolved.config.features.memoryContext, false);
    assert.equal(resolved.config.features.handoffContext, false);
    if (id === "QB" || id === "TG") {
      assert.deepEqual(layer, {});
      assert.equal(arm.tools.includes("grep"), false);
      assert.equal(arm.tools.includes("find"), false);
      assert.equal(resolved.config.features.plannerBudgets, false);
    } else {
      assert.equal(resolved.config.features.plannerBudgets, true);
      assert.equal(resolved.config.features.contextReuse, true);
      assert.equal(resolved.config.features.semanticIntelligence, true);
      if (id !== "CFB") {
        assert.equal(arm.tools.includes("grep"), false);
        assert.equal(arm.tools.includes("find"), false);
      } else {
        assert.equal(arm.tools.includes("grep"), true);
      }
      assert.equal(arm.tools.includes("activity_search"), true);
      assert.equal(arm.tools.includes("activity_get"), true);
    }
  }
  const plan = buildPlan({
    tasks: SUITES.workflow.tasks,
    arms: [...new Set([PRODUCT_SEARCH, armById("SB"), armById("Q"), ...TOOL_GUIDANCE_MATRIX_ARMS, armById("CF")])],
    model: "example/model",
    suite: "workflow",
  });
  assert.equal(plan.cells.length, 36);
});

test("tool-routing guidance section is conditional, byte-stable, compact and general", () => {
  const host = fakeHost();
  toolRoutingExtension(host.pi as never);
  const inactive = event(["read", "bash"], { [TOOL_ROUTING_SECTION_KEY]: "stale", keep: "x" });
  host.handlers[0]?.(inactive);
  assert.equal(inactive.systemPromptOptions.sections[TOOL_ROUTING_SECTION_KEY], undefined);
  assert.equal(inactive.systemPromptOptions.sections.keep, "x");

  const active = event(["read", "bash", "edit", "rewrite", "search"]);
  host.handlers[0]?.(active);
  assert.equal(active.systemPromptOptions.sections[TOOL_ROUTING_SECTION_KEY], TOOL_ROUTING_TEXT);
  assert.equal(active.systemPrompt, "base");
  const before = JSON.stringify(active);
  host.handlers[0]?.(active);
  assert.equal(JSON.stringify(active), before);
  assert.ok(Buffer.byteLength(toolRoutingTextFor([...active.systemPromptOptions.selectedTools, "activity_search"]), "utf8") <= 2100);
  assert.match(TOOL_ROUTING_TEXT, /Context Engine/);
  assert.match(TOOL_ROUTING_TEXT, /search is the primary exploration tool/);
  assert.match(TOOL_ROUTING_TEXT, /files_with_matches/);
  assert.match(TOOL_ROUTING_TEXT, /regex:true/);
  assert.match(TOOL_ROUTING_TEXT, /python\/sed/);
  assert.match(TOOL_ROUTING_TEXT, /rewrite/);
  assert.match(TOOL_ROUTING_TEXT, /replace_all/);
  assert.match(TOOL_ROUTING_TEXT, /per known file/);
  assert.match(TOOL_ROUTING_TEXT, /outline:true/);
  assert.match(TOOL_ROUTING_TEXT, /complete-within-scope/);
  assert.doesNotMatch(TOOL_ROUTING_TEXT, /workflow|Hono|Express|formatCents|order\.mjs/i);

  const withActivity = event(["read", "bash", "edit", "rewrite", "search", "activity_search"]);
  host.handlers[0]?.(withActivity);
  assert.equal(
    withActivity.systemPromptOptions.sections[TOOL_ROUTING_SECTION_KEY],
    `${TOOL_ROUTING_TEXT}\n${ACTIVITY_ROUTING_LINE}`,
  );
  assert.match(ACTIVITY_ROUTING_LINE, /Activity when it applies/);
  assert.match(ACTIVITY_ROUTING_LINE, /bug fixes\/triage/);
  assert.match(ACTIVITY_ROUTING_LINE, /new features\/changes/);
  assert.match(ACTIVITY_ROUTING_LINE, /skip for direct known-file/);
  assert.match(ACTIVITY_ROUTING_LINE, /empty\/unavailable is cheap/);
});
