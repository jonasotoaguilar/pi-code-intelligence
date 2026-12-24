import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  ARMS,
  SEARCH_ADOPTION_ARMS,
  SEARCH_CIE_ARMS,
  SEARCH_WORKFLOW_ARMS,
  armById,
  armExtensionPaths,
  featureLayerForArm,
} from "../../../../benchmarks/agents/arms.ts";
import { resolveConfig, validateConfigLayer } from "../../../../contracts/config.ts";
import { SUITES, buildPlan } from "../../../../benchmarks/agents/plan.ts";
import { main, type PilotDependencies } from "../../../../benchmarks/agents/runner.ts";
import { createFakeLauncher } from "./support/fake-rpc.ts";

/**
 * Search-adoption experimental arms SB/SG/SX on the S base: separate selectable list, production
 * default feature layer `{}`, arch/workflow selectable without changing any default suite count.
 */

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const MODEL = "example/model";

const EXPECTED_DEFAULT_CELLS: Readonly<Record<string, number>> = {
  agents: 64,
  "non-code": 48,
  repos: 52,
  headroom: 12,
  scale: 18,
  arch: 24,
  hard: 12,
  autotest: 9,
  "autotest-tdd": 24,
  workflow: 8,
};

test("SB/SG/SX/SI are a separate list, never appended to ARMS, with S-base surface; SI suppresses production search", () => {
  assert.deepEqual(
    SEARCH_ADOPTION_ARMS.map((arm) => arm.id),
    ["SB", "SG", "SX", "SI"],
  );
  assert.deepEqual(ARMS.map((arm) => arm.id), ["A", "B", "C", "D"], "gate screen unchanged");
  for (const arm of SEARCH_ADOPTION_ARMS) {
    assert.equal(ARMS.some((c) => c.id === arm.id), false, `${arm.id} out of ARMS`);
    assert.equal(SEARCH_WORKFLOW_ARMS.some((c) => c.id === arm.id), false, `${arm.id} in its own list`);
    assert.equal(armById(arm.id), arm, `${arm.id} resolves by id`);
    if (arm.id === "SI") {
      assert.deepEqual(featureLayerForArm(arm), { features: { search: false } }, "SI suppresses production search only");
    } else {
      assert.deepEqual(featureLayerForArm(arm), {}, `${arm.id} gets production defaults like S/Q`);
      assert.equal(
        (featureLayerForArm(arm) as { features?: unknown }).features,
        undefined,
        `${arm.id} layer is exactly {} (no search:false)`,
      );
    }
    assert.deepEqual(arm.features, armById("S").features, `${arm.id} features match S`);
    assert.deepEqual(arm.integration, armById("S").integration, `${arm.id} keeps S replacement bash`);
    assert.deepEqual(arm.cellEnv, armById("S").cellEnv, `${arm.id} keeps S quiet-tools cellEnv`);
    for (const ext of arm.extensions) {
      assert.ok(existsSync(resolve(PACKAGE_ROOT, ext)), `${ext} exists`);
    }
  }
  const sb = armById("SB");
  assert.deepEqual(sb.tools, armById("S").tools, "SB tool surface is S");
  assert.deepEqual(sb.backendTools, ["search"]);
  assert.ok(sb.extensions.includes("benchmarks/agents/extensions/search-strict-rule.ts"));
  const sg = armById("SG");
  assert.deepEqual(sg.tools, armById("S").tools, "SG tool surface is S");
  assert.deepEqual(sg.backendTools, ["search"]);
  assert.ok(sg.extensions.includes("benchmarks/agents/extensions/bash-discovery-guard.ts"));
  const si = armById("SI");
  assert.deepEqual(si.tools, armById("S").tools, "SI keeps the real search tool name");
  assert.deepEqual(si.backendTools, ["search"]);
  assert.ok(si.tools.includes("search"));
  assert.ok(!si.tools.includes("search_intents"));
  assert.ok(si.extensions.includes("benchmarks/agents/extensions/search-intents.ts"));
  // Ownership recorder still appended for the claiming (integration) arms.
  for (const arm of SEARCH_ADOPTION_ARMS) {
    assert.ok(
      armExtensionPaths(arm, PACKAGE_ROOT, {}).some((p) => p.endsWith("tool-owner.ts")),
      `${arm.id} loads the ownership recorder`,
    );
  }
});

test("default suite cell counts are unchanged with the new arms present", () => {
  for (const [name, expected] of Object.entries(EXPECTED_DEFAULT_CELLS)) {
    const suite = SUITES[name as keyof typeof SUITES];
    assert.ok(suite !== undefined, name);
    const plan = buildPlan({ tasks: suite.tasks, arms: suite.arms, model: MODEL, suite: suite.name });
    assert.equal(plan.cells.length, expected, `${name} default cells`);
  }
  assert.deepEqual(SUITES.workflow.arms.map((a) => a.id), ["A", "S"]);
  assert.deepEqual(SUITES.arch.arms.map((a) => a.id), ["A", "C", "R"]);
});

test("SC: strict rule on the S base with the opt-in CIE provider layer, and only SC writes providers", () => {
  assert.deepEqual(SEARCH_CIE_ARMS.map((a) => a.id), ["SC"], "SC lives in its own list, keeping SEARCH_ADOPTION_ARMS pinned");
  const sc = armById("SC");
  assert.equal(sc, SEARCH_CIE_ARMS[0]);
  assert.equal(sc.label, "product-search-cie-strict");
  // S base surface + SB's strict-rule extension; no CodeGraph index/daemon is required.
  assert.deepEqual(sc.features, armById("S").features);
  assert.deepEqual(sc.integration, armById("S").integration, "SC keeps S replacement bash");
  assert.deepEqual(sc.cellEnv, armById("S").cellEnv, "SC keeps S quiet-tools cellEnv");
  assert.deepEqual(sc.tools, [...armById("S").tools], "SC selects search exactly as S does");
  assert.deepEqual(sc.backendTools, ["search"]);
  assert.deepEqual(sc.extensions, [
    "extensions/index.ts",
    "benchmarks/agents/extensions/search-strict-rule.ts",
  ]);
  assert.deepEqual(sc.extensions, armById("SB").extensions, "SC reuses SB's strict-rule extension");
  assert.equal(sc.requiresCodegraphIndex, undefined, "SC needs no CodeGraph daemon/index for its primary path");
  assert.equal(sc.externalProvider, undefined);
  assert.ok(
    armExtensionPaths(sc, PACKAGE_ROOT, {}).some((p) => p.endsWith("tool-owner.ts")),
    "SC loads the ownership recorder",
  );
  assert.equal(ARMS.some((a) => a.id === "SC"), false, "SC out of ARMS");
  assert.equal(SEARCH_ADOPTION_ARMS.some((a) => a.id === "SC"), false, "SC out of SEARCH_ADOPTION_ARMS");
  assert.equal(SEARCH_WORKFLOW_ARMS.some((a) => a.id === "SC"), false, "SC out of SEARCH_WORKFLOW_ARMS");
  // The global bench layer opts into the CIE structural provider; nothing else changes.
  const layer = featureLayerForArm(sc);
  assert.deepEqual(layer, { providers: { structural: "cie" } }, "SC layer is exactly the CIE provider opt-in");
  assert.deepEqual(validateConfigLayer(layer), { ok: true, layer }, "ConfigLayer permits providers.structural=cie");
  const resolved = resolveConfig({ global: layer, projectTrusted: true });
  assert.equal(resolved.config.providers.structural, "cie");
  assert.equal(resolved.config.providers.textual, "ripgrep", "textual provider stays the shipped default");
  assert.equal(resolved.config.features.search, true, "production search stays on (unlike SI)");
  assert.equal(resolved.diagnostics.length, 0, JSON.stringify(resolved.diagnostics));
  // Every other adoption/product arm keeps its recorded layer byte-for-byte: no providers key.
  for (const other of [armById("S"), armById("Q"), ...SEARCH_ADOPTION_ARMS]) {
    assert.equal(
      (featureLayerForArm(other) as { providers?: unknown }).providers,
      undefined,
      `${other.id} writes no providers section`,
    );
  }
  assert.deepEqual(featureLayerForArm(armById("SB")), {});
  assert.deepEqual(featureLayerForArm(armById("SI")), { features: { search: false } });
});

test("SB/SG/SX are selectable on arch and workflow, and the screening plan sizes correctly", () => {
  for (const name of ["arch", "workflow"] as const) {
    const selectable = SUITES[name].selectableArms ?? [];
    for (const id of ["SB", "SG", "SX", "SI", "SC"]) {
      assert.ok(selectable.some((a) => a.id === id), `${name} selects ${id}`);
    }
  }
  const arch = SUITES.arch;
  const arms = ["A", "S", "SB", "SG", "SX"].map((id) => armById(id as never));
  const plan = buildPlan({ tasks: arch.tasks, arms, model: MODEL, suite: "arch", repetitions: 1 });
  assert.equal(plan.cells.length, 8 * 5, "arch screening: 8 tasks x 5 arms x 1 repetition = 40 cells");
});

function fakeDeps(): PilotDependencies {
  const { launch } = createFakeLauncher({
    prompt: () => [{ type: "agent_settled", aborted: false }],
    stats: () => ({ type: "response", command: "get_session_stats", success: true, data: {} }),
  });
  return {
    now: () => 1_000,
    hostVersion: () => "1.10.0-test",
    prepare: async () => {
      throw new Error("dry run must not prepare a worktree");
    },
    indexPrep: async () => ({ ms: 0 }),
    launch,
    verify: async (task) => ({ passed: true, probe: task.verifier.probe, exitCode: 0, failures: [], output: "" }),
  };
}

test("dry-run screening command plans A,S,SB,SG,SX on arch at 40 cells and launches nothing", async () => {
  const lines: string[] = [];
  const exitCode = await main(
    [
      "--dry-run",
      "--suite",
      "arch",
      "--arms",
      "A,S,SB,SG,SX",
      "--repetitions",
      "1",
      "--max-attempts",
      "40",
      "--budget-usd",
      "5",
      "--model",
      MODEL,
    ],
    { env: {}, deps: fakeDeps(), write: (line) => lines.push(line), writeError: (line) => lines.push(line) },
  );
  const printed = lines.join("\n");
  assert.equal(exitCode, 0, printed);
  assert.ok(printed.includes("8 tasks x 5 arms = 40 cells"), printed);
  for (const id of ["arm SB", "arm SG", "arm SX"]) {
    assert.ok(printed.includes(id), `${id} planned: ${printed}`);
  }

  const workflowLines: string[] = [];
  const workflowExit = await main(
    ["--dry-run", "--suite", "workflow", "--arms", "A,S,SB,SG,SX", "--model", MODEL],
    {
      env: {},
      deps: fakeDeps(),
      write: (line) => workflowLines.push(line),
      writeError: (line) => workflowLines.push(line),
    },
  );
  assert.equal(workflowExit, 0, workflowLines.join("\n"));
  assert.ok(workflowLines.join("\n").includes("4 tasks x 5 arms = 20 cells"), workflowLines.join("\n"));
});

test("dry-run full screening A,S,SB,SG,SX,SI,SC on arch plans 56 cells and launches nothing", async () => {
  const lines: string[] = [];
  const exitCode = await main(
    [
      "--dry-run", "--suite", "arch", "--arms", "A,S,SB,SG,SX,SI,SC", "--repetitions", "1",
      "--max-attempts", "56", "--budget-usd", "5", "--model", MODEL,
    ],
    { env: {}, deps: fakeDeps(), write: (line) => lines.push(line), writeError: (line) => lines.push(line) },
  );
  const printed = lines.join("\n");
  assert.equal(exitCode, 0, printed);
  assert.ok(printed.includes("8 tasks x 7 arms = 56 cells"), printed);
  assert.ok(printed.includes("arm SC (product-search-cie-strict)"), printed);

  const workflowLines: string[] = [];
  const workflowExit = await main(
    ["--dry-run", "--suite", "workflow", "--arms", "A,S,SB,SC", "--model", MODEL],
    { env: {}, deps: fakeDeps(), write: (line) => workflowLines.push(line), writeError: (line) => workflowLines.push(line) },
  );
  assert.equal(workflowExit, 0, workflowLines.join("\n"));
  assert.ok(workflowLines.join("\n").includes("4 tasks x 4 arms = 16 cells"), workflowLines.join("\n"));
});

test("no production file is touched by the adoption arms (extensions stay bench-scoped except the package entry)", () => {
  for (const arm of SEARCH_ADOPTION_ARMS) {
    for (const ext of arm.extensions) {
      assert.ok(
        ext === "extensions/index.ts" || ext.startsWith("benchmarks/agents/extensions/"),
        `${arm.id} extension ${ext} is package entry or bench-scoped`,
      );
    }
  }
  const readme = readFileSync(resolve(PACKAGE_ROOT, "benchmarks/agents/README.md"), "utf8");
  assert.ok(readme.includes("--arms A,S,SB,SG,SX,SI,SC"), "README carries the screening command");
  assert.ok(readme.includes("bash_exploring"), "README documents the SX alias");
  assert.ok(readme.includes("search({query:"), "README documents SI command bridges on search");
  assert.ok(readme.includes("product-search-cie-strict"), "README names the SC arm");
  assert.ok(readme.includes('{providers:{structural:"cie"}}'), "README documents the SC layer");
  assert.ok(readme.includes("no CodeGraph daemon"), "README states SC needs no CodeGraph daemon");
  assert.ok(readme.includes("8 tasks x 7 arms = 56 cells"), "README prints the full-screen cell count");
});
