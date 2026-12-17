import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  ARMS,
  PROMPT_ARMS,
  K_ARMS,
  REPLACEMENT_ARMS,
  SEARCH_WORKFLOW_ARMS,
  armById,
  featureLayerForArm,
} from "../../../../benchmarks/agents/arms.ts";
import { AUTOTEST_ARMS } from "../../../../benchmarks/agents/arms.ts";
import { SUITES, buildPlan } from "../../../../benchmarks/agents/plan.ts";
import { runPilot, type PilotDependencies, type PilotOptions } from "../../../../benchmarks/agents/runner.ts";
import { materializeAutotestFixture } from "../../../../benchmarks/agents/corpus/autotest/workspace.ts";
import { TOOL_OWNER_FILE, TOOL_OWNER_RECORD_VERSION } from "../../../../benchmarks/agents/ownership.ts";
import { resolveConfig } from "../../../../contracts/config.ts";
import { registerCodeIntelligence } from "../../../../lib/pi/index.ts";
import { QUIET_TOOLS_DISABLED, QUIET_TOOLS_ENV } from "../../../../lib/pi/compat/replacement-gate.ts";
import { createFakeHost, emit, type FakeHost } from "../../pi/support.ts";
import { createFakeLauncher } from "./support/fake-rpc.ts";
import type { RpcRecord } from "../../../../benchmarks/agents/rpc.ts";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const PACKAGE_EXTENSION = resolve(PACKAGE_ROOT, "extensions", "index.ts");

function settledWithMessage(): readonly RpcRecord[] {
  return [
    { type: "agent_start" },
    { type: "turn_start" },
    { type: "message_end", message: { role: "assistant", content: [] } },
    { type: "agent_end", messages: [], willRetry: false },
    { type: "agent_settled", aborted: false },
  ];
}

test("arm AT keeps arm R's product surface and turns on autoTest in its own layer", () => {
  const replacement = armById("R");
  const at = armById("AT");
  assert.equal(at.label, "replacement-autotest");
  assert.deepEqual(at.tools, replacement.tools);
  assert.deepEqual(at.extensions, replacement.extensions);
  assert.deepEqual(at.backendTools, replacement.backendTools);
  assert.deepEqual(at.integration, replacement.integration);
  assert.deepEqual(at.cellEnv, replacement.cellEnv);
  assert.deepEqual(at.features, { ...replacement.features, autoTest: true });
  assert.equal(at.trustedWorkspace, true, "AT asks the runner for the host's documented project trust");
  assert.equal(replacement.trustedWorkspace, undefined);

  assert.deepEqual(AUTOTEST_ARMS.map((arm) => arm.id), ["AT"]);
  const policyArmIds = new Set(["ATG", "ATD", "ATC"]);
  const existingArms = [
    ...ARMS,
    ...PROMPT_ARMS,
    ...REPLACEMENT_ARMS,
    ...K_ARMS,
    ...SEARCH_WORKFLOW_ARMS.filter((arm) => !policyArmIds.has(arm.id)),
  ];
  const recorded = new Set(existingArms.map((arm) => arm.id));
  assert.equal(recorded.has("AT"), false, "AT stays outside every recorded arm list");
  for (const arm of existingArms) {
    const layer = featureLayerForArm(arm) as { features?: Record<string, unknown> };
    assert.equal("autoTest" in (layer.features ?? {}), false, `${arm.id} keeps its layer byte-identical`);
  }
  assert.equal(armById("AT"), AUTOTEST_ARMS[0]);

  const atLayer = featureLayerForArm(at) as { features?: Record<string, unknown>; integration?: unknown };
  const rLayer = featureLayerForArm(replacement) as { features?: Record<string, unknown>; integration?: unknown };
  assert.equal(atLayer.features?.autoTest, true);
  assert.equal(rLayer.features?.autoTest, undefined, "arm R's configuration layer stays byte-identical");
  assert.equal(
    "autoTest" in (rLayer.features ?? {}),
    false,
    "existing arms never write the autoTest key",
  );
  assert.deepEqual(atLayer.integration, rLayer.integration);

  const atResolved = resolveConfig({ global: featureLayerForArm(at), projectTrusted: false });
  const rResolved = resolveConfig({ global: featureLayerForArm(replacement), projectTrusted: false });
  assert.equal(atResolved.config.features.autoTest, true);
  assert.equal(rResolved.config.features.autoTest, false);
  assert.equal(atResolved.diagnostics.length, 0, JSON.stringify(atResolved.diagnostics));
  assert.equal(rResolved.diagnostics.length, 0, JSON.stringify(rResolved.diagnostics));
});

function runnerHarness(): {
  readonly deps: PilotDependencies;
  readonly launches: ReturnType<typeof createFakeLauncher>["launches"];
} {
  const { launch, launches } = createFakeLauncher({
    prompt: () => settledWithMessage(),
    stats: () => ({ type: "response", command: "get_session_stats", success: true, data: {} }),
  });
  const owned = ["read", "grep", "edit", "bash"].map((name) => ({ name, path: PACKAGE_EXTENSION }));
  const deps: PilotDependencies = {
    now: () => 1_000,
    hostVersion: () => "1.10.0-test",
    prepare: async () => {
      const root = mkdtempSync(join(tmpdir(), "pilot-at-runner-"));
      const worktree = join(root, "worktree");
      const agentDir = join(root, "agent");
      mkdirSync(worktree, { recursive: true });
      mkdirSync(agentDir, { recursive: true });
      writeFileSync(
        join(agentDir, TOOL_OWNER_FILE),
        `${JSON.stringify({ version: TOOL_OWNER_RECORD_VERSION, tools: owned })}\n`,
      );
      return {
        worktree,
        agentDir,
        fixtureCommit: "0123456789abcdef0123456789abcdef01234567",
        cleanup: () => {
          rmSync(root, { recursive: true, force: true });
        },
      };
    },
    indexPrep: async () => ({ ms: 0 }),
    launch,
    verify: async (task) => ({ passed: true, probe: task.verifier.probe, exitCode: 0, failures: [], output: "" }),
  };
  return { deps, launches };
}

test("the runner passes the host's documented --approve flag only to arm AT and writes autoTest true", async (t) => {
  const { deps, launches } = runnerHarness();
  const task = SUITES.autotest.tasks[0];
  assert.ok(task);
  const plan = buildPlan({
    tasks: [task],
    arms: [armById("R"), armById("AT")],
    model: "example/model",
    suite: "autotest",
  });
  const outDir = mkdtempSync(join(tmpdir(), "pilot-at-out-"));
  t.after(() => {
    rmSync(outDir, { recursive: true, force: true });
  });
  const options: PilotOptions = {
    plan,
    maxAttempts: 2,
    outDir,
    env: {},
  };
  const summary = await runPilot(options, deps);
  assert.equal(summary.exitCode, 0);
  assert.equal(launches.length, 2);
  const r = launches.find((launched) => (launched.agentConfig as { features?: { autoTest?: boolean } }).features?.autoTest !== true);
  const at = launches.find((launched) => (launched.agentConfig as { features?: { autoTest?: boolean } }).features?.autoTest === true);
  assert.ok(r, "arm R launched with the shipped autoTest default");
  assert.ok(at, "arm AT launched with autoTest on");
  assert.equal(r.launch.args.includes("--approve"), false, "arm R keeps the host's default trust flow");
  assert.equal(at.launch.args.includes("--approve"), true, "arm AT grants project trust through --approve");
  const rConfig = r.agentConfig as { features?: Record<string, unknown> };
  const atConfig = at.agentConfig as { features?: Record<string, unknown> };
  assert.equal("autoTest" in (rConfig.features ?? {}), false);
  assert.equal(atConfig.features?.autoTest, true);
});

interface RegisteredTool {
  name: string;
  execute: (id: string, params: unknown, signal: unknown, onUpdate: unknown, ctx: unknown) => Promise<Record<string, unknown>>;
}

function textOf(result: Record<string, unknown> | undefined): string {
  const content = result?.["content"];
  if (!Array.isArray(content)) return "";
  return content.map((block) => String((block as { text?: unknown }).text ?? "")).join("\n");
}

test("the autoTest hook actually executes for arm AT inside a bench cell context", async (t) => {
  const previousQuiet = process.env[QUIET_TOOLS_ENV];
  process.env[QUIET_TOOLS_ENV] = QUIET_TOOLS_DISABLED;
  const fixture = await materializeAutotestFixture();
  const root = mkdtempSync(join(tmpdir(), "pilot-at-hook-"));
  t.after(() => {
    if (previousQuiet === undefined) delete process.env[QUIET_TOOLS_ENV];
    else process.env[QUIET_TOOLS_ENV] = previousQuiet;
    fixture.cleanup();
    rmSync(root, { recursive: true, force: true });
  });
  const agentDir = join(root, "agent");
  mkdirSync(join(agentDir, "code-intelligence"), { recursive: true });
  writeFileSync(
    join(agentDir, "code-intelligence", "config.json"),
    `${JSON.stringify({ schemaVersion: 1, ...featureLayerForArm(armById("AT")) }, null, 2)}\n`,
  );

  const host: FakeHost = createFakeHost();
  (host.pi as unknown as { getActiveTools: () => string[] }).getActiveTools = () => [
    "read",
    "grep",
    "bash",
    "edit",
    "write",
    "test_evidence",
  ];
  registerCodeIntelligence(host.pi as never, { agentDir: () => agentDir });
  const ctx = {
    cwd: fixture.root,
    model: { provider: "example", id: "model-default" },
    sessionManager: { getSessionId: () => "session-at", getLeafId: () => "leaf-1" },
    isProjectTrusted: () => true,
  };
  await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
  assert.ok(
    (host.tools as unknown as RegisteredTool[]).some((tool) => tool.name === "test_evidence"),
    "autoTest on registers the retrieval tool",
  );

  const sourcePath = join(fixture.root, "src/discount.mjs");
  const original = readFileSync(sourcePath, "utf8");
  writeFileSync(sourcePath, `${original}\nexport const __benchWriteMarker = 1;\n`);
  const event = {
    type: "tool_result",
    toolName: "write",
    toolCallId: "write-at-1",
    input: { path: "src/discount.mjs", content: "x" },
    content: [{ type: "text", text: "Wrote src/discount.mjs" }],
    details: { path: "src/discount.mjs", changed: true },
    structuredContent: { written: true },
    isError: false,
  };
  const patch = (await emit(host, "tool_result", event, ctx)) as Record<string, unknown> | undefined;
  assert.ok(patch, "the trusted bench cell appended an auto-test summary");
  assert.equal(patch["structuredContent"], event.structuredContent);
  assert.equal(patch["details"], event.details);
  assert.match(textOf(patch), /Transitive tests \d+\/\d+ PASSED, detail in AT-[1-9][0-9]*/);

  const evidence = (host.tools as unknown as RegisteredTool[]).find((tool) => tool.name === "test_evidence");
  assert.ok(evidence);
  void evidence;

  await emit(host, "session_shutdown", { type: "session_shutdown", reason: "quit" }, ctx);
});

test("the same bench cell context stays unchanged when the workspace is not trusted", async () => {
  const fixture = await materializeAutotestFixture();
  const root = mkdtempSync(join(tmpdir(), "pilot-at-untrusted-"));
  try {
    const agentDir = join(root, "agent");
    mkdirSync(join(agentDir, "code-intelligence"), { recursive: true });
    writeFileSync(
      join(agentDir, "code-intelligence", "config.json"),
      `${JSON.stringify({ schemaVersion: 1, ...featureLayerForArm(armById("AT")) }, null, 2)}\n`,
    );
    const host = createFakeHost();
    (host.pi as unknown as { getActiveTools: () => string[] }).getActiveTools = () => [
      "read",
      "grep",
      "bash",
      "edit",
      "write",
      "test_evidence",
    ];
    registerCodeIntelligence(host.pi as never, { agentDir: () => agentDir });
    const ctx = {
      cwd: fixture.root,
      model: { provider: "example", id: "model-default" },
      sessionManager: { getSessionId: () => "session-at-untrusted", getLeafId: () => "leaf-1" },
      isProjectTrusted: () => false,
    };
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    const event = {
      type: "tool_result",
      toolName: "write",
      toolCallId: "write-at-untrusted",
      input: { path: "src/discount.mjs", content: "x" },
      content: [{ type: "text", text: "Wrote src/discount.mjs" }],
      details: { path: "src/discount.mjs", changed: true },
      structuredContent: { written: true },
      isError: false,
    };
    const result = await emit(host, "tool_result", event, ctx);
    assert.equal(result, undefined, "an untrusted workspace gets the untouched host result");
    await emit(host, "session_shutdown", { type: "session_shutdown", reason: "quit" }, ctx);
  } finally {
    fixture.cleanup();
    rmSync(root, { recursive: true, force: true });
  }
});
