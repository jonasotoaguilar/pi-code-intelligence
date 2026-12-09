import assert from "node:assert/strict";
import { describe, test } from "node:test";
import Value from "typebox/value";

import {
  RECALL_NOTE,
  RECALL_TOOL_DESCRIPTION,
  RECALL_TOOL_NAME,
  RecallInputSchema,
  RecallResultSchema,
  type RecallResult,
} from "../../../../contracts/tools.ts";
import { createRecallIdAllocator } from "../../../../lib/context/recall/ids.ts";
import { createRecallService, DEFAULT_RECALL_LIMITS } from "../../../../lib/context/recall/service.ts";
import { commandLabel, formatRecallResult } from "../../../../lib/context/recall/render.ts";
import { registerRecallTool } from "../../../../lib/pi/tools/recall.ts";
import { createFakeBlobs, createFakeToolResults, createMemoryLabels } from "../../context/recall/support.ts";
import { createFakeHost, createRecordingRecallService } from "../support.ts";

const FOUND: RecallResult = {
  status: "found",
  record: {
    id: "Rabc123-001",
    receivedAt: "2026-12-07T10:00:00.000Z",
    command: "seq 1 2500",
    execution: { executed: true, status: "success", exitCode: 0 },
    captureLevel: "host-received",
    completeness: "complete",
  },
  page: {
    mode: "lines",
    offset: 1,
    limit: DEFAULT_RECALL_LIMITS.defaultLines,
    returned: 2,
    totalLines: 3,
    totalBytes: 6,
    omittedAfter: { from: 3, to: 3 },
    omittedLines: 1,
    omittedBytes: 2,
  },
  lines: [
    { number: 1, text: "1" },
    { number: 2, text: "2" },
  ],
  note: RECALL_NOTE,
};

interface RegisteredTool {
  name: string;
  label: string;
  description: string;
  parameters: unknown;
  outputSchema?: unknown;
  execute: (id: string, params: unknown, signal: unknown, onUpdate: unknown, ctx: unknown) => Promise<Record<string, unknown>>;
}

function registeredTools(host: ReturnType<typeof createFakeHost>): RegisteredTool[] {
  return host.tools as unknown as RegisteredTool[];
}

describe("recall tool registration", () => {
  test("is registered only when a recall service exists", () => {
    const withoutStore = createFakeHost();
    registerRecallTool(withoutStore.pi as never, { recallService: () => undefined });
    assert.equal(withoutStore.tools.length, 0);

    const withStore = createFakeHost();
    registerRecallTool(withStore.pi as never, { recallService: () => createRecordingRecallService() });
    assert.equal(withStore.tools.length, 1);
  });

  test("declares the contract name, description and parameter schema", () => {
    const host = createFakeHost();
    registerRecallTool(host.pi as never, { recallService: () => createRecordingRecallService() });
    const tool = registeredTools(host)[0];
    assert.ok(tool);
    assert.equal(tool.name, RECALL_TOOL_NAME);
    assert.equal(tool.description, RECALL_TOOL_DESCRIPTION);
    assert.equal(tool.parameters, RecallInputSchema);
    assert.equal(tool.outputSchema, RecallResultSchema);
    assert.equal(tool.label, "Recall");
  });
});

describe("recall tool execution", () => {
  async function executeWith(result: RecallResult) {
    const host = createFakeHost();
    const recall = createRecordingRecallService();
    recall.recallResults.push(result);
    registerRecallTool(host.pi as never, { recallService: () => recall });
    const tool = registeredTools(host)[0];
    assert.ok(tool);
    const outcome = await tool.execute("call-1", { id: "Rabc123-001" }, undefined, undefined, {});
    return { outcome, recall, tool };
  }

  test("returns the captured page as labeled text plus structured content", async () => {
    const { outcome } = await executeWith(FOUND);

    const content = outcome["content"] as Array<{ type: string; text: string }>;
    assert.equal(content.length, 1);
    const text = content[0]?.text ?? "";
    assert.match(text, /^Recall: Rabc123-001$/m);
    assert.match(text, /^Recorded: 2026-12-07T10:00:00.000Z$/m);
    assert.match(text, /^Command: seq 1 2500$/m);
    assert.match(text, /^Execution: SUCCESS \(exit 0\)$/m);
    assert.match(text, /^Capture: host-received, completeness complete; 3 lines, 6 bytes stored$/m);
    assert.match(text, /^Lines 1-2 of 3 \(2 shown\):$/m);
    assert.match(text, /^  1 \| 1$/m);
    assert.match(text, /^Omitted after: lines 3-3 \(1 lines, 2 bytes\); continue with offset=3\.$/m);
    assert.ok(text.includes(RECALL_NOTE));

    assert.deepEqual(outcome["structuredContent"], FOUND);
    assert.equal(outcome["isError"], undefined);
    assert.equal(Value.Check(RecallResultSchema, outcome["structuredContent"]), true);
  });

  test("the structured content of every state validates against the tool output schema", async () => {
    for (const status of ["not-found", "expired", "denied", "unavailable"] as const) {
      const result: RecallResult = { status, id: "Rabc123-001", message: `${status} message`, note: RECALL_NOTE };
      const { outcome } = await executeWith(result);
      assert.equal(Value.Check(RecallResultSchema, outcome["structuredContent"]), true, status);
      assert.equal(outcome["isError"], true, status);
      assert.match((outcome["content"] as Array<{ text: string }>)[0]?.text ?? "", /^(Not found|Expired|Denied|Unavailable): /m);
    }
  });

  test("a partial capture is a successful read that says it is partial", async () => {
    const partial: RecallResult = {
      ...FOUND,
      status: "partial",
      record: { ...FOUND.record, completeness: "partial", captureLevel: "partial" },
    };
    const { outcome } = await executeWith(partial);
    assert.equal(outcome["isError"], undefined);
    assert.match((outcome["content"] as Array<{ text: string }>)[0]?.text ?? "", /^Partial: capture is partial/m);
  });

  test("a store that closes mid-session is reported as unavailable instead of throwing", async () => {
    const host = createFakeHost();
    const service = createRecordingRecallService();
    registerRecallTool(host.pi as never, { recallService: () => service });
    const tool = registeredTools(host)[0];
    assert.ok(tool);

    // The tool was registered while the store was open; at call time it no longer is.
    let open = true;
    let closedStore = false;
    registerRecallTool(host.pi as never, { recallService: () => (open ? service : undefined) });
    const second = registeredTools(host)[1];
    assert.ok(second);
    open = false;
    const outcome = await second.execute("call-1", { id: "Rabc123-001" }, undefined, undefined, {});
    assert.equal(outcome["isError"], true);
    assert.match((outcome["content"] as Array<{ text: string }>)[0]?.text ?? "", /^Unavailable: /m);

    // A store whose reads throw is the same explicit state, never an exception.
    const throwing = createRecordingRecallService();
    throwing.recallResults.push(FOUND);
    registerRecallTool(host.pi as never, {
      recallService: () => {
        if (!closedStore) return throwing;
        throw new Error("database is closed");
      },
    });
    const third = registeredTools(host)[2];
    assert.ok(third);
    closedStore = true;
    const thrown = await third.execute("call-1", { id: "Rabc123-001" }, undefined, undefined, {});
    assert.equal(thrown["isError"], true);
  });

  test("never passes a regex flag through: the query is handed to the service literally", async () => {
    const host = createFakeHost();
    const recall = createRecordingRecallService();
    recall.recallResults.push(FOUND);
    registerRecallTool(host.pi as never, { recallService: () => recall });
    const tool = registeredTools(host)[0];
    assert.ok(tool);

    await tool.execute("call-1", { id: "Rabc123-001", query: "a.c", offset: 2, limit: 5 }, undefined, undefined, {});

    const request = recall.recalls[0];
    assert.deepEqual(request, { id: "Rabc123-001", query: "a.c", offset: 2, limit: 5 });
  });
});

describe("recall text formatting", () => {
  test("a multi-line command label stays on one line and says how many it has", () => {
    assert.equal(commandLabel("seq 1 3"), "seq 1 3");
    assert.equal(commandLabel("for i in 1 2\n do echo $i\n done"), "for i in 1 2 … (3 lines)");
  });

  test("the match view marks matches and context differently", () => {
    const result: RecallResult = {
      ...FOUND,
      page: { ...FOUND.page, mode: "matches", returned: 1, totalMatches: 2, omittedAfter: undefined },
      query: "ERROR",
      matches: [
        {
          number: 2,
          text: "ERROR: boom",
          before: [{ number: 1, text: "building" }],
          after: [{ number: 3, text: "more" }],
        },
      ],
    };
    const text = formatRecallResult(result);
    assert.match(text, /^matches: 1 of 2 for literal query "ERROR"$/m);
    assert.match(text, /^  1 : building$/m);
    assert.match(text, /^  2 \| ERROR: boom$/m);
    assert.match(text, /^  3 : more$/m);
    assert.match(text, /continue with offset=2\./);
  });
});

describe("recall tool: the stored level it serves", () => {
  const SCOPE = { workspaceId: "ws-alpha", sessionId: "session-a" };
  const NORMALIZED = JSON.stringify({ kind: "git-log", commits: [{ id: "abc1234", subject: "first commit" }] });
  const RAW = "1\n2\n3\n";

  function liveStore() {
    const toolResults = createFakeToolResults();
    const blobs = createFakeBlobs();
    const service = createRecallService({
      scope: SCOPE,
      storage: toolResults.repository,
      blobs,
      labels: createMemoryLabels(),
      ids: createRecallIdAllocator({ random: () => Uint8Array.of(1, 2, 3, 4) }),
    });
    const host = createFakeHost();
    registerRecallTool(host.pi as never, { recallService: () => service });
    const tool = registeredTools(host)[0];
    assert.ok(tool);
    return { toolResults, blobs, service, tool };
  }

  /** Captures one result whose exact bytes exist beside a normalized snapshot. */
  function capture(service: ReturnType<typeof createRecallService>, toolResults: ReturnType<typeof createFakeToolResults>) {
    const outcome = service.capture({
      branchId: "branch-1",
      callId: "call-1",
      toolName: "bash",
      command: "seq 1 3",
      outputText: RAW,
      exitCode: 0,
      captureLevel: "host-received",
      completeness: "complete",
      levels: () => ({ normalized: NORMALIZED }),
    });
    assert.equal(outcome.status, "captured");
    const row = [...toolResults.rows.values()][0];
    assert.ok(row);
    assert.ok(row.rawBlobId);
    return { id: outcome.id, rawBlobId: row.rawBlobId };
  }

  test("a page served from the exact captured bytes says so", async () => {
    const { toolResults, service, tool } = liveStore();
    const { id } = capture(service, toolResults);

    const outcome = await tool.execute("call-2", { id }, undefined, undefined, {});
    const text = (outcome["content"] as Array<{ text: string }>)[0]?.text ?? "";

    assert.match(text, /^Snapshot: raw — the exact captured bytes\.$/m);
    assert.equal(Value.Check(RecallResultSchema, outcome["structuredContent"]), true);
  });

  test("a page served from the normalized form says so and still fits the contract result", async () => {
    const { toolResults, blobs, service, tool } = liveStore();
    const { id, rawBlobId } = capture(service, toolResults);
    // The exact bytes are gone; only the normalized snapshot is left.
    const read = blobs.get.bind(blobs);
    blobs.get = (scope, contentHash) => (contentHash === rawBlobId ? { status: "not-found" } : read(scope, contentHash));

    const outcome = await tool.execute("call-2", { id }, undefined, undefined, {});
    const text = (outcome["content"] as Array<{ text: string }>)[0]?.text ?? "";
    const structured = outcome["structuredContent"] as Record<string, unknown>;

    assert.match(text, /^Snapshot: normalized — the exact captured bytes are no longer stored/m);
    assert.equal("servedLevel" in structured, false);
    assert.equal(Value.Check(RecallResultSchema, structured), true);
    assert.deepEqual(structured["lines"], [{ number: 1, text: NORMALIZED }]);
  });
});
