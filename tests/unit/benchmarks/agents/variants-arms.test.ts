import assert from "node:assert/strict";
import { test } from "node:test";

import { resolveConfig } from "../../../../contracts/config.ts";
import {
  DISCOVERY_V1_ARMS,
  ARMS,
  armById,
  featureLayerForArm,
} from "../../../../benchmarks/agents/arms.ts";
import type { ArmDefinition } from "../../../../benchmarks/agents/types.ts";
import {
  DISCOVERY_V1_CARRIER_TOOL,
  DISCOVERY_V1_ENV,
  discoveryExtension,
} from "../../../../benchmarks/agents/extensions/discovery-v1.ts";
import { CODEMODE_GUIDANCE_SECTION_KEY } from "../../../../benchmarks/agents/extensions/codemode-guidance.ts";
import { SUITES } from "../../../../benchmarks/agents/plan.ts";
import {
  CM_GUIDELINE,
  D_EDIT_GUIDELINE,
  D_READ_GUIDELINE,
  LE_GUIDELINE,
  LP2_GUIDELINE,
  P_GUIDELINE,
  SBSG_GUIDELINE,
  SEARCH_V1,
} from "../../../../benchmarks/agents/variants/discovery-v1.ts";
import { assessDeclaredTools, hiddenToolsFromEvidence } from "../../../../benchmarks/agents/runner.ts";
import { BASH_PROMPT_GUIDELINES, BASH_PROMPT_SNIPPET } from "../../../../lib/pi/tools/bash.ts";
import { EDIT_PROMPT_GUIDELINES, EDIT_PROMPT_SNIPPET } from "../../../../lib/pi/tools/edit.ts";
import { READ_PROMPT_GUIDELINES, READ_PROMPT_SNIPPET } from "../../../../lib/pi/tools/read.ts";
import {
  SEARCH_PROMPT_GUIDELINES,
  SEARCH_PROMPT_SNIPPET,
  SEARCH_TOOL_DESCRIPTION,
} from "../../../../lib/pi/tools/search.ts";

/**
 * Effective-profile proof for the discovery-v1 arms (T25/S64): not the config boolean, but the
 * tool list and the exact snippet/guidelines/description the host seam would hand the model,
 * resolved through the same two seams the host uses — `before_agent_start` mutation of
 * `systemPromptOptions` and the carrier tool's `prepareLoadout` descriptions
 * (benchmarks/interface/extensions/interface-descriptions.ts).
 */

interface FakeOptions {
  sections: Record<string, string>;
  selectedTools: string[];
  toolSnippets: Record<string, string>;
  toolGuidelines: Record<string, string[]>;
}

interface CarrierTool {
  readonly name: string;
  prepareLoadout?: (loadout: unknown) => { descriptions?: Record<string, string>; hiddenDeclarations?: readonly string[] } | undefined;
}

function seedOptions(declaredTools: readonly string[]): FakeOptions {
  const snippets: Record<string, string> = {
    search: SEARCH_PROMPT_SNIPPET,
    read: READ_PROMPT_SNIPPET,
    edit: EDIT_PROMPT_SNIPPET,
    bash: BASH_PROMPT_SNIPPET,
  };
  const guidelines: Record<string, string[]> = {
    search: [...SEARCH_PROMPT_GUIDELINES],
    read: [...READ_PROMPT_GUIDELINES],
    edit: [...EDIT_PROMPT_GUIDELINES],
    bash: [...BASH_PROMPT_GUIDELINES],
  };
  const pick = <T,>(record: Record<string, T>): Record<string, T> =>
    Object.fromEntries(Object.entries(record).filter(([name]: [string, T]) => declaredTools.includes(name)));
  return {
    sections: {},
    selectedTools: [...declaredTools],
    toolSnippets: pick(snippets),
    toolGuidelines: pick(guidelines),
  };
}

function loadExtension(arm: ArmDefinition): { handlers: Array<(event: never) => unknown>; tools: Map<string, CarrierTool> } {
  const handlers: Array<(event: never) => unknown> = [];
  const tools = new Map<string, CarrierTool>();
  const pi = {
    on(_name: string, handler: (event: never) => unknown) {
      handlers.push(handler);
      return () => undefined;
    },
    registerTool(tool: CarrierTool) {
      tools.set(tool.name, tool);
    },
  };
  const previous = process.env[DISCOVERY_V1_ENV];
  const variant = arm.cellEnv?.[DISCOVERY_V1_ENV];
  if (variant !== undefined) process.env[DISCOVERY_V1_ENV] = variant;
  else delete process.env[DISCOVERY_V1_ENV];
  try {
    discoveryExtension(pi as never);
  } finally {
    if (previous === undefined) delete process.env[DISCOVERY_V1_ENV];
    else process.env[DISCOVERY_V1_ENV] = previous;
  }
  return { handlers, tools };
}

interface EffectiveProfile {
  readonly tools: readonly string[];
  readonly snippets: Record<string, string>;
  readonly guidelines: Record<string, string[]>;
  readonly descriptions: Record<string, string>;
  readonly sections: Record<string, string>;
  readonly hiddenCarrier: boolean;
}

function effectiveProfile(arm: ArmDefinition): EffectiveProfile {
  const hidden = new Set(arm.expectedHiddenTools ?? []);
  const declared = arm.tools.filter((name) => !hidden.has(name));
  const options = seedOptions(declared);
  const descriptions: Record<string, string> = { search: SEARCH_TOOL_DESCRIPTION };
  const { handlers, tools } = loadExtension(arm);
  const event = {
    type: "before_agent_start",
    systemPrompt: "base",
    systemPromptOptions: options,
  };
  for (const handler of handlers) handler(event as never);
  const carrier = tools.get(DISCOVERY_V1_CARRIER_TOOL);
  let hiddenCarrier = false;
  if (carrier?.prepareLoadout !== undefined) {
    const changes = carrier.prepareLoadout({
      declared: declared.map((name) => ({ name, description: descriptions[name] ?? "" })),
    });
    Object.assign(descriptions, changes?.descriptions ?? {});
    hiddenCarrier = (changes?.hiddenDeclarations ?? []).includes(DISCOVERY_V1_CARRIER_TOOL);
  }
  return {
    tools: declared,
    snippets: options.toolSnippets,
    guidelines: options.toolGuidelines,
    descriptions: Object.fromEntries(Object.entries(descriptions).filter(([name]) => declared.includes(name))),
    sections: options.sections,
    hiddenCarrier,
  };
}

const REGISTERED_IDS = ["SP", "L0S", "LD", "LG", "L1S", "LN", "LP", "LR", "LPR", "LE", "LP2", "CM", "RE", "DR", "DE", "SEDG", "SBSG", "E0", "DG"] as const;

test("discovery-v1 arms register under their catalogue ids, in no default plan", () => {
  assert.deepEqual(DISCOVERY_V1_ARMS.map((arm) => arm.id).sort(), [...REGISTERED_IDS].sort());
  assert.equal(new Set(DISCOVERY_V1_ARMS.map((arm) => arm.id)).size, REGISTERED_IDS.length, "no duplicate ids");
  for (const id of REGISTERED_IDS) {
    assert.equal(armById(id).id, id, `${id} resolves by id`);
    assert.equal(ARMS.some((arm) => arm.id === id), false, `${id} never enters the gate ARMS list`);
    for (const suiteName of ["workflow", "tooling", "arch", "hard"] as const) {
      const suite = SUITES[suiteName];
      assert.equal(suite.arms.some((arm) => arm.id === id), false, `${id} is in no ${suiteName} default plan`);
      assert.ok(suite.selectableArms?.some((arm) => arm.id === id), `${id} is selectable on ${suiteName}`);
    }
    assert.equal(SUITES.agents.selectableArms?.some((arm) => arm.id === id) ?? false, false, `${id} is not selectable on agents`);
  }
  // Pending catalogue ids are not silently registered under a near-equivalent arm.
  for (const id of ["G0", "G1", "G2", "IL"] as const) {
    assert.throws(() => armById(id as never), new RegExp(`unknown arm ${id}`), `${id} stays pending`);
  }
  // Catalogue id D collides with the recorded gate arm D (ARMS), so the D-guide combination
  // stays unregistered under that id; DR/DE isolate the two guides instead (see DE/DR below).
  // Catalogue id I likewise stays pending under its own id: historical arm I (native
  // interception) already owns it, so discovery I cannot register there either.
  assert.equal(DISCOVERY_V1_ARMS.some((arm) => arm.id === "I"), false, "discovery I is not registered over historical arm I");
  assert.equal(DISCOVERY_V1_ARMS.some((arm) => arm.id === "D"), false, "discovery D is not registered over gate arm D");
  assert.ok(ARMS.some((arm) => arm.id === "D" && arm.features.explore === true), "gate arm D keeps its recorded meaning");
});

test("SP: S with the search guidelines replaced by the single P string, nothing else moved", () => {
  const sp = effectiveProfile(armById("SP"));
  const s = effectiveProfile(armById("S"));
  assert.deepEqual(sp.tools, [...s.tools]);
  assert.deepEqual(sp.guidelines.search, [P_GUIDELINE]);
  assert.equal(sp.snippets.search, SEARCH_PROMPT_SNIPPET);
  assert.equal(sp.descriptions.search, SEARCH_TOOL_DESCRIPTION);
  assert.deepEqual(sp.guidelines.read, s.guidelines.read);
  assert.deepEqual(sp.guidelines.edit, s.guidelines.edit);
  assert.deepEqual(sp.guidelines.bash, s.guidelines.bash);
  assert.deepEqual(sp.sections, {});
  assert.equal(sp.hiddenCarrier, false, "no description change, so no carrier tool");
});

test("L family text-only parts: LD description/snippet, LG drops guidelines, LP/LE/LP2 add one", () => {
  const l0s = effectiveProfile(armById("L0S"));
  assert.deepEqual(l0s.tools, ["read", "write", "edit", "bash", "find", "grep", "ls", "codemode", "search"]);
  assert.equal(l0s.descriptions.search, SEARCH_TOOL_DESCRIPTION);
  assert.deepEqual(l0s.guidelines.search, [...SEARCH_PROMPT_GUIDELINES]);

  const ld = effectiveProfile(armById("LD"));
  assert.deepEqual(ld.tools, l0s.tools, "LD declares the same visible tools as L0S (carrier hidden)");
  assert.equal(ld.hiddenCarrier, true, "the description carrier hides itself from the declaration");
  assert.equal(ld.descriptions.search, SEARCH_V1.description);
  assert.equal(ld.snippets.search, SEARCH_V1.promptSnippet);
  assert.deepEqual(ld.guidelines.search, [...SEARCH_PROMPT_GUIDELINES], "LD keeps the current S guidelines");

  const expectedGuidelines: Record<string, readonly string[]> = {
    LG: [],
    LP: [P_GUIDELINE],
    LE: [LE_GUIDELINE],
    LP2: [LP2_GUIDELINE],
  };
  for (const [id, guidelines] of Object.entries(expectedGuidelines)) {
    const profile = effectiveProfile(armById(id as never));
    assert.deepEqual(profile.tools, l0s.tools, `${id} visible tools equal L0S`);
    assert.equal(profile.hiddenCarrier, true, `${id} carrier hides itself`);
    assert.equal(profile.descriptions.search, SEARCH_V1.description, `${id} keeps the SEARCH_V1 description`);
    assert.equal(profile.snippets.search, SEARCH_V1.promptSnippet, `${id} keeps the SEARCH_V1 snippet`);
    assert.deepEqual(profile.guidelines.search, [...guidelines], `${id} exact guidelines`);
  }
  // The pending schema/limit step must not leak in early: the declared search tool list is the
  // production one, so no arm here claims the SEARCH_V1 (query/scope/limit/offset) schema.
  for (const id of REGISTERED_IDS) {
    const arm = armById(id);
    assert.equal((arm as { searchSchemaV1?: unknown }).searchSchemaV1, undefined, `${id} claims no SEARCH_V1 schema`);
  }
});

test("LD/LG/LP/LE: the carrier hook's own hiddenDeclarations remove it from the effective declared list", () => {
  // The host contract (interface benchmark, ADR-0012 \u00a74): the carrier must stay allowlisted so
  // its prepareLoadout hook runs, and the hook's hiddenDeclarations then remove it from every
  // REQUEST while the transcript still lists it. The effective (model-facing) list is therefore
  // the arm's allowlisted tools minus what the hook itself hides -- not minus what the arm
  // asserts in expectedHiddenTools.
  for (const id of ["LD", "LG", "LP", "LE"] as const) {
    const arm = armById(id);
    assert.ok(arm.tools.includes(DISCOVERY_V1_CARRIER_TOOL), `${id} allowlists the carrier so its hook is collected`);
    const { tools } = loadExtension(arm);
    const carrier = tools.get(DISCOVERY_V1_CARRIER_TOOL);
    assert.ok(carrier?.prepareLoadout !== undefined, `${id} registers the description carrier`);
    const changes = carrier.prepareLoadout({ declared: arm.tools.map((name) => ({ name, description: "" })) });
    const hookHidden = new Set(changes?.hiddenDeclarations ?? []);
    const effective = arm.tools.filter((name) => !hookHidden.has(name));
    assert.equal(effective.includes(DISCOVERY_V1_CARRIER_TOOL), false, `${id} effective declared list has no carrier`);
    assert.ok(effective.includes("search"), `${id} still declares search`);
    assert.equal(changes?.descriptions?.["search"], SEARCH_V1.description, `${id} description override still applies`);
    // The runner's declared-tools check stays strict over the effective list: a transcript that
    // still lists the carrier passes only with host-evidenced hiding, and aborts without it.
    const transcript = [...effective, DISCOVERY_V1_CARRIER_TOOL];
    const evidenced = assessDeclaredTools({
      declared: transcript,
      evidencedHidden: hiddenToolsFromEvidence({ hiddenTools: [DISCOVERY_V1_CARRIER_TOOL] }),
      armTools: arm.tools,
      expectedHiddenTools: arm.expectedHiddenTools,
    });
    assert.deepEqual(evidenced.wronglyDeclared, [], `${id} host-evidenced hiding clears the transcript carrier`);
    assert.deepEqual(evidenced.missing, [], `${id} nothing the arm declares is missing after hiding`);
    const unevidenced = assessDeclaredTools({
      declared: transcript,
      evidencedHidden: hiddenToolsFromEvidence(undefined),
      armTools: arm.tools,
      expectedHiddenTools: arm.expectedHiddenTools,
    });
    assert.deepEqual(unevidenced.wronglyDeclared, [DISCOVERY_V1_CARRIER_TOOL], `${id} without host evidence the carrier still aborts`);
  }
  assert.deepEqual(hiddenToolsFromEvidence({ hiddenTools: "search" }), [], "malformed evidence hides nothing");
  assert.deepEqual(hiddenToolsFromEvidence({}), [], "evidence without the field hides nothing");
});

test("L0S/L-family layers resolve search on, rewrite off, no replacements, cleanly", () => {
  for (const id of ["L0S", "LD", "LG", "LP", "LE", "LP2"] as const) {
    const resolved = resolveConfig({ global: featureLayerForArm(armById(id)), projectTrusted: false });
    assert.equal(resolved.diagnostics.length, 0, `${id}: ${JSON.stringify(resolved.diagnostics)}`);
    assert.equal(resolved.config.features.search, true, `${id} resolves the current S search on`);
    assert.equal(resolved.config.features.rewrite, false, `${id} resolves rewrite off`);
    assert.deepEqual([...resolved.config.integration.replaceTools], [], `${id} replaces nothing`);
  }
});

test("CM: CO surface with the CM codemode guidance section instead of COG's", () => {
  const cm = effectiveProfile(armById("CM"));
  const co = armById("CO");
  assert.deepEqual(cm.tools, [...co.tools]);
  assert.equal(cm.sections[CODEMODE_GUIDANCE_SECTION_KEY], CM_GUIDELINE);
  assert.deepEqual(Object.keys(cm.sections), [CODEMODE_GUIDANCE_SECTION_KEY], "exactly one section, the CM one");
  assert.deepEqual(cm.guidelines.search, [...SEARCH_PROMPT_GUIDELINES], "no search text change");
  assert.deepEqual(featureLayerForArm(armById("CM")), featureLayerForArm(co), "CM layer equals CO layer");
  assert.deepEqual(armById("CM").agentSettings, { codemode: { mode: "only" } });
  assert.equal(armById("CM").extensions.some((entry) => entry.includes("codemode-guidance")), false, "COG extension not loaded");
});

test("D family: DR/DE/D-guide text on the RE base; SEDG/SBSG on their ablation bases", () => {
  const re = effectiveProfile(armById("RE"));
  assert.deepEqual([...re.tools].sort(), ["bash", "codemode", "edit", "find", "grep", "ls", "read", "write"]);
  assert.deepEqual(re.guidelines.read, [...READ_PROMPT_GUIDELINES], "RE keeps the shipped read guidelines");
  assert.deepEqual(re.guidelines.edit, [...EDIT_PROMPT_GUIDELINES], "RE keeps the shipped edit guidelines");
  const reResolved = resolveConfig({ global: featureLayerForArm(armById("RE")), projectTrusted: false });
  assert.equal(reResolved.diagnostics.length, 0, JSON.stringify(reResolved.diagnostics));
  assert.deepEqual([...reResolved.config.integration.replaceTools], ["read", "edit"], "RE replaces read+edit only");
  assert.equal(reResolved.config.features.search, false);
  assert.equal(reResolved.config.features.rewrite, false);

  const dr = effectiveProfile(armById("DR"));
  assert.deepEqual(dr.guidelines.read, [D_READ_GUIDELINE]);
  assert.deepEqual(dr.guidelines.edit, [...EDIT_PROMPT_GUIDELINES], "DR does not move edit");

  const de = effectiveProfile(armById("DE"));
  assert.deepEqual(de.guidelines.edit, [D_EDIT_GUIDELINE]);
  assert.deepEqual(de.guidelines.read, [...READ_PROMPT_GUIDELINES], "DE does not move read");

  const sedg = effectiveProfile(armById("SEDG"));
  assert.deepEqual(sedg.guidelines.edit, [D_EDIT_GUIDELINE], "SEDG carries the DE edit guide on the SED base");
  assert.deepEqual(
    featureLayerForArm(armById("SEDG")),
    featureLayerForArm(armById("SED")),
    "SEDG layer equals the SED ablation layer",
  );
  assert.deepEqual([...armById("SEDG").tools], [...armById("SED").tools]);

  const sbsg = effectiveProfile(armById("SBSG"));
  assert.deepEqual(sbsg.guidelines.bash, [SBSG_GUIDELINE], "SBSG replaces the bash guidelines with the single SBSG guide");
  assert.deepEqual(
    featureLayerForArm(armById("SBSG")),
    featureLayerForArm(armById("SBS")),
    "SBSG layer equals the SBS ablation layer",
  );
});

test("E0 is byte-identical to A apart from loading the (no-op) discovery extension", () => {
  const a = armById("A");
  const e0 = armById("E0");
  assert.deepEqual(e0.tools, a.tools, "E0 declares exactly A's tools");
  assert.deepEqual(e0.features, a.features);
  assert.equal(e0.integration, undefined);
  assert.deepEqual(featureLayerForArm(e0), featureLayerForArm(a), "E0 layer bytes equal A's");
  assert.deepEqual(effectiveProfile(e0), effectiveProfile(a), "E0 effective profile equals A's exactly");
  assert.deepEqual(e0.extensions, ["benchmarks/agents/extensions/discovery-v1.ts"], "the only difference is the loaded extension");
  assert.deepEqual(a.extensions, []);
});

test("no arm's visible text names a tool it does not declare, and no tool is declared twice", () => {
  const knownTools = ["search", "read", "edit", "bash", "write", "rewrite", "codemode", "grep", "find", "ls", "explore", "recall"];
  for (const id of REGISTERED_IDS) {
    const arm = armById(id);
    assert.equal(new Set(arm.tools).size, arm.tools.length, `${id} declares no duplicate tool`);
    const profile = effectiveProfile(arm);
    // Only the text this arm introduces is checked: production texts ride along unchanged on
    // every arm (e.g. the shipped edit guideline names `rewrite` even where rewrite is off).
    const production = seedOptions([...arm.tools]);
    const texts = [
      ...Object.entries(profile.snippets).filter(([tool, text]) => production.toolSnippets[tool] !== text).map(([, text]) => text),
      ...Object.entries(profile.guidelines)
        .filter(([tool, lines]) => JSON.stringify(production.toolGuidelines[tool] ?? []) !== JSON.stringify(lines))
        .flatMap(([, lines]) => lines),
      ...Object.entries(profile.descriptions).filter(([tool, text]) => (tool === "search" ? SEARCH_TOOL_DESCRIPTION : undefined) !== text).map(([, text]) => text),
      ...Object.values(profile.sections),
    ];
    for (const text of texts) {
      for (const tool of knownTools) {
        if (new RegExp(`\\b${tool}\\b`, "i").test(text)) {
          assert.ok(profile.tools.includes(tool), `${id} text ${JSON.stringify(text)} names undeclared tool ${tool}`);
        }
      }
    }
  }
});
