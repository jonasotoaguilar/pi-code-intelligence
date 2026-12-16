import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { armById } from "../../../../benchmarks/agents/arms.ts";
import { AUTOTEST_TDD_TASKS } from "../../../../benchmarks/agents/corpus/autotest-tdd/tasks.ts";
import { buildPlan } from "../../../../benchmarks/agents/plan.ts";
import { runPilot, type PilotDependencies } from "../../../../benchmarks/agents/runner.ts";
import { TOOL_OWNER_FILE, TOOL_OWNER_RECORD_VERSION } from "../../../../benchmarks/agents/ownership.ts";
import { openAutotestStore } from "../../../../lib/autotest/store.ts";
import { createFakeLauncher } from "./support/fake-rpc.ts";
import type { RpcRecord } from "../../../../benchmarks/agents/rpc.ts";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const PACKAGE_EXTENSION = resolve(PACKAGE_ROOT, "extensions", "index.ts");
const HASH = "c".repeat(64);

function settledWithSummary(): readonly RpcRecord[] {
  return [
    { type: "agent_start" },
    { type: "turn_start" },
    { type: "message_end", message: { role: "assistant", content: [] } },
    {
      type: "tool_execution_end",
      toolCallId: "w1",
      toolName: "write",
      result: { content: [{ type: "text", text: "Wrote src/order.mjs\nTransitive tests 1/1 PASSED (1 recycled), detail in AT-7" }] },
      isError: false,
    },
    { type: "agent_end", messages: [], willRetry: false },
    { type: "agent_settled", aborted: false },
  ];
}

test("the runner attaches read-only autotest DB counters and event summaries to the cell metrics", async (t) => {
  const { launch } = createFakeLauncher({
    prompt: () => settledWithSummary(),
    stats: () => ({ type: "response", command: "get_session_stats", success: true, data: {} }),
  });
  const owned = ["read", "grep", "edit", "bash"].map((name) => ({ name, path: PACKAGE_EXTENSION }));
  const deps: PilotDependencies = {
    now: () => 1_000,
    hostVersion: () => "1.10.0-test",
    prepare: async () => {
      const root = mkdtempSync(join(tmpdir(), "pilot-at-db-"));
      const worktree = join(root, "worktree");
      const agentDir = join(root, "agent");
      mkdirSync(worktree, { recursive: true });
      mkdirSync(agentDir, { recursive: true });
      writeFileSync(
        join(agentDir, TOOL_OWNER_FILE),
        `${JSON.stringify({ version: TOOL_OWNER_RECORD_VERSION, tools: owned })}\n`,
      );
      const opened = openAutotestStore({ agentDir });
      assert.equal(opened.status, "opened");
      if (opened.status === "opened") {
        const workspace = { id: "ws-cell", root: worktree };
        const run = opened.store.recordRun({
          workspace,
          complete: false,
          filtered: true,
          hermetic: true,
          command: "node --test tests/catalog.test.mjs",
          runner: "node-test",
          adapterVersion: "1.0.0",
          filter: "hook:edit:selected:src/order.mjs",
          envFingerprint: HASH,
          configFingerprint: HASH,
          startedAt: 1_000,
          finishedAt: 1_200,
          exitCode: 0,
        });
        assert.equal(run.status, "found");
        if (run.status === "found") {
          opened.store.recordRunDetail({
            runId: run.value.runId,
            workspaceId: workspace.id,
            output: "Recycled 1 PASS target(s) from complete stored runs: tests/catalog.test.mjs::t",
            truncated: false,
          });
        }
        opened.store.close();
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
    indexPrep: async () => ({ ms: 0 }),
    launch,
    verify: async (task) => ({ passed: true, probe: task.verifier.probe, exitCode: 0, failures: [], output: "" }),
  };
  const task = AUTOTEST_TDD_TASKS[0];
  assert.ok(task);
  const plan = buildPlan({ tasks: [task], arms: [armById("AT")], model: "example/model", suite: "autotest-tdd" });
  const outDir = mkdtempSync(join(tmpdir(), "pilot-at-db-out-"));
  t.after(() => {
    rmSync(outDir, { recursive: true, force: true });
  });
  const summary = await runPilot({ plan, maxAttempts: 1, outDir, env: {} }, deps);
  const cell = summary.cells[0];
  assert.ok(cell);
  assert.equal(cell.outcome, "verified-pass", JSON.stringify(cell.errors));
  const autoTest = cell.metrics.autoTest;
  assert.ok(autoTest, "the cell carries the DB-backed autoTest counters");
  assert.equal(autoTest.dbPresent, true);
  assert.equal(autoTest.runsTotal, 1);
  assert.equal(autoTest.hookRuns, 1);
  assert.equal(autoTest.runsBySource.hook, 1);
  assert.equal(autoTest.filteredRuns, 1);
  assert.equal(autoTest.recycledTests, 1);
  assert.equal(autoTest.hookDurationSumMs, 200);
  assert.equal(autoTest.summaries.total, 1);
  assert.equal(autoTest.summaries.recycledTests, 1);
  assert.deepEqual(autoTest.summaries.refs, ["AT-7"]);
});
