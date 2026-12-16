import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import {
  extractAutoTestDatabaseMetrics,
  extractAutoTestMetrics,
  extractAutoTestSummarySignals,
} from "../../../../benchmarks/agents/autotest-metrics.ts";
import {
  extractMetrics,
  serializeRawTranscript,
} from "../../../../benchmarks/agents/metrics.ts";
import { classifyBenchTestCommand } from "../../../../benchmarks/agents/test-commands.ts";
import type { RpcRecord } from "../../../../benchmarks/agents/rpc.ts";
import type { ObservedRecord } from "../../../../benchmarks/agents/types.ts";
import { openAutotestStore } from "../../../../lib/autotest/store.ts";

const STARTED_AT = 1_000;
const FINISHED_AT = 10_000;
const HASH = "a".repeat(64);
const HASH_B = "b".repeat(64);

function observed(type: string, atMs: number, fields: Record<string, unknown> = {}): ObservedRecord {
  const record: RpcRecord = { type, ...fields };
  return { record, atMs };
}

function bashStart(callId: string, atMs: number, command: string): ObservedRecord {
  return observed("tool_execution_start", atMs, {
    toolCallId: callId,
    toolName: "bash",
    args: { command },
  });
}

function toolEnd(callId: string, atMs: number, toolName = "bash", text = ""): ObservedRecord {
  return observed("tool_execution_end", atMs, {
    toolCallId: callId,
    toolName,
    result: { content: [{ type: "text", text }] },
    isError: false,
  });
}

function tempAgentDir(t: TestContext): string {
  const directory = mkdtempSync(join(tmpdir(), "pilot-autotest-metrics-"));
  t.after(() => {
    rmSync(directory, { recursive: true, force: true });
  });
  return directory;
}

function seedHookDatabase(agentDir: string, workspaceRoot: string): void {
  const opened = openAutotestStore({ agentDir });
  assert.equal(opened.status, "opened", `store opens: ${JSON.stringify(opened)}`);
  const { store } = opened;
  const workspace = { id: "ws-1", root: workspaceRoot };
  try {
    const hookRun = store.recordRun({
      workspace,
      complete: false,
      filtered: true,
      hermetic: true,
      command: "node --test tests/catalog.test.mjs",
      runner: "node-test",
      adapterVersion: "1.0.0",
      filter: "hook:edit:selected:src/catalog.mjs",
      envFingerprint: HASH,
      configFingerprint: HASH_B,
      startedAt: 1_000,
      finishedAt: 1_250,
      exitCode: 0,
    });
    assert.equal(hookRun.status, "found");
    if (hookRun.status !== "found") return;
    store.recordTestResults(hookRun.value.runId, [
      {
        testId: "t1",
        file: "tests/catalog.test.mjs",
        name: "adds item",
        kind: "unit",
        outcome: "pass",
        durationMs: 12,
        testFileDigest: HASH,
        dependencyDigest: HASH_B,
      },
      {
        testId: "t2",
        file: "tests/catalog.test.mjs",
        name: "formats item",
        kind: "unit",
        outcome: "pass",
        durationMs: 0,
        testFileDigest: HASH,
        dependencyDigest: HASH_B,
      },
    ]);
    store.recordRunDetail({
      runId: hookRun.value.runId,
      workspaceId: workspace.id,
      output:
        "ok\nRecycled 1 PASS target(s) from complete stored runs: tests/catalog.test.mjs::formats item",
      truncated: false,
    });

    const widened = store.recordRun({
      workspace,
      complete: false,
      filtered: true,
      hermetic: true,
      command: "node --test",
      runner: "node-test",
      adapterVersion: "1.0.0",
      filter: "hook:write:whole-suite:src/money.mjs",
      envFingerprint: HASH,
      configFingerprint: HASH_B,
      startedAt: 2_000,
      finishedAt: 2_400,
      exitCode: null,
    });
    assert.equal(widened.status, "found");
    if (widened.status === "found") {
      store.recordRunDetail({
        runId: widened.value.runId,
        workspaceId: workspace.id,
        output: "",
        truncated: false,
        reason: "timeout",
      });
    }

    const bashComplete = store.recordRun({
      workspace,
      complete: true,
      filtered: false,
      hermetic: true,
      command: "node --test",
      runner: "node-test",
      adapterVersion: "1.0.0",
      envFingerprint: HASH,
      configFingerprint: HASH_B,
      startedAt: 3_000,
      finishedAt: 3_500,
      exitCode: 0,
    });
    assert.equal(bashComplete.status, "found");
    if (bashComplete.status === "found") {
      store.recordTestResults(bashComplete.value.runId, [
        {
          testId: "t1",
          file: "tests/catalog.test.mjs",
          name: "adds item",
          kind: "unit",
          outcome: "pass",
          durationMs: 10,
          testFileDigest: HASH,
          dependencyDigest: HASH_B,
        },
      ]);
    }

    const bashFiltered = store.recordRun({
      workspace,
      complete: false,
      filtered: true,
      hermetic: true,
      command: "node --test tests/catalog.test.mjs",
      runner: "node-test",
      adapterVersion: "1.0.0",
      filter: "bash:paths",
      envFingerprint: HASH,
      configFingerprint: HASH_B,
      startedAt: 4_000,
      finishedAt: 4_200,
      exitCode: 0,
    });
    assert.equal(bashFiltered.status, "found");
  } finally {
    store.close();
  }
}

test("bash test commands are classified conservatively into full, filtered and unknown", () => {
  assert.deepEqual(classifyBenchTestCommand("node --test"), {
    isTestCommand: true,
    category: "full",
    complete: true,
    filtered: false,
    normalizedCommand: "node --test",
    adapterId: "node-test",
  });
  const filtered = classifyBenchTestCommand("node --test tests/catalog.test.mjs");
  assert.equal(filtered.isTestCommand, true);
  assert.equal(filtered.category, "filtered");
  assert.equal(filtered.filtered, true);
  assert.equal(filtered.complete, false);

  const pytest = classifyBenchTestCommand("pytest -k smoke");
  assert.equal(pytest.category, "filtered");
  assert.equal(pytest.adapterId, "pytest");

  const npmFull = classifyBenchTestCommand("npm test");
  assert.equal(npmFull.isTestCommand, true);
  assert.equal(npmFull.category, "full");

  const npmSelection = classifyBenchTestCommand("npm test -- tests/catalog.test.mjs");
  assert.equal(npmSelection.category, "filtered");

  const unknownScript = classifyBenchTestCommand("npm run test:integration");
  assert.equal(unknownScript.isTestCommand, true);
  assert.equal(unknownScript.category, "unknown");

  const compound = classifyBenchTestCommand("cd . && node --test");
  assert.equal(compound.isTestCommand, true);
  assert.equal(compound.category, "unknown");

  const notTest = classifyBenchTestCommand("echo hello");
  assert.equal(notTest.isTestCommand, false);
  assert.equal(notTest.category, "none");
});

test("test-command counts, turns, durations, edit ordering and repeats come from ordered events", () => {
  const records: readonly ObservedRecord[] = [
    observed("turn_start", 1_500),
    observed("tool_execution_start", 1_600, { toolCallId: "edit-1", toolName: "edit", args: { path: "src/order.mjs" } }),
    observed("tool_execution_end", 1_700, { toolCallId: "edit-1", toolName: "edit", result: { content: [] }, isError: false }),
    bashStart("t1", 1_800, "node --test tests/catalog.test.mjs"),
    toolEnd("t1", 2_300, "bash", "ok"),
    observed("turn_start", 3_000),
    bashStart("t2", 3_100, "node --test tests/catalog.test.mjs"),
    toolEnd("t2", 3_900, "bash", "ok"),
    bashStart("t3", 4_000, "pytest -k smoke"),
    toolEnd("t3", 4_500, "bash", "ok"),
    bashStart("t4", 4_600, "npm test"),
    toolEnd("t4", 5_600, "bash", "ok"),
    bashStart("t5", 5_700, "npm run test:integration"),
    toolEnd("t5", 6_000, "bash", "ok"),
    bashStart("t6", 6_100, "echo hello"),
    toolEnd("t6", 6_200, "bash", "hello"),
    observed("turn_start", 7_000),
    bashStart("t7", 7_100, "node --test tests/money.test.mjs"),
    toolEnd("t7", 7_300, "bash", "ok"),
  ];
  const metrics = extractMetrics({
    records,
    startedAtMs: STARTED_AT,
    finishedAtMs: FINISHED_AT,
    backendTools: [],
  });
  assert.equal(metrics.testCommandsTotal, 6, "five earlier test commands plus one repeat in turn 3");
  assert.equal(metrics.testCommandsFull, 1);
  assert.equal(metrics.testCommandsFiltered, 4, "three filtered plus the repeated filtered command");
  assert.equal(metrics.testCommandsUnknown, 1);
  assert.equal(metrics.testCommandTurns, 3, "all three turns contain a test command");
  assert.equal(metrics.testCommandWallMs, 500 + 800 + 500 + 1_000 + 300 + 200);
  assert.equal(metrics.testCommandsAfterEdit, 6);
  assert.equal(metrics.testCommandsSameTurnAfterEdit, 1, "only t1 shares the edit's turn and follows it");
  assert.equal(metrics.repeatedTestCommands, 1, "one repeated invocation beyond the first identical command");
  assert.equal(metrics.repeatedTestCommandGroups, 1);

  const noEdit = extractMetrics({
    records: [
      observed("turn_start", 1_500),
      bashStart("b1", 1_800, "node --test"),
      toolEnd("b1", 2_000, "bash", "ok"),
    ],
    startedAtMs: STARTED_AT,
    finishedAtMs: FINISHED_AT,
    backendTools: [],
  });
  assert.equal(noEdit.testCommandsAfterEdit, 0);
  assert.equal(noEdit.testCommandsSameTurnAfterEdit, 0);
  assert.equal(noEdit.testCommandsTotal, 1);
  assert.equal(noEdit.testCommandsFull, 1);
});

test("raw transcript lines carry when each record occurred and paired tool durations", () => {
  const records: readonly ObservedRecord[] = [
    observed("turn_start", 1_500),
    bashStart("call_1", 1_800, "node --test"),
    toolEnd("call_1", 2_300, "bash", "ok"),
  ];
  const raw = serializeRawTranscript(records);
  const lines = raw
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  assert.equal(lines.length, 3);
  for (const line of lines) {
    assert.equal(typeof line["type"], "string", "raw lines keep the record fields at top level");
    assert.equal(typeof line["atMs"], "number");
    assert.equal(line["at"], new Date(line["atMs"] as number).toISOString());
  }
  const start = lines.find((line) => line["type"] === "tool_execution_start");
  const end = lines.find((line) => line["type"] === "tool_execution_end");
  assert.equal(start?.["durationMs"], 500);
  assert.equal(end?.["durationMs"], 500);
  assert.equal(start?.["atMs"], 1_800);
  assert.equal(end?.["atMs"], 2_300);
});

test("autotest summary signals are detected in tool results and event text without double counting", () => {
  const records: readonly ObservedRecord[] = [
    toolEnd("w1", 2_000, "write", "Wrote src/order.mjs\nTransitive tests 1/2 FAILED (1 failed), detail in AT-1"),
    toolEnd("w2", 2_100, "write", "Wrote tests/catalog.test.mjs\nTest changed 2/2 PASSED, detail in AT-2"),
    toolEnd("w3", 2_200, "edit", "Edited src/catalog.mjs\nTransitive tests 3/3 PASSED (1 recycled), detail in AT-3"),
    observed("message_end", 2_300, {
      message: {
        role: "assistant",
        content: [
          {
            type: "text",
            text: "Summary: Transitive tests 3/3 PASSED (1 recycled), detail in AT-3",
          },
        ],
      },
    }),
  ];
  const signals = extractAutoTestSummarySignals(records);
  assert.deepEqual(signals, {
    total: 3,
    transitive: 2,
    testChanged: 1,
    passed: 2,
    failed: 1,
    recycledTests: 1,
    refs: ["AT-1", "AT-2", "AT-3"],
  });
  const metrics = extractMetrics({
    records,
    startedAtMs: STARTED_AT,
    finishedAtMs: FINISHED_AT,
    backendTools: [],
  });
  assert.deepEqual(metrics.autoTest?.summaries, signals);
  assert.equal(metrics.testCommandsTotal, 0, "the old metrics remain present and zero");
  assert.equal(metrics.turns, 0);
});

test("the autotest DB counters read source, complete/filtered, recycle, widen, timeout and durations read-only", (t) => {
  const agentDir = tempAgentDir(t);
  const workspaceRoot = join(agentDir, "workspace");
  assert.equal(extractAutoTestDatabaseMetrics(agentDir), undefined, "absent DB is omitted gracefully");
  seedHookDatabase(agentDir, workspaceRoot);

  const db = extractAutoTestDatabaseMetrics(agentDir);
  assert.ok(db !== undefined, "present DB is read");
  assert.equal(db.dbPresent, true);
  assert.equal(db.runsTotal, 4);
  assert.deepEqual(db.runsBySource, { hook: 2, bash: 2, unknown: 0 });
  assert.equal(db.hookRuns, 2);
  assert.equal(db.completeRuns, 1);
  assert.equal(db.filteredRuns, 3);
  assert.equal(db.hookCompleteRuns, 0);
  assert.equal(db.hookFilteredRuns, 2);
  assert.equal(db.recycledTests, 1);
  assert.equal(db.recycledRuns, 1);
  assert.equal(db.widenRuns, 1);
  assert.deepEqual(db.widenReasons, { "whole-suite": 1 });
  assert.equal(db.timeoutRuns, 1);
  assert.deepEqual(db.timeoutReasons, { timeout: 1 });
  assert.deepEqual(db.failureReasons, { timeout: 1 });
  assert.equal(db.selectedTests, 3);
  assert.equal(db.executedTests, 2, "recycled test result is not counted as executed");
  assert.equal(db.hookSelectedTests, 2);
  assert.equal(db.hookExecutedTests, 1);
  assert.equal(db.hookDurationSumMs, 650);
  assert.equal(db.hookDurationMaxMs, 400);
  assert.equal(db.hookDurationSamples, 2);

  const combined = extractAutoTestMetrics(agentDir, [
    toolEnd("w1", 2_000, "write", "Transitive tests 1/1 PASSED, detail in AT-9"),
  ]);
  assert.ok(combined !== undefined);
  assert.equal(combined.dbPresent, true);
  assert.equal(combined.runsTotal, 4);
  assert.equal(combined.summaries.total, 1);
  assert.deepEqual(combined.summaries.refs, ["AT-9"]);
});
