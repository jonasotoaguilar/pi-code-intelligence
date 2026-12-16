import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import Value from "typebox/value";

import {
  TEST_EVIDENCE_NOTE,
  TEST_EVIDENCE_TOOL_NAME,
  TestEvidenceInputSchema,
  TestEvidenceResultSchema,
} from "../../../../contracts/tools.ts";
import { openAutotestStore, type AutotestStore } from "../../../../lib/autotest/store.ts";
import { createTestEvidenceTool, registerTestEvidenceTool } from "../../../../lib/pi/tools/test-evidence.ts";
import { createFakeHost } from "../support.ts";

interface RegisteredTool {
  name: string;
  description: string;
  parameters: unknown;
  outputSchema?: unknown;
  execute: (id: string, params: unknown, signal: unknown, onUpdate: unknown, ctx: unknown) => Promise<Record<string, unknown>>;
}

function tempStore(t: { after(fn: () => void): void }): { store: AutotestStore; workspaceId: string; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), "pi-test-evidence-"));
  const root = join(dir, "workspace");
  const opened = openAutotestStore({ agentDir: join(dir, "agent") });
  assert.equal(opened.status, "opened");
  if (opened.status !== "opened") throw new Error("store did not open");
  t.after(() => {
    opened.store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { store: opened.store, workspaceId: "ws-evidence", dir: root };
}

function recordDetail(
  store: AutotestStore,
  workspaceId: string,
  root: string,
  output: string,
  options: { truncated?: boolean; reason?: string } = {},
): { runId: number; ref: string } {
  const run = store.recordRun({
    workspace: { id: workspaceId, root },
    complete: false,
    filtered: true,
    hermetic: true,
    command: "node --test tests/a.test.mjs",
    runner: "node-test",
    adapterVersion: "1.0.0",
    filter: "hook:edit:src/a.mjs",
    envFingerprint: "a".repeat(64),
    configFingerprint: "b".repeat(64),
    startedAt: 1_700_000_000_000,
    finishedAt: 1_700_000_000_100,
    exitCode: 1,
  });
  assert.equal(run.status, "found");
  if (run.status !== "found") throw new Error("run failed");
  const detail = store.recordRunDetail({
    runId: run.value.runId,
    workspaceId,
    output,
    truncated: options.truncated ?? false,
    ...(options.reason === undefined ? {} : { reason: options.reason }),
  });
  assert.equal(detail.status, "found");
  return { runId: run.value.runId, ref: `AT-${run.value.runId}` };
}

describe("test_evidence tool", () => {
  test("registers only when a store exists and declares the contract", (t) => {
    const host = createFakeHost();
    registerTestEvidenceTool(host.pi as never, {
      enabled: () => true,
      store: () => undefined,
      workspaceId: () => undefined,
    });
    assert.equal(host.tools.length, 0);

    const opened = tempStore(t);
    const hostWithStore = createFakeHost();
    registerTestEvidenceTool(hostWithStore.pi as never, {
      enabled: () => true,
      store: () => opened.store,
      workspaceId: () => opened.workspaceId,
    });
    assert.equal(hostWithStore.tools.length, 1);
    const tool = hostWithStore.tools[0] as unknown as RegisteredTool;
    assert.equal(tool.name, TEST_EVIDENCE_TOOL_NAME);
    assert.equal(tool.parameters, TestEvidenceInputSchema);
    assert.equal(tool.outputSchema, TestEvidenceResultSchema);
  });

  test("retrieves stored detail by ref with paging and structured metadata", async (t) => {
    const { store, workspaceId, dir } = tempStore(t);
    const output = ["TAP version 13", "ok 1 - adds", "ok 2 - subtracts", "not ok 3 - breaks"].join("\n");
    const { ref, runId } = recordDetail(store, workspaceId, dir, output);
    const tool = createTestEvidenceTool({
      enabled: () => true,
      store: () => store,
      workspaceId: () => workspaceId,
    }) as unknown as RegisteredTool;

    const outcome = await tool.execute("call-1", { ref, offset: 3, limit: 2 }, undefined, undefined, {});
    const text = (outcome["content"] as Array<{ text: string }>)[0]?.text ?? "";
    assert.match(text, new RegExp(`^Test evidence: ${ref}$`, "m"));
    assert.match(text, /^  3 \| ok 2 - subtracts$/m);
    assert.match(text, /^  4 \| not ok 3 - breaks$/m);
    assert.match(text, /Omitted before: lines 1-2/);
    assert.ok(text.includes(TEST_EVIDENCE_NOTE));
    assert.equal(outcome["isError"], undefined);

    const structured = outcome["structuredContent"] as Record<string, unknown>;
    assert.equal(structured["status"], "found");
    assert.equal(structured["ref"], ref);
    assert.equal(structured["runId"], runId);
    assert.equal((structured["record"] as { complete: boolean }).complete, false);
    assert.equal((structured["record"] as { filtered: boolean }).filtered, true);
    assert.equal(Value.Check(TestEvidenceResultSchema, structured), true);
  });

  test("returns explicit failure states and rejects malformed or foreign refs", async (t) => {
    const { store, workspaceId, dir } = tempStore(t);
    const { ref } = recordDetail(store, workspaceId, dir, "line one", { truncated: true });
    const enabled = { flag: true };
    let current: AutotestStore | undefined = store;
    const tool = createTestEvidenceTool({
      enabled: () => enabled.flag,
      store: () => current,
      workspaceId: () => workspaceId,
    }) as unknown as RegisteredTool;

    const truncated = await tool.execute("call-1", { ref }, undefined, undefined, {});
    const truncatedStructured = truncated["structuredContent"] as { status: string };
    assert.equal(truncatedStructured.status, "partial");
    assert.equal(truncated["isError"], undefined);

    const malformed = await tool.execute("call-2", { ref: "Rabc123-001" }, undefined, undefined, {});
    assert.equal(malformed["isError"], true);
    assert.equal((malformed["structuredContent"] as { status: string }).status, "not-found");

    const unknown = await tool.execute("call-3", { ref: "AT-999999" }, undefined, undefined, {});
    assert.equal(unknown["isError"], true);
    assert.equal((unknown["structuredContent"] as { status: string }).status, "not-found");

    // Another workspace cannot read this workspace's detail.
    const foreign = createTestEvidenceTool({
      enabled: () => true,
      store: () => store,
      workspaceId: () => "other-workspace",
    }) as unknown as RegisteredTool;
    const denied = await foreign.execute("call-4", { ref }, undefined, undefined, {});
    assert.equal((denied["structuredContent"] as { status: string }).status, "not-found");

    current = undefined;
    const unavailable = await tool.execute("call-5", { ref }, undefined, undefined, {});
    assert.equal(unavailable["isError"], true);
    assert.equal((unavailable["structuredContent"] as { status: string }).status, "unavailable");

    enabled.flag = false;
    const off = await tool.execute("call-6", { ref }, undefined, undefined, {});
    assert.equal(off["isError"], true);
    assert.equal((off["structuredContent"] as { status: string }).status, "unavailable");
  });
});
