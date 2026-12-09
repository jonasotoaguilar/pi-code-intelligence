import assert from "node:assert/strict";
import { describe, test } from "node:test";

import type { TelemetryEvent } from "../../../contracts/telemetry.ts";
import { summarizeTelemetry } from "../../../lib/telemetry/aggregate.ts";
import { createTelemetryRecorder } from "../../../lib/telemetry/recorder.ts";
import { estimateTokens } from "../../../lib/telemetry/redaction.ts";
import { createRecordingSink, steppedClock } from "./support.ts";

const RECORDED_AT = "2026-01-01T00:00:00.000Z";

function event(overrides: Partial<TelemetryEvent> = {}): TelemetryEvent {
  const outputBytes = overrides.outputBytes ?? 0;
  return {
    schemaVersion: 1,
    runId: "run-1",
    sessionId: "session-1",
    callId: "call-1",
    nested: false,
    operation: "explore",
    outcome: "ok",
    durationMs: 1,
    outputBytes,
    tokenEstimate: estimateTokens(outputBytes),
    recordedAt: RECORDED_AT,
    fallbacks: [],
    limitations: [],
    ...overrides,
  };
}

describe("per-run telemetry summary", () => {
  test("groups parent tool calls, backend calls and shaping without double counting", () => {
    const events: TelemetryEvent[] = [
      event({ callId: "explore-1", operation: "explore", outputBytes: 400, durationMs: 20 }),
      event({
        callId: "explore-1:child:1",
        operation: "codegraph",
        nested: true,
        parentCallId: "explore-1",
      }),
      event({
        callId: "explore-1:child:2",
        operation: "ripgrep",
        nested: true,
        parentCallId: "explore-1",
        outcome: "partial",
      }),
      event({
        callId: "recall-1",
        operation: "recall",
        recall: "not-found",
        outputBytes: 80,
      }),
      event({
        callId: "bash-1",
        operation: "bash-shaping",
        shaping: "shaped",
        commandWord: "npx",
        argumentCount: 2,
        outputBytes: 800,
        fallbacks: ["raw-fallback"],
        limitations: ["adapter-not-recognized"],
      }),
      event({
        callId: "bash-2",
        operation: "bash-shaping",
        outcome: "partial",
        shaping: "spilled",
        commandWord: "seq",
        argumentCount: 2,
        outputBytes: 40,
      }),
      event({
        callId: "telemetry-1",
        operation: "telemetry",
        outcome: "partial",
        dropped: 3,
      }),
    ];

    const summary = summarizeTelemetry(events);

    assert.deepEqual(summary.runIds, ["run-1"]);
    assert.deepEqual(summary.sessions, ["session-1"]);
    assert.equal(summary.events, 6, "the dropped marker is not a call");
    assert.equal(summary.directCalls, 4);
    assert.equal(summary.nestedCalls, 0, "no non-backend child exists today");
    assert.equal(summary.backendCalls, 2);
    assert.equal(summary.directCalls + summary.nestedCalls + summary.backendCalls, summary.events);

    assert.deepEqual(summary.tools["explore"], {
      calls: 1,
      bytes: 400,
      estimatedTokens: 100,
      fallbacks: 0,
      outcomes: { ok: 1 },
    });
    assert.deepEqual(summary.tools["recall"]?.outcomes, { ok: 1 });
    assert.deepEqual(summary.tools["bash-shaping"]?.outcomes, { ok: 1, partial: 1 });
    assert.deepEqual(summary.backends["codegraph"], {
      calls: 1,
      bytes: 0,
      estimatedTokens: 0,
      fallbacks: 0,
      outcomes: { ok: 1 },
    });
    assert.deepEqual(summary.backends["ripgrep"]?.outcomes, { partial: 1 });

    assert.equal(summary.bytes, 1_320, "parent tool output only");
    assert.equal(summary.backendBytes, 0);
    assert.deepEqual(summary.estimatedTokens, estimateTokens(1_320).value);
    assert.equal(summary.fallbacks, 1);
    assert.deepEqual(summary.limitations, ["adapter-not-recognized"]);
    assert.deepEqual(summary.shaping, { shaped: 1, spilled: 1 });
    assert.deepEqual(summary.recall, { "not-found": 1 });
    assert.deepEqual(summary.outcomes, { ok: 4, partial: 2 });
    assert.equal(summary.commands, 2);
    assert.equal(summary.dropped, 3);
  });

  test("an empty run is a zero summary, not a missing one", () => {
    const summary = summarizeTelemetry([]);
    assert.deepEqual(summary.runIds, []);
    assert.equal(summary.events, 0);
    assert.equal(summary.directCalls, 0);
    assert.equal(summary.bytes, 0);
    assert.equal(summary.estimatedTokens, 0);
    assert.deepEqual(summary.tools, {});
  });

  test("a recorder run aggregates to the same numbers", () => {
    const sink = createRecordingSink();
    const recorder = createTelemetryRecorder({
      sink,
      runId: "run-1",
      sessionId: "session-1",
      now: steppedClock(),
    });
    const span = recorder.begin({ operation: "explore", callId: "call-1" });
    span.child({ operation: "codegraph", outcome: "ok" });
    span.child({ operation: "ripgrep", outcome: "ok" });
    span.end({ outcome: "ok", outputBytes: 40 });

    const summary = summarizeTelemetry(sink.events);
    assert.equal(summary.directCalls, 1);
    assert.equal(summary.backendCalls, 2);
    assert.equal(summary.bytes, 40);
    assert.equal(summary.tools["explore"]?.calls, 1);
    assert.equal(summary.backends["codegraph"]?.calls, 1);
    assert.equal(summary.backends["ripgrep"]?.calls, 1);
  });
});
