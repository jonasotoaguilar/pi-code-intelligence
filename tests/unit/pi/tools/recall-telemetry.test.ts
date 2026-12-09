import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { RECALL_NOTE, type RecallResult } from "../../../../contracts/tools.ts";
import { registerRecallTool } from "../../../../lib/pi/tools/recall.ts";
import { createTelemetryRecorder, type TelemetryRecorder } from "../../../../lib/telemetry/recorder.ts";
import { createFakeHost, createRecordingRecallService } from "../support.ts";
import { createRecordingSink, steppedClock } from "../../telemetry/support.ts";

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
    limit: 200,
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

interface Registered {
  execute: (id: string, params: unknown, signal: unknown, onUpdate: unknown, ctx: unknown) => Promise<Record<string, unknown>>;
}

function recorderWith(sink = createRecordingSink()): { telemetry: TelemetryRecorder; sink: ReturnType<typeof createRecordingSink> } {
  return {
    telemetry: createTelemetryRecorder({
      sink,
      runId: "run-recall",
      sessionId: "session-recall",
      now: steppedClock(),
    }),
    sink,
  };
}

function toolWith(result: RecallResult, telemetry?: TelemetryRecorder): Registered {
  const host = createFakeHost();
  const recall = createRecordingRecallService();
  recall.recallResults.push(result);
  registerRecallTool(host.pi as never, {
    recallService: () => recall,
    ...(telemetry === undefined ? {} : { telemetry: () => telemetry }),
  });
  const tool = host.tools[0] as unknown as Registered;
  assert.ok(tool);
  return tool;
}

describe("recall telemetry", () => {
  test("records the recall outcome and the model-facing bytes", async () => {
    const { telemetry, sink } = recorderWith();
    const tool = toolWith(FOUND, telemetry);
    const outcome = await tool.execute("call-1", { id: "Rabc123-001" }, undefined, undefined, {});

    assert.equal(sink.events.length, 1);
    const event = sink.events[0];
    assert.ok(event);
    assert.equal(event.operation, "recall");
    assert.equal(event.callId, "call-1");
    assert.equal(event.outcome, "ok");
    assert.equal(event.recall, "found");
    assert.equal(
      event.outputBytes,
      Buffer.byteLength((outcome["content"] as Array<{ text: string }>)[0]?.text ?? "", "utf8"),
    );
  });

  test("a missing stored result is a recorded miss, not an error", async () => {
    const { telemetry, sink } = recorderWith();
    const tool = toolWith({ status: "not-found", id: "Rabc123-001", message: "missing", note: RECALL_NOTE }, telemetry);
    await tool.execute("call-1", { id: "Rabc123-001" }, undefined, undefined, {});

    assert.equal(sink.events[0]?.recall, "not-found");
    assert.equal(sink.events[0]?.outcome, "ok");
  });

  test("an unavailable store is recorded as an error outcome", async () => {
    const { telemetry, sink } = recorderWith();
    const tool = toolWith({ status: "unavailable", id: "Rabc123-001", message: "closed", note: RECALL_NOTE }, telemetry);
    await tool.execute("call-1", { id: "Rabc123-001" }, undefined, undefined, {});

    assert.equal(sink.events[0]?.recall, "unavailable");
    assert.equal(sink.events[0]?.outcome, "error");
  });

  test("the tool result is byte-identical with telemetry on and off", async () => {
    const { telemetry } = recorderWith();
    const plain = toolWith(FOUND);
    const measured = toolWith(FOUND, telemetry);

    const expected = await plain.execute("call-1", { id: "Rabc123-001" }, undefined, undefined, {});
    const observed = await measured.execute("call-1", { id: "Rabc123-001" }, undefined, undefined, {});
    assert.deepEqual(observed, expected);
  });
});
