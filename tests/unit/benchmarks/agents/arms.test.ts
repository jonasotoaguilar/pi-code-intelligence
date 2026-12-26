import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { NATIVE_TOOL_NAMES, resolveConfig } from "../../../../contracts/config.ts";
import { QUIET_TOOLS_DISABLED, QUIET_TOOLS_ENV, planReplacementRegistration } from "../../../../lib/pi/compat/replacement-gate.ts";
import { HOME_MARKER_ENV } from "../../../../lib/pi/compat/session.ts";
import {
  ARMS,
  CODEGRAPH_EXTENSION_ENV,
  CONVENTIONAL_CODEGRAPH_TOOLS,
  DISCOVERY_V1_ARMS,
  K_ARMS,
  PROMPT_ARMS,
  REPLACEMENT_ABLATION_ARMS,
  REPLACEMENT_ARMS,
  SEARCH_WORKFLOW_ARMS,
  SURFACE_VARIANT_ARMS,
  WORKFLOW_ENV,
  armById,
  armExtensionPaths,
  featureLayerForArm,
} from "../../../../benchmarks/agents/arms.ts";
import { SUITES } from "../../../../benchmarks/agents/plan.ts";

/**
 * The four gate arms differ only in what the package exposes. These tests pin the matrix from
 * IMPLEMENTATION_PLAN §12 so an arm cannot gain a feature it is not supposed to measure, and it
 * checks the flag layer against the real configuration resolver rather than a private copy.
 */

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const NATIVE = ["read", "write", "edit", "bash", "find", "grep", "ls"];
const STANDARD_TOOLS = [...NATIVE, "codemode"];

test("there are exactly four arms in gate order", () => {
  assert.deepEqual(
    ARMS.map((arm) => arm.id),
    ["A", "B", "C", "D"],
  );
  for (const name of NATIVE) {
    assert.ok(NATIVE_TOOL_NAMES.includes(name as (typeof NATIVE_TOOL_NAMES)[number]));
  }
});

test("arm A is native Pi: no extension, no gate feature, native tools only", () => {
  const arm = armById("A");
  assert.deepEqual(arm.features, { explore: false, recall: false, outputShaping: false });
  assert.deepEqual(arm.extensions, []);
  assert.deepEqual([...arm.tools].sort(), [...STANDARD_TOOLS].sort());
  assert.equal(arm.externalProvider, undefined);
  assert.deepEqual(arm.backendTools, []);
});

test("arm B adds only the conventional CodeGraph tools, provided by an external extension", () => {
  const arm = armById("B");
  assert.deepEqual(arm.features, { explore: false, recall: false, outputShaping: false });
  assert.deepEqual(arm.extensions, [], "nothing is installed or bundled for arm B");
  assert.equal(arm.externalProvider?.envVar, CODEGRAPH_EXTENSION_ENV);
  assert.deepEqual([...(arm.externalProvider?.toolNames ?? [])], [...CONVENTIONAL_CODEGRAPH_TOOLS]);
  for (const tool of CONVENTIONAL_CODEGRAPH_TOOLS) {
    assert.ok(tool.startsWith("codegraph"), tool);
    assert.ok(arm.tools.includes(tool), `arm B declares ${tool}`);
  }
  assert.equal(arm.tools.includes("explore"), false);
  assert.equal(arm.tools.includes("recall"), false);
  for (const name of STANDARD_TOOLS) {
    assert.ok(arm.tools.includes(name), name);
  }
  assert.ok((arm.externalProvider?.requirement ?? "").length > 0);
});

test("arm C turns on explore only, through this package's extension, and lists it first", () => {
  const arm = armById("C");
  assert.deepEqual(arm.features, { explore: true, recall: false, outputShaping: false });
  assert.deepEqual(arm.extensions, ["extensions/index.ts"]);
  assert.equal(arm.tools[0], "explore", "explore is first to measure the first-listed position effect");
  assert.deepEqual(arm.tools.slice(1), [...STANDARD_TOOLS], "the native tools keep their order after explore");
  assert.equal(arm.tools.includes("recall"), false);
  assert.deepEqual(arm.backendTools, ["explore"]);
  for (const name of STANDARD_TOOLS) {
    assert.ok(arm.tools.includes(name), name);
  }
});

test("only arm C moves explore to the front; D, P, R and K keep their recorded tool order", () => {
  const nativeFirst = [...STANDARD_TOOLS, "explore"];
  assert.deepEqual(armById("D").tools, [...STANDARD_TOOLS, "explore", "recall"]);
  assert.deepEqual(armById("P").tools, nativeFirst);
  assert.deepEqual(armById("R").tools, [...STANDARD_TOOLS]);
  for (const id of ["K0", "K1", "K2", "K3"] as const) {
    assert.deepEqual(armById(id).tools, nativeFirst, `${id} keeps explore last`);
  }
});

test("arm D is arm C plus recall and output shaping", () => {
  const arm = armById("D");
  assert.deepEqual(arm.features, { explore: true, recall: true, outputShaping: true });
  assert.deepEqual(arm.extensions, ["extensions/index.ts"]);
  assert.ok(arm.tools.includes("explore"));
  assert.ok(arm.tools.includes("recall"));
  assert.deepEqual([...arm.backendTools].sort(), ["explore", "recall"]);
});

test("every arm declares codemode as part of the standard harness tool surface", () => {
  const arms = [...ARMS, ...PROMPT_ARMS, ...REPLACEMENT_ARMS, ...K_ARMS];
  for (const arm of arms) {
    assert.ok(arm.tools.includes("codemode"), `${arm.id} declares codemode`);
  }
});

test("the replacement arm measures this package's same-name surface, not arm A's native tools", () => {
  const arm = armById("R");
  assert.equal(arm.label, "replacement-surface");
  assert.deepEqual(arm.extensions, ["extensions/index.ts"]);
  // The names are the host's own: what changes is who registers them, which is why the report
  // cannot use the tool list to tell R from A.
  assert.deepEqual([...arm.tools].sort(), [...armById("A").tools].sort());
  assert.deepEqual(arm.features, { explore: false, recall: false, outputShaping: false });
  assert.deepEqual(arm.integration, { mode: "replacement", replaceTools: ["grep", "read", "edit", "bash"] });
  assert.deepEqual(REPLACEMENT_ARMS.map((candidate) => candidate.id), ["R"]);
  assert.equal(
    ARMS.some((candidate) => candidate.id === "R"),
    false,
    "the replacement arm never enters the four-arm gate screen",
  );
});

test("the product arm loads the real package defaults and proves ownership of bash", () => {
  const native = armById("A");
  const product = armById("S");
  assert.deepEqual(featureLayerForArm(product), {});
  assert.deepEqual(product.tools, [...native.tools, "search", "rewrite"]);
  assert.deepEqual(product.backendTools, ["search"]);
  assert.deepEqual(product.integration, { mode: "replacement", replaceTools: ["bash"] });
  assert.deepEqual(armExtensionPaths(product, PACKAGE_ROOT, {}), [
    `${PACKAGE_ROOT}/extensions/index.ts`,
    `${PACKAGE_ROOT}/benchmarks/agents/extensions/tool-owner.ts`,
  ]);
});

test("the product-search-only arm hides grep and find and keeps the same defaults", () => {
  const q = armById("Q");
  assert.deepEqual(featureLayerForArm(q), {});
  assert.equal(q.integration?.mode, "replacement");
  assert.deepEqual(q.integration?.replaceTools, ["bash"]);
  assert.equal(q.tools.includes("grep"), false);
  assert.equal(q.tools.includes("find"), false);
  assert.equal(q.tools.includes("search"), true);
  assert.equal(q.tools.includes("read"), true);
  assert.equal(q.tools.includes("bash"), true);
  assert.deepEqual(q.features, armById("S").features);
});

test("historical arms pin ownership and leave product search disabled", () => {
  const replacement = featureLayerForArm(armById("R"));
  assert.deepEqual(replacement.integration, {
    mode: "replacement",
    replaceTools: ["grep", "read", "edit", "bash"],
  });
  const resolved = resolveConfig({ global: replacement, projectTrusted: false });
  assert.equal(resolved.config.integration.mode, "replacement");
  assert.deepEqual([...resolved.config.integration.replaceTools], ["grep", "read", "edit", "bash"]);
  assert.equal(resolved.diagnostics.length, 0, JSON.stringify(resolved.diagnostics));

  for (const arm of [...ARMS, ...REPLACEMENT_ARMS]) {
    if (arm.id === "R") {
      continue;
    }
    const layer = featureLayerForArm(arm);
    assert.deepEqual(layer.integration, { mode: "augmented", replaceTools: [] }, `${arm.id} keeps its historical mode`);
    assert.equal((layer.features as Record<string, unknown>)["search"], false, `${arm.id} excludes product search`);
  }
});

test("the replacement arm's cells run with the gate's own switch, and no other arm does", () => {
  const arm = armById("R");
  assert.deepEqual(arm.cellEnv, { [QUIET_TOOLS_ENV]: QUIET_TOOLS_DISABLED });
  for (const other of ARMS) {
    assert.equal(other.cellEnv, undefined, `${other.id} inherits the runner environment unchanged`);
  }
});

test("a claiming arm loads the ownership recorder, and no other arm does", () => {
  const root = PACKAGE_ROOT;
  const replacement = armExtensionPaths(armById("R"), root, {});
  assert.deepEqual(replacement, [
    `${root}/extensions/index.ts`,
    `${root}/benchmarks/agents/extensions/tool-owner.ts`,
  ]);
  assert.ok(existsSync(replacement[1] ?? ""), "the recorder exists");
  for (const other of ARMS) {
    assert.deepEqual(
      armExtensionPaths(other, root, {}),
      other.extensions.map((extension) => `${root}/${extension}`),
      `${other.id} loads exactly its own extensions`,
    );
  }
});

test("the arm's layer registers the three names under its own environment and nothing without it", () => {
  const arm = armById("R");
  const { config } = resolveConfig({ global: featureLayerForArm(arm), projectTrusted: false });
  // A launcher marker with the gate's switch absent: exactly the environment a session that
  // already loaded another same-name registrar runs in, where the gate declines.
  const launcher = { [HOME_MARKER_ENV]: "/tmp/agent-home" };
  const declined = planReplacementRegistration(config.integration, launcher);
  assert.equal(declined.gate?.status, "declined");
  assert.deepEqual([...declined.registered], [], "the launcher alone registers nothing");

  const allowed = planReplacementRegistration(config.integration, { ...launcher, ...arm.cellEnv });
  assert.equal(allowed.gate?.status, "allowed");
  assert.deepEqual([...allowed.registered], ["grep", "read", "edit", "bash"]);
  assert.deepEqual([...allowed.skipped], [], "every requested name is one this package implements");
});

test("every declared extension path exists and is packaged", () => {
  const manifest = JSON.parse(readFileSync(resolve(PACKAGE_ROOT, "package.json"), "utf8")) as {
    pi: { extensions: string[] };
  };
  for (const arm of ARMS) {
    for (const extension of arm.extensions) {
      assert.ok(existsSync(resolve(PACKAGE_ROOT, extension)), `${extension} exists`);
      assert.ok(
        manifest.pi.extensions.some((entry) => entry.replace(/^\.\//, "") === extension),
        `${extension} is a package extension`,
      );
    }
  }
});

test("the arm layer sets exactly the gate flags and leaves other features at their defaults", () => {
  for (const arm of ARMS) {
    const resolved = resolveConfig({ global: featureLayerForArm(arm), projectTrusted: false });
    assert.deepEqual(resolved.config.features.explore, arm.features.explore, `${arm.id} explore`);
    assert.deepEqual(resolved.config.features.recall, arm.features.recall, `${arm.id} recall`);
    assert.deepEqual(resolved.config.features.outputShaping, arm.features.outputShaping, `${arm.id} shaping`);
    assert.equal(resolved.diagnostics.length, 0, `${arm.id} produced no diagnostics`);
    assert.equal(resolved.config.features.prefetch, false);
    // E02 delivered the arm behind this key, so it now resolves to the shipped `false` too.
    assert.equal(resolved.config.features.augmentation, false);
  }
});

test("arms keep the same tool set except for the tools the arm measures", () => {
  const native = armById("A").tools;
  for (const arm of ARMS) {
    const extra = arm.tools.filter((tool) => !native.includes(tool)).sort();
    const expected = [
      ...(arm.features.explore ? ["explore"] : []),
      ...(arm.features.recall ? ["recall"] : []),
      ...(arm.externalProvider?.toolNames ?? []),
    ].sort();
    assert.deepEqual(extra, expected, arm.id);
  }
});

test("the new mechanism arms are separate and leave the recorded arm lists unchanged", () => {
  assert.deepEqual(
    SEARCH_WORKFLOW_ARMS.map((arm) => arm.id),
    ["U", "F", "W", "UW", "N", "I", "DS", "EX", "G", "AR", "V", "ATG", "ATD", "ATC"],
  );
  const recorded = new Set(
    [...ARMS, ...PROMPT_ARMS, ...REPLACEMENT_ARMS, ...K_ARMS].map((arm) => arm.id),
  );
  for (const arm of SEARCH_WORKFLOW_ARMS) {
    assert.equal(recorded.has(arm.id), false, `${arm.id} stays out of the recorded arm lists`);
    assert.equal(armById(arm.id), arm, `${arm.id} resolves by its own id`);
    assert.ok(arm.tools.includes("codemode"), `${arm.id} keeps codemode`);
  }
});

test("arm U registers only the unified search tool surface", () => {
  const arm = armById("U");
  assert.deepEqual(arm.tools, ["read", "write", "edit", "bash", "codemode", "search"]);
  for (const old of ["find", "grep", "ls", "explore"]) {
    assert.equal(arm.tools.includes(old), false, `U does not declare ${old}`);
  }
  assert.deepEqual(arm.features, { explore: false, recall: false, outputShaping: false });
  assert.deepEqual(arm.extensions, [
    "extensions/index.ts",
    "benchmarks/agents/extensions/unified-search.ts",
  ]);
  assert.deepEqual(arm.backendTools, ["search"]);
  assert.equal(arm.integration, undefined);
  assert.equal(arm.cellEnv, undefined);
});

test("arm F keeps arm R's replacement surface and backs find with the structural pipeline", () => {
  const arm = armById("F");
  const replacement = armById("R");
  assert.deepEqual(arm.tools, replacement.tools, "the native names stay unchanged");
  assert.deepEqual(arm.features, replacement.features);
  assert.deepEqual(arm.integration, replacement.integration);
  assert.deepEqual(arm.cellEnv, replacement.cellEnv);
  assert.deepEqual(arm.extensions, [
    "extensions/index.ts",
    "benchmarks/agents/extensions/alias-find.ts",
  ]);
  assert.deepEqual(arm.backendTools, ["find"]);
  const root = PACKAGE_ROOT;
  assert.deepEqual(armExtensionPaths(arm, root, {}), [
    `${root}/extensions/index.ts`,
    `${root}/benchmarks/agents/extensions/alias-find.ts`,
    `${root}/benchmarks/agents/extensions/tool-owner.ts`,
  ]);
});

test("arms W and UW declare the playbook extension and select a prompt by env", () => {
  const c = armById("C");
  const u = armById("U");
  const w = armById("W");
  const uw = armById("UW");
  assert.deepEqual(w.tools, c.tools);
  assert.deepEqual(w.features, c.features);
  assert.deepEqual(w.backendTools, c.backendTools);
  assert.deepEqual(w.extensions, [
    "extensions/index.ts",
    "benchmarks/agents/extensions/workflow-playbook.ts",
  ]);
  assert.deepEqual(w.cellEnv, { [WORKFLOW_ENV]: "explore" });

  assert.deepEqual(uw.tools, u.tools);
  assert.deepEqual(uw.features, u.features);
  assert.deepEqual(uw.backendTools, u.backendTools);
  assert.deepEqual(uw.extensions, [
    "extensions/index.ts",
    "benchmarks/agents/extensions/unified-search.ts",
    "benchmarks/agents/extensions/workflow-playbook.ts",
  ]);
  assert.deepEqual(uw.cellEnv, { [WORKFLOW_ENV]: "unified" });
});

test("arm N is arm U plus the drift nudge extension and no prompt file", () => {
  const u = armById("U");
  const n = armById("N");
  assert.deepEqual(n.tools, u.tools);
  assert.deepEqual(n.features, u.features);
  assert.deepEqual(n.backendTools, u.backendTools);
  assert.deepEqual(n.extensions, [
    "extensions/index.ts",
    "benchmarks/agents/extensions/unified-search.ts",
    "benchmarks/agents/extensions/drift-nudge.ts",
  ]);
  assert.equal(n.cellEnv, undefined, "N selects no prompt file and no env");
  assert.ok(existsSync(resolve(PACKAGE_ROOT, "benchmarks/agents/extensions/drift-nudge.ts")));
  assert.equal(n.extensions.includes("benchmarks/agents/extensions/workflow-playbook.ts"), false);
});

test("arm I is the bare native surface plus transparent discovery interception", () => {
  const arm = armById("I");
  assert.equal(arm.label, "native-interception");
  assert.deepEqual(arm.tools, armById("A").tools, "the tool surface stays arm A's native tools");
  assert.deepEqual(arm.features, { explore: false, recall: false, outputShaping: false });
  assert.deepEqual(arm.extensions, ["benchmarks/agents/extensions/intercept-discovery.ts"]);
  assert.equal(arm.extensions.includes("extensions/index.ts"), false, "the package extension is not loaded");
  assert.deepEqual(arm.backendTools, []);
  assert.equal(arm.integration, undefined);
  assert.equal(arm.requiresCodegraphIndex, true, "the benchmark prepares the index the interception queries");
  assert.deepEqual(arm.cellEnv, {
    PI_BENCH_INTERCEPT_SYMBOLS: "1",
    PI_BENCH_INTERCEPT_TIMEOUT_MS: "8000",
  });
  assert.ok(existsSync(resolve(PACKAGE_ROOT, "benchmarks/agents/extensions/intercept-discovery.ts")));
});

test("arm DS is arm U plus the deepseek-controls extension and no prompt file", () => {
  const u = armById("U");
  const ds = armById("DS");
  assert.equal(ds.label, "deepseek-controls");
  assert.deepEqual(ds.tools, u.tools, "the unified tool surface and order stay arm U's");
  assert.deepEqual(ds.features, u.features);
  assert.deepEqual(ds.backendTools, u.backendTools);
  assert.deepEqual(ds.extensions, [
    "extensions/index.ts",
    "benchmarks/agents/extensions/unified-search.ts",
    "benchmarks/agents/extensions/deepseek-controls.ts",
  ]);
  assert.equal(ds.integration, undefined);
  assert.equal(ds.cellEnv, undefined, "DS selects no prompt file and no env");
  assert.equal(
    ds.extensions.includes("benchmarks/agents/extensions/workflow-playbook.ts"),
    false,
    "DS uses before_agent_start metadata, not a prompt section",
  );
  assert.ok(existsSync(resolve(PACKAGE_ROOT, "benchmarks/agents/extensions/deepseek-controls.ts")));
});

test("arm EX is arm U plus the conditional mode-examples extension", () => {
  const u = armById("U");
  const ex = armById("EX");
  assert.equal(ex.label, "mode-examples");
  assert.deepEqual(ex.tools, u.tools, "the unified tool surface and order stay arm U's");
  assert.deepEqual(ex.features, u.features);
  assert.deepEqual(ex.backendTools, u.backendTools);
  assert.deepEqual(ex.extensions, [
    "extensions/index.ts",
    "benchmarks/agents/extensions/unified-search.ts",
    "benchmarks/agents/extensions/mode-examples.ts",
  ]);
  assert.equal(ex.integration, undefined);
  assert.equal(ex.cellEnv, undefined, "EX selects no prompt file and no env");
  assert.equal(
    ex.extensions.includes("benchmarks/agents/extensions/workflow-playbook.ts"),
    false,
    "EX uses before_agent_start sections, not a prompt file",
  );
  assert.ok(existsSync(resolve(PACKAGE_ROOT, "benchmarks/agents/extensions/mode-examples.ts")));
});

test("arm G is arm U plus the session-level context guard extension", () => {
  const u = armById("U");
  const g = armById("G");
  assert.equal(g.label, "context-guard");
  assert.deepEqual(g.tools, u.tools, "arm G keeps arm U's exact tool surface and order");
  assert.deepEqual(g.features, u.features);
  assert.deepEqual(g.backendTools, u.backendTools);
  assert.deepEqual(g.extensions, [
    "extensions/index.ts",
    "benchmarks/agents/extensions/unified-search.ts",
    "benchmarks/agents/extensions/context-guard.ts",
  ]);
  assert.equal(g.integration, undefined);
  assert.equal(g.cellEnv, undefined, "G selects no prompt file and no env");
  assert.ok(existsSync(resolve(PACKAGE_ROOT, "benchmarks/agents/extensions/context-guard.ts")));
});

test("arm AR is arm U's surface plus the no-mode routing extension without the U search extension", () => {
  const u = armById("U");
  const ar = armById("AR");
  assert.equal(ar.label, "unified-search-routing");
  assert.deepEqual(ar.tools, u.tools, "the unified search tool surface keeps arm U's shape");
  assert.deepEqual(ar.features, u.features);
  assert.deepEqual(ar.backendTools, ["search"]);
  assert.deepEqual(ar.extensions, [
    "extensions/index.ts",
    "benchmarks/agents/extensions/unified-search-routing.ts",
  ]);
  assert.equal(
    ar.extensions.includes("benchmarks/agents/extensions/unified-search.ts"),
    false,
    "the two extensions would both register search",
  );
  assert.equal(ar.integration, undefined);
  assert.equal(ar.cellEnv, undefined, "AR selects no env, prompt file or replacement mode");
  assert.ok(existsSync(resolve(PACKAGE_ROOT, "benchmarks/agents/extensions/unified-search-routing.ts")));
});

test("arm V is arm U plus the tool-local workflow contract extension", () => {
  const u = armById("U");
  const v = armById("V");
  assert.equal(v.label, "workflow-contract");
  assert.deepEqual(v.tools, u.tools, "arm V keeps arm U's exact tool surface and order");
  assert.deepEqual(v.features, u.features);
  assert.deepEqual(v.backendTools, u.backendTools);
  assert.deepEqual(v.extensions, [
    "extensions/index.ts",
    "benchmarks/agents/extensions/unified-search.ts",
    "benchmarks/agents/extensions/workflow-contract.ts",
  ]);
  assert.equal(v.integration, undefined);
  assert.equal(v.cellEnv, undefined, "V selects no prompt file and no env");
  assert.ok(existsSync(resolve(PACKAGE_ROOT, "benchmarks/agents/extensions/workflow-contract.ts")));
});

test("the surface-variant arms suppress rewrite (and search) exactly as declared", () => {
  assert.deepEqual(SURFACE_VARIANT_ARMS.map((arm) => arm.id), ["SNORW", "SMIN"]);
  const s = armById("S");
  const snorw = armById("SNORW");
  assert.deepEqual(featureLayerForArm(snorw), { features: { rewrite: false } });
  assert.deepEqual([...snorw.tools], s.tools.filter((name) => name !== "rewrite"));
  assert.deepEqual([...snorw.backendTools], ["search"]);
  assert.deepEqual(snorw.integration, s.integration);
  assert.deepEqual(snorw.cellEnv, s.cellEnv);
  assert.deepEqual(snorw.extensions, s.extensions);
  const resolvedRw = resolveConfig({ global: featureLayerForArm(snorw), projectTrusted: false });
  assert.equal(resolvedRw.config.features.rewrite, false);
  assert.equal(resolvedRw.config.features.search, true, "SNORW keeps production search on");
  assert.equal(resolvedRw.diagnostics.length, 0, JSON.stringify(resolvedRw.diagnostics));

  const smin = armById("SMIN");
  assert.deepEqual(featureLayerForArm(smin), { features: { search: false, rewrite: false } });
  assert.deepEqual([...smin.tools], s.tools.filter((name) => name !== "search" && name !== "rewrite"));
  assert.deepEqual([...smin.backendTools], [], "SMIN declares no backend search tool");
  assert.equal(
    smin.extensions.some((extension) => extension.includes("search-intents")),
    false,
    "SMIN loads no bench search extension, unlike SI",
  );
  const resolvedMin = resolveConfig({ global: featureLayerForArm(smin), projectTrusted: false });
  assert.equal(resolvedMin.config.features.search, false);
  assert.equal(resolvedMin.config.features.rewrite, false);
  assert.equal(resolvedMin.diagnostics.length, 0, JSON.stringify(resolvedMin.diagnostics));
  assert.equal(ARMS.some((arm) => arm.id === "SNORW" || arm.id === "SMIN"), false, "never in the gate screen");
  for (const arm of SURFACE_VARIANT_ARMS) {
    for (const suiteName of ["workflow", "tooling", "arch", "hard", "repos"] as const) {
      const suite = SUITES[suiteName];
      assert.equal(suite.arms.some((candidate) => candidate.id === arm.id), false, `${arm.id} is in no ${suiteName} default plan`);
      assert.ok(suite.selectableArms?.some((candidate) => candidate.id === arm.id), `${arm.id} is selectable on ${suiteName}`);
    }
    assert.equal(SUITES.agents.selectableArms?.some((candidate) => candidate.id === arm.id) ?? false, false, `${arm.id} is not selectable on agents`);
  }
  // S itself must be selectable wherever SMIN/SNORW comparisons run against it.
  for (const suiteName of ["arch", "hard", "repos"] as const) {
    const suite = SUITES[suiteName];
    assert.equal(suite.arms.some((candidate) => candidate.id === "S"), false, `S is in no ${suiteName} default plan`);
    assert.ok(suite.selectableArms?.some((candidate) => candidate.id === "S"), `S is selectable on ${suiteName}`);
  }
});

test("the replacement-ablation arms differ from native A only by their one declared replacement", () => {
  assert.deepEqual(REPLACEMENT_ABLATION_ARMS.map((arm) => arm.id), ["SRD", "SED", "SBS"]);
  const native = armById("A");
  const expected: Readonly<Record<string, readonly string[]>> = {
    SRD: ["read"],
    SED: ["edit"],
    SBS: ["bash"],
  };
  for (const arm of REPLACEMENT_ABLATION_ARMS) {
    const replaced = expected[arm.id];
    assert.ok(replaced !== undefined, `${arm.id} has a declared replacement`);
    assert.equal(armById(arm.id), arm, `${arm.id} resolves by its own id`);
    assert.deepEqual(arm.features, { explore: false, recall: false, outputShaping: false }, `${arm.id} gate features match A`);
    assert.deepEqual(arm.extensions, ["extensions/index.ts"], `${arm.id} loads only the package extension`);
    assert.deepEqual(arm.tools, native.tools, `${arm.id} selects exactly A's native tools (no search/rewrite, no find/ls hiding)`);
    assert.deepEqual(arm.backendTools, [], `${arm.id} declares no backend search tool`);
    assert.equal(arm.promptsEnabled, undefined, `${arm.id} leaves the shipped prompt layer off, as A`);
    assert.equal(arm.expectedHiddenTools, undefined, `${arm.id} hides no native tool`);
    assert.deepEqual(arm.integration, { mode: "replacement", replaceTools: [...replaced] }, `${arm.id} integration`);
    assert.deepEqual(arm.cellEnv, { [QUIET_TOOLS_ENV]: QUIET_TOOLS_DISABLED }, `${arm.id} cell env`);
    // The layer must pin search AND rewrite off (both ship on by default) and the single
    // replacement; nothing else may deviate from the shipped defaults.
    assert.deepEqual(
      featureLayerForArm(arm),
      { features: { search: false, rewrite: false }, integration: { mode: "replacement", replaceTools: [...replaced] } },
      `${arm.id} layer`,
    );
    const resolved = resolveConfig({ global: featureLayerForArm(arm), projectTrusted: false });
    assert.equal(resolved.diagnostics.length, 0, `${arm.id}: ${JSON.stringify(resolved.diagnostics)}`);
    assert.equal(resolved.config.features.search, false, `${arm.id} resolves search off`);
    assert.equal(resolved.config.features.rewrite, false, `${arm.id} resolves rewrite off`);
    assert.equal(resolved.config.features.explore, false, `${arm.id} resolves explore off`);
    assert.equal(resolved.config.features.recall, false, `${arm.id} resolves recall off`);
    assert.equal(resolved.config.features.outputShaping, false, `${arm.id} resolves outputShaping off`);
    assert.equal(resolved.config.features.augmentation, false, `${arm.id} resolves augmentation off (no description loadout)`);
    assert.equal(resolved.config.features.contextReuse, false, `${arm.id} resolves contextReuse off`);
    assert.equal(resolved.config.features.structuredToolOutputs, false, `${arm.id} resolves structuredToolOutputs off`);
    assert.equal(resolved.config.features.autoTest, false, `${arm.id} resolves autoTest off`);
    assert.equal(resolved.config.prompts.enabled, false, `${arm.id} resolves prompts off`);
    assert.equal(resolved.config.integration.mode, "replacement", `${arm.id} resolves replacement mode`);
    assert.deepEqual([...resolved.config.integration.replaceTools], [...replaced], `${arm.id} resolves exactly one replacement`);
    assert.deepEqual([...(resolved.config.integration.hideTools ?? [])], [], `${arm.id} hides nothing`);
    // The gate registers exactly the one declared name under the arm's own cell env — the
    // replacement's snippet/guidelines travel with that one tool registration only.
    const plan = planReplacementRegistration(resolved.config.integration, { ...arm.cellEnv });
    assert.deepEqual([...plan.registered], [...replaced], `${arm.id} registers only ${replaced.join(",")}`);
    assert.deepEqual([...plan.hidden], [], `${arm.id} registers no hidden tool`);
    assert.equal(ARMS.some((candidate) => candidate.id === arm.id), false, `${arm.id} never enters the gate screen`);
    for (const suiteName of ["workflow", "tooling", "arch", "hard", "repos"] as const) {
      const suite = SUITES[suiteName];
      assert.equal(suite.arms.some((candidate) => candidate.id === arm.id), false, `${arm.id} is in no ${suiteName} default plan`);
      assert.ok(suite.selectableArms?.some((candidate) => candidate.id === arm.id), `${arm.id} is selectable on ${suiteName}`);
    }
    for (const suiteName of ["agents"] as const) {
      const suite = SUITES[suiteName];
      assert.equal(suite.selectableArms?.some((candidate) => candidate.id === arm.id) ?? false, false, `${arm.id} is not selectable on ${suiteName}`);
    }
  }
});

test("the new arms write only their own layer differences and resolve cleanly", () => {
  const replacement = featureLayerForArm(armById("F"));
  assert.deepEqual(replacement.integration, armById("R").integration);
  for (const arm of SEARCH_WORKFLOW_ARMS) {
    const layer = featureLayerForArm(arm);
    if (arm.integration === undefined) {
      assert.deepEqual(layer.integration, { mode: "augmented", replaceTools: [] }, `${arm.id} keeps its historical mode`);
    } else {
      assert.deepEqual(layer.integration, arm.integration, `${arm.id} writes its own integration claim`);
    }
    const resolved = resolveConfig({ global: layer, projectTrusted: false });
    assert.equal(resolved.diagnostics.length, 0, `${arm.id}: ${JSON.stringify(resolved.diagnostics)}`);
    assert.equal(resolved.config.features.explore, arm.features.explore, `${arm.id} explore`);
    assert.equal(resolved.config.prompts.enabled, false, `${arm.id} leaves the shipped prompt layer off`);
  }
});

test("the discovery-v1 arms are selectable only, resolve cleanly, and never enter a default plan", () => {
  assert.deepEqual(
    DISCOVERY_V1_ARMS.map((arm) => arm.id),
    ["SP", "L0S", "LD", "LG", "L1S", "LN", "LP", "LR", "LPR", "LE", "LP2", "CM", "RE", "DR", "DE", "DG", "SEDG", "SBSG", "E0"],
  );
  for (const arm of DISCOVERY_V1_ARMS) {
    assert.equal(armById(arm.id), arm, `${arm.id} resolves by its own id`);
    assert.equal(ARMS.some((candidate) => candidate.id === arm.id), false, `${arm.id} never enters the gate screen`);
    assert.equal(new Set(arm.tools).size, arm.tools.length, `${arm.id} declares no duplicate tool`);
    const resolved = resolveConfig({ global: featureLayerForArm(arm), projectTrusted: false });
    assert.equal(resolved.diagnostics.length, 0, `${arm.id}: ${JSON.stringify(resolved.diagnostics)}`);
    assert.equal(resolved.config.prompts.enabled, false, `${arm.id} leaves the shipped prompt layer off`);
    for (const suiteName of ["workflow", "tooling", "arch", "hard"] as const) {
      const suite = SUITES[suiteName];
      assert.equal(suite.arms.some((candidate) => candidate.id === arm.id), false, `${arm.id} is in no ${suiteName} default plan`);
      assert.ok(suite.selectableArms?.some((candidate) => candidate.id === arm.id), `${arm.id} is selectable on ${suiteName}`);
    }
    assert.equal(SUITES.agents.selectableArms?.some((candidate) => candidate.id === arm.id) ?? false, false, `${arm.id} is not selectable on agents`);
  }
  // SP and CM keep their base arm's exact layer; SEDG/SBSG keep their ablation base's layer.
  assert.deepEqual(featureLayerForArm(armById("SP")), featureLayerForArm(armById("S")));
  assert.deepEqual(featureLayerForArm(armById("CM")), featureLayerForArm(armById("CO")));
  assert.deepEqual(featureLayerForArm(armById("SEDG")), featureLayerForArm(armById("SED")));
  assert.deepEqual(featureLayerForArm(armById("SBSG")), featureLayerForArm(armById("SBS")));
  assert.deepEqual(featureLayerForArm(armById("E0")), featureLayerForArm(armById("A")));
});
