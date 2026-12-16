import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import type { RpcRecord } from "../../../../benchmarks/agents/rpc.ts";
import { buildInterfacePlan, selectVariants } from "../../../../benchmarks/interface/plan.ts";
import { promptById } from "../../../../benchmarks/interface/prompts.ts";
import {
  createLiveDependencies,
  EXIT_ATTEMPT_CAP,
  EXIT_BUDGET_CAP,
  EXIT_NO_CELLS,
  EXIT_REFUSED,
  main,
  runInterfaceBench,
  type InterfaceDependencies,
  type InterfaceOptions,
} from "../../../../benchmarks/interface/runner.ts";
import { DESCRIPTION_PROBE_TOOL, DESCRIPTION_REWRITES, variantById } from "../../../../benchmarks/interface/variants.ts";
import { scoreCell, type InterfaceCellResult } from "../../../../benchmarks/interface/verify.ts";
import { createFakeLauncher } from "./support/fake-rpc.ts";

/**
 * Runner behaviour without a process, a network or a credential: a scripted host answers the two
 * commands the runner sends, and the assertions read the per-cell JSON the runner wrote.
 *
 * The fake host is the only model in this suite. No cell here reaches a provider.
 */

const MODEL = "example/model";
const APPROVED_ENV = { PI_CI_PILOT_APPROVED: "1" };

function usageRecord(costTotal: number): RpcRecord {
  return {
    type: "message_end",
    message: {
      role: "assistant",
      content: [{ type: "text", text: "an intermediate note" }],
      usage: {
        input: 100,
        output: 20,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 120,
        cost: { total: costTotal },
      },
    },
  };
}

function statsResponse(costTotal: number): RpcRecord {
  return {
    type: "response",
    command: "get_session_stats",
    success: true,
    data: { tokens: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0, total: 120 }, cost: costTotal },
  };
}

/** The leading system message: the declarations the transport received. */
function systemMessage(tools: readonly { name: string; description: string }[]): RpcRecord {
  return { type: "message_end", message: { role: "system", content: "", toolsAdded: tools } };
}

const NATIVE_DECLARATIONS = [
  { name: "read", description: "native read description" },
  { name: "grep", description: "native grep description" },
];

const REWRITTEN_DECLARATIONS = [
  { name: "read", description: DESCRIPTION_REWRITES["read"] ?? "" },
  { name: "grep", description: DESCRIPTION_REWRITES["grep"] ?? "" },
];

function callRecord(toolCallId: string, toolName: string, args: unknown): RpcRecord {
  return { type: "tool_execution_start", toolCallId, toolName, args };
}

function resultRecord(toolCallId: string, toolName: string, text: string): RpcRecord {
  return {
    type: "tool_execution_end",
    toolCallId,
    toolName,
    result: { content: [{ type: "text", text }] },
    isError: false,
  };
}

function answerRecord(text: string): RpcRecord {
  return { type: "message_end", message: { role: "assistant", content: [{ type: "text", text }] } };
}

const SETTLED: RpcRecord = { type: "agent_settled", aborted: false };

/** One call, its result and the model's answer: the shape every observed cell should have. */
function happyRecords(
  call: RpcRecord,
  text: string,
  extra: readonly RpcRecord[] = [],
): (message: string, index: number) => readonly RpcRecord[] {
  return () => [
    systemMessage(NATIVE_DECLARATIONS),
    { type: "turn_start" },
    call,
    resultRecord(
      String((call as { toolCallId?: string }).toolCallId ?? "call-1"),
      String((call as { toolName?: string }).toolName ?? "read"),
      "FILE BODY: return 200 * attempt;",
    ),
    ...extra,
    usageRecord(0.2),
    answerRecord(text),
    SETTLED,
  ];
}

interface Harness {
  readonly deps: InterfaceDependencies;
  readonly launches: ReturnType<typeof createFakeLauncher>["launches"];
}

function harness(
  records: (message: string, index: number) => readonly RpcRecord[],
  stats: (index: number) => RpcRecord | undefined = () => statsResponse(0.2),
): Harness {
  const { launch, launches } = createFakeLauncher({ prompt: records, stats });
  let clock = 1_000;
  const deps: InterfaceDependencies = {
    now: () => {
      clock += 100;
      return clock;
    },
    hostVersion: () => "1.8.0-test",
    prepare: async () => {
      const root = mkdtempSync(join(tmpdir(), "interface-runner-test-"));
      const worktree = join(root, "worktree");
      const agentDir = join(root, "agent");
      mkdirSync(worktree, { recursive: true });
      mkdirSync(agentDir, { recursive: true });
      return {
        worktree,
        agentDir,
        fixtureCommit: "0123456789abcdef0123456789abcdef01234567",
        cleanup: () => {
          rmSync(root, { recursive: true, force: true });
        },
      };
    },
    launch,
  };
  return { deps, launches };
}

function outDirFor(t: TestContext): string {
  const directory = mkdtempSync(join(tmpdir(), "interface-runner-out-"));
  t.after(() => {
    rmSync(directory, { recursive: true, force: true });
  });
  return directory;
}

function planFor(promptIds: readonly string[], variantIds: readonly string[]) {
  return buildInterfacePlan({
    prompts: promptIds.map((id) => promptById(id)),
    variants: variantIds.map((id) => variantById(id)),
    model: MODEL,
  });
}

function optionsFor(t: TestContext, plan: ReturnType<typeof planFor>): InterfaceOptions {
  return {
    plan,
    maxAttempts: plan.cells.length,
    budgetUsd: 100,
    outDir: outDirFor(t),
    env: { PI_BIN: "/nonexistent/pi" },
  };
}

function readCell(outDir: string, runId: string): InterfaceCellResult {
  return JSON.parse(
    readFileSync(join(outDir, "cells", `${runId}.json`), "utf8"),
  ) as InterfaceCellResult;
}

test("records the first call with the arguments the transport received, plus the result the model saw", async (t) => {
  const { deps } = harness(
    happyRecords(
      callRecord("call-1", "read", { path: "src/pipeline/retry.ts" }),
      "src/pipeline/retry.ts — return 200 * attempt; — 800",
      [{ type: "turn_start" }, callRecord("call-2", "grep", { pattern: "800" })],
    ),
  );
  const plan = planFor(["unchanged-failing-test"], ["I0"]);
  const summary = await runInterfaceBench(optionsFor(t, plan), deps);

  assert.equal(summary.exitCode, 0);
  assert.equal(summary.stopped, "completed");
  const cell = readCell(summary.aggregatePath.replace(/aggregate\.json$/, ""), "unchanged-failing-test-variant-I0");

  assert.deepEqual(cell.firstCall, { toolName: "read", args: { path: "src/pipeline/retry.ts" } });
  assert.equal(cell.firstResult?.text, "FILE BODY: return 200 * attempt;");
  assert.equal(cell.firstResult?.isError, false);
  assert.deepEqual(cell.toolCalls, ["read", "grep"], "every call is counted, in order");
  assert.match(cell.assistantText, /200 \* attempt/);
  assert.equal(cell.outcome, "observed");
  assert.equal(cell.variantApplied, true);
  assert.equal(cell.fixtureCommit, "0123456789abcdef0123456789abcdef01234567");

  const score = scoreCell(cell, promptById("unchanged-failing-test"));
  assert.equal(score.selection.passed, true, score.selection.reason);
  assert.equal(score.arguments.passed, true, score.arguments.reason);
  assert.equal(score.comprehension.passed, true, score.comprehension.reason);
  assert.equal(score.totalCalls, 2);
  assert.equal(score.extraCalls, 1);
});

test("a wrong tool fails the selection assertion even when the arguments look fine", async (t) => {
  const { deps } = harness(
    happyRecords(callRecord("call-1", "grep", { path: "src/pipeline/retry.ts" }), "src/pipeline/retry.ts — 800"),
  );
  const plan = planFor(["unchanged-failing-test"], ["I0"]);
  const summary = await runInterfaceBench(optionsFor(t, plan), deps);
  const cell = readCell(pathOf(summary), "unchanged-failing-test-variant-I0");

  const score = scoreCell(cell, promptById("unchanged-failing-test"));
  assert.equal(score.selection.passed, false);
  assert.equal(score.selection.observed, "grep");
  assert.deepEqual(score.selection.expected, ["read"]);
  assert.match(score.selection.reason, /expected read/);
});

test("a malformed argument fails the argument assertion even when the tool is right", async (t) => {
  const { deps } = harness(happyRecords(callRecord("call-1", "read", { path: "" }), "src/pipeline/retry.ts — 800"));
  const plan = planFor(["unchanged-failing-test"], ["I0"]);
  const summary = await runInterfaceBench(optionsFor(t, plan), deps);
  const cell = readCell(pathOf(summary), "unchanged-failing-test-variant-I0");

  const score = scoreCell(cell, promptById("unchanged-failing-test"));
  assert.equal(score.selection.passed, true, score.selection.reason);
  assert.equal(score.arguments.passed, false);
  assert.match(score.arguments.reason, /path/);
});

test("the attempt cap stops the run with its own exit code and starts nothing more", async (t) => {
  const { deps, launches } = harness(happyRecords(callRecord("call-1", "read", { path: "src/pipeline/retry.ts" }), "x"));
  const plan = planFor(["unchanged-failing-test", "literal-header"], ["I0"]);
  const summary = await runInterfaceBench({ ...optionsFor(t, plan), maxAttempts: 1 }, deps);

  assert.equal(launches.length, 1, "the second cell is never started");
  assert.equal(summary.stopped, "attempts");
  assert.equal(summary.exitCode, EXIT_ATTEMPT_CAP);
  assert.equal(summary.cells.length, 1);
  const attempts = JSON.parse(readFileSync(join(pathOf(summary), "attempts.json"), "utf8")) as { used: number };  assert.equal(attempts.used, 1, "the counter is persisted, so a resumed run cannot retry past the cap");
});

test("the budget cap stops the run with its own exit code", async (t) => {
  const { deps, launches } = harness(
    happyRecords(callRecord("call-1", "read", { path: "src/pipeline/retry.ts" }), "x"),
    () => statsResponse(0.4),
  );
  const plan = planFor(["unchanged-failing-test", "literal-header"], ["I0"]);
  const summary = await runInterfaceBench({ ...optionsFor(t, plan), budgetUsd: 0.5 }, deps);

  assert.equal(launches.length, 1, "no further cell is started after the overrun");
  assert.equal(summary.stopped, "budget");
  assert.equal(summary.exitCode, EXIT_BUDGET_CAP);
  const aggregate = JSON.parse(readFileSync(summary.aggregatePath, "utf8")) as { stopped: string };
  assert.equal(aggregate.stopped, "budget");
});

test("a dollar cap the provider cannot confirm stops the run instead of running on", async (t) => {
  const { deps } = harness(
    () => [
      systemMessage(NATIVE_DECLARATIONS),
      { type: "turn_start" },
      callRecord("call-1", "read", { path: "src/pipeline/retry.ts" }),
      answerRecord("src/pipeline/retry.ts — 800"),
      SETTLED,
    ],
    () => undefined,
  );
  const plan = planFor(["unchanged-failing-test", "literal-header"], ["I0"]);
  const summary = await runInterfaceBench({ ...optionsFor(t, plan), budgetUsd: 5 }, deps);
  assert.equal(summary.stopped, "budget");
  assert.equal(summary.exitCode, EXIT_BUDGET_CAP);
  assert.equal(summary.cells.length, 1);
});

test("a live invocation without the approval variable is refused before any launch", async (t) => {
  const { deps, launches } = harness(happyRecords(callRecord("call-1", "read", {}), "x"));
  const lines: string[] = [];
  const exitCode = await main(
    ["--model", MODEL, "--max-attempts", "40", "--budget-usd", "5", "--out", outDirFor(t)],
    { env: {}, deps, write: (line) => lines.push(line), writeError: (line) => lines.push(line) },
  );
  assert.equal(exitCode, EXIT_REFUSED);
  assert.equal(launches.length, 0);
  assert.match(lines.join("\n"), /PI_CI_PILOT_APPROVED/);
});

test("a live invocation without the caps is refused before any launch", async (t) => {
  const { deps, launches } = harness(happyRecords(callRecord("call-1", "read", {}), "x"));
  const lines: string[] = [];
  const exitCode = await main(["--model", MODEL, "--out", outDirFor(t)], {
    env: APPROVED_ENV,
    deps,
    write: (line) => lines.push(line),
    writeError: (line) => lines.push(line),
  });
  assert.equal(exitCode, EXIT_REFUSED);
  assert.equal(launches.length, 0);
  assert.match(lines.join("\n"), /--max-attempts/);
  assert.match(lines.join("\n"), /--budget-usd/);
});

test("a plan larger than the cap is refused, not granted a larger cap", async (t) => {
  const { deps, launches } = harness(happyRecords(callRecord("call-1", "read", {}), "x"));
  const lines: string[] = [];
  const exitCode = await main(
    ["--model", MODEL, "--max-attempts", "1", "--budget-usd", "5", "--out", outDirFor(t)],
    { env: APPROVED_ENV, deps, write: (line) => lines.push(line), writeError: (line) => lines.push(line) },
  );
  assert.equal(exitCode, EXIT_REFUSED);
  assert.equal(launches.length, 0);
  assert.match(lines.join("\n"), /needs 40 attempts/);
});

test("a dry run prints the plan and exits zero without launching anything", async () => {
  const { deps, launches } = harness(happyRecords(callRecord("call-1", "read", {}), "x"));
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
  assert.match(text, /20 prompts x 2 variants = 40 cells/);
  assert.match(text, /I0 \(native\), I1 \(description\)/);
  assert.match(text, /no process was started/);
});

test("a variant whose application the declarations do not show is recorded as not applied, never as I0", async (t) => {
  const { deps, launches } = harness(() => [
    systemMessage(NATIVE_DECLARATIONS),
    { type: "turn_start" },
    answerRecord("src/pipeline/retry.ts — 800"),
    SETTLED,
  ]);
  const plan = planFor(["unchanged-failing-test"], ["I1"]);
  const summary = await runInterfaceBench(optionsFor(t, plan), deps);
  const cell = readCell(pathOf(summary), "unchanged-failing-test-variant-I1");

  assert.equal(cell.outcome, "variant-not-applied");
  assert.equal(cell.variantApplied, false);
  assert.match(cell.variantEvidence, /description/);
  assert.ok(
    launches[0]?.child.sends.some((command) => (command as { type?: string }).type === "abort"),
    "the cell is aborted instead of scoring the baseline as the variant",
  );
});

test("the variant the host really declared is recorded as applied", async (t) => {
  const { deps } = harness(() => [
    systemMessage(REWRITTEN_DECLARATIONS),
    { type: "turn_start" },
    callRecord("call-1", "read", { path: "src/pipeline/retry.ts" }),
    resultRecord("call-1", "read", "FILE BODY"),
    answerRecord("src/pipeline/retry.ts — 800"),
    SETTLED,
  ]);
  const plan = planFor(["unchanged-failing-test"], ["I1"]);
  const summary = await runInterfaceBench(optionsFor(t, plan), deps);
  const cell = readCell(pathOf(summary), "unchanged-failing-test-variant-I1");

  assert.equal(cell.outcome, "observed");
  assert.equal(cell.variantApplied, true);
  assert.match(cell.variantEvidence, /read, grep/);
});

test("the launch carries the variant's extension and its carrier, and nothing for I0", async (t) => {
  const { deps, launches } = harness(happyRecords(callRecord("call-1", "read", { path: "src/pipeline/retry.ts" }), "x"));
  const plan = planFor(["unchanged-failing-test"], ["I0", "I1"]);
  await runInterfaceBench(optionsFor(t, plan), deps);

  const [native, described] = launches;
  assert.ok(native !== undefined && described !== undefined);

  const extensionsOf = (args: readonly string[]): string[] =>
    args.flatMap((arg, position) => (arg === "-e" ? [args[position + 1] ?? ""] : []));
  const toolsOf = (args: readonly string[]): string[] => (args[args.indexOf("--tools") + 1] ?? "").split(",");

  assert.deepEqual(extensionsOf(native.launch.args), [], "I0 loads no extension");
  assert.deepEqual(toolsOf(native.launch.args).includes(DESCRIPTION_PROBE_TOOL), false);

  assert.deepEqual(
    extensionsOf(described.launch.args).map((path) => path.split("/").pop()),
    ["interface-descriptions.ts"],
  );
  // The carrier must be allowlisted or the host never collects its `prepareLoadout` hook, and the
  // declarations keep the host's own words. Keeping it out of the allowlist was the second
  // recorded attempt's failure, not a fix: the twenty cells refused themselves for the opposite
  // reason. Its own `hiddenDeclarations` keeps it out of the request.
  assert.equal(toolsOf(described.launch.args).includes(DESCRIPTION_PROBE_TOOL), true, "the carrier is active, so the hook runs");
  assert.equal(toolsOf(described.launch.args).includes("read"), true, "the native surface stays the same");
});

test("a run that measured no cell exits with its own code instead of reporting success", async (t) => {
  // The recorded failure: twenty I1 cells refused themselves and the process still exited 0, so a
  // run that answered nothing was readable as a completed one.
  const { deps } = harness(() => [systemMessage(NATIVE_DECLARATIONS), { type: "turn_start" }, SETTLED]);
  const outDir = outDirFor(t);
  const lines: string[] = [];
  const errors: string[] = [];
  const exitCode = await main(
    ["--model", MODEL, "--variants", "I1", "--max-attempts", "20", "--budget-usd", "100", "--out", outDir],
    {
      env: APPROVED_ENV,
      deps,
      write: (line) => lines.push(line),
      writeError: (line) => errors.push(line),
    },
  );

  assert.equal(exitCode, EXIT_NO_CELLS);
  const text = errors.join("\n");
  assert.match(text, /measured no cell/);
  assert.match(text, /`read` kept its own description/);
});

test("the live dependencies still own the fixture copy and the isolated agent directory", () => {
  const live = createLiveDependencies();
  assert.equal(typeof live.prepare, "function");
  assert.equal(typeof live.launch, "function");
});

test("the default selection is exactly the runnable variants, and a refused one is a selection error", () => {
  const selection = selectVariants(undefined);
  assert.equal(selection.ok, true);
  assert.deepEqual(
    selection.ok ? selection.variants.map((variant) => variant.id) : [],
    ["I0", "I1"],
  );
  const refused = selectVariants("I3");
  assert.equal(refused.ok, false);
  assert.match(refused.ok ? "" : refused.reason, /variant I3 is refused/);
});

/** The aggregate path's directory; the runner writes every cell beside it. */
function pathOf(summary: { readonly aggregatePath: string }): string {
  return summary.aggregatePath.replace(/aggregate\.json$/, "");
}
