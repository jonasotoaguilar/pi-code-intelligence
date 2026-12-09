import assert from "node:assert/strict";
import { describe, test } from "node:test";

import Value from "typebox/value";

import { TelemetryEventSchema } from "../../../contracts/telemetry.ts";
import {
  MAX_TELEMETRY_EVENT_BYTES,
  createTelemetryRecorder,
  type TelemetryRecorderOptions,
} from "../../../lib/telemetry/recorder.ts";
import { createRecordingSink, steppedClock } from "./support.ts";

const BASE: TelemetryRecorderOptions = {
  sink: createRecordingSink(),
  runId: "run-1",
  sessionId: "session-1",
  workspaceRoot: "/work/project",
  now: steppedClock(),
};

function recorder(options: Partial<TelemetryRecorderOptions> = {}) {
  const sink = (options.sink as ReturnType<typeof createRecordingSink> | undefined) ?? createRecordingSink();
  const instance = createTelemetryRecorder({ ...BASE, ...options, sink });
  return { recorder: instance, sink };
}

describe("opt-out", () => {
  test("a disabled recorder never computes, timestamps or writes", () => {
    let clockReads = 0;
    const { recorder: telemetry, sink } = recorder({
      enabled: false,
      now: () => {
        clockReads += 1;
        return 0;
      },
    });

    const span = telemetry.begin({ operation: "explore", callId: "call-1", prompt: "find it" });
    assert.equal(span.recording, false);
    span.child({ operation: "codegraph", outcome: "ok" });
    span.end({ outcome: "ok", outputBytes: 10, limitations: ["index-dirty"] });
    assert.deepEqual(telemetry.flush(), { written: 0, dropped: 0, failed: 0 });

    assert.equal(clockReads, 0);
    assert.deepEqual(sink.events, []);
  });
});

describe("correlation and nesting", () => {
  test("one parent call plus counted children under the same correlation ids", () => {
    const { recorder: telemetry, sink } = recorder();

    const span = telemetry.begin({ operation: "explore", callId: "call-1" });
    span.child({ operation: "codegraph", outcome: "ok", outputBytes: 0 });
    span.child({ operation: "codegraph", outcome: "partial", outputBytes: 0 });
    span.child({ operation: "ripgrep", outcome: "ok", outputBytes: 0 });
    span.end({ outcome: "ok", outputBytes: 120 });

    assert.equal(sink.events.length, 4);
    // The parent closes the call, so it is written after the children it accounted for.
    const parent = sink.events.at(-1);
    const children = sink.events.slice(0, -1);
    assert.ok(parent !== undefined);
    assert.equal(parent.callId, "call-1");
    assert.equal(parent.parentCallId, undefined);
    assert.equal(parent.nested, false);
    assert.equal(children.length, 3);
    for (const child of children) {
      assert.equal(child.parentCallId, "call-1");
      assert.equal(child.nested, true);
      assert.equal(child.runId, parent.runId);
      assert.equal(child.sessionId, parent.sessionId);
      assert.notEqual(child.callId, parent.callId);
      assert.equal(Value.Check(TelemetryEventSchema, child), true);
    }
    assert.deepEqual(
      [...new Set(children.map((child) => child.callId))].length,
      3,
      "each child call id is distinct",
    );
    assert.equal(Value.Check(TelemetryEventSchema, parent), true);
  });

  test("a span discarded without facts emits nothing", () => {
    const { recorder: telemetry, sink } = recorder();
    const span = telemetry.begin({ operation: "bash-shaping", callId: "call-9" });
    span.child({ operation: "filesystem", outcome: "ok" });
    span.discard();
    assert.deepEqual(telemetry.flush(), { written: 0, dropped: 0, failed: 0 });
    assert.deepEqual(sink.events, []);
  });
});

describe("bounded queue", () => {
  test("a full queue drops the excess and writes one counted marker", () => {
    const { recorder: telemetry, sink } = recorder({ maxQueue: 2 });

    const span = telemetry.begin({ operation: "explore", callId: "call-1" });
    span.child({ operation: "codegraph", outcome: "ok" });
    span.child({ operation: "codegraph", outcome: "ok" });
    span.child({ operation: "ripgrep", outcome: "ok" });
    span.child({ operation: "ripgrep", outcome: "ok" });
    const report = span.end({ outcome: "ok", outputBytes: 10 });

    // Two children stayed, two were dropped, and keeping the parent evicted the oldest child.
    assert.deepEqual(report, { written: 3, dropped: 3, failed: 0 });
    assert.equal(sink.events.length, 3);
    const marker = sink.events.at(-1);
    assert.ok(marker !== undefined);
    assert.equal(marker.operation, "telemetry");
    assert.equal(marker.dropped, 3);
    assert.equal(Value.Check(TelemetryEventSchema, marker), true);
    assert.equal(
      sink.events.some((event) => event.callId === "call-1"),
      true,
      "the parent event survives",
    );
  });
});

describe("failure isolation", () => {
  test("a sink that throws never escapes the recorder", () => {
    const sink = createRecordingSink({ failFrom: 0 });
    const { recorder: telemetry } = recorder({ sink });

    const span = telemetry.begin({ operation: "explore", callId: "call-1" });
    span.child({ operation: "codegraph", outcome: "ok" });
    const report = span.end({ outcome: "ok", outputBytes: 10 });

    assert.equal(report.failed, 2);
    assert.equal(sink.rejected, 2);
    assert.doesNotThrow(() => telemetry.flush());
  });
});

describe("redaction", () => {
  test("prompts are omitted unless includePrompts is on, and bounded when they are", () => {
    const off = recorder({ includePrompts: false });
    off.recorder
      .begin({ operation: "explore", callId: "call-1", prompt: "secret query text" })
      .end({ outcome: "ok" });
    assert.equal(JSON.stringify(off.sink.events).includes("secret query text"), false);

    const long = "q".repeat(5_000);
    const on = recorder({ includePrompts: true });
    on.recorder.begin({ operation: "explore", callId: "call-1", prompt: long }).end({ outcome: "ok" });
    const event = on.sink.events[0];
    assert.ok(event !== undefined);
    assert.equal((event.prompt ?? "").length < long.length, true);
    assert.equal((event.prompt ?? "").length > 0, true);
  });

  test("source text is never read unless includeSource is on", () => {
    let reads = 0;
    const supplier = (): string => {
      reads += 1;
      return "export function refreshSession(): void {}";
    };

    const off = recorder({ includeSource: false });
    off.recorder.begin({ operation: "explore", callId: "call-1" }).end({ outcome: "ok", source: supplier });
    assert.equal(reads, 0);
    assert.equal(JSON.stringify(off.sink.events).includes("refreshSession"), false);

    const on = recorder({ includeSource: true });
    on.recorder.begin({ operation: "explore", callId: "call-1" }).end({ outcome: "ok", source: supplier });
    assert.equal(reads, 1);
    assert.equal(JSON.stringify(on.sink.events).includes("refreshSession"), true);
  });

  test("a command line is reduced to a word and counts, never the raw arguments", () => {
    const { recorder: telemetry, sink } = recorder();
    telemetry
      .begin({ operation: "bash-shaping", callId: "call-1" })
      .end({
        outcome: "ok",
        command: "API_TOKEN=supersecretvalue curl --header Bearer-abc123 https://user:pass@example.com/hook",
      });

    const serialized = JSON.stringify(sink.events);
    assert.equal(serialized.includes("supersecretvalue"), false);
    assert.equal(serialized.includes("abc123"), false);
    assert.equal(serialized.includes("user:pass"), false);
    const event = sink.events[0];
    assert.ok(event !== undefined);
    assert.equal(event.commandWord, "unknown");
    assert.equal(event.argumentCount, 4);
    assert.equal((event.redactedArgumentCount ?? 0) >= 2, true);
    assert.equal((event.outputBytes ?? 0), 0);
  });

  test("a plain command keeps its word and argument count", () => {
    const { recorder: telemetry, sink } = recorder();
    telemetry
      .begin({ operation: "bash-shaping", callId: "call-1" })
      .end({ outcome: "ok", command: "git log --oneline -8" });
    const event = sink.events[0];
    assert.ok(event !== undefined);
    assert.equal(event.commandWord, "git");
    assert.equal(event.argumentCount, 3);
    assert.equal(event.redactedArgumentCount, 0);
  });

  test("paths are recorded workspace-relative and absolute paths outside it are dropped", () => {
    const { recorder: telemetry, sink } = recorder();
    telemetry
      .begin({ operation: "explore", callId: "call-1", scope: "/work/project/src/index.ts" })
      .end({ outcome: "ok", scope: "../outside/secret.ts" });
    telemetry
      .begin({ operation: "explore", callId: "call-2", scope: "/etc/passwd" })
      .end({ outcome: "ok" });

    assert.equal(sink.events[0]?.scope, "src/index.ts");
    assert.equal(sink.events[1]?.scope, undefined);
  });

  test("limited codes keep the reason code and never the free-text tail", () => {
    const { recorder: telemetry, sink } = recorder();
    telemetry
      .begin({ operation: "explore", callId: "call-1" })
      .end({
        outcome: "partial",
        limitations: [
          "structural-timeout:5000",
          "text-fallback:structural-unavailable",
          "stale:src/index.ts:content-changed",
          "structural-error:EACCES /home/user/private",
        ],
        fallbacks: ["raw-fallback"],
      });

    const event = sink.events[0];
    assert.ok(event !== undefined);
    assert.deepEqual(event.limitations, [
      "structural-timeout",
      "text-fallback",
      "stale",
      "structural-error",
    ]);
    assert.deepEqual(event.fallbacks, ["raw-fallback", "text-fallback"]);
    assert.equal(JSON.stringify(event).includes("/home/user/private"), false);
  });
});

describe("bounded event size", () => {
  test("one event stays under the size bound even with opted-in text", () => {
    const { recorder: telemetry, sink } = recorder({ includePrompts: true, includeSource: true });
    telemetry
      .begin({ operation: "explore", callId: "call-1", prompt: "p".repeat(9_000) })
      .end({ outcome: "ok", outputBytes: 10, source: () => "s".repeat(9_000) });

    const event = sink.events[0];
    assert.ok(event !== undefined);
    const size = Buffer.byteLength(JSON.stringify(event), "utf8");
    assert.equal(size <= MAX_TELEMETRY_EVENT_BYTES, true);
  });

  test("an event over a tiny configured bound is dropped and counted, not written", () => {
    const { recorder: telemetry, sink } = recorder({ maxEventBytes: 64 });
    const report = telemetry
      .begin({ operation: "explore", callId: "call-1" })
      .end({ outcome: "ok", outputBytes: 10 });

    assert.deepEqual(report, { written: 1, dropped: 1, failed: 0 });
    assert.equal(sink.events.length, 1);
    assert.equal(sink.events[0]?.operation, "telemetry");
    assert.equal(sink.events[0]?.dropped, 1);
  });
});

describe("timing", () => {
  test("duration comes from the injected clock, never from wall time", () => {
    const { recorder: telemetry, sink } = recorder({ now: steppedClock(5) });
    telemetry.begin({ operation: "recall", callId: "call-1" }).end({ outcome: "ok" });
    assert.equal(sink.events[0]?.durationMs, 5);
  });
});
