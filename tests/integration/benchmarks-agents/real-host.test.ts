/**
 * The pilot runner against a real `pi --mode rpc` host (T12, questions 1-3).
 *
 * Each case runs one full cell through the runner's production launch path: `spawnRpcChild` with
 * the runner's own arguments, a fresh fixture worktree, a fresh isolated `--agent-dir`, and the
 * independent verifier. The provider is a local scripted extension, so nothing here needs a
 * credential, touches the network or calls a paid model. The only RPC wrapper in the test observes
 * the records and commands; the child itself is the real `spawnRpcChild`.
 */

import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { after, before, test } from "node:test";

import { armById } from "../../../benchmarks/agents/arms.ts";
import { assertTempPath } from "../../../benchmarks/agents/workspace.ts";
import {
  assistantUsages,
  declaredTools,
  findHost,
  makeScratch,
  pilotTask,
  recordsOfType,
  responseFor,
  runHostPilot,
  singleCellPlan,
  SKIP_HOST,
  type HostRuntime,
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

function newScratch(prefix: string): Scratch {
  const entry = makeScratch(prefix);
  scratch.push(entry);
  return entry;
}

const ANSWER = '{"found": false}\n';

test("the runner's launch arguments start a real host and the prompt handshake completes", async (t) => {
  const runtime = requireHost(t);
  const root = newScratch("pi-bench-host-launch-");
  const task = pilotTask("no-result");
  const arm = armById("A");

  const result = await runHostPilot(
    {
      scratch: root,
      plan: singleCellPlan(task, arm),
      maxAttempts: 1,
      budgetUsd: 1,
      fauxPlan: { steps: [{ calls: [{ tool: "write", args: { path: "answer.json", content: ANSWER } }] }] },
    },
    runtime,
  );

  const cell = result.summary.cells[0];
  const capture = result.launches[0];
  assert.ok(cell !== undefined && capture !== undefined);
  assert.equal(result.summary.exitCode, 0);
  assert.equal(result.summary.stopped, "completed");
  assert.equal(cell.outcome, "verified-pass");
  assert.deepEqual(cell.errors, []);
  assert.equal(cell.hostVersion, runtime.version);

  const args = capture.launch.args;
  assert.deepEqual(args.slice(0, 2), ["--mode", "rpc"]);
  assert.ok(args.includes("--no-session"));
  const valueOf = (flag: string): string | undefined => {
    const index = args.indexOf(flag);
    return index < 0 ? undefined : args[index + 1];
  };
  assert.equal(valueOf("--model"), "faux-1");
  assert.equal(valueOf("--provider"), "faux");
  assert.equal(valueOf("--thinking"), "high");
  assert.equal(valueOf("--tools"), arm.tools.join(","));
  assert.equal(args.includes("-e"), false, "native arm A loads no extension");
  const agentDir = valueOf("--agent-dir");
  assert.ok(agentDir !== undefined);
  assertTempPath(agentDir);
  assertTempPath(capture.launch.cwd);

  // The host answered the handshake and settled through the protocol, not through a timeout.
  const prompt = responseFor(capture.records, "prompt");
  assert.equal(prompt?.["success"], true);
  assert.deepEqual(prompt?.["data"], { disposition: "started" });
  const settled = recordsOfType(capture.records, "agent_settled");
  assert.equal(settled.length, 1);
  assert.equal(settled[0]?.["aborted"], false);
  const stats = responseFor(capture.records, "get_session_stats");
  assert.equal(stats?.["success"], true);
  assert.deepEqual([...(declaredTools(capture.records) ?? [])].sort(), [...arm.tools].sort());

  // The per-cell directories are removed again: nothing outside the OS temp directory was used.
  assert.equal(existsSync(agentDir), false);
  assert.equal(existsSync(capture.launch.cwd), false);
});

test("metrics are extracted from the real event stream", async (t) => {
  const runtime = requireHost(t);
  const root = newScratch("pi-bench-host-metrics-");
  const task = pilotTask("no-result");
  const arm = armById("D");

  const result = await runHostPilot(
    {
      scratch: root,
      plan: singleCellPlan(task, arm),
      maxAttempts: 1,
      budgetUsd: 1,
      fauxPlan: {
        steps: [
          { calls: [{ tool: "explore", args: { query: "scheduleBackfill" } }] },
          { calls: [{ tool: "bash", args: { command: "echo probe" } }] },
          { calls: [{ tool: "write", args: { path: "answer.json", content: ANSWER } }] },
        ],
      },
    },
    runtime,
  );

  const cell = result.summary.cells[0];
  const capture = result.launches[0];
  assert.ok(cell !== undefined && capture !== undefined);
  assert.equal(cell.outcome, "verified-pass");
  assert.deepEqual(cell.errors, []);

  const metrics = cell.metrics;
  assert.equal(metrics.turns, 4, "three tool turns plus the final answer turn");
  assert.equal(metrics.directToolCalls, 3);
  assert.equal(metrics.nestedToolCalls, 0);
  assert.equal(metrics.backendCalls, 1);
  assert.equal(metrics.commandExecutions, 1);
  assert.deepEqual(metrics.toolCallsByName, { explore: 1, bash: 1, write: 1 });
  assert.ok(
    typeof metrics.timeToFirstEditMs === "number" && metrics.timeToFirstEditMs > 0,
    "the time to the first write is recorded",
  );
  assert.ok(metrics.wallTimeMs >= (metrics.timeToFirstEditMs ?? 0));

  // Which usage fields the host really reports: no reasoning split and no provider-billed flag.
  const usages = assistantUsages(capture.records);
  assert.ok(usages.length >= 4);
  for (const usage of usages) {
    assert.deepEqual(Object.keys(usage).sort(), [
      "cacheRead",
      "cacheWrite",
      "cost",
      "input",
      "output",
      "totalTokens",
    ]);
    const cost = usage["cost"] as Record<string, unknown>;
    assert.deepEqual(Object.keys(cost).sort(), ["cacheRead", "cacheWrite", "input", "output", "total"]);
    assert.equal("reasoning" in usage, false, "the scripted provider reports no reasoning breakdown");
    assert.equal("totalFromProvider" in cost, false, "no billed total is reported");
    for (const field of ["input", "output", "cacheRead", "cacheWrite", "totalTokens"]) {
      assert.equal(typeof usage[field], "number", field);
    }
  }

  // Session totals replace the per-message sums and are labeled as the session total.
  const stats = responseFor(capture.records, "get_session_stats");
  assert.equal(stats?.["success"], true);
  const data = stats?.["data"] as {
    tokens: Record<string, number>;
    cost: number;
    contextUsage?: Record<string, unknown>;
  };
  assert.deepEqual(Object.keys(data.tokens).sort(), ["cacheRead", "cacheWrite", "input", "output", "total"]);
  assert.deepEqual(data.contextUsage?.["contextWindow"], 128_000);
  assert.equal(metrics.usageSource, "session-stats");
  assert.equal(metrics.costSource, "session-total");
  assert.equal(metrics.usage.total, data.tokens["total"]);
  assert.equal(metrics.usage.input, data.tokens["input"]);
  assert.equal(metrics.usage.output, data.tokens["output"]);
  assert.equal(metrics.usage.cacheRead, data.tokens["cacheRead"]);
  assert.equal(metrics.usage.cacheWrite, data.tokens["cacheWrite"]);
  assert.equal(metrics.usage.costUsd, data.cost);
  assert.equal(metrics.usage.reasoning, undefined);

  // A model-issued tool call carries no parent id, so it is a direct call.
  const starts = recordsOfType(capture.records, "tool_execution_start");
  assert.deepEqual(
    starts.map((record) => record["toolName"]),
    ["explore", "bash", "write"],
  );
  for (const start of starts) {
    assert.deepEqual(Object.keys(start).sort(), ["args", "toolCallId", "toolName", "type"]);
  }
});

test("a turn-limit abort stops a real host mid-run", async (t) => {
  const runtime = requireHost(t);
  const root = newScratch("pi-bench-host-turns-");
  const task = pilotTask("no-result", { maxTurns: 1, wallTimeMs: 600_000 });

  const result = await runHostPilot(
    {
      scratch: root,
      plan: singleCellPlan(task, armById("A")),
      maxAttempts: 1,
      budgetUsd: 1,
      fauxPlan: {
        steps: [
          { calls: [{ tool: "bash", args: { command: "echo one" } }] },
          { calls: [{ tool: "bash", args: { command: "echo two" } }] },
          { calls: [{ tool: "bash", args: { command: "echo three" } }] },
        ],
      },
    },
    runtime,
  );

  const cell = result.summary.cells[0];
  const capture = result.launches[0];
  assert.ok(cell !== undefined && capture !== undefined);
  assert.equal(cell.outcome, "turn-limit");
  assert.deepEqual(cell.errors, [], "the real host stopped on the abort instead of being killed");
  // The abort is requested on the first `turn_start` past the limit; the host may already have
  // begun that turn, so the recorded count is the request point, not a completed-turn count.
  assert.ok(cell.metrics.turns >= task.limits.maxTurns + 1);
  assert.ok(
    capture.sends.some(
      (command) =>
        (command as { type?: string }).type === "abort" && (command as { id?: string }).id === "abort-limit",
    ),
  );
  assert.equal(responseFor(capture.records, "abort")?.["success"], true);
  const settled = recordsOfType(capture.records, "agent_settled");
  assert.equal(settled[0]?.["aborted"], true);
  assert.equal(responseFor(capture.records, "get_session_stats")?.["success"], true);
  assert.equal(result.summary.exitCode, 0);
});

test("a wall-clock abort stops a real host that is executing a tool", async (t) => {
  const runtime = requireHost(t);
  const root = newScratch("pi-bench-host-wall-");
  const task = pilotTask("no-result", { maxTurns: 50, wallTimeMs: 1_500 });

  const result = await runHostPilot(
    {
      scratch: root,
      plan: singleCellPlan(task, armById("A")),
      maxAttempts: 1,
      budgetUsd: 1,
      fauxPlan: { steps: [{ calls: [{ tool: "bash", args: { command: "sleep 30" } }] }] },
    },
    runtime,
  );

  const cell = result.summary.cells[0];
  const capture = result.launches[0];
  assert.ok(cell !== undefined && capture !== undefined);

  // A real host has two legitimate outcomes at the wall-clock limit, and this case asserts the
  // contract of each one instead of a property that depends on machine load:
  //  - clean abort: within the runner's kill window the host drops the running tool, delivers
  //    "Command aborted", settles with `aborted: true` and still answers `get_session_stats`;
  //  - escalated kill: on a loaded machine the bash tool and the abort handling contend for CPU
  //    until that window expires, so the runner kills the host and reports the documented notice.
  //    The kill can preempt the tool result, the aborted settle and the stats response, so that
  //    outcome does not require them; the escalation is just the way the run stopped at the limit.
  const KILL_NOTICE = "the host did not stop after the wall-clock abort; it was killed";
  const killed = cell.errors.includes(KILL_NOTICE);

  // Contract of both outcomes: the wall timer stopped the run, its abort was sent to the host, the
  // bash command really ran, and nothing but the documented escalation was reported.
  assert.equal(cell.outcome, "wall-clock-limit");
  if (killed) {
    assert.deepEqual(cell.errors, [KILL_NOTICE], "an escalated run reports the kill and nothing else");
  } else {
    assert.deepEqual(cell.errors, [], "a host that stopped on the abort reports no error");
  }
  assert.ok(
    capture.sends.some(
      (command) =>
        (command as { type?: string }).type === "abort" && (command as { id?: string }).id === "abort-wall",
    ),
    "the wall timer sent the abort to the host",
  );
  assert.equal(cell.metrics.commandExecutions, 1);
  assert.equal(result.summary.exitCode, 0);

  // Whatever the host recorded before it stopped must be the aborted run: a recorded tool result is
  // the interrupted bash call and a recorded settle is an aborted one. A record is only missing
  // when the kill preempted it.
  const ended = recordsOfType(capture.records, "tool_execution_end").find(
    (record) => record["toolName"] === "bash",
  );
  if (ended !== undefined) {
    assert.equal(ended["isError"], true, "the interrupted bash call is reported as an error");
    const content = (ended["result"] as { content?: Array<{ text?: string }> } | undefined)?.content;
    assert.equal(content?.[0]?.text, "Command aborted");
  }
  const settledRecord = recordsOfType(capture.records, "agent_settled")[0];
  if (settledRecord !== undefined) {
    assert.equal(settledRecord["aborted"], true, "the settle of a stopped run is an aborted one");
  }
  const abortResponse = responseFor(capture.records, "abort");
  if (abortResponse !== undefined) {
    assert.equal(abortResponse["success"], true, "the host accepted the abort command it answered");
  }

  if (!killed) {
    // Clean outcome: every part of the abort contract must be present.
    assert.ok(abortResponse !== undefined, "a host that stopped on the abort answered it");
    assert.ok(settledRecord !== undefined, "a host that stopped on the abort settled the run");
    assert.ok(ended !== undefined, "a host that stopped on the abort delivered the tool result");
    assert.equal(responseFor(capture.records, "get_session_stats")?.["success"], true);
  }
});

test("the kill escalation stops a host that ignores the abort", async (t) => {
  const runtime = requireHost(t);
  const root = newScratch("pi-bench-host-kill-");
  const pidPath = root.path("stub.pid");
  // A process that behaves like a host stuck mid-run: it reports a turn, ignores every stdin
  // command including the abort, and keeps running until it is killed.
  const stub = root.path("stubborn.cjs");
  writeFileSync(
    stub,
    [
      "#!/usr/bin/env node",
      'const { writeFileSync } = require("node:fs");',
      "writeFileSync(process.env.PI_BENCH_STUB_PID, String(process.pid));",
      'console.log(JSON.stringify({ type: "turn_start" }));',
      "process.stdin.resume();",
      'process.stdin.on("data", () => {});',
      "setInterval(() => {}, 1000);",
      "",
    ].join("\n"),
  );
  chmodSync(stub, 0o755);

  const task = pilotTask("no-result", { maxTurns: 50, wallTimeMs: 300 });
  const result = await runHostPilot(
    {
      scratch: root,
      plan: singleCellPlan(task, armById("A")),
      maxAttempts: 1,
      budgetUsd: 1,
      piBin: stub,
      extraEnv: { PI_BENCH_STUB_PID: pidPath },
      fauxPlan: { steps: [] },
    },
    runtime,
  );

  const cell = result.summary.cells[0];
  assert.ok(cell !== undefined);
  assert.equal(cell.outcome, "wall-clock-limit");
  assert.ok(
    cell.errors.some((error) => error.includes("did not stop after the wall-clock abort")),
    cell.errors.join("\n"),
  );
  const pid = Number(readFileSync(pidPath, "utf8"));
  assert.ok(Number.isInteger(pid) && pid > 0);
  assert.throws(() => process.kill(pid, 0), "the killed host is no longer running");
});
