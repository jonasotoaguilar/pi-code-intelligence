import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import { ARMS, armById } from "../../../../benchmarks/agents/arms.ts";
import { TASKS } from "../../../../benchmarks/agents/corpus/tasks.ts";
import { MAX_REPETITIONS, buildPlan } from "../../../../benchmarks/agents/plan.ts";
import type { RpcRecord } from "../../../../benchmarks/agents/rpc.ts";
import {
  childEnvironment,
  installedPackageCommit,
  main,
  runPilot,
  type PilotDependencies,
  type PilotOptions,
} from "../../../../benchmarks/agents/runner.ts";
import { QUIET_TOOLS_DISABLED, QUIET_TOOLS_ENV } from "../../../../lib/pi/compat/replacement-gate.ts";
import { DEFAULT_RUN_SEED } from "../../../../benchmarks/agents/types.ts";
import type { AgentTask, IndexPreparation } from "../../../../benchmarks/agents/types.ts";
import { TOOL_OWNER_FILE, TOOL_OWNER_RECORD_VERSION } from "../../../../benchmarks/agents/ownership.ts";
import { createFakeLauncher } from "./support/fake-rpc.ts";

/**
 * Runner behaviour without a process, a network or a credential: a fake RPC host answers the two
 * commands the runner sends, and the assertions read the result files the runner writes.
 */

const MODEL = "example/model";
const APPROVED_ENV = { PI_CI_PILOT_APPROVED: "1", PI_PILOT_CODEGRAPH_EXTENSION: "/opt/codegraph/ext.ts" };
const PACKAGE_EXTENSION = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "extensions", "index.ts");

function task(): AgentTask {
  const found = TASKS.find((candidate) => candidate.taskClass === "structural-edit");
  assert.ok(found);
  return found;
}

function usageRecord(costTotal: number): RpcRecord {
  return {
    type: "message_end",
    message: {
      role: "assistant",
      content: [],
      usage: {
        input: 100,
        output: 20,
        cacheRead: 40,
        cacheWrite: 5,
        reasoning: 3,
        totalTokens: 165,
        cost: { input: 0.001, output: 0.002, cacheRead: 0.001, cacheWrite: 0.001, total: costTotal },
      },
    },
  };
}

function happyPath(): readonly RpcRecord[] {
  return [
    { type: "agent_start" },
    { type: "turn_start" },
    { type: "tool_execution_start", toolCallId: "call_1", toolName: "read", args: {} },
    { type: "tool_execution_start", toolCallId: "call_2", toolName: "edit", args: {} },
    { type: "tool_execution_start", toolCallId: "call_3", toolName: "bash", args: {} },
    usageRecord(0.4),
    { type: "turn_end", message: { role: "assistant", content: [] }, toolResults: [] },
    { type: "agent_end", messages: [], willRetry: false },
    { type: "agent_settled", aborted: false },
  ];
}

function statsResponse(costTotal: number): RpcRecord {
  return {
    type: "response",
    command: "get_session_stats",
    success: true,
    data: {
      tokens: { input: 100, output: 20, cacheRead: 40, cacheWrite: 5, total: 165 },
      cost: costTotal,
    },
  };
}

interface Harness {
  readonly deps: PilotDependencies;
  readonly launches: ReturnType<typeof createFakeLauncher>["launches"];
  /** Every index preparation the runner asked for, in order. */
  readonly prepCalls: string[];
}

function harness(
  options: {
    readonly records?: (message: string, call: number) => readonly RpcRecord[];
    readonly stats?: (call: number) => RpcRecord | undefined;
    readonly verified?: boolean;
    readonly partialScore?: number;
    readonly indexPrep?: (worktree: string) => Promise<IndexPreparation>;
    /**
     * The tool record the benchmark's own recorder would have written during the run. `undefined`
     * writes nothing, which is a cell whose ownership cannot be decided.
     */
    readonly ownerRecord?: unknown;
    readonly packageCommit?: () => string;
  } = {},
): Harness {
  const { launch, launches } = createFakeLauncher({
    prompt: options.records ?? happyPath,
    stats: options.stats ?? (() => statsResponse(0.4)),
  });
  const prepCalls: string[] = [];
  let clock = 1_000;
  const deps: PilotDependencies = {
    now: () => {
      clock += 100;
      return clock;
    },
    hostVersion: () => "1.8.0-test",
    prepare: async () => {
      const root = mkdtempSync(join(tmpdir(), "pilot-runner-test-"));
      const worktree = join(root, "worktree");
      const agentDir = join(root, "agent");
      mkdirSync(worktree, { recursive: true });
      mkdirSync(agentDir, { recursive: true });
      if (options.ownerRecord !== undefined) {
        writeFileSync(join(agentDir, TOOL_OWNER_FILE), `${JSON.stringify(options.ownerRecord)}\n`);
      }
      return {
        worktree,
        agentDir,
        fixtureCommit: "0123456789abcdef0123456789abcdef01234567",
        cleanup: () => {
          rmSync(root, { recursive: true, force: true });
        },
      };
    },
    indexPrep: async (worktree) => {
      prepCalls.push(worktree);
      return options.indexPrep === undefined ? { ms: 0 } : options.indexPrep(worktree);
    },
    launch,
    ...(options.packageCommit === undefined ? {} : { packageCommit: options.packageCommit }),
    verify: async (verifiedTask) => ({
      passed: options.verified ?? true,
      probe: verifiedTask.verifier.probe,
      exitCode: options.verified === false ? 1 : 0,
      failures: options.verified === false ? ["probe failed"] : [],
      output: "",
      ...(options.partialScore === undefined ? {} : { partialScore: options.partialScore }),
    }),
  };
  return { deps, launches, prepCalls };
}

function outDirFor(t: TestContext): string {
  const directory = mkdtempSync(join(tmpdir(), "pilot-runner-out-"));
  t.after(() => {
    rmSync(directory, { recursive: true, force: true });
  });
  return directory;
}

function fourCellOptions(t: TestContext, overrides: Partial<PilotOptions> = {}): PilotOptions {
  return {
    plan: buildPlan({ tasks: [task()], arms: ARMS, model: MODEL }),
    maxAttempts: 4,
    budgetUsd: 100,
    outDir: outDirFor(t),
    env: { PI_BIN: "/nonexistent/pi" },
    ...overrides,
  };
}

function cellFile(outDir: string, taskId: string, armId: string): string {
  return join(outDir, "cells", `${taskId}-arm-${armId}.json`);
}

function readCell(outDir: string, taskId: string, armId: string): Record<string, unknown> {
  return JSON.parse(readFileSync(cellFile(outDir, taskId, armId), "utf8")) as Record<string, unknown>;
}

test("writes one result per cell and wires each arm's extension flags and tool set", async (t) => {
  const { deps, launches } = harness();
  const pilot = fourCellOptions(t);
  const summary = await runPilot(pilot, deps);

  assert.equal(summary.exitCode, 0);
  assert.equal(summary.stopped, "completed");
  assert.equal(summary.cells.length, 4);
  assert.equal(launches.length, 4);

  for (const [index, launched] of launches.entries()) {
    const arm = ARMS[index];
    assert.ok(arm);
    const { args } = launched.launch;
    assert.ok(args.includes("--mode") && args.includes("rpc"));
    assert.ok(args.includes("--no-session"));
    assert.ok(args.includes("--model"));
    assert.equal(args[args.indexOf("--model") + 1], MODEL);
    assert.ok((args[args.indexOf("--agent-dir") + 1] ?? "").endsWith("/agent"), arm.id);

    const tools = args[args.indexOf("--tools") + 1] ?? "";
    assert.equal(tools.split(",").includes("codemode"), true, `${arm.id} passes codemode`);
    assert.equal(tools.split(",").includes("explore"), arm.features.explore, `${arm.id} explore tool`);
    assert.equal(tools.split(",").includes("recall"), arm.features.recall, `${arm.id} recall tool`);

    const extensions = args.flatMap((arg, position) => (arg === "-e" ? [args[position + 1]] : []));
    assert.deepEqual(extensions.length, arm.extensions.length, `${arm.id} extension count`);

    const config = launched.agentConfig as { features: Record<string, boolean> };
    assert.equal(config.features.explore, arm.features.explore, `${arm.id} explore flag`);
    assert.equal(config.features.recall, arm.features.recall, `${arm.id} recall flag`);
    assert.equal(config.features.outputShaping, arm.features.outputShaping, `${arm.id} shaping flag`);

    const cell = readCell(pilot.outDir, task().id, arm.id);
    assert.equal(cell.outcome, "verified-pass", `${arm.id} outcome`);
    assert.equal(cell.armId, arm.id);
    assert.equal(cell.fixtureCommit, "0123456789abcdef0123456789abcdef01234567");
  }

  const aggregate = JSON.parse(readFileSync(join(pilot.outDir, "aggregate.json"), "utf8")) as {
    cells: unknown[];
    model: string;
    stopped: string;
  };
  assert.equal(aggregate.cells.length, 4);
  assert.equal(aggregate.model, MODEL);
  assert.equal(aggregate.stopped, "completed");
});

test("collects the Stage B metrics from the event stream", async (t) => {
  const { deps } = harness();
  const pilot = fourCellOptions(t);
  await runPilot(pilot, deps);

  const cell = readCell(pilot.outDir, task().id, "A");
  const metrics = cell.metrics as Record<string, unknown>;
  const usage = metrics.usage as Record<string, number | undefined>;
  assert.equal(metrics.turns, 1);
  assert.equal(metrics.directToolCalls, 3);
  assert.equal(metrics.nestedToolCalls, 0);
  assert.equal(metrics.commandExecutions, 1);
  assert.ok(
    typeof metrics.timeToFirstEditMs === "number" && metrics.timeToFirstEditMs > 0,
    "the run records a positive time to first edit",
  );
  assert.equal(usage.total, 165);
  assert.equal(usage.cacheRead, 40);
  assert.equal(usage.reasoning, 3);
  assert.equal(metrics.usageSource, "session-stats");
  assert.equal(usage.costUsd, 0.4);
});

test("the replacement arm writes replacement mode and its gate switch, and arm A stays native", async (t) => {
  const { deps, launches } = harness();
  const replacement = armById("R");
  const plan = buildPlan({ tasks: [task()], arms: [armById("A"), replacement], model: MODEL });
  const pilot = fourCellOptions(t, { plan, maxAttempts: 2 });
  const summary = await runPilot(pilot, deps);
  assert.equal(summary.cells.length, 2);
  assert.equal(launches.length, 2);

  const [native, replacementCell] = launches;
  assert.ok(native && replacementCell);
  const nativeConfig = native.agentConfig as Record<string, unknown>;
  assert.deepEqual(nativeConfig.integration, { mode: "augmented", replaceTools: [] });
  assert.equal(native.launch.args.includes("-e"), false, "arm A loads no extension");
  assert.equal(native.launch.env[QUIET_TOOLS_ENV], undefined, "arm A inherits the runner environment");

  const replacementConfig = replacementCell.agentConfig as Record<string, unknown>;
  assert.deepEqual(
    replacementConfig.integration,
    { mode: "replacement", replaceTools: ["grep", "read", "edit", "bash"] },
    "the cell asks for the same-name surface through the configuration layer",
  );
  assert.equal(replacementCell.launch.env[QUIET_TOOLS_ENV], QUIET_TOOLS_DISABLED);

  // Both arms declare the host's own tool names, so only the arm id tells the cells apart.
  assert.deepEqual(
    replacementCell.launch.args[replacementCell.launch.args.indexOf("--tools") + 1],
    native.launch.args[native.launch.args.indexOf("--tools") + 1],
  );
  assert.equal(readCell(pilot.outDir, task().id, "R").armId, "R");
});

test("the replacement arm's cell records that this package answered, not that it was configured", async (t) => {
  const owned = ["read", "grep", "edit", "bash"].map((name) => ({ name, path: PACKAGE_EXTENSION }));
  const { deps } = harness({ ownerRecord: { version: TOOL_OWNER_RECORD_VERSION, tools: owned } });
  const plan = buildPlan({ tasks: [task()], arms: [armById("R")], model: MODEL });
  const pilot = fourCellOptions(t, { plan, maxAttempts: 1 });
  const summary = await runPilot(pilot, deps);

  assert.equal(summary.cells[0]?.outcome, "verified-pass", JSON.stringify(summary.cells[0]?.errors));
  const cell = readCell(pilot.outDir, task().id, "R");
  assert.deepEqual(cell.ownership, { read: "replacement", grep: "replacement", edit: "replacement", bash: "replacement" });
});

test("a replacement arm that silently fell back to the host fails loudly instead of measuring arm A", async (t) => {
  const { deps } = harness({
    ownerRecord: {
      version: TOOL_OWNER_RECORD_VERSION,
      tools: [
        { name: "read", path: "builtin:read" },
        { name: "grep", path: PACKAGE_EXTENSION },
        { name: "edit", path: PACKAGE_EXTENSION },
        { name: "bash", path: PACKAGE_EXTENSION },
      ],
    },
  });
  const plan = buildPlan({ tasks: [task()], arms: [armById("R")], model: MODEL });
  const pilot = fourCellOptions(t, { plan, maxAttempts: 1 });
  const summary = await runPilot(pilot, deps);

  assert.equal(summary.cells[0]?.outcome, "error", "a cell that measured the baseline is not a result");
  const cell = readCell(pilot.outDir, task().id, "R");
  assert.deepEqual(cell.ownership, { read: "native", grep: "replacement", edit: "replacement", bash: "replacement" });
  const errors = cell.errors as string[];
  assert.equal(errors.length, 1);
  assert.match(errors[0] ?? "", /arm R claims to replace read/);
  assert.match(errors[0] ?? "", /builtin:read/);
});

test("a replacement cell with no ownership record is an error, never an assumed success", async (t) => {
  const { deps } = harness();
  const plan = buildPlan({ tasks: [task()], arms: [armById("R")], model: MODEL });
  const pilot = fourCellOptions(t, { plan, maxAttempts: 1 });
  const summary = await runPilot(pilot, deps);

  assert.equal(summary.cells[0]?.outcome, "error");
  const cell = readCell(pilot.outDir, task().id, "R");
  assert.deepEqual(cell.ownership, { read: "unknown", grep: "unknown", edit: "unknown", bash: "unknown" });
  const errors = cell.errors as string[];
  assert.equal(errors.length, 4);
  assert.match(errors.join("\n"), /no record was written/);
});

test("an arm that claims no replacement records what it observed without failing on it", async (t) => {
  const { deps } = harness({
    ownerRecord: {
      version: TOOL_OWNER_RECORD_VERSION,
      tools: [
        { name: "read", path: "builtin:read" },
        { name: "grep", path: "builtin:grep" },
        { name: "edit", path: "builtin:edit" },
        { name: "bash", path: "builtin:bash" },
      ],
    },
  });
  const pilot = fourCellOptions(t);
  const summary = await runPilot(pilot, deps);

  assert.equal(summary.cells.length, 4);
  for (const arm of ARMS) {
    const cell = readCell(pilot.outDir, task().id, arm.id);
    assert.equal(cell.outcome, "verified-pass", `${arm.id} does not fail on ownership it never claimed`);
    assert.deepEqual(cell.ownership, { read: "native", grep: "native", edit: "native", bash: "native" }, arm.id);
  }
});

test("a run over its turn limit sends abort and records the limit", async (t) => {
  const { deps, launches } = harness({
    records: () => [
      { type: "agent_start" },
      ...Array.from({ length: 5 }, () => ({ type: "turn_start" })),
      { type: "agent_settled", aborted: true },
    ],
  });
  const limited: AgentTask = { ...task(), limits: { maxTurns: 2, wallTimeMs: 60_000 } };
  const armA = ARMS[0];
  assert.ok(armA);
  const plan = buildPlan({ tasks: [limited], arms: [armA], model: MODEL });
  const pilot = fourCellOptions(t, { plan, maxAttempts: 1 });
  const summary = await runPilot(pilot, deps);

  assert.equal(launches.length, 1);
  assert.ok(
    launches[0]?.child.sends.some((command) => (command as { type?: string }).type === "abort"),
    "the runner aborts the child instead of letting it continue",
  );
  assert.equal(summary.cells[0]?.outcome, "turn-limit");
  assert.equal(summary.exitCode, 0);
});

test("a budget overrun hard-stops the remaining cells", async (t) => {
  const { deps, launches } = harness({ stats: () => statsResponse(0.4) });
  const pilot = fourCellOptions(t, { budgetUsd: 0.5 });
  const summary = await runPilot(pilot, deps);

  assert.equal(launches.length, 1, "no further cell is started after the overrun");
  assert.equal(summary.stopped, "budget");
  assert.equal(summary.exitCode, 3);
  assert.equal(summary.cells.length, 1);
  const aggregate = JSON.parse(readFileSync(join(pilot.outDir, "aggregate.json"), "utf8")) as {
    stopped: string;
  };
  assert.equal(aggregate.stopped, "budget");
});

test("an unenforceable dollar cap hard-stops instead of running on", async (t) => {
  const { deps } = harness({
    records: () => [
      { type: "agent_start" },
      { type: "turn_start" },
      { type: "agent_settled", aborted: false },
    ],
    stats: () => undefined,
  });
  const pilot = fourCellOptions(t, { budgetUsd: 5 });
  const summary = await runPilot(pilot, deps);
  assert.equal(summary.stopped, "budget");
  assert.equal(summary.exitCode, 3);
  assert.equal(summary.cells.length, 1, "a dollar cap the provider cannot confirm stops the run");
});

test("the persisted attempt counter hard-stops instead of retrying", async (t) => {
  const { deps, launches } = harness();
  const pilot = fourCellOptions(t);
  writeFileSync(
    join(pilot.outDir, "attempts.json"),
    JSON.stringify({ maxAttempts: 4, used: 4, cells: [{ runId: "previous-run", startedAt: "2026-01-01T00:00:00.000Z" }] }),
  );
  const summary = await runPilot(pilot, deps);

  assert.equal(launches.length, 0);
  assert.equal(summary.stopped, "attempts");
  assert.equal(summary.exitCode, 3);
  assert.equal(summary.cells.length, 0);
});

test("a verifier failure is recorded as verified-fail, never as success", async (t) => {
  const { deps } = harness({ verified: false });
  const pilot = fourCellOptions(t);
  const summary = await runPilot(pilot, deps);
  assert.equal(summary.cells[0]?.outcome, "verified-fail");
  assert.equal(summary.exitCode, 0, "a failed task is evidence, not a runner crash");
  const cell = readCell(pilot.outDir, task().id, "A");
  assert.deepEqual(cell.verifier, {
    passed: false,
    probe: task().verifier.probe,
    exitCode: 1,
    failures: ["probe failed"],
    output: "",
  });
});

test("the child environment drops an ambient agent directory override", () => {
  const env = childEnvironment({
    PATH: "/usr/bin",
    PI_CODING_AGENT_DIR: "/home/someone/.pi/agent",
    PI_CODING_AGENT_SESSION_DIR: "/home/someone/.pi/sessions",
    SOME_SECRET: "not-forwarded-unless-needed",
  });
  assert.equal(env.PI_CODING_AGENT_DIR, undefined);
  assert.equal(env.PI_CODING_AGENT_SESSION_DIR, undefined);
  assert.equal(env.PATH, "/usr/bin");
});

test("a live invocation without the approval variable is refused before any launch", async (t) => {
  const { deps, launches } = harness();
  const outDir = outDirFor(t);
  const lines: string[] = [];
  const exitCode = await main(["--model", MODEL, "--max-attempts", "64", "--budget-usd", "10", "--out", outDir], {
    env: {},
    deps,
    write: (line) => lines.push(line),
    writeError: (line) => lines.push(line),
  });
  assert.equal(exitCode, 2);
  assert.equal(launches.length, 0);
  assert.ok(lines.join("\n").includes("PI_CI_PILOT_APPROVED"), lines.join("\n"));
});

test("a live invocation without the caps is refused before any launch", async (t) => {
  const { deps, launches } = harness();
  const outDir = outDirFor(t);
  const lines: string[] = [];
  const exitCode = await main(["--model", MODEL, "--out", outDir], {
    env: APPROVED_ENV,
    deps,
    write: (line) => lines.push(line),
    writeError: (line) => lines.push(line),
  });
  assert.equal(exitCode, 2);
  assert.equal(launches.length, 0);
  assert.ok(lines.join("\n").includes("--max-attempts"));
  assert.ok(lines.join("\n").includes("--budget-usd"));
});

test("a dry run prints the plan and exits zero without launching anything", async () => {
  const { deps, launches } = harness();
  const lines: string[] = [];
  const exitCode = await main(["--dry-run", "--model", MODEL], {
    env: {},
    deps,
    write: (line) => lines.push(line),
    writeError: (line) => lines.push(line),
  });
  assert.equal(exitCode, 0);
  assert.equal(launches.length, 0);
  const text = lines.join("\n");
  assert.ok(text.includes("64 cells"), text);
  assert.ok(text.includes(MODEL), text);
});

function systemMessage(tools: readonly string[]): RpcRecord {
  return {
    type: "message_end",
    message: { role: "system", content: "", toolsAdded: tools.map((name) => ({ name })) },
  };
}

test("an arm tool the host did not declare makes the cell an error and aborts it", async (t) => {
  const armC = ARMS.find((candidate) => candidate.id === "C");
  assert.ok(armC);
  const { deps, launches } = harness({
    records: () => [systemMessage(["read", "write"]), { type: "agent_settled", aborted: true }],
  });
  const pilot = fourCellOptions(t, {
    plan: buildPlan({ tasks: [task()], arms: [armC], model: MODEL }),
    maxAttempts: 1,
  });
  const summary = await runPilot(pilot, deps);

  assert.equal(summary.cells[0]?.outcome, "error");
  assert.match(summary.cells[0]?.errors[0] ?? "", /explore/);
  assert.ok(
    launches[0]?.child.sends.some(
      (command) => (command as { id?: string }).id === "abort-tools" && (command as { type?: string }).type === "abort",
    ),
    "the invalid cell is aborted",
  );
});

test("a declared tool set that covers the arm keeps the cell verified", async (t) => {
  const armC = ARMS.find((candidate) => candidate.id === "C");
  assert.ok(armC);
  const { deps } = harness({
    records: () => [systemMessage([...armC.tools]), { type: "agent_settled", aborted: false }],
  });
  const pilot = fourCellOptions(t, {
    plan: buildPlan({ tasks: [task()], arms: [armC], model: MODEL }),
    maxAttempts: 1,
  });
  const summary = await runPilot(pilot, deps);
  assert.equal(summary.cells[0]?.outcome, "verified-pass");
  assert.deepEqual(summary.cells[0]?.errors, []);
});

test("only the arm whose tools come from the CodeGraph CLI prepares an index", async (t) => {
  const { deps, prepCalls } = harness({ indexPrep: async () => ({ ms: 4_000 }) });
  const pilot = fourCellOptions(t);
  const summary = await runPilot(pilot, deps);

  assert.equal(prepCalls.length, 1, "arms A, C and D read the filesystem or index lazily through explore");
  assert.ok(prepCalls[0]?.endsWith("/worktree"), prepCalls[0] ?? "no worktree");
  for (const arm of ARMS) {
    const metrics = readCell(pilot.outDir, task().id, arm.id).metrics as Record<string, number>;
    assert.equal(metrics.indexPrepMs, arm.id === "B" ? 4_000 : 0, `${arm.id} index preparation`);
    assert.equal(summary.cells.length, 4);
  }
});

test("index preparation time is added to the reported wall time", async (t) => {
  const armB = ARMS.find((candidate) => candidate.id === "B");
  assert.ok(armB);
  const { deps } = harness({ indexPrep: async () => ({ ms: 4_000 }) });
  const pilot = fourCellOptions(t, {
    plan: buildPlan({ tasks: [task()], arms: [armB], model: MODEL }),
    maxAttempts: 1,
  });
  await runPilot(pilot, deps);

  const metrics = readCell(pilot.outDir, task().id, "B").metrics as Record<string, number>;
  assert.equal(metrics.indexPrepMs, 4_000);
  assert.ok(
    (metrics.wallTimeMs ?? 0) >= 4_000,
    `wall time includes the preparation, got ${String(metrics.wallTimeMs)} ms`,
  );
});

test("a failed index preparation is an error cell and never launches the host", async (t) => {
  const armB = ARMS.find((candidate) => candidate.id === "B");
  assert.ok(armB);
  const { deps, launches } = harness({
    indexPrep: async () => ({ ms: 120_000, failure: "`codegraph init` did not finish within 120000 ms and was stopped" }),
  });
  const pilot = fourCellOptions(t, {
    plan: buildPlan({ tasks: [task()], arms: [armB], model: MODEL }),
    maxAttempts: 1,
  });
  const summary = await runPilot(pilot, deps);

  const cell = summary.cells[0];
  assert.ok(cell !== undefined);
  assert.equal(launches.length, 0, "an unindexed arm B cell would measure nothing, so it is not run");
  assert.equal(cell.outcome, "error");
  assert.match(cell.errors[0] ?? "", /index preparation failed/);
  assert.match(cell.errors[0] ?? "", /did not finish within 120000 ms/);
  assert.equal(cell.verifier.passed, false);
  assert.equal(cell.metrics.indexPrepMs, 120_000, "the time the failed preparation cost stays visible");
  assert.equal(cell.metrics.wallTimeMs, 120_000, "no prompt was accepted, so the cell paid only for preparation");
  assert.equal(summary.exitCode, 3, "an error cell reports no usage, so the existing dollar-cap rule stops the run");
  assert.equal(summary.stopped, "budget");
});

/* -------------------------------------------------------------------------- */
/* Repetitions: one record per repetition, and the count guarded before launch */
/* -------------------------------------------------------------------------- */

test("each repetition is a separate cell file and a separate record", async (t) => {
  const { deps } = harness();
  const plan = buildPlan({ tasks: [task()], arms: [armById("A")], model: MODEL, repetitions: 2 });
  const pilot = fourCellOptions(t, { plan, maxAttempts: 2 });
  const summary = await runPilot(pilot, deps);

  assert.equal(summary.cells.length, 2);
  assert.deepEqual(summary.cells.map((cell) => cell.repetition), [0, 1]);
  for (const repetition of [0, 1]) {
    const file = join(pilot.outDir, "cells", `${task().id}-arm-A-rep-${repetition}.json`);
    const cell = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    assert.equal(cell.repetition, repetition, `repetition ${repetition} is recorded on its own cell`);
  }

  const aggregate = JSON.parse(readFileSync(join(pilot.outDir, "aggregate.json"), "utf8")) as {
    cells: Array<{ repetition: number }>;
    repetitionRollup: Array<{ repetition: number; cells: number }>;
  };
  assert.deepEqual(aggregate.cells.map((cell) => cell.repetition), [0, 1]);
  assert.deepEqual(aggregate.repetitionRollup.map((entry) => entry.repetition), [0, 1]);
  assert.equal(aggregate.repetitionRollup[1]?.cells, 1);
});

test("aggregate records the run metadata and per-cell warm cache", async (t) => {
  const commit = "0123456789abcdef0123456789abcdef01234567";
  const { deps } = harness({ packageCommit: () => commit });
  const plan = buildPlan({
    tasks: [task()],
    arms: ARMS,
    model: MODEL,
    provider: "example-provider",
    thinking: "high",
  });
  const pilot = fourCellOptions(t, { plan, maxAttempts: 4 });
  await runPilot(pilot, deps);

  const aggregate = JSON.parse(readFileSync(join(pilot.outDir, "aggregate.json"), "utf8")) as {
    thinking: string;
    provider: string;
    model: string;
    hostVersion: string;
    packageCommit: string;
    repetitionSeed: number;
    counterbalanceRule: string;
    priceTable: string;
    cells: Array<{ warmCache: boolean }>;
  };
  assert.equal(aggregate.thinking, "high");
  assert.equal(aggregate.provider, "example-provider");
  assert.equal(aggregate.model, MODEL);
  assert.equal(aggregate.hostVersion, "1.8.0-test");
  assert.equal(aggregate.packageCommit, commit);
  assert.equal(aggregate.repetitionSeed, DEFAULT_RUN_SEED);
  assert.equal(aggregate.counterbalanceRule, "(taskIndex + repetition) % arms.length");
  assert.ok(aggregate.priceTable.length > 0, "the pricing/usage source note is recorded");
  assert.deepEqual(aggregate.cells.map((cell) => cell.warmCache), [false, true, true, true]);
});

test("aggregate records default thinking and unknown provider/commit without fabricating values", async (t) => {
  const { deps } = harness({ packageCommit: () => "unknown" });
  const plan = buildPlan({ tasks: [task()], arms: [armById("A")], model: MODEL });
  const pilot = fourCellOptions(t, { plan, maxAttempts: 1 });
  await runPilot(pilot, deps);
  const aggregate = JSON.parse(readFileSync(join(pilot.outDir, "aggregate.json"), "utf8")) as {
    thinking: string;
    provider: string;
    packageCommit: string;
    repetitionSeed: number;
  };
  assert.equal(aggregate.thinking, "default");
  assert.equal(aggregate.provider, "unknown");
  assert.equal(aggregate.packageCommit, "unknown");
  assert.equal(aggregate.repetitionSeed, DEFAULT_RUN_SEED);
});

test("the package commit is git rev-parse HEAD or unknown outside a git tree", (t) => {
  assert.match(installedPackageCommit(), /^[0-9a-f]{40}([0-9a-f]{24})?$/, "inside this repository the commit is real");
  const outside = mkdtempSync(join(tmpdir(), "pilot-not-git-"));
  t.after(() => {
    rmSync(outside, { recursive: true, force: true });
  });
  assert.equal(installedPackageCommit(outside), "unknown");
});

function recordsWithResult(): readonly RpcRecord[] {
  return [
    { type: "agent_start" },
    { type: "turn_start" },
    { type: "tool_execution_start", toolCallId: "call_1", toolName: "read", args: { path: "a.ts" } },
    {
      type: "tool_execution_end",
      toolCallId: "call_1",
      toolName: "read",
      result: { content: [{ type: "text", text: "hello" }] },
      isError: false,
    },
    { type: "agent_settled", aborted: false },
  ];
}

test("raw transcripts are written beside the cell only with --keep-raw and resultTools is recorded", async (t) => {
  const plan = buildPlan({ tasks: [task()], arms: [armById("A")], model: MODEL });

  const off = harness({ records: recordsWithResult });
  const offPilot = fourCellOptions(t, { plan, maxAttempts: 1 });
  await runPilot(offPilot, off.deps);
  const offRaw = join(offPilot.outDir, "cells", `${task().id}-arm-A.raw.jsonl`);
  assert.throws(() => readFileSync(offRaw, "utf8"), /ENOENT/, "default runs keep no raw transcript");
  const offCell = readCell(offPilot.outDir, task().id, "A");
  assert.deepEqual(offCell.resultTools, [
    {
      tool: "read",
      bytes: 5,
      hash: "2cf24dba5fb0a30e",
      nested: false,
    },
  ]);
  const offMetrics = offCell.metrics as Record<string, unknown>;
  assert.ok(typeof offMetrics.cacheHitRatio === "number");
  assert.ok(typeof offMetrics.timeToFirstToolMs === "number" && (offMetrics.timeToFirstToolMs as number) >= 0);

  const on = harness({ records: recordsWithResult });
  const onPilot = fourCellOptions(t, { plan, maxAttempts: 1, keepRaw: true });
  await runPilot(onPilot, on.deps);
  const raw = readFileSync(join(onPilot.outDir, "cells", `${task().id}-arm-A.raw.jsonl`), "utf8");
  const records = raw
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { type?: string; atMs?: unknown; at?: unknown; durationMs?: unknown });
  const start = records.find((record) => record.type === "tool_execution_start");
  const end = records.find((record) => record.type === "tool_execution_end");
  assert.ok(start);
  assert.ok(end);
  assert.equal(typeof start.atMs, "number", "raw tool starts carry when they occurred");
  assert.equal(typeof end.atMs, "number", "raw tool ends carry when they occurred");
  assert.equal(typeof start.at, "string");
  assert.equal(typeof end.durationMs, "number", "raw tool ends carry their paired duration");
  assert.ok(records.every((record) => typeof record.atMs === "number" && typeof record.at === "string"));
});

test("the CLI accepts --keep-raw on a live run and persists one transcript per cell", async (t) => {
  const { deps, launches } = harness({ records: recordsWithResult });
  const outDir = outDirFor(t);
  const lines: string[] = [];
  const exitCode = await main(
    [
      "--suite",
      "headroom",
      "--arms",
      "A",
      "--model",
      MODEL,
      "--max-attempts",
      "4",
      "--budget-usd",
      "100",
      "--keep-raw",
      "--out",
      outDir,
    ],
    {
      env: APPROVED_ENV,
      deps,
      write: (line) => lines.push(line),
      writeError: (line) => lines.push(line),
    },
  );
  assert.equal(exitCode, 0, lines.join("\n"));
  assert.equal(launches.length, 4);
  const rawFiles = readdirSync(join(outDir, "cells")).filter((name) => name.endsWith(".raw.jsonl"));
  assert.equal(rawFiles.length, 4);
});

test("a run writes report.json and prints its paired summary line", async (t) => {
  const { deps } = harness();
  const outDir = outDirFor(t);
  const lines: string[] = [];
  const exitCode = await main(
    [
      "--suite",
      "headroom",
      "--arms",
      "A,C",
      "--model",
      MODEL,
      "--max-attempts",
      "8",
      "--budget-usd",
      "100",
      "--out",
      outDir,
    ],
    {
      env: APPROVED_ENV,
      deps,
      write: (line) => lines.push(line),
      writeError: (line) => lines.push(line),
    },
  );
  assert.equal(exitCode, 0, lines.join("\n"));
  const report = JSON.parse(readFileSync(join(outDir, "report.json"), "utf8")) as {
    arms: Array<{ armId: string; cells: number }>;
    pairs: Array<{ armA: string; armB: string; completePairs: number; incompletePairs: number }>;
  };
  assert.deepEqual(report.arms.map((arm) => arm.armId), ["A", "C"]);
  assert.equal(report.arms[0]?.cells, 4);
  assert.deepEqual(report.pairs.map((pair) => [pair.armA, pair.armB, pair.completePairs, pair.incompletePairs]), [
    ["A", "C", 4, 0],
  ]);
  const printed = lines.join("\n");
  assert.match(printed, /report: A 4\/4 verified /);
  assert.match(printed, /A-C 4 complete, 0 incomplete/);
});

test("a repetition count outside the guard is refused before any launch", async () => {
  for (const value of ["0", "-2", "1.5", "abc", String(MAX_REPETITIONS + 1)]) {
    const { deps, launches } = harness();
    const lines: string[] = [];
    const exitCode = await main(["--dry-run", "--model", MODEL, "--repetitions", value], {
      env: {},
      deps,
      write: (line) => lines.push(line),
      writeError: (line) => lines.push(line),
    });
    assert.equal(exitCode, 2, `${value}: ${lines.join("\n")}`);
    assert.equal(launches.length, 0, `${value} starts nothing`);
    assert.ok(lines.join("\n").includes("--repetitions"), `${value}: ${lines.join("\n")}`);
  }
});

test("a dry run with repetitions prints the cell count, the repetition count and the caps scope", async () => {
  const { deps, launches } = harness();
  const lines: string[] = [];
  const exitCode = await main(
    ["--dry-run", "--suite", "headroom", "--arms", "A,R", "--repetitions", "3", "--model", MODEL],
    { env: {}, deps, write: (line) => lines.push(line), writeError: (line) => lines.push(line) },
  );

  assert.equal(exitCode, 0, lines.join("\n"));
  assert.equal(launches.length, 0);
  const text = lines.join("\n");
  assert.ok(text.includes("4 tasks x 2 arms x 3 repetitions = 24 cells"), text);
  assert.ok(text.includes("repetitions: 3 (indices 0..2, grouped per task)"), text);
  assert.ok(text.includes("estimated attempts: 24"), text);
  assert.ok(text.includes("never per repetition"), text);
});

test("a verifier partialScore is recorded on the cell", async (t) => {
  const { deps } = harness({ verified: false, partialScore: 0.75 });
  const pilot = fourCellOptions(t);
  await runPilot(pilot, deps);
  const cell = readCell(pilot.outDir, task().id, "A");
  assert.equal(cell.partialScore, 0.75);
});
