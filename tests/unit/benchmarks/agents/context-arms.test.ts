import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import {
  ARMS,
  BASELINE_PACKAGE_COMMIT,
  CONTEXT_COMPARISON_ARMS,
  CONTEXT_ENGINE_ARMS,
  PRODUCT_SEARCH,
  SEARCH_ADOPTION_ARMS,
  SEARCH_CIE_ARMS,
  SEARCH_WORKFLOW_ARMS,
  agentConfigHashForArm,
  armById,
  armExtensionPaths,
  featureLayerForArm,
} from "../../../../benchmarks/agents/arms.ts";
import { TASKS } from "../../../../benchmarks/agents/corpus/tasks.ts";
import { extractMetrics } from "../../../../benchmarks/agents/metrics.ts";
import { TOOL_OWNER_FILE, TOOL_OWNER_RECORD_VERSION } from "../../../../benchmarks/agents/ownership.ts";
import { SUITES, buildPlan } from "../../../../benchmarks/agents/plan.ts";
import { buildReport } from "../../../../benchmarks/agents/report.ts";
import { main, runPilot, validateBaselinePackageRoot, type PilotDependencies } from "../../../../benchmarks/agents/runner.ts";
import type { RpcRecord } from "../../../../benchmarks/agents/rpc.ts";
import type { AgentTask, CellResult } from "../../../../benchmarks/agents/types.ts";
import { resolveConfig, validateConfigLayer } from "../../../../contracts/config.ts";
import { createFakeLauncher } from "./support/fake-rpc.ts";

/**
 * Context Engine live-benchmark arms (S0 baseline package, S HEAD defaults, CE gates on HEAD):
 * bench-only definitions, baseline-root fail-closed resolution, per-arm isolated config,
 * trust alignment, adoption metrics and dry-run planning. No network, model or live process.
 */

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const MODEL = "example/model";
const HEAD_PACKAGE_EXTENSION = resolve(PACKAGE_ROOT, "extensions", "index.ts");

function tempDir(t: TestContext, prefix: string): string {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function fakeBaselineRoot(t: TestContext): string {
  const root = tempDir(t, "pi-bench-baseline-fake-");
  mkdirSync(join(root, "extensions"), { recursive: true });
  writeFileSync(join(root, "extensions", "index.ts"), "// fake baseline entry\n");
  return root;
}

function gitCommit(directory: string): string {
  const git = (args: readonly string[]) =>
    execFileSync("git", args, { cwd: directory, encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } });
  git(["init", "-q"]);
  writeFileSync(join(directory, "file.txt"), "x\n");
  git(["add", "file.txt"]);
  git(["-c", "user.name=bench-test", "-c", "user.email=bench@example.invalid", "commit", "-qm", "fake"]);
  return git(["rev-parse", "HEAD"]).trim();
}

test("S0/S/CE are a separate comparison list on the exact S surface; existing arms and defaults are unchanged", () => {
  assert.deepEqual(CONTEXT_ENGINE_ARMS.map((a) => a.id), ["S0", "CE", "CF"]);
  assert.deepEqual(CONTEXT_COMPARISON_ARMS.map((a) => a.id), ["S0", "S", "CE", "CF"]);
  assert.equal(armById("S"), PRODUCT_SEARCH, "S is the existing shipped-defaults arm, reused identically");
  assert.equal(CONTEXT_COMPARISON_ARMS[1], PRODUCT_SEARCH);
  assert.deepEqual(ARMS.map((a) => a.id), ["A", "B", "C", "D"], "gate screen unchanged");
  for (const list of [SEARCH_ADOPTION_ARMS, SEARCH_CIE_ARMS, SEARCH_WORKFLOW_ARMS]) {
    assert.equal(list.some((a) => a.id === "S0" || a.id === "CE" || a.id === "CF"), false, "context arms live in their own list");
  }
  const s = armById("S");
  for (const id of ["S0", "CE"] as const) {
    const arm = armById(id);
    assert.deepEqual(arm.tools, s.tools, `${id} keeps the S tool surface`);
    assert.deepEqual(arm.backendTools, s.backendTools);
    assert.deepEqual(arm.integration, s.integration, `${id} keeps S replacement of bash`);
    assert.deepEqual(arm.cellEnv, s.cellEnv, `${id} keeps the quiet-tools cellEnv`);
    assert.equal(arm.promptsEnabled, undefined, `${id} does not turn the prompt layer on`);
  }
  const s0 = armById("S0");
  assert.equal(s0.baselinePackage?.commit, BASELINE_PACKAGE_COMMIT);
  assert.equal(BASELINE_PACKAGE_COMMIT, "4f48aec221d2df4c568a6f599248420064c87cd918bdeba81a072d2bf333c39b");
  assert.deepEqual(s0.features, { explore: false, recall: false, outputShaping: false });
  const ce = armById("CE");
  assert.deepEqual(ce.features, {
    explore: false,
    recall: false,
    outputShaping: false,
    plannerBudgets: true,
    projectContext: true,
    staticAnalysis: true,
    memoryContext: false,
    handoffContext: false,
  });
  for (const arm of [s0, ce]) {
    assert.deepEqual(arm.extensions, ["extensions/index.ts"], `${arm.id} loads only the package entry`);
  }
  const cf = armById("CF");
  assert.deepEqual(cf.features, {
    explore: false,
    recall: false,
    outputShaping: false,
    plannerBudgets: true,
    projectContext: true,
    staticAnalysis: true,
    contextReuse: true,
    fieldedLexical: true,
    repositoryActivity: true,
    testIntelligence: true,
    verificationContext: true,
    semanticIntelligence: true,
    memoryContext: false,
    handoffContext: false,
  });
  assert.deepEqual(cf.tools, [...s.tools, "activity_search", "activity_get"], "CF adds only the experimental activity tools to the S surface");
  assert.deepEqual(cf.backendTools, ["search", "activity_search", "activity_get"], "activity calls reach the local commit-index backend");
  assert.deepEqual(cf.integration, s.integration, "CF keeps S replacement of bash");
  assert.deepEqual(cf.cellEnv, s.cellEnv, "CF keeps the quiet-tools cellEnv");
  assert.equal(cf.baselinePackage, undefined, "CF runs on HEAD like CE, never the baseline package");
  assert.deepEqual(cf.extensions, ["extensions/index.ts"], "CF loads only the package entry; activity tools register from the package itself gate-on");
  // Default plans keep their recorded numbers; workflow defaults stay A,S.
  assert.deepEqual(SUITES.workflow.arms.map((a) => a.id), ["A", "S"]);
  const expected: Readonly<Record<string, number>> = {
    agents: 64, "non-code": 48, repos: 52, headroom: 12, scale: 18, arch: 24, hard: 12, autotest: 9, "autotest-tdd": 24, workflow: 8,
  };
  for (const [name, cells] of Object.entries(expected)) {
    const suite = SUITES[name as keyof typeof SUITES];
    assert.ok(suite, name);
    assert.equal(buildPlan({ tasks: suite.tasks, arms: suite.arms, model: MODEL, suite: suite.name }).cells.length, cells, `${name} default cells`);
  }
  const selectable = SUITES.workflow.selectableArms ?? [];
  assert.ok(selectable.some((a) => a.id === "S0") && selectable.some((a) => a.id === "CE") && selectable.some((a) => a.id === "CF"), "workflow selects S0, CE and CF");
  assert.ok(!selectable.some((a) => a.id === "S" && selectable.filter((b) => b.id === "S").length > 1), "no duplicated S selectable entry");
});

test("CE writes exactly the intended gates with memory off; CF extends them with reuse/lexical/activity; S0 and S write the shipped-default layer {}", () => {
  assert.deepEqual(featureLayerForArm(armById("S0")), {}, "S0 layer is {} so the baseline package's own defaults apply");
  assert.deepEqual(featureLayerForArm(armById("S")), {}, "S layer unchanged");
  const ceLayer = featureLayerForArm(armById("CE"));
  assert.deepEqual(ceLayer, {
    features: {
      plannerBudgets: true,
      projectContext: true,
      staticAnalysis: true,
      memoryContext: false,
      handoffContext: false,
    },
  });
  assert.deepEqual(validateConfigLayer(ceLayer), { ok: true, layer: ceLayer });
  const resolved = resolveConfig({ global: ceLayer, projectTrusted: true });
  assert.equal(resolved.config.features.plannerBudgets, true);
  assert.equal(resolved.config.features.projectContext, true);
  assert.equal(resolved.config.features.staticAnalysis, true);
  assert.equal(resolved.config.features.memoryContext, false);
  assert.equal(resolved.config.features.handoffContext, false, "no host bundle seam in the runner, so handoff stays off honestly");
  assert.equal(resolved.config.features.search, true, "search stays the shipped default");
  assert.equal(resolved.diagnostics.length, 0, JSON.stringify(resolved.diagnostics));
  const cfLayer = featureLayerForArm(armById("CF"));
  assert.deepEqual(cfLayer, {
    features: {
      plannerBudgets: true,
      projectContext: true,
      staticAnalysis: true,
      contextReuse: true,
      fieldedLexical: true,
      repositoryActivity: true,
      testIntelligence: true,
      verificationContext: true,
      semanticIntelligence: true,
      memoryContext: false,
      handoffContext: false,
    },
  });
  assert.deepEqual(validateConfigLayer(cfLayer), { ok: true, layer: cfLayer });
  const cfResolved = resolveConfig({ global: cfLayer, projectTrusted: true });
  assert.equal(cfResolved.config.features.contextReuse, true);
  assert.equal(cfResolved.config.features.fieldedLexical, true);
  assert.equal(cfResolved.config.features.repositoryActivity, true, "gate on: the package registers activity_search/activity_get at session_start");
  assert.equal(cfResolved.config.features.testIntelligence, true, "CF only: bench layer turns the ADR-0020 gate on; shipped default stays off");
  assert.equal(cfResolved.config.features.verificationContext, true, "CF only: bench layer turns the ADR-0021 gate on; shipped default stays off");
  assert.equal(cfResolved.config.features.semanticIntelligence, true, "CF only: bench layer turns the ADR-0022 gate on; shipped default stays off");
  assert.equal(cfResolved.config.features.memoryContext, false, "no host memory client seam in the runner, so memory stays off honestly");
  assert.equal(cfResolved.config.features.handoffContext, false, "no host bundle seam in the runner, so handoff stays off honestly");
  assert.equal(cfResolved.config.features.search, true, "search stays the shipped default");
  assert.equal(cfResolved.diagnostics.length, 0, JSON.stringify(cfResolved.diagnostics));
  // Prior arms keep byte-identical layers.
  assert.deepEqual(featureLayerForArm(armById("A")), {
    features: { search: false, explore: false, recall: false, outputShaping: false },
    integration: { mode: "augmented", replaceTools: [] },
  });
});

test("agent config hashes are deterministic, and S0 hashes exactly like S (same {} layer)", () => {
  assert.equal(agentConfigHashForArm(armById("S0")), agentConfigHashForArm(armById("S")));
  assert.notEqual(agentConfigHashForArm(armById("CE")), agentConfigHashForArm(armById("S")));
  assert.notEqual(agentConfigHashForArm(armById("CF")), agentConfigHashForArm(armById("CE")), "CF's wider layer hashes differently from CE");
  assert.notEqual(agentConfigHashForArm(armById("CF")), agentConfigHashForArm(armById("S")));
  assert.match(agentConfigHashForArm(armById("CE")), /^[0-9a-f]{64}$/);
  assert.equal(agentConfigHashForArm(armById("CE")), agentConfigHashForArm(armById("CE")));
});

test("S0 extension paths resolve the package entry from the baseline root, the recorder from HEAD, and fail without a root", () => {
  const fake = "/tmp/pi-bench-fake-baseline-root";
  const paths = armExtensionPaths(armById("S0"), PACKAGE_ROOT, {}, fake);
  assert.ok(paths.includes(`${fake}/extensions/index.ts`), paths.join(","));
  assert.ok(!paths.includes(HEAD_PACKAGE_EXTENSION), "S0 never silently resolves HEAD extensions/index.ts");
  assert.ok(paths.some((p) => p.endsWith("benchmarks/agents/extensions/tool-owner.ts")), "recorder is bench harness, resolved from HEAD");
  assert.throws(() => armExtensionPaths(armById("S0"), PACKAGE_ROOT, {}), /baseline package root/i);
  assert.throws(() => armExtensionPaths(armById("S0"), PACKAGE_ROOT, {}, ""), /baseline package root/i);
  // HEAD arms keep their recorded resolution.
  assert.ok(armExtensionPaths(armById("S"), PACKAGE_ROOT, {}).includes(HEAD_PACKAGE_EXTENSION));
  assert.ok(armExtensionPaths(armById("CE"), PACKAGE_ROOT, {}).includes(HEAD_PACKAGE_EXTENSION));
  assert.ok(armExtensionPaths(armById("CF"), PACKAGE_ROOT, {}).includes(HEAD_PACKAGE_EXTENSION), "CF resolves the package entry from HEAD like CE");
});

test("validateBaselinePackageRoot fails closed on missing/invalid roots and on a wrong git commit", (t) => {
  assert.throws(() => validateBaselinePackageRoot(undefined), /baseline package root/i);
  assert.throws(() => validateBaselinePackageRoot(""), /baseline package root/i);
  const empty = tempDir(t, "pi-bench-baseline-empty-");
  assert.throws(() => validateBaselinePackageRoot(empty), /extensions\/index\.ts/);
  const fake = fakeBaselineRoot(t);
  const ok = validateBaselinePackageRoot(fake);
  assert.equal(ok.extensionPath, join(resolve(fake), "extensions", "index.ts"));
  assert.equal(ok.commit, "unknown", "a non-git fake root records an unverified commit instead of inventing one");

  const repo = tempDir(t, "pi-bench-baseline-git-");
  const actual = gitCommit(repo);
  mkdirSync(join(repo, "extensions"), { recursive: true });
  writeFileSync(join(repo, "extensions", "index.ts"), "// entry\n");
  assert.throws(() => validateBaselinePackageRoot(repo), new RegExp(actual));
  const matched = validateBaselinePackageRoot(repo, actual);
  assert.equal(matched.commit, actual);
});

/* ---------------- runner integration (fake RPC host, no live process) ---------------- */

function task(): AgentTask {
  const found = TASKS.find((c) => c.taskClass === "structural-edit");
  assert.ok(found);
  return found;
}

function promptRecords(): readonly RpcRecord[] {
  return [
    { type: "turn_start" },
    {
      type: "message_end",
      message: {
        role: "assistant",
        content: [],
        usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { total: 0.001 } },
      },
    },
    { type: "agent_settled", aborted: false },
  ];
}

function ownerRecordFor(armId: string, baselineRoot?: string): unknown {
  const path = armId === "S0" ? join(resolve(baselineRoot ?? ""), "extensions", "index.ts") : HEAD_PACKAGE_EXTENSION;
  return {
    version: TOOL_OWNER_RECORD_VERSION,
    tools: ["read", "grep", "edit", "bash"].map((name) => ({ name, path })),
  };
}

function harness(baselineRoot?: string) {
  const { launch, launches } = createFakeLauncher({
    prompt: () => promptRecords(),
    stats: () => ({
      type: "response",
      command: "get_session_stats",
      success: true,
      data: { tokens: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, total: 15 }, cost: 0.001 },
    }),
  });
  const deps: PilotDependencies = {
    now: () => 1_000,
    hostVersion: () => "test-host",
    prepare: async (cell) => {
      const root = mkdtempSync(join(tmpdir(), "pi-bench-context-"));
      const worktree = join(root, "worktree");
      const agentDir = join(root, "agent");
      mkdirSync(worktree, { recursive: true });
      mkdirSync(agentDir, { recursive: true });
      writeFileSync(join(agentDir, TOOL_OWNER_FILE), `${JSON.stringify(ownerRecordFor(cell.arm.id, baselineRoot))}\n`);
      return { worktree, agentDir, fixtureCommit: "f".repeat(40), cleanup: () => rmSync(root, { recursive: true, force: true }) };
    },
    indexPrep: async () => ({ ms: 0 }),
    launch,
    packageCommit: () => "b".repeat(40),
    verify: async (verifiedTask) => ({ passed: true, probe: verifiedTask.verifier.probe, exitCode: 0, failures: [], output: "" }),
  };
  return { deps, launches };
}

test("runPilot: S0 launches from the baseline root and CE from HEAD, both trusted, with manifest hashes recorded", async (t) => {
  const fake = fakeBaselineRoot(t);
  const { deps, launches } = harness(fake);
  const outDir = tempDir(t, "pi-bench-context-out-");
  const plan = buildPlan({ tasks: [task()], arms: [armById("S0"), armById("CE")], model: MODEL, suite: "workflow" });
  const summary = await runPilot(
    { plan, maxAttempts: 2, outDir, env: {}, baselinePackageRoot: fake, approveWorkspaces: true },
    deps,
  );
  assert.equal(summary.cells.length, 2, JSON.stringify(summary.cells.map((c) => c.errors)));
  assert.equal(launches.length, 2, "both cells launched through the fake host");
  const byArm = new Map(launches.map((l) => [l.launch.args[l.launch.args.indexOf("--agent-dir") + 1], l]));
  void byArm;
  for (const launched of launches) {
    assert.ok(launched.launch.args.includes("--approve"), "trust aligned across arms via --approve-workspaces");
  }
  const extensionsOf = (index: number) =>
    launches[index]?.launch.args.flatMap((arg, i) => (arg === "-e" ? [launches[index]?.launch.args[i + 1]] : [])) ?? [];
  const s0Launch = launches.find((l) => extensionsOf(launches.indexOf(l)).some((p) => p?.startsWith(resolve(fake))));
  const ceLaunch = launches.find((l) => extensionsOf(launches.indexOf(l)).includes(HEAD_PACKAGE_EXTENSION));
  assert.ok(s0Launch, "S0 launched with the baseline extension");
  assert.ok(ceLaunch, "CE launched with the HEAD extension");
  const ceConfig = ceLaunch.agentConfig as { features?: Record<string, boolean> };
  assert.deepEqual(ceConfig.features, {
    plannerBudgets: true, projectContext: true, staticAnalysis: true, memoryContext: false, handoffContext: false,
  });
  const s0Cell = summary.cells.find((c) => c.armId === "S0");
  const ceCell = summary.cells.find((c) => c.armId === "CE");
  assert.equal(s0Cell?.packageSource, "baseline");
  assert.equal(s0Cell?.packageRoot, resolve(fake));
  assert.equal(s0Cell?.configHash, agentConfigHashForArm(armById("S0")));
  assert.equal(ceCell?.packageSource, "head");
  assert.equal(ceCell?.configHash, agentConfigHashForArm(armById("CE")));
  assert.equal(s0Cell?.outcome, "verified-pass", JSON.stringify(s0Cell?.errors));
  assert.equal(ceCell?.outcome, "verified-pass", JSON.stringify(ceCell?.errors));

  const aggregate = JSON.parse(readFileSync(join(outDir, "aggregate.json"), "utf8")) as {
    armManifest?: Array<Record<string, unknown>>;
  };
  assert.ok(Array.isArray(aggregate.armManifest), "aggregate carries the arm manifest");
  const manifest = new Map((aggregate.armManifest ?? []).map((m) => [m["armId"], m]));
  assert.equal(manifest.get("S0")?.["packageSource"], "baseline");
  assert.equal(manifest.get("S0")?.["packageRoot"], resolve(fake));
  assert.equal(manifest.get("S0")?.["expectedCommit"], BASELINE_PACKAGE_COMMIT);
  assert.equal(manifest.get("S0")?.["trustedWorkspace"], true);
  assert.equal(manifest.get("CE")?.["configHash"], agentConfigHashForArm(armById("CE")));
  assert.match(String(manifest.get("CE")?.["deviation"] ?? ""), /handoffContext off/);
  assert.match(String(manifest.get("S0")?.["deviation"] ?? ""), /never.*HEAD|baseline/i);
});

test("runPilot: S0 without a baseline root is an error cell and launches nothing (never HEAD)", async (t) => {
  const { deps, launches } = harness();
  const outDir = tempDir(t, "pi-bench-context-out-");
  const plan = buildPlan({ tasks: [task()], arms: [armById("S0")], model: MODEL, suite: "workflow" });
  const summary = await runPilot({ plan, maxAttempts: 1, outDir, env: {} }, deps);
  assert.equal(launches.length, 0, "fail closed: no host launched for S0");
  assert.equal(summary.cells[0]?.outcome, "error");
  assert.match(summary.cells[0]?.errors.join("\n") ?? "", /baseline package root/i);
});

test("runPilot: CF launches from HEAD with the activity tools in --tools and the full gate layer recorded", async (t) => {
  const { deps, launches } = harness();
  const outDir = tempDir(t, "pi-bench-context-cf-out-");
  const plan = buildPlan({ tasks: [task()], arms: [armById("CF")], model: MODEL, suite: "workflow" });
  const summary = await runPilot({ plan, maxAttempts: 1, outDir, env: {}, approveWorkspaces: true }, deps);
  assert.equal(summary.cells.length, 1, JSON.stringify(summary.cells.map((c) => c.errors)));
  assert.equal(launches.length, 1, "CF launched through the fake host");
  const launched = launches[0];
  assert.ok(launched);
  const toolsArg = launched.launch.args[launched.launch.args.indexOf("--tools") + 1] ?? "";
  assert.ok(toolsArg.split(",").includes("activity_search") && toolsArg.split(",").includes("activity_get"), "--tools allowlists the experimental activity tools so the host does not drop them");
  assert.ok(toolsArg.split(",").includes("search"), "CF keeps search selected");
  assert.ok(launched.launch.args.includes("--approve"), "trust aligned via --approve-workspaces");
  assert.deepEqual((launched.agentConfig as { features?: Record<string, boolean> }).features, {
    plannerBudgets: true, projectContext: true, staticAnalysis: true,
    contextReuse: true, fieldedLexical: true, repositoryActivity: true,
    testIntelligence: true, verificationContext: true, semanticIntelligence: true,
    memoryContext: false, handoffContext: false,
  });
  const cfCell = summary.cells[0];
  assert.equal(cfCell?.packageSource, "head");
  assert.equal(cfCell?.configHash, agentConfigHashForArm(armById("CF")));
  assert.equal(cfCell?.outcome, "verified-pass", JSON.stringify(cfCell?.errors));
  const aggregate = JSON.parse(readFileSync(join(outDir, "aggregate.json"), "utf8")) as {
    armManifest?: Array<Record<string, unknown>>;
  };
  const manifest = new Map((aggregate.armManifest ?? []).map((m) => [m["armId"], m]));
  assert.equal(manifest.get("CF")?.["packageSource"], "head");
  assert.equal(manifest.get("CF")?.["configHash"], agentConfigHashForArm(armById("CF")));
  assert.match(String(manifest.get("CF")?.["deviation"] ?? ""), /contextReuse/);
  assert.match(String(manifest.get("CF")?.["deviation"] ?? ""), /repositoryActivity/);
  assert.match(String(manifest.get("CF")?.["deviation"] ?? ""), /handoffContext off/);
});

function dryDeps() {
  const { launch, launches } = createFakeLauncher({ prompt: () => promptRecords(), stats: () => undefined });
  const deps: PilotDependencies = {
    now: () => 1_000,
    hostVersion: () => "test-host",
    prepare: async () => { throw new Error("dry run must not prepare"); },
    indexPrep: async () => ({ ms: 0 }),
    launch,
    verify: async (task) => ({ passed: true, probe: task.verifier.probe, exitCode: 0, failures: [], output: "" }),
  };
  return { deps, launches };
}

test("dry-run workflow S0,S,CE with a baseline root prints 12 cells, trust alignment and gate lines, launching nothing", async (t) => {
  const fake = fakeBaselineRoot(t);
  const { deps, launches } = dryDeps();
  const lines: string[] = [];
  const exit = await main(
    ["--dry-run", "--suite", "workflow", "--arms", "S0,S,CE", "--baseline-package-root", fake, "--approve-workspaces",
     "--model", MODEL, "--provider", "example-provider", "--thinking", "high", "--repetitions", "1",
     "--max-attempts", "12", "--budget-usd", "0.25"],
    { env: {}, deps, write: (l) => lines.push(l), writeError: (l) => lines.push(l) },
  );
  const printed = lines.join("\n");
  assert.equal(exit, 0, printed);
  assert.equal(launches.length, 0);
  assert.ok(printed.includes("4 tasks x 3 arms = 12 cells"), printed);
  for (const id of ["arm S0", "arm S ", "arm CE"]) assert.ok(printed.includes(id), `${id}: ${printed}`);
  assert.ok(printed.includes(resolve(fake)), `baseline root printed: ${printed}`);
  assert.ok(printed.includes("plannerBudgets"), printed);
  assert.ok(/trust|approve/i.test(printed), printed);
  assert.ok(printed.includes("dry run: no process was started"), printed);
});

test("dry-run workflow S0,S,CE,CF with a baseline root prints 16 cells and the CF gate/activity lines, launching nothing", async (t) => {
  const fake = fakeBaselineRoot(t);
  const { deps, launches } = dryDeps();
  const lines: string[] = [];
  const exit = await main(
    ["--dry-run", "--suite", "workflow", "--arms", "S0,S,CE,CF", "--baseline-package-root", fake, "--approve-workspaces",
     "--model", MODEL, "--provider", "example-provider", "--thinking", "high", "--repetitions", "1",
     "--max-attempts", "16", "--budget-usd", "0.25"],
    { env: {}, deps, write: (l) => lines.push(l), writeError: (l) => lines.push(l) },
  );
  const printed = lines.join("\n");
  assert.equal(exit, 0, printed);
  assert.equal(launches.length, 0, "dry run launches nothing");
  assert.ok(printed.includes("4 tasks x 4 arms = 16 cells"), printed);
  assert.ok(printed.includes("estimated attempts: 16"), printed);
  assert.ok(printed.includes("arm CF"), printed);
  assert.ok(printed.includes("contextReuse on"), printed);
  assert.ok(printed.includes("fieldedLexical on"), printed);
  assert.ok(printed.includes("repositoryActivity on"), printed);
  assert.ok(printed.includes("activity_search"), printed);
  assert.ok(printed.includes("dry run: no process was started"), printed);
});

test("dry-run without a baseline root names the blocker (never silent HEAD); a live run without it is refused before launch", async (t) => {
  const { deps, launches } = dryDeps();
  const lines: string[] = [];
  const dryExit = await main(
    ["--dry-run", "--suite", "workflow", "--arms", "S0,S,CE", "--model", MODEL],
    { env: {}, deps, write: (l) => lines.push(l), writeError: (l) => lines.push(l) },
  );
  const printed = lines.join("\n");
  assert.equal(dryExit, 0, printed);
  assert.ok(printed.includes("--baseline-package-root"), printed);
  assert.ok(/never|required|needs/i.test(printed), printed);
  assert.equal(launches.length, 0);

  const liveLines: string[] = [];
  const liveExit = await main(
    ["--suite", "workflow", "--arms", "S0,S,CE", "--model", MODEL, "--max-attempts", "12", "--budget-usd", "0.25",
     "--out", tempDir(t, "pi-bench-context-live-")],
    { env: { PI_CI_PILOT_APPROVED: "1" }, deps, write: (l) => liveLines.push(l), writeError: (l) => liveLines.push(l) },
  );
  assert.equal(liveExit, 2, liveLines.join("\n"));
  assert.equal(launches.length, 0, "live refusal launches nothing");
  assert.ok(liveLines.join("\n").includes("--baseline-package-root"), liveLines.join("\n"));
});

test("a provided but invalid baseline root is refused even on a dry run", async (t) => {
  const empty = tempDir(t, "pi-bench-baseline-empty-");
  const { deps, launches } = dryDeps();
  const lines: string[] = [];
  const exit = await main(
    ["--dry-run", "--suite", "workflow", "--arms", "S0,S,CE", "--baseline-package-root", empty, "--model", MODEL],
    { env: {}, deps, write: (l) => lines.push(l), writeError: (l) => lines.push(l) },
  );
  assert.equal(exit, 2, lines.join("\n"));
  assert.equal(launches.length, 0);
  assert.ok(lines.join("\n").includes("extensions/index.ts"), lines.join("\n"));
});

/* ---------------- adoption metrics ---------------- */

test("extractMetrics records search adoption: resolved/arg/command modes, multi-intent, discovery share, unreported", () => {
  const records = [
    { type: "turn_start", atMs: 1000 },
    { type: "tool_execution_start", toolCallId: "s1", toolName: "search", args: { query: "who calls X, which tests cover X?" }, atMs: 1010 },
    {
      type: "tool_execution_end", toolCallId: "s1", toolName: "search", atMs: 1020, isError: false,
      result: {
        content: [{ type: "text", text: "[search: mode=callers intents=callers+tests]\nbody" }],
        details: { mode: "callers", intents: ["callers", "tests"] },
      },
    },
    { type: "tool_execution_start", toolCallId: "s2", toolName: "search", args: { query: "lit", mode: "text" }, atMs: 1030 },
    {
      type: "tool_execution_end", toolCallId: "s2", toolName: "search", atMs: 1040, isError: false,
      result: { content: [{ type: "text", text: "[search: mode=text]\nbody" }], details: { mode: "text" } },
    },
    { type: "tool_execution_start", toolCallId: "s3", toolName: "search", args: { query: "Y", command: ["symbols", "tests"] }, atMs: 1050 },
    {
      type: "tool_execution_end", toolCallId: "s3", toolName: "search", atMs: 1060, isError: false,
      result: { content: [{ type: "text", text: "[search: mode=related]\nbody" }] },
    },
    { type: "tool_execution_start", toolCallId: "s4", toolName: "search", args: { query: "Z" }, atMs: 1070 },
    {
      type: "tool_execution_end", toolCallId: "s4", toolName: "search", atMs: 1080, isError: false,
      result: { content: [{ type: "text", text: "plain result with no mode header" }] },
    },
    { type: "tool_execution_start", toolCallId: "g1", toolName: "grep", args: { pattern: "X" }, atMs: 1090 },
    { type: "tool_execution_start", toolCallId: "f1", toolName: "find", args: { pattern: "*.ts" }, atMs: 1100 },
    { type: "tool_execution_start", toolCallId: "b1", toolName: "bash", args: { command: "cat src/a.ts" }, atMs: 1110 },
    { type: "tool_execution_start", toolCallId: "b2", toolName: "bash", args: { command: "npm test" }, atMs: 1120 },
  ].map((r) => ({ record: r as never, atMs: r.atMs }));
  const metrics = extractMetrics({ records, startedAtMs: 1000, finishedAtMs: 2000, backendTools: ["search"] });
  const adoption = metrics.searchAdoption;
  assert.ok(adoption, "searchAdoption recorded");
  assert.equal(adoption.searchCalls, 4);
  assert.deepEqual(adoption.searchByResolvedMode, { callers: 1, text: 1, related: 1 });
  assert.deepEqual(adoption.searchByArgMode, { text: 1 });
  assert.deepEqual(adoption.searchByCommand, { symbols: 1, tests: 1 });
  assert.equal(adoption.searchMultiIntentCalls, 2, "resolved intents>1 plus explicit command array>1");
  assert.equal(adoption.searchResolvedUnreported, 1);
  assert.equal(adoption.bashDiscoveryCalls, 1);
  assert.equal(adoption.discoveryCalls, 7, "search 4 + grep + find + bash cat discovery");
  assert.equal(adoption.searchShareOfDiscovery, 4 / 7);
});

test("extractMetrics counts activity_search/activity_get in toolCallsByName and backendCalls without inflating search discovery", () => {
  const records = [
    { type: "turn_start", atMs: 1000 },
    { type: "tool_execution_start", toolCallId: "a1", toolName: "activity_search", args: { query: "token rotation", types: ["commit"] }, atMs: 1010 },
    { type: "tool_execution_end", toolCallId: "a1", toolName: "activity_search", atMs: 1020, isError: false, result: { content: [{ type: "text", text: "Activity search: complete" }] } },
    { type: "tool_execution_start", toolCallId: "a2", toolName: "activity_get", args: { ref: "commit:abc123", view: "summary" }, atMs: 1030 },
    { type: "tool_execution_start", toolCallId: "s1", toolName: "search", args: { query: "X" }, atMs: 1040 },
  ].map((r) => ({ record: r as never, atMs: r.atMs }));
  const metrics = extractMetrics({ records, startedAtMs: 1000, finishedAtMs: 2000, backendTools: ["search", "activity_search", "activity_get"] });
  assert.equal(metrics.toolCallsByName["activity_search"], 1);
  assert.equal(metrics.toolCallsByName["activity_get"], 1);
  assert.equal(metrics.backendCalls, 3, "search plus both activity calls reach a backend");
  assert.deepEqual(metrics.toolSequence, ["activity_search", "activity_get", "search"]);
  const adoption = metrics.searchAdoption;
  assert.ok(adoption);
  assert.equal(adoption.searchCalls, 1);
  assert.equal(adoption.discoveryCalls, 1, "activity calls are counted by name, not folded into the search-discovery denominator");
});

test("buildReport adoption summary aggregates tokens, cost, passes, share and pre-mutation per arm", () => {
  const base = buildReport([
    cellFixture("S", "verified-pass", {
      searchCalls: 3, discoveryCalls: 6, bashDiscoveryCalls: 1,
      byResolvedMode: { callers: 2, text: 1 }, multi: 1, unreported: 0,
    }),
    cellFixture("CE", "verified-pass", {
      searchCalls: 2, discoveryCalls: 2, bashDiscoveryCalls: 0,
      byResolvedMode: { related: 2 }, multi: 0, unreported: 0,
    }),
    cellFixture("CE", "verified-fail", {
      searchCalls: 1, discoveryCalls: 4, bashDiscoveryCalls: 2,
      byResolvedMode: {}, multi: 0, unreported: 1,
    }),
    cellFixture("CF", "verified-pass", {
      searchCalls: 2, discoveryCalls: 3, bashDiscoveryCalls: 0,
      byResolvedMode: { text: 2 }, multi: 0, unreported: 0, activitySearchCalls: 2, activityGetCalls: 1,
    }),
  ]);
  const ce = base.arms.find((a) => a.armId === "CE");
  const s = base.arms.find((a) => a.armId === "S");
  assert.ok(ce?.adoption && s?.adoption);
  assert.equal(s.adoption.searchCalls, 3);
  assert.equal(s.adoption.searchShareOfDiscovery, 0.5);
  assert.equal(s.adoption.turns, 4);
  assert.equal(s.adoption.tokens.input, 100);
  assert.equal(s.adoption.tokens.cacheRead, 40);
  assert.equal(s.adoption.costUsd, 0.01);
  assert.equal(s.adoption.verifiedPass, 1);
  assert.equal(ce.adoption.searchCalls, 3);
  assert.equal(ce.adoption.verifiedPass, 1);
  assert.equal(ce.adoption.preMutationCells, 2);
  assert.equal(ce.adoption.preMutationTokens, 30);
  assert.deepEqual(ce.adoption.searchByResolvedMode, { related: 2 });
  const cf = base.arms.find((a) => a.armId === "CF");
  assert.ok(cf?.adoption);
  assert.equal(cf.adoption.activitySearchCalls, 2, "activity_search summed from toolCallsByName");
  assert.equal(cf.adoption.activityGetCalls, 1);
  assert.equal(s.adoption.activitySearchCalls, 0, "arms without activity tools record zero, never a missing key");
  assert.equal(s.adoption.activityGetCalls, 0);
});

function cellFixture(
  armId: "S" | "CE" | "CF",
  outcome: CellResult["outcome"],
  adoption: { searchCalls: number; discoveryCalls: number; bashDiscoveryCalls: number; byResolvedMode: Record<string, number>; multi: number; unreported: number; activitySearchCalls?: number; activityGetCalls?: number },
): CellResult {
  return {
    runId: `${armId}-fixture`,
    taskId: "fixture-task",
    taskClass: "literal",
    floor: false,
    armId,
    repetition: 0,
    armFeatures: { explore: false, recall: false, outputShaping: false },
    model: MODEL,
    provider: undefined,
    thinking: undefined,
    hostVersion: "test",
    fixtureCommit: "f".repeat(40),
    prompt: "fixture",
    limits: { maxTurns: 10, wallTimeMs: 1000 },
    startedAt: "2026-01-01T00:00:00.000Z",
    finishedAt: "2026-01-01T00:00:00.001Z",
    outcome,
    metrics: {
      turns: 4,
      directToolCalls: adoption.searchCalls,
      nestedToolCalls: 0,
      backendCalls: adoption.searchCalls,
      commandExecutions: 0,
      timeToFirstEditMs: undefined,
      timeToFirstToolMs: undefined,
      wallTimeMs: 1,
      indexPrepMs: 0,
      toolCallsByName: {
        search: adoption.searchCalls,
        ...((adoption.activitySearchCalls ?? 0) > 0 ? { activity_search: adoption.activitySearchCalls ?? 0 } : {}),
        ...((adoption.activityGetCalls ?? 0) > 0 ? { activity_get: adoption.activityGetCalls ?? 0 } : {}),
      },
      toolSequence: [],
      filesRead: [],
      argumentCounts: { reads: { calls: 0, ranges: 0 }, files: { calls: 0, files: 0 }, selectors: { section: 0, key: 0, symbol: 0, pattern: 0, glob: 0 }, commandTokens: {}, commandCd: { calls: 0, first: 0 } },
      usage: { input: 100, output: 10, cacheRead: 40, cacheWrite: 5, reasoning: undefined, total: 155, costUsd: 0.01 },
      usageSource: "session-stats",
      costSource: "session-total",
      cacheHitRatio: undefined,
      searchAdoption: {
        searchCalls: adoption.searchCalls,
        discoveryCalls: adoption.discoveryCalls,
        bashDiscoveryCalls: adoption.bashDiscoveryCalls,
        searchShareOfDiscovery: adoption.discoveryCalls === 0 ? undefined : adoption.searchCalls / adoption.discoveryCalls,
        searchByResolvedMode: adoption.byResolvedMode,
        searchByArgMode: {},
        searchByCommand: {},
        searchMultiIntentCalls: adoption.multi,
        searchResolvedUnreported: adoption.unreported,
      },
      preMutation: {
        timeToFirstSuccessfulMutationMs: 1,
        toolCallsBeforeMutation: 1,
        sourceExposureBytes: 10,
        usage: { input: 15, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: undefined, total: 15, costUsd: 0.001 },
        usageSource: "message-usage",
        costSource: "catalog-estimate",
      },
    },
    verifier: { passed: outcome === "verified-pass", probe: "fixture", exitCode: 0, failures: [], output: "" },
    ownership: { read: "unknown", grep: "unknown", edit: "unknown", bash: "unknown" },
    resultTools: [],
    warmCache: false,
    errors: [],
  } as CellResult;
}
