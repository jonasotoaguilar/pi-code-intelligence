/**
 * One full pilot cell per arm against a real `pi --mode rpc` host (T12, question 4).
 *
 * Arms A, C and D each run end to end on the scripted fixture worktree: the scripted provider
 * issues the tool calls, the real tools write `answer.json`, and the independent verifier runs
 * the corpus probe. Arm C and D load this package, so `explore` (and `recall` for D) must be in
 * the tool set the host declares; arm A must not have them.
 */

import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { armById } from "../../../benchmarks/agents/arms.ts";
import type { ArmDefinition } from "../../../benchmarks/agents/types.ts";
import {
  activeTools,
  declaredTools,
  findHost,
  makeScratch,
  pilotTask,
  runHostPilot,
  singleCellPlan,
  SKIP_HOST,
  type HostRuntime,
  type HostPilotResult,
  type Scratch,
} from "./support/host.ts";

const scratch: Scratch[] = [];
let host: HostRuntime | undefined;

before(() => {
  host = findHost();
});

after(() => {
  for (const entry of scratch) entry.dispose();
});

function requireHost(t: { skip: (message: string) => void }): HostRuntime {
  if (host === undefined) {
    t.skip(SKIP_HOST);
    return { command: "pi", prefix: [], version: "unknown" };
  }
  return host;
}

const ANSWER = '{"found": false}\n';

function newScratch(prefix: string): Scratch {
  const entry = makeScratch(prefix);
  scratch.push(entry);
  return entry;
}

interface ArmRun {
  readonly result: HostPilotResult;
  readonly arm: ArmDefinition;
}

async function runArm(
  runtime: HostRuntime,
  prefix: string,
  armId: "A" | "C" | "D",
  calls: readonly { tool: string; args: Record<string, unknown> }[],
): Promise<ArmRun> {
  const arm = armById(armId);
  const root = newScratch(prefix);
  const result = await runHostPilot(
    {
      scratch: root,
      plan: singleCellPlan(pilotTask("no-result"), arm),
      maxAttempts: 1,
      budgetUsd: 1,
      fauxPlan: { steps: calls.map((call) => ({ calls: [call] })) },
    },
    runtime,
  );
  return { result, arm };
}

function assertVerified({ result, arm }: ArmRun, runtime: HostRuntime): void {
  const cell = result.summary.cells[0];
  const capture = result.launches[0];
  assert.ok(cell !== undefined && capture !== undefined);
  assert.equal(cell.armId, arm.id);
  assert.equal(cell.outcome, "verified-pass", cell.errors.join("\n"));
  assert.deepEqual(cell.errors, []);
  assert.equal(cell.verifier.passed, true, cell.verifier.output);
  assert.equal(cell.verifier.exitCode, 0);
  assert.equal(cell.hostVersion, runtime.version);
  assert.equal(cell.metrics.usageSource, "session-stats");

  const declared = declaredTools(capture.records) ?? [];
  assert.deepEqual([...declared].sort(), [...arm.tools].sort());
  const active = activeTools(result.observations);
  for (const tool of arm.tools) {
    assert.ok(active.includes(tool), `${arm.id} active tool ${tool}: ${active.join(",")}`);
  }
  assert.equal(active.includes("explore"), arm.features.explore, `${arm.id} explore presence`);
  assert.equal(active.includes("recall"), arm.features.recall, `${arm.id} recall presence`);
}

/** The tool results the scripted host delivered, keyed by tool name. */
function toolResults(result: HostPilotResult): Array<{ toolName?: string; isError?: boolean; text?: string }> {
  return result.observations
    .filter((entry) => entry.event === "tool_result")
    .map((entry) => ({
      ...(entry.toolName === undefined ? {} : { toolName: entry.toolName }),
      ...(entry.isError === undefined ? {} : { isError: entry.isError }),
      ...(entry.text === undefined ? {} : { text: entry.text }),
    }));
}

test("arm A runs end to end with native tools only", async (t) => {
  const runtime = requireHost(t);
  const run = await runArm(runtime, "pi-bench-arm-a-", "A", [
    { tool: "read", args: { path: "package.json" } },
    { tool: "grep", args: { pattern: "scheduleBackfill" } },
    { tool: "write", args: { path: "answer.json", content: ANSWER } },
  ]);

  assertVerified(run, runtime);
  const cell = run.result.summary.cells[0];
  assert.ok(cell !== undefined);
  assert.deepEqual(cell.metrics.toolCallsByName, { read: 1, grep: 1, write: 1 });
  assert.equal(cell.metrics.backendCalls, 0);
  assert.equal(cell.metrics.commandExecutions, 0);
  assert.equal(cell.metrics.directToolCalls, 3);

  const results = toolResults(run.result);
  assert.equal(results.find((entry) => entry.toolName === "read")?.isError, false);
  assert.equal(results.find((entry) => entry.toolName === "grep")?.isError, false);
  assert.equal(results.find((entry) => entry.toolName === "write")?.isError, false);
});

test("arm C runs end to end with explore from this package", async (t) => {
  const runtime = requireHost(t);
  const run = await runArm(runtime, "pi-bench-arm-c-", "C", [
    { tool: "explore", args: { query: "scheduleBackfill" } },
    { tool: "write", args: { path: "answer.json", content: ANSWER } },
  ]);

  assertVerified(run, runtime);
  const cell = run.result.summary.cells[0];
  assert.ok(cell !== undefined);
  assert.deepEqual(cell.metrics.toolCallsByName, { explore: 1, write: 1 });
  assert.equal(cell.metrics.backendCalls, 1, "the explore call is the retrieval backend call");
  assert.equal(cell.metrics.directToolCalls, 2);

  const capture = run.result.launches[0];
  assert.ok(capture !== undefined);
  const extensions = capture.launch.args.flatMap((arg, index) =>
    arg === "-e" ? [capture.launch.args[index + 1]] : [],
  );
  assert.deepEqual(
    extensions.map((path) => path?.split("/").slice(-2).join("/")),
    ["extensions/index.ts"],
  );
  const explored = toolResults(run.result).find((entry) => entry.toolName === "explore");
  assert.equal(explored?.isError, false, explored?.text);
  assert.match(explored?.text ?? "", /^Result:/);
});

test("arm D runs end to end with explore and recall from this package", async (t) => {
  const runtime = requireHost(t);
  const run = await runArm(runtime, "pi-bench-arm-d-", "D", [
    { tool: "explore", args: { query: "scheduleBackfill" } },
    { tool: "recall", args: { id: "Rabcdef-001" } },
    { tool: "write", args: { path: "answer.json", content: ANSWER } },
  ]);

  assertVerified(run, runtime);
  const cell = run.result.summary.cells[0];
  assert.ok(cell !== undefined);
  assert.deepEqual(cell.metrics.toolCallsByName, { explore: 1, recall: 1, write: 1 });
  assert.equal(cell.metrics.backendCalls, 2);
  assert.equal(cell.metrics.directToolCalls, 3);

  const results = toolResults(run.result);
  // The recall tool really ran: an unknown id is an explicit error result, never a rerun.
  const recalled = results.find((entry) => entry.toolName === "recall");
  assert.equal(recalled?.isError, true);
  assert.match(recalled?.text ?? "", /Not found/);
  assert.equal(results.find((entry) => entry.toolName === "write")?.isError, false);
});
