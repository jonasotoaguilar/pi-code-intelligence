import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { processBashResult, type BashResultDeps } from "../../../../lib/pi/hooks/bash-result.ts";
import { createTelemetryRecorder, type TelemetryRecorder } from "../../../../lib/telemetry/recorder.ts";
import { fixture } from "../../output/support.ts";
import { createRecordingRecallService } from "../support.ts";
import { createRecordingSink, steppedClock } from "../../telemetry/support.ts";

const FAILING_VITEST = fixture("vitest/failing-5-of-100.txt");

interface Setup {
  deps: BashResultDeps;
  events: ReturnType<typeof createRecordingSink>["events"];
}

function setup(
  options: { outputShaping?: boolean; recall?: boolean; telemetry?: TelemetryRecorder; sink?: ReturnType<typeof createRecordingSink> } = {},
): Setup {
  const sink = options.sink ?? createRecordingSink();
  const telemetry =
    options.telemetry ??
    createTelemetryRecorder({
      sink,
      runId: "run-bash",
      sessionId: "session-bash",
      now: steppedClock(),
    });
  return {
    deps: {
      features: () => ({
        outputShaping: options.outputShaping ?? true,
        recall: options.recall ?? true,
      }),
      recallService: () => createRecordingRecallService(),
      scope: () => ({ workspaceId: "ws-alpha", sessionId: "session-a", branchId: "branch-1" }),
      telemetry: () => telemetry,
    },
    events: sink.events,
  };
}

interface EventOptions {
  command?: string;
  contentText?: string;
  details?: Record<string, unknown>;
  structuredContent?: Record<string, unknown> | undefined;
  parentToolCallId?: string;
}

function bashEvent(options: EventOptions = {}): Record<string, unknown> {
  const text = options.contentText ?? "visible text\n";
  const structured =
    "structuredContent" in options
      ? options.structuredContent
      : { output: text, truncated: false, exit_code: 0 };
  const event: Record<string, unknown> = {
    type: "tool_result",
    toolName: "bash",
    toolCallId: "call-1",
    input: { command: options.command ?? "git log --oneline -8" },
    content: [{ type: "text", text }],
    isError: false,
  };
  if (structured !== undefined) {
    event["structuredContent"] = structured;
  }
  if (options.details !== undefined) {
    event["details"] = options.details;
  }
  if (options.parentToolCallId !== undefined) {
    event["parentToolCallId"] = options.parentToolCallId;
  }
  return event;
}

describe("bash shaping telemetry", () => {
  test("a rendered result is recorded as shaped with its command word and bytes", async () => {
    const state = setup();
    const event = bashEvent({
      command: "npx vitest run",
      contentText: FAILING_VITEST,
      structuredContent: { output: FAILING_VITEST, truncated: false, exit_code: 1 },
    });
    const patch = (await processBashResult(event, state.deps, new Set())) as unknown as Record<string, unknown>;

    const recorded = state.events[0];
    assert.ok(recorded);
    assert.equal(recorded.operation, "bash-shaping");
    assert.equal(recorded.shaping, "shaped");
    assert.equal(recorded.outcome, "error");
    assert.equal(recorded.commandWord, "npx");
    assert.equal(recorded.argumentCount, 2);
    const text = (patch["content"] as Array<{ text: string }>)[0]?.text ?? "";
    assert.equal(recorded.outputBytes, Buffer.byteLength(text, "utf8"));
  });

  test("an adapter that keeps the original text is a raw fallback with its reason code", async () => {
    const state = setup();
    await processBashResult(
      bashEvent({ command: "seq 1 3", contentText: "1\n2\n3\n", structuredContent: { output: "1\n2\n3\n", truncated: false, exit_code: 0 } }),
      state.deps,
      new Set(),
    );

    const recorded = state.events[0];
    assert.ok(recorded);
    assert.equal(recorded.shaping, "raw-fallback");
    assert.equal(recorded.outcome, "ok");
    assert.deepEqual(recorded.fallbacks, ["raw-fallback"]);
  });

  test("a host spill is recorded as spilled, even when no shaping ran", async () => {
    const state = setup({ outputShaping: false, recall: true });
    await processBashResult(
      bashEvent({
        command: "seq 1 2500",
        contentText: "1\n2\n[... 2497 lines truncated ...]\n2500\n",
        details: {
          truncation: { truncated: true, truncatedBy: "lines", totalLines: 2500, totalBytes: 12_000, outputLines: 2000, outputBytes: 10_000 },
          fullOutputPath: "/tmp/pi-bash-deadbeef.log",
        },
        structuredContent: { output: "1\n2\n", truncated: false, exit_code: 0 },
      }),
      state.deps,
      new Set(),
    );

    const recorded = state.events[0];
    assert.ok(recorded);
    assert.equal(recorded.shaping, "spilled");
    assert.equal(JSON.stringify(recorded).includes("/tmp/pi-bash-deadbeef.log"), false);
  });

  test("a secret-bearing command line never reaches the event", async () => {
    const state = setup({ outputShaping: false, recall: true });
    await processBashResult(
      bashEvent({ command: "API_TOKEN=supersecret git status" }),
      state.deps,
      new Set(),
    );

    const recorded = state.events[0];
    assert.ok(recorded);
    assert.equal(JSON.stringify(recorded).includes("supersecret"), false);
    assert.equal(recorded.commandWord, "unknown");
    assert.equal(recorded.argumentCount, 2);
  });

  test("a nested host call is correlated to its parent call id", async () => {
    const state = setup();
    await processBashResult(bashEvent({ parentToolCallId: "outer/1" }), state.deps, new Set());

    const recorded = state.events[0];
    assert.ok(recorded);
    assert.equal(recorded.parentCallId, "outer/1");
    assert.equal(recorded.nested, true);
  });

  test("the hook result is byte-identical with telemetry on and off", async () => {
    const event = bashEvent({
      command: "npx vitest run",
      contentText: FAILING_VITEST,
      structuredContent: { output: FAILING_VITEST, truncated: false, exit_code: 1 },
    });
    const plainDeps: BashResultDeps = {
      features: () => ({ outputShaping: true, recall: true }),
      recallService: () => createRecordingRecallService(),
      scope: () => ({ workspaceId: "ws-alpha", sessionId: "session-a", branchId: "branch-1" }),
    };
    const expected = await processBashResult(event, plainDeps, new Set());
    const observed = await processBashResult(event, setup().deps, new Set());
    assert.deepEqual(observed, expected);
  });

  test("a failing sink changes no hook result and never throws", async () => {
    const sink = createRecordingSink({ failFrom: 0 });
    const state = setup({ sink });
    const event = bashEvent({ command: "npx vitest run", contentText: FAILING_VITEST });
    await assert.doesNotReject(processBashResult(event, state.deps, new Set()));
  });
});
