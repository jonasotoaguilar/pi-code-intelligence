import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  DEFAULT_CONFIG,
  resolveConfig,
  restartRequired,
  validateConfigLayer,
} from "../../../contracts/config.ts";

const resolve = (input: Parameters<typeof resolveConfig>[0] = { projectTrusted: true }) =>
  resolveConfig(input);

describe("DEFAULT_CONFIG", () => {
  it("is the documented safe baseline", () => {
    assert.deepEqual(DEFAULT_CONFIG, {
      schemaVersion: 1,
      integration: { mode: "replacement", replaceTools: ["read", "edit", "bash"], hideTools: [] },
      providers: { structural: "cie", textual: "ripgrep" },
      features: {
        augmentation: false,
        prefetch: false,
        failureRetrieval: false,
        incrementalResults: false,
        explore: false,
        search: true,
        searchOperations: false,
        structuredToolOutputs: false,
        recall: false,
        outputShaping: false,
        knowledgeRetrieval: false,
        autoTest: false,
        rewrite: true,
        plannerBudgets: false,
        projectContext: false,
        staticAnalysis: false,
        memoryContext: false,
        handoffContext: false,
        contextReuse: false,
        fieldedLexical: false,
        repositoryActivity: false,
        testIntelligence: false,
        verificationContext: false,
        semanticIntelligence: false,
      },
      output: { mode: "safe", maxDeltaChain: 3, retainRaw: false, retentionDays: 7, maxStoreMiB: 128 },
      // What an omitted `content` argument already resolved to before the key existed.
      explore: { defaultContent: "code" },
      autotest: {
        trigger: "all-edits",
        scope: "transitive",
        skipWhenAllRecyclable: false,
        maxHookMs: 30000,
        noRerunGuidance: false,
      },
      prompts: { enabled: false, globalGuidelines: true, roleGuidelines: true },
      roles: { default: "default", routing: {} },
      modelProfiles: { default: "universal", routing: {} },
      telemetry: { enabled: true, includeSource: false, includePrompts: false },
    });
  });

  it("keeps the knowledge retrieval flag off until it is turned on explicitly", () => {
    assert.equal(DEFAULT_CONFIG.features.knowledgeRetrieval, false);
    const resolved = resolve();
    assert.equal(resolved.config.features.knowledgeRetrieval, false);
    assert.equal(resolved.sources["features.knowledgeRetrieval"], "default");
  });

  it("keeps the auto-test flag off until it is turned on explicitly", () => {
    assert.equal(DEFAULT_CONFIG.features.autoTest, false);
    const resolved = resolve();
    assert.equal(resolved.config.features.autoTest, false);
    assert.equal(resolved.sources["features.autoTest"], "default");
  });

  it("ships rewrite on by default, with an explicit layer able to pin it off", () => {
    assert.equal(DEFAULT_CONFIG.features.rewrite, true);
    const resolved = resolve();
    assert.equal(resolved.config.features.rewrite, true);
    assert.equal(resolved.sources["features.rewrite"], "default");
    const disabled = resolve({ projectTrusted: true, global: { features: { rewrite: false } } });
    assert.equal(disabled.config.features.rewrite, false);
    assert.equal(disabled.sources["features.rewrite"], "global");
  });

  it("keeps the planner budgets flag off until it is turned on explicitly", () => {
    assert.equal(DEFAULT_CONFIG.features.plannerBudgets, false);
    const resolved = resolve();
    assert.equal(resolved.config.features.plannerBudgets, false);
    assert.equal(resolved.sources["features.plannerBudgets"], "default");
    const enabled = resolve({ projectTrusted: true, session: { features: { plannerBudgets: true } } });
    assert.equal(enabled.config.features.plannerBudgets, true);
    assert.equal(enabled.sources["features.plannerBudgets"], "session");
    assert.deepEqual(enabled.diagnostics, []);
    assert.deepEqual(restartRequired(resolved.config, enabled.config), []);
  });

  it("keeps the slice 2/3/6/7 context gates off until turned on explicitly, tighten-only in project layers", () => {
    for (const key of ["projectContext", "staticAnalysis", "memoryContext", "handoffContext"] as const) {
      assert.equal(DEFAULT_CONFIG.features[key], false);
      assert.equal(resolve().sources[`features.${key}`], "default");
      const enabled = resolve({ projectTrusted: true, session: { features: { [key]: true } } });
      assert.equal(enabled.config.features[key], true);
      assert.equal(enabled.sources[`features.${key}`], "session");
      assert.deepEqual(enabled.diagnostics, []);
      const widen = resolve({ projectTrusted: true, project: { features: { [key]: true } } });
      assert.equal(widen.config.features[key], false);
      assert.deepEqual(
        widen.diagnostics.filter((d) => d.code === "protected").map((d) => d.path),
        [`features.${key}`],
      );
      assert.equal(validateConfigLayer({ features: { [key]: "yes" } }).ok, false);
    }
  });

  it("keeps the reuse, fielded lexical and repository activity gates off until turned on explicitly, tighten-only in project layers", () => {
    for (const key of ["contextReuse", "fieldedLexical", "repositoryActivity"] as const) {
      assert.equal(DEFAULT_CONFIG.features[key], false);
      assert.equal(resolve().sources[`features.${key}`], "default");
      const enabled = resolve({ projectTrusted: true, session: { features: { [key]: true } } });
      assert.equal(enabled.config.features[key], true);
      assert.equal(enabled.sources[`features.${key}`], "session");
      assert.deepEqual(enabled.diagnostics, []);
      const widen = resolve({ projectTrusted: true, project: { features: { [key]: true } } });
      assert.equal(widen.config.features[key], false);
      assert.deepEqual(
        widen.diagnostics.filter((d) => d.code === "protected").map((d) => d.path),
        [`features.${key}`],
      );
      assert.equal(validateConfigLayer({ features: { [key]: "yes" } }).ok, false);
    }
  });

  it("keeps the test intelligence, verification context and semantic intelligence gates off until turned on explicitly, tighten-only in project layers", () => {
    for (const key of ["testIntelligence", "verificationContext", "semanticIntelligence"] as const) {
      assert.equal(DEFAULT_CONFIG.features[key], false);
      assert.equal(resolve().sources[`features.${key}`], "default");
      const enabled = resolve({ projectTrusted: true, session: { features: { [key]: true } } });
      assert.equal(enabled.config.features[key], true);
      assert.equal(enabled.sources[`features.${key}`], "session");
      assert.deepEqual(enabled.diagnostics, []);
      const widen = resolve({ projectTrusted: true, project: { features: { [key]: true } } });
      assert.equal(widen.config.features[key], false);
      assert.deepEqual(
        widen.diagnostics.filter((d) => d.code === "protected").map((d) => d.path),
        [`features.${key}`],
      );
      assert.equal(validateConfigLayer({ features: { [key]: "yes" } }).ok, false);
    }
  });

  it("keeps the search operations flag off until turned on explicitly, tighten-only in project layers", () => {
    assert.equal(DEFAULT_CONFIG.features.searchOperations, false);
    assert.equal(resolve().sources["features.searchOperations"], "default");
    const enabled = resolve({ projectTrusted: true, session: { features: { searchOperations: true } } });
    assert.equal(enabled.config.features.searchOperations, true);
    assert.equal(enabled.sources["features.searchOperations"], "session");
    assert.deepEqual(enabled.diagnostics, []);
    const widen = resolve({ projectTrusted: true, project: { features: { searchOperations: true } } });
    assert.equal(widen.config.features.searchOperations, false);
    assert.deepEqual(widen.diagnostics.filter((d) => d.code === "protected").map((d) => d.path), ["features.searchOperations"]);
    assert.equal(validateConfigLayer({ features: { searchOperations: "yes" } }).ok, false);
  });

  it("keeps the structured tool outputs flag off until turned on explicitly, tighten-only in project layers", () => {
    assert.equal(DEFAULT_CONFIG.features.structuredToolOutputs, false);
    assert.equal(resolve().sources["features.structuredToolOutputs"], "default");
    const enabled = resolve({ projectTrusted: true, session: { features: { structuredToolOutputs: true } }});
    assert.equal(enabled.config.features.structuredToolOutputs, true);
    assert.equal(enabled.sources["features.structuredToolOutputs"], "session");
    assert.deepEqual(enabled.diagnostics, []);
    const widen = resolve({ projectTrusted: true, project: { features: { structuredToolOutputs: true } } });
    assert.equal(widen.config.features.structuredToolOutputs, false);
    assert.deepEqual(widen.diagnostics.filter((d) => d.code === "protected").map((d) => d.path), ["features.structuredToolOutputs"]);
    assert.equal(validateConfigLayer({ features: { structuredToolOutputs: "yes" } }).ok, false);
  });

  it("ships cie as the structural provider by default; the removed value is invalid", () => {
    assert.equal(DEFAULT_CONFIG.providers.structural, "cie");
    assert.equal(resolve().config.providers.structural, "cie");
    assert.equal(resolve().sources["providers.structural"], "default");
    for (const layer of ["global", "session"] as const) {
      const resolved = resolve({ projectTrusted: true, [layer]: { providers: { structural: "cie" } } });
      assert.equal(resolved.config.providers.structural, "cie", `${layer}:cie`);
      assert.equal(resolved.sources["providers.structural"], layer);
      assert.deepEqual(resolved.diagnostics, [], `${layer}:cie`);
    }
    const none = resolve({ projectTrusted: true, global: { providers: { structural: "none" } } });
    assert.equal(none.config.providers.structural, "none");
    // The removed structural value is unsupported: the layer is discarded whole, default stays.
    const removed = resolve({ projectTrusted: true, global: { providers: { structural: "legacy-provider" } } });
    assert.equal(removed.config.providers.structural, "cie");
    assert.ok(removed.diagnostics.some((d) => d.path === "providers.structural" && d.layer === "global"));
  });

  it("ships search on by default, with an explicit layer able to pin it off", () => {
    assert.equal(DEFAULT_CONFIG.features.search, true);
    assert.equal(resolve().sources["features.search"], "default");
    const pinned = resolve({ projectTrusted: true, global: { features: { search: false } } });
    assert.equal(pinned.config.features.search, false);
    assert.equal(pinned.sources["features.search"], "global");
    assert.deepEqual(pinned.diagnostics, []);
  });

  it("is not shared with resolved configurations", () => {
    const first = resolve();
    first.config.features.prefetch = true;
    first.config.integration.replaceTools.push("read");
    first.config.roles.routing["x"] = "worker";
    assert.equal(DEFAULT_CONFIG.features.prefetch, false);
    assert.deepEqual(DEFAULT_CONFIG.integration.replaceTools, ["read", "edit", "bash"]);
    assert.deepEqual(DEFAULT_CONFIG.roles.routing, {});
    assert.equal(resolve().config.features.prefetch, false);
  });
});

describe("validateConfigLayer", () => {
  it("accepts a partial layer", () => {
    const result = validateConfigLayer({ features: { prefetch: true } });
    assert.equal(result.ok, true);
  });

  it("reports an unknown key with its path", () => {
    const result = validateConfigLayer({ features: { teleport: true } });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.ok(result.diagnostics.some((d) => d.code === "unknown-key" && d.path === "features.teleport"));
  });

  it("reports an unknown top-level key", () => {
    const result = validateConfigLayer({ surprise: 1 });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.ok(result.diagnostics.some((d) => d.code === "unknown-key" && d.path === "surprise"));
  });

  it("rejects wrong types and out-of-range values with the offending path", () => {
    for (const [layer, path] of [
      [{ features: { prefetch: "yes" } }, "features.prefetch"],
      [{ output: { retentionDays: 0 } }, "output.retentionDays"],
      [{ output: { maxDeltaChain: 1.5 } }, "output.maxDeltaChain"],
      [{ output: { maxStoreMiB: -1 } }, "output.maxStoreMiB"],
    ] as const) {
      const result = validateConfigLayer(layer);
      assert.equal(result.ok, false, JSON.stringify(layer));
      if (result.ok) continue;
      assert.ok(
        result.diagnostics.some((d) => d.code === "invalid" && d.path === path),
        `${JSON.stringify(layer)} -> ${JSON.stringify(result.diagnostics)}`,
      );
    }
  });

  it("rejects a removed feature flag as an unknown key instead of silently ignoring it", () => {
    // These six keys were declared, defaulted and validated while no runtime path read them. They are
    // gone, so a configuration that still sets one is told which key it cannot have.
    const removed = [
      "changeRetrieval",
      "deduplication",
      "handoff",
      "indexSeeding",
      "executionReuse",
      "knowledgeIndex",
    ];
    for (const key of removed) {
      const result = validateConfigLayer({ features: { [key]: false } });
      assert.equal(result.ok, false, key);
      if (result.ok) continue;
      assert.deepEqual(result.diagnostics, [
        { path: `features.${key}`, code: "unknown-key", message: `Unknown key "features.${key}".` },
      ]);

      // A user configuration is rejected as a whole and reported, never partly applied and never silent.
      const resolved = resolve({ projectTrusted: true, global: { features: { [key]: true } } });
      assert.ok(
        resolved.diagnostics.some(
          (d) => d.layer === "global" && d.path === `features.${key}` && d.code === "unknown-key",
        ),
        `features.${key} must be reported, not ignored`,
      );
      assert.equal(key in resolved.config.features, false, key);
    }
  });

  it("does not offer the experimental aggressive output mode", () => {
    assert.equal(validateConfigLayer({ output: { mode: "aggressive" } }).ok, false);
    for (const mode of ["raw", "safe", "adaptive"]) {
      assert.equal(validateConfigLayer({ output: { mode } }).ok, true, mode);
    }
  });

  it("accepts the knowledge retrieval flag as a boolean only", () => {
    assert.equal(validateConfigLayer({ features: { knowledgeRetrieval: true } }).ok, true);
    for (const value of ["yes", 1, null]) {
      const result = validateConfigLayer({ features: { knowledgeRetrieval: value } });
      assert.equal(result.ok, false, String(value));
      if (result.ok) continue;
      assert.ok(result.diagnostics.some((d) => d.code === "invalid" && d.path === "features.knowledgeRetrieval"));
    }
    assert.equal(validateConfigLayer({ features: { knowledgeIndexing: true } }).ok, false);
  });

  it("accepts the auto-test policy settings with strict values and bounds", () => {
    assert.equal(
      validateConfigLayer({
        autotest: {
          trigger: "code-and-tests-only",
          scope: "depth1",
          skipWhenAllRecyclable: true,
          maxHookMs: 500,
          noRerunGuidance: true,
        },
      }).ok,
      true,
    );
    for (const trigger of ["all-edits", "code-and-tests-only", "edit-only", "off"]) {
      assert.equal(validateConfigLayer({ autotest: { trigger } }).ok, true, trigger);
    }
    for (const scope of ["transitive", "direct", "depth1", "depth2"]) {
      assert.equal(validateConfigLayer({ autotest: { scope } }).ok, true, scope);
    }
    const invalid: Array<[unknown, string]> = [
      [{ autotest: { trigger: "every-edit" } }, "autotest.trigger"],
      [{ autotest: { scope: "symbol" } }, "autotest.scope"],
      [{ autotest: { skipWhenAllRecyclable: "yes" } }, "autotest.skipWhenAllRecyclable"],
      [{ autotest: { noRerunGuidance: 1 } }, "autotest.noRerunGuidance"],
      [{ autotest: { maxHookMs: 0 } }, "autotest.maxHookMs"],
      [{ autotest: { maxHookMs: 300001 } }, "autotest.maxHookMs"],
      [{ autotest: { maxHookMs: 12.5 } }, "autotest.maxHookMs"],
      [{ autotest: { surprise: true } }, "autotest.surprise"],
    ];
    for (const [layer, path] of invalid) {
      const result = validateConfigLayer(layer);
      assert.equal(result.ok, false, JSON.stringify(layer));
      if (result.ok) continue;
      assert.ok(
        result.diagnostics.some((d) => d.path === path && (d.code === "invalid" || d.code === "unknown-key")),
        `${JSON.stringify(layer)} -> ${JSON.stringify(result.diagnostics)}`,
      );
    }
  });

  it("accepts the auto-test flag as a boolean only", () => {
    assert.equal(validateConfigLayer({ features: { autoTest: true } }).ok, true);
    for (const value of ["yes", 1, null]) {
      const result = validateConfigLayer({ features: { autoTest: value } });
      assert.equal(result.ok, false, String(value));
      if (result.ok) continue;
      assert.ok(result.diagnostics.some((d) => d.code === "invalid" && d.path === "features.autoTest"));
    }
  });

  it("accepts the planner budgets flag as a boolean only", () => {
    assert.equal(validateConfigLayer({ features: { plannerBudgets: true } }).ok, true);
    for (const value of ["yes", 1, null]) {
      const result = validateConfigLayer({ features: { plannerBudgets: value } });
      assert.equal(result.ok, false, String(value));
      if (result.ok) continue;
      assert.ok(result.diagnostics.some((d) => d.code === "invalid" && d.path === "features.plannerBudgets"));
    }
  });

  it("rejects schema versions it cannot read", () => {
    const result = validateConfigLayer({ schemaVersion: 2 });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.ok(result.diagnostics.some((d) => d.code === "unsupported-version"));
  });

  it("rejects non-object input", () => {
    for (const raw of [null, undefined, 3, "x", []]) {
      assert.equal(validateConfigLayer(raw).ok, false, String(raw));
    }
  });

  it("accepts cie as a structural provider value and rejects other names", () => {
    assert.equal(validateConfigLayer({ providers: { structural: "cie" } }).ok, true);
    assert.equal(validateConfigLayer({ providers: { structural: "legacy-provider" } }).ok, false);
    assert.equal(validateConfigLayer({ providers: { structural: "none" } }).ok, true);
    for (const value of ["code-intelligence", "CIE", "auto", 1, null]) {
      const result = validateConfigLayer({ providers: { structural: value } });
      assert.equal(result.ok, false, String(value));
      if (result.ok) continue;
      assert.ok(result.diagnostics.some((d) => d.path === "providers.structural" && d.code === "invalid"), String(value));
    }
  });

  it("only allows native tools to be replaced, once each", () => {
    assert.equal(validateConfigLayer({ integration: { replaceTools: ["explore"] } }).ok, false);
    assert.equal(validateConfigLayer({ integration: { replaceTools: ["read", "read"] } }).ok, false);
    assert.equal(validateConfigLayer({ integration: { replaceTools: ["read", "grep", "bash"] } }).ok, true);
  });

  it("rejects routing keys that could pollute object prototypes", () => {
    for (const key of ["__proto__", "constructor", "prototype"]) {
      const raw = JSON.parse(`{"roles":{"routing":{"${key}":"worker"}}}`);
      const result = validateConfigLayer(raw);
      assert.equal(result.ok, false, key);
    }
  });

  it("does not mutate its input", () => {
    const raw = { features: { prefetch: true }, roles: { routing: { a: "worker" } } };
    const copy = structuredClone(raw);
    validateConfigLayer(raw);
    assert.deepEqual(raw, copy);
  });
});

describe("resolveConfig precedence", () => {
  it("applies default < global < project < session and records the source of each value", () => {
    const result = resolve({
      projectTrusted: true,
      global: { output: { retentionDays: 14, maxStoreMiB: 256 }, features: { prefetch: true } },
      project: { output: { retentionDays: 30 } },
      session: { output: { retentionDays: 1 } },
    });
    assert.equal(result.config.output.retentionDays, 1);
    assert.equal(result.config.output.maxStoreMiB, 256);
    assert.equal(result.config.features.prefetch, true);
    assert.equal(result.config.output.maxDeltaChain, 3);
    assert.equal(result.sources["output.retentionDays"], "session");
    assert.equal(result.sources["output.maxStoreMiB"], "global");
    assert.equal(result.sources["features.prefetch"], "global");
    assert.equal(result.sources["output.maxDeltaChain"], "default");
    assert.deepEqual(result.diagnostics, []);
  });

  it("replaces arrays instead of uniting them", () => {
    const result = resolve({
      projectTrusted: true,
      global: { integration: { mode: "replacement", replaceTools: ["read", "grep"] } },
      session: { integration: { replaceTools: ["bash"] } },
    });
    assert.deepEqual(result.config.integration.replaceTools, ["bash"]);
    assert.equal(result.sources["integration.replaceTools"], "session");
    assert.equal(result.sources["integration.mode"], "global");
  });

  it("merges routing mappings by key, higher layers winning per key", () => {
    const result = resolve({
      projectTrusted: true,
      global: { roles: { routing: { alpha: "worker", beta: "explorer" } } },
      project: { roles: { routing: { beta: "verify", gamma: "orchestrator" } } },
    });
    assert.deepEqual(result.config.roles.routing, { alpha: "worker", beta: "verify", gamma: "orchestrator" });
    assert.equal(result.sources["roles.routing.alpha"], "global");
    assert.equal(result.sources["roles.routing.beta"], "project");
  });

  it("merges the knowledge retrieval flag by precedence like any other feature flag", () => {
    const result = resolve({
      projectTrusted: true,
      global: { features: { knowledgeRetrieval: true } },
      session: { features: { knowledgeRetrieval: false } },
    });
    assert.equal(result.config.features.knowledgeRetrieval, false);
    assert.equal(result.sources["features.knowledgeRetrieval"], "session");
    assert.deepEqual(result.diagnostics, []);
  });

  it("does not mutate layer inputs", () => {
    const global = { integration: { mode: "replacement", replaceTools: ["read"] } };
    const copy = structuredClone(global);
    const config = resolve({ projectTrusted: true, global }).config;
    config.integration.replaceTools.push("grep");
    assert.deepEqual(global, copy);
  });
});

describe("resolveConfig project layer safety", () => {
  it("ignores an untrusted project layer entirely and says so", () => {
    const result = resolve({ projectTrusted: false, project: { output: { retentionDays: 99 } } });
    assert.equal(result.config.output.retentionDays, 7);
    assert.ok(result.diagnostics.some((d) => d.layer === "project" && d.code === "untrusted"));
  });

  it("never lets a project change tool ownership, but still applies its other keys", () => {
    const result = resolve({
      projectTrusted: true,
      project: {
        integration: { mode: "replacement", replaceTools: ["read"] },
        output: { retentionDays: 3 },
      },
    });
    assert.equal(result.config.integration.mode, "replacement");
    assert.deepEqual(result.config.integration.replaceTools, ["read", "edit", "bash"]);
    assert.equal(result.config.output.retentionDays, 3);
    const protectedPaths = result.diagnostics.filter((d) => d.code === "protected").map((d) => d.path).sort();
    assert.deepEqual(protectedPaths, ["integration.mode", "integration.replaceTools"]);
  });

  it("never lets a project enable hideTools (tool ownership), but global/session layers may", () => {
    const project = resolve({
      projectTrusted: true,
      project: { integration: { hideTools: ["grep", "find", "ls"] } },
    });
    assert.deepEqual(project.config.integration.hideTools ?? [], []);
    assert.ok(project.diagnostics.some((d) => d.layer === "project" && d.code === "protected" && d.path === "integration.hideTools"));
    const global = resolve({
      projectTrusted: true,
      global: { integration: { mode: "replacement", replaceTools: ["read"], hideTools: ["grep", "find"] } },
    });
    assert.deepEqual(global.config.integration.hideTools, ["grep", "find"]);
    assert.equal(global.sources["integration.hideTools"], "global");
  });

  it("rejects hideTools outside replacement mode and overlapping an explicit replacement", () => {
    const nonReplacement = resolve({
      projectTrusted: true,
      session: { integration: { mode: "augmented", replaceTools: [], hideTools: ["grep"] } },
    });
    assert.deepEqual(nonReplacement.config.integration.hideTools ?? [], []);
    assert.ok(nonReplacement.diagnostics.some((d) => d.code === "conflict" && d.path.startsWith("integration.hideTools")));
    const overlap = resolve({
      projectTrusted: true,
      session: { integration: { mode: "replacement", replaceTools: ["grep"], hideTools: ["grep", "find"] } },
    });
    assert.deepEqual(overlap.config.integration.hideTools ?? [], []);
    assert.ok(overlap.diagnostics.some((d) => d.code === "conflict" && d.path === "integration.hideTools"));
  });

  it("validates hideTools entries and rejects duplicates", () => {
    assert.equal(validateConfigLayer({ integration: { hideTools: ["ls", "grep"] } }).ok, true);
    assert.equal(validateConfigLayer({ integration: { hideTools: ["read"] } }).ok, false);
    assert.equal(validateConfigLayer({ integration: { hideTools: ["grep", "grep"] } }).ok, false);
    assert.equal(validateConfigLayer({ integration: { hideTools: "grep" } }).ok, false);
  });

  it("lets a project tighten privacy settings but not loosen them", () => {
    const loosen = resolve({
      projectTrusted: true,
      project: {
        output: { retainRaw: true },
        telemetry: { includeSource: true, includePrompts: true },
      },
    });
    assert.equal(loosen.config.output.retainRaw, false);
    assert.equal(loosen.config.telemetry.includeSource, false);
    assert.equal(loosen.config.telemetry.includePrompts, false);
    assert.equal(loosen.diagnostics.filter((d) => d.code === "protected").length, 3);

    const gateArm = resolve({
      projectTrusted: true,
      project: { features: { explore: true, recall: true, outputShaping: true } },
    });
    assert.equal(gateArm.config.features.explore, false);
    assert.equal(gateArm.config.features.recall, false);
    assert.equal(gateArm.config.features.outputShaping, false);
    assert.deepEqual(
      gateArm.diagnostics.filter((d) => d.code === "protected").map((d) => d.path).sort(),
      ["features.explore", "features.outputShaping", "features.recall"],
    );

    const tighten = resolve({
      projectTrusted: true,
      global: { telemetry: { includeSource: true }, output: { retainRaw: true } },
      project: { telemetry: { includeSource: false }, output: { retainRaw: false } },
    });
    assert.equal(tighten.config.telemetry.includeSource, false);
    assert.equal(tighten.config.output.retainRaw, false);
    assert.deepEqual(tighten.diagnostics, []);
  });

  it("lets a project tighten the knowledge retrieval flag but never widen it", () => {
    const widen = resolve({
      projectTrusted: true,
      project: { features: { knowledgeRetrieval: true } },
    });
    assert.equal(widen.config.features.knowledgeRetrieval, false);
    assert.deepEqual(
      widen.diagnostics.filter((d) => d.code === "protected").map((d) => d.path).sort(),
      ["features.knowledgeRetrieval"],
    );

    const tighten = resolve({
      projectTrusted: true,
      global: { features: { knowledgeRetrieval: true } },
      project: { features: { knowledgeRetrieval: false } },
    });
    assert.equal(tighten.config.features.knowledgeRetrieval, false);
    assert.equal(tighten.sources["features.knowledgeRetrieval"], "project");
    assert.deepEqual(tighten.diagnostics, []);
  });

  it("lets a project tighten the planner budgets flag but never widen it", () => {
    const widen = resolve({
      projectTrusted: true,
      project: { features: { plannerBudgets: true } },
    });
    assert.equal(widen.config.features.plannerBudgets, false);
    assert.deepEqual(
      widen.diagnostics.filter((d) => d.code === "protected").map((d) => d.path).sort(),
      ["features.plannerBudgets"],
    );

    const tighten = resolve({
      projectTrusted: true,
      global: { features: { plannerBudgets: true } },
      project: { features: { plannerBudgets: false } },
    });
    assert.equal(tighten.config.features.plannerBudgets, false);
    assert.equal(tighten.sources["features.plannerBudgets"], "project");
    assert.deepEqual(tighten.diagnostics, []);
  });

  it("lets a project tighten the auto-test flag but never widen it", () => {
    const widen = resolve({
      projectTrusted: true,
      project: { features: { autoTest: true } },
    });
    assert.equal(widen.config.features.autoTest, false);
    assert.deepEqual(
      widen.diagnostics.filter((d) => d.code === "protected").map((d) => d.path).sort(),
      ["features.autoTest"],
    );

    const tighten = resolve({
      projectTrusted: true,
      global: { features: { autoTest: true } },
      project: { features: { autoTest: false } },
    });
    assert.equal(tighten.config.features.autoTest, false);
    assert.equal(tighten.sources["features.autoTest"], "project");
    assert.deepEqual(tighten.diagnostics, []);
  });

  it("lets a project tighten the rewrite flag off but never turn it on", () => {
    const tighten = resolve({
      projectTrusted: true,
      project: { features: { rewrite: false } },
    });
    assert.equal(tighten.config.features.rewrite, false);
    assert.equal(tighten.sources["features.rewrite"], "project");
    assert.deepEqual(tighten.diagnostics, []);

    const widen = resolve({
      projectTrusted: true,
      global: { features: { rewrite: false } },
      project: { features: { rewrite: true } },
    });
    assert.equal(widen.config.features.rewrite, false);
    assert.deepEqual(
      widen.diagnostics.filter((d) => d.code === "protected").map((d) => d.path).sort(),
      ["features.rewrite"],
    );
  });

  it("lets a project layer turn search off but never widen it", () => {
    const tighten = resolve({
      projectTrusted: true,
      project: { features: { search: false } },
    });
    assert.equal(tighten.config.features.search, false);
    assert.equal(tighten.sources["features.search"], "project");
    assert.deepEqual(tighten.diagnostics, []);

    const widen = resolve({
      projectTrusted: true,
      global: { features: { search: false } },
      project: { features: { search: true } },
    });
    assert.equal(widen.config.features.search, false);
    assert.deepEqual(
      widen.diagnostics.filter((d) => d.code === "protected").map((d) => d.path).sort(),
      ["features.search"],
    );
  });

  it("lets a project layer only tighten providers.structural to none, never select cie or switch providers", () => {
    // Trusted or not, a project layer may not switch providers: selecting a provider is
    // user/global/session privilege. Repeating the shipped default (now cie) is a no-op.
    const repeatDefault = resolve({ projectTrusted: true, project: { providers: { structural: "cie" } } });
    assert.equal(repeatDefault.config.providers.structural, "cie");
    assert.deepEqual(repeatDefault.diagnostics, []);

    // Switching providers at all is not tightening: a project layer may not switch away
    // from an effective `none` back to `cie` either; only tightening to `none` is allowed.
    const swap = resolve({
      projectTrusted: true,
      global: { providers: { structural: "none" } },
      project: { providers: { structural: "cie" } },
    });
    assert.equal(swap.config.providers.structural, "none");
    assert.deepEqual(
      swap.diagnostics.filter((d) => d.code === "protected").map((d) => d.path),
      ["providers.structural"],
    );

    // Tightening to none is allowed, and repeating the effective value is a no-op, not a widening.
    const tighten = resolve({
      projectTrusted: true,
      global: { providers: { structural: "cie" } },
      project: { providers: { structural: "none" } },
    });
    assert.equal(tighten.config.providers.structural, "none");
    assert.equal(tighten.sources["providers.structural"], "project");
    assert.deepEqual(tighten.diagnostics, []);

    const repeat = resolve({
      projectTrusted: true,
      global: { providers: { structural: "cie" } },
      project: { providers: { structural: "cie" } },
    });
    assert.equal(repeat.config.providers.structural, "cie");
    assert.deepEqual(repeat.diagnostics, []);
  });

  it("ignores a cie selection from an untrusted project layer entirely", () => {
    const result = resolve({ projectTrusted: false, project: { providers: { structural: "cie" } } });
    assert.equal(result.config.providers.structural, "cie", "the shipped default, not the ignored project layer");
    assert.ok(result.diagnostics.some((d) => d.layer === "project" && d.code === "untrusted"));
  });

  it("lets a project layer only tighten auto-test policy settings", () => {
    const tighten = resolve({
      projectTrusted: true,
      project: {
        autotest: {
          trigger: "code-and-tests-only",
          scope: "direct",
          skipWhenAllRecyclable: true,
          maxHookMs: 5000,
          noRerunGuidance: false,
        },
      },
    });
    assert.equal(tighten.config.autotest.trigger, "code-and-tests-only");
    assert.equal(tighten.config.autotest.scope, "direct");
    assert.equal(tighten.config.autotest.skipWhenAllRecyclable, true);
    assert.equal(tighten.config.autotest.maxHookMs, 5000);
    assert.equal(tighten.sources["autotest.trigger"], "project");
    assert.deepEqual(tighten.diagnostics, []);

    const widenTrigger = resolve({
      projectTrusted: true,
      global: { autotest: { trigger: "off" } },
      project: { autotest: { trigger: "all-edits" } },
    });
    assert.equal(widenTrigger.config.autotest.trigger, "off");
    assert.ok(
      widenTrigger.diagnostics.some((d) => d.layer === "project" && d.path === "autotest.trigger" && d.code === "protected"),
    );

    const widenScope = resolve({
      projectTrusted: true,
      global: { autotest: { scope: "direct" } },
      project: { autotest: { scope: "transitive" } },
    });
    assert.equal(widenScope.config.autotest.scope, "direct");
    assert.ok(
      widenScope.diagnostics.some((d) => d.layer === "project" && d.path === "autotest.scope" && d.code === "protected"),
    );

    const widenRecycle = resolve({
      projectTrusted: true,
      global: { autotest: { skipWhenAllRecyclable: true } },
      project: { autotest: { skipWhenAllRecyclable: false } },
    });
    assert.equal(widenRecycle.config.autotest.skipWhenAllRecyclable, true);
    assert.ok(
      widenRecycle.diagnostics.some(
        (d) => d.layer === "project" && d.path === "autotest.skipWhenAllRecyclable" && d.code === "protected",
      ),
    );

    const widenBudget = resolve({
      projectTrusted: true,
      global: { autotest: { maxHookMs: 5000 } },
      project: { autotest: { maxHookMs: 10000 } },
    });
    assert.equal(widenBudget.config.autotest.maxHookMs, 5000);
    assert.ok(
      widenBudget.diagnostics.some((d) => d.layer === "project" && d.path === "autotest.maxHookMs" && d.code === "protected"),
    );

    const widenGuidance = resolve({
      projectTrusted: true,
      project: { autotest: { noRerunGuidance: true } },
    });
    assert.equal(widenGuidance.config.autotest.noRerunGuidance, false);
    assert.ok(
      widenGuidance.diagnostics.some(
        (d) => d.layer === "project" && d.path === "autotest.noRerunGuidance" && d.code === "protected",
      ),
    );

    const tightenGuidance = resolve({
      projectTrusted: true,
      global: { autotest: { noRerunGuidance: true } },
      project: { autotest: { noRerunGuidance: false } },
    });
    assert.equal(tightenGuidance.config.autotest.noRerunGuidance, false);
    assert.equal(tightenGuidance.sources["autotest.noRerunGuidance"], "project");
    assert.deepEqual(tightenGuidance.diagnostics, []);
  });

  it("lets a session layer enable the auto-test flag without a restart", () => {
    const before = resolve().config;
    const result = resolve({
      projectTrusted: true,
      session: { features: { autoTest: true } },
    });
    assert.equal(result.config.features.autoTest, true);
    assert.equal(result.sources["features.autoTest"], "session");
    assert.deepEqual(result.diagnostics, []);
    assert.deepEqual(restartRequired(before, result.config), []);
  });

  it("lets a session layer enable the knowledge retrieval flag without a restart", () => {
    const before = resolve().config;
    const result = resolve({
      projectTrusted: true,
      session: { features: { knowledgeRetrieval: true } },
    });
    assert.equal(result.config.features.knowledgeRetrieval, true);
    assert.equal(result.sources["features.knowledgeRetrieval"], "session");
    assert.deepEqual(result.diagnostics, []);
    assert.deepEqual(restartRequired(before, result.config), []);
  });

  it("lets a session layer turn the gate arms on", () => {
    const result = resolve({
      projectTrusted: true,
      session: { features: { explore: true, recall: true, outputShaping: true } },
    });
    assert.equal(result.config.features.explore, true);
    assert.equal(result.config.features.recall, true);
    assert.equal(result.config.features.outputShaping, true);
    assert.equal(result.sources["features.recall"], "session");
    assert.deepEqual(result.diagnostics, []);
  });

  it("allows the session layer to change ownership and privacy (explicit user intent)", () => {
    const result = resolve({
      projectTrusted: true,
      session: { integration: { mode: "replacement", replaceTools: ["read"] }, output: { retainRaw: true } },
    });
    assert.equal(result.config.integration.mode, "replacement");
    assert.equal(result.config.output.retainRaw, true);
    assert.deepEqual(result.diagnostics, []);
  });
});

describe("resolveConfig invalid and conflicting layers", () => {
  it("ignores an invalid layer as a whole instead of applying part of it", () => {
    const result = resolve({
      projectTrusted: true,
      global: { features: { prefetch: true }, output: { retentionDays: -5 } },
    });
    assert.equal(result.config.features.prefetch, false);
    assert.equal(result.config.output.retentionDays, 7);
    assert.ok(result.diagnostics.some((d) => d.layer === "global" && d.code === "invalid"));
  });

  it("rejects a layer whose replaceTools conflict with a non-replacement mode", () => {
    const result = resolve({
      projectTrusted: true,
      global: { integration: { mode: "augmented", replaceTools: ["read"] }, output: { retentionDays: 20 } },
    });
    assert.deepEqual(result.config.integration.replaceTools, ["read", "edit", "bash"]);
    assert.equal(result.config.output.retentionDays, 7);
    assert.ok(result.diagnostics.some((d) => d.layer === "global" && d.code === "conflict"));
  });

  it("rejects replacement mode without any tool to replace", () => {
    const result = resolve({
      projectTrusted: true,
      session: { integration: { mode: "replacement", replaceTools: [] } },
    });
    assert.equal(result.config.integration.mode, "replacement");
    assert.deepEqual(result.config.integration.replaceTools, ["read", "edit", "bash"]);
    assert.ok(result.diagnostics.some((d) => d.layer === "session" && d.code === "conflict"));
  });

  it("accepts mode and replaceTools set together in one layer", () => {
    const result = resolve({
      projectTrusted: true,
      session: { integration: { mode: "replacement", replaceTools: ["read", "grep", "bash"] } },
    });
    assert.equal(result.config.integration.mode, "replacement");
    assert.deepEqual(result.config.integration.replaceTools, ["read", "grep", "bash"]);
    assert.deepEqual(result.diagnostics, []);
  });

  it("keeps lower valid layers when a higher layer is rejected", () => {
    const result = resolve({
      projectTrusted: true,
      global: { output: { retentionDays: 14 } },
      session: { output: { mode: "aggressive" } },
    });
    assert.equal(result.config.output.retentionDays, 14);
    assert.equal(result.config.output.mode, "safe");
    assert.ok(result.diagnostics.some((d) => d.layer === "session"));
  });

  it("returns the defaults when no layer is given", () => {
    const result = resolve();
    assert.deepEqual(result.config, DEFAULT_CONFIG);
    assert.deepEqual(result.diagnostics, []);
  });
});

describe("restartRequired", () => {
  it("lists startup-only settings that differ", () => {
    const before = resolve().config;
    const after = resolve({
      projectTrusted: true,
      session: { integration: { mode: "augmented", replaceTools: [] } },
    }).config;
    assert.deepEqual(restartRequired(before, after), ["integration.mode", "integration.replaceTools"]);
    const hidden = resolve({
      projectTrusted: true,
      session: { integration: { mode: "replacement", replaceTools: ["read"], hideTools: ["find"] } },
    }).config;
    assert.deepEqual(restartRequired(before, hidden), ["integration.replaceTools", "integration.hideTools"]);
  });

  it("is empty when only live settings differ", () => {
    const before = resolve().config;
    const after = resolve({ projectTrusted: true, session: { output: { mode: "adaptive" } } }).config;
    assert.deepEqual(restartRequired(before, after), []);
  });
});
