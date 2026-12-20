import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { armById } from "../../../../benchmarks/agents/arms.ts";
import { TASKS } from "../../../../benchmarks/agents/corpus/tasks.ts";
import { buildPlan } from "../../../../benchmarks/agents/plan.ts";
import type { RpcChild, RpcLaunch, RpcRecord } from "../../../../benchmarks/agents/rpc.ts";
import {
  DEFAULT_INACTIVITY_TIMEOUT_MS,
  main,
  runPilot,
  type PilotDependencies,
  type PilotOptions,
} from "../../../../benchmarks/agents/runner.ts";
import type { AgentTask } from "../../../../benchmarks/agents/types.ts";

/**
 * The inactivity (stall) timeout beside the wall/turn limits: a child that produces no RPC
 * record for the configured window is killed and recorded as `inactivity-timeout`, records
 * inside the window reset it, and the older limits keep their own outcomes. The fake child
 * below emits on real timers; every timeout here is tens of milliseconds and margins are
 * multiples of the emit interval, so the scenarios stay deterministic without a process.
 */

interface TimedEvent {
  readonly atMs: number;
  readonly record: RpcRecord;
}

class TimedFakeChild implements RpcChild {
  readonly sends: unknown[] = [];
  killed = false;
  closed = false;
  private exited = false;
  private readonly timers: NodeJS.Timeout[] = [];
  private readonly recordListeners: Array<(record: RpcRecord) => void> = [];
  private readonly exitListeners: Array<(code: number | null) => void> = [];

  private readonly events: readonly TimedEvent[];
  private readonly settleOnAbort: boolean;

  constructor(events: readonly TimedEvent[], settleOnAbort: boolean) {
    this.events = events;
    this.settleOnAbort = settleOnAbort;
  }

  onRecord(listener: (record: RpcRecord) => void): void {
    this.recordListeners.push(listener);
  }

  onExit(listener: (code: number | null) => void): void {
    this.exitListeners.push(listener);
  }

  stderr(): string {
    return "";
  }

  send(command: unknown): void {
    this.sends.push(command);
    const type = (command as { type?: string }).type;
    if (type === "prompt") {
      for (const event of this.events) {
        this.timers.push(
          setTimeout(() => {
            if (!this.exited) {
              this.emit(event.record);
            }
          }, event.atMs),
        );
      }
      return;
    }
    if (type === "abort" && this.settleOnAbort) {
      this.timers.push(setTimeout(() => this.emit({ type: "agent_settled", aborted: true }), 5));
      return;
    }
    if (type === "get_session_stats") {
      this.emit({
        type: "response",
        command: "get_session_stats",
        success: true,
        data: { tokens: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, total: 15 }, cost: 0.01 },
      });
      this.exit(0);
    }
  }

  close(): void {
    this.closed = true;
  }

  kill(): void {
    this.killed = true;
    for (const timer of this.timers) {
      clearTimeout(timer);
    }
    this.exit(null);
  }

  private emit(record: RpcRecord): void {
    for (const listener of [...this.recordListeners]) {
      listener(record);
    }
  }

  private exit(code: number | null): void {
    if (this.exited) {
      return;
    }
    this.exited = true;
    for (const timer of this.timers) {
      clearTimeout(timer);
    }
    for (const listener of [...this.exitListeners]) {
      listener(code);
    }
  }
}

function task(overrides: Partial<AgentTask["limits"]> = {}): AgentTask {
  const found = TASKS.find((candidate) => candidate.taskClass === "structural-edit");
  assert.ok(found);
  return { ...found, limits: { ...found.limits, wallTimeMs: 60_000, ...overrides } };
}

interface Harness {
  readonly deps: PilotDependencies;
  readonly children: TimedFakeChild[];
}

function harness(events: readonly TimedEvent[], settleOnAbort = false): Harness {
  const children: TimedFakeChild[] = [];
  let clock = 1_700_000_000_000;
  const deps: PilotDependencies = {
    now: () => {
      clock += 100;
      return clock;
    },
    hostVersion: () => "1.8.0-test",
    prepare: async () => {
      const root = mkdtempSync(join(tmpdir(), "pilot-inactivity-test-"));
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
    indexPrep: async () => ({ ms: 0 }),
    launch: (_launch: RpcLaunch) => {
      const child = new TimedFakeChild(events, settleOnAbort);
      children.push(child);
      return child;
    },
    verify: async (verifiedTask) => ({
      passed: true,
      probe: verifiedTask.verifier.probe,
      exitCode: 0,
      failures: [],
      output: "",
    }),
  };
  return { deps, children };
}

function pilotOptions(t: TestContext, agentTask: AgentTask, overrides: Partial<PilotOptions> = {}): PilotOptions {
  const outDir = mkdtempSync(join(tmpdir(), "pilot-inactivity-out-"));
  t.after(() => {
    rmSync(outDir, { recursive: true, force: true });
  });
  return {
    plan: buildPlan({ tasks: [agentTask], arms: [armById("A")], model: "example/model" }),
    maxAttempts: 1,
    budgetUsd: 100,
    outDir,
    env: { PI_BIN: "/nonexistent/pi" },
    ...overrides,
  };
}

const TURN: RpcRecord = { type: "turn_start" };

test("a child silent beyond the inactivity window is killed and recorded as inactivity-timeout", async (t) => {
  const { deps, children } = harness([{ atMs: 5, record: TURN }]);
  const summary = await runPilot(
    pilotOptions(t, task(), { inactivityTimeoutMs: 50 }),
    deps,
  );

  const cell = summary.cells[0];
  assert.ok(cell);
  assert.equal(cell.outcome, "inactivity-timeout");
  assert.equal(children[0]?.killed, true, "the stalled child is killed, not left running");
  assert.ok(
    cell.errors.some((line) => /inactivity/.test(line)),
    `the evidence names the stall: ${cell.errors.join("; ")}`,
  );
  assert.equal(summary.exitCode, 0, "a timeout cell is evidence like a turn-limit cell, not a runner crash");
});

test("records inside the window reset the inactivity timer, so steady activity survives past it", async (t) => {
  const events: TimedEvent[] = [{ atMs: 5, record: TURN }];
  for (let index = 1; index <= 6; index += 1) {
    events.push({ atMs: 5 + index * 15, record: { type: "tool_execution_start", toolCallId: `c${index}`, toolName: "read", args: {} } });
  }
  events.push({ atMs: 120, record: { type: "agent_settled", aborted: false } });
  const { deps, children } = harness(events);
  // 120 ms of activity under a 60 ms window: only the resets keep it alive.
  const summary = await runPilot(pilotOptions(t, task(), { inactivityTimeoutMs: 60 }), deps);

  assert.equal(summary.cells[0]?.outcome, "verified-pass");
  assert.equal(children[0]?.killed, false, "an active child is never killed");
});

test("a zero inactivity timeout disables the guard", async (t) => {
  const events: TimedEvent[] = [
    { atMs: 5, record: TURN },
    { atMs: 90, record: { type: "agent_settled", aborted: false } },
  ];
  const { deps, children } = harness(events);
  const summary = await runPilot(pilotOptions(t, task(), { inactivityTimeoutMs: 0 }), deps);

  assert.equal(summary.cells[0]?.outcome, "verified-pass", "a 90 ms gap passes when the guard is off");
  assert.equal(children[0]?.killed, false);
});

test("the wall-clock limit still wins its own outcome when the inactivity guard is generous", async (t) => {
  const { deps, children } = harness([{ atMs: 5, record: TURN }], true);
  const summary = await runPilot(
    pilotOptions(t, task({ wallTimeMs: 40 }), { inactivityTimeoutMs: 60_000 }),
    deps,
  );

  assert.equal(summary.cells[0]?.outcome, "wall-clock-limit");
  assert.ok(
    children[0]?.sends.some((command) => (command as { id?: string }).id === "abort-wall"),
    "the wall path still aborts first, as before",
  );
});

test("the default inactivity window is bounded and larger than a normal record gap", () => {
  assert.ok(DEFAULT_INACTIVITY_TIMEOUT_MS >= 60_000, "the shipped default must not kill ordinary cells");
  assert.ok(Number.isInteger(DEFAULT_INACTIVITY_TIMEOUT_MS));
});

test("the CLI refuses a non-integer or negative inactivity timeout before launching", async (t) => {
  for (const value of ["abc", "-5", "1.5"]) {
    const { deps, children } = harness([]);
    const lines: string[] = [];
    const outDir = mkdtempSync(join(tmpdir(), "pilot-inactivity-cli-"));
    t.after(() => rmSync(outDir, { recursive: true, force: true }));
    writeFileSync(join(outDir, ".keep"), "");
    const exitCode = await main(
      ["--model", "example/model", "--max-attempts", "1", "--budget-usd", "1", "--inactivity-timeout-ms", value, "--out", outDir],
      {
        env: { PI_CI_PILOT_APPROVED: "1", PI_PILOT_CODEGRAPH_EXTENSION: "/opt/codegraph/ext.ts" },
        deps,
        write: (line) => lines.push(line),
        writeError: (line) => lines.push(line),
      },
    );
    assert.equal(exitCode, 2, `${value}: ${lines.join("\n")}`);
    assert.equal(children.length, 0, `${value} launches nothing`);
    assert.ok(lines.join("\n").includes("--inactivity-timeout-ms"), `${value}: ${lines.join("\n")}`);
  }
});

test("the CLI accepts --inactivity-timeout-ms on an approved run", async (t) => {
  const events: TimedEvent[] = [
    { atMs: 5, record: TURN },
    { atMs: 15, record: { type: "agent_settled", aborted: false } },
  ];
  const { deps } = harness(events);
  const lines: string[] = [];
  const outDir = mkdtempSync(join(tmpdir(), "pilot-inactivity-cli-"));
  t.after(() => rmSync(outDir, { recursive: true, force: true }));
  const exitCode = await main(
    [
      "--suite",
      "headroom",
      "--arms",
      "A",
      "--model",
      "example/model",
      "--max-attempts",
      "4",
      "--budget-usd",
      "100",
      "--inactivity-timeout-ms",
      "60000",
      "--out",
      outDir,
    ],
    {
      env: { PI_CI_PILOT_APPROVED: "1", PI_PILOT_CODEGRAPH_EXTENSION: "/opt/codegraph/ext.ts" },
      deps,
      write: (line) => lines.push(line),
      writeError: (line) => lines.push(line),
    },
  );
  assert.equal(exitCode, 0, lines.join("\n"));
});

test("an empty inactivity argument is refused instead of disabling the stall guard", async () => {
  const { deps, children } = harness([]);
  const lines: string[] = [];
  const result = await main(["--dry-run", "--model", "example/model", "--inactivity-timeout-ms", ""], {
    deps, env: {}, write: (line) => { lines.push(line); }, writeError: (line) => { lines.push(line); },
  });
  assert.equal(result, 2);
  assert.ok(lines.some((line) => line.includes("--inactivity-timeout-ms")));
  assert.equal(children.length, 0);
});
