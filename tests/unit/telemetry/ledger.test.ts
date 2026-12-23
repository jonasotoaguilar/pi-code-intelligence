import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  TELEMETRY_SCHEMA_VERSION,
  type TelemetryEvent,
} from "../../../contracts/telemetry.ts";
import { summarizeTelemetry } from "../../../lib/telemetry/aggregate.ts";
import { summarizeTokenLedger } from "../../../lib/telemetry/ledger.ts";
import { createTelemetryRecorder } from "../../../lib/telemetry/recorder.ts";
import { TelemetryEventWithResponseSchema } from "../../../lib/telemetry/types.ts";
import Value from "typebox/value";
import { createRecordingSink, steppedClock } from "./support.ts";

function event(partial: Record<string, unknown>): TelemetryEvent {
  return {
    schemaVersion: TELEMETRY_SCHEMA_VERSION,
    runId: "run-1",
    sessionId: "session-1",
    callId: "call-1",
    nested: false,
    operation: "explore",
    outcome: "ok",
    durationMs: 1,
    outputBytes: 400,
    tokenEstimate: { value: 100, label: "estimated", basis: "bytes/4", billing: "not-billing" },
    recordedAt: "2026-01-01T00:00:00.000Z",
    fallbacks: [],
    limitations: [],
    ...partial,
  } as TelemetryEvent;
}

describe("token ledger telemetry (slice 5)", () => {
  it("derives per-tool delivered bytes/tokens from existing tool events", () => {
    const ledger = summarizeTokenLedger([
      event({ callId: "a" }),
      event({ callId: "b", outputBytes: 800, tokenEstimate: { value: 200, label: "estimated", basis: "bytes/4", billing: "not-billing" } }),
    ]);
    const tool = ledger.entries.tool?.explore;
    assert.equal(tool?.entries, 2);
    assert.equal(tool?.deliveredBytes, 1200);
    assert.equal(tool?.estimatedTokens, 300);
    assert.equal(ledger.totals.deliveredBytes, 1200);
  });

  it("carries provider cacheRead/cacheWrite awareness from provider-response events", () => {
    const ledger = summarizeTokenLedger([
      event({
        operation: "provider-response",
        outputBytes: 0,
        tokenEstimate: { value: 0, label: "estimated", basis: "bytes/4", billing: "not-billing" },
        providerUsage: { cacheRead: 1000, cacheWrite: 200, costSource: "unknown" },
      }),
    ]);
    const provider = ledger.entries.provider?.["provider-response"];
    assert.equal(provider?.cacheReadTokens, 1000);
    assert.equal(provider?.cacheWriteTokens, 200);
    assert.equal(provider?.cacheReadReports, 1);
    assert.equal(ledger.totals.cacheReadTokens, 1000);
  });

  it("explicit section entries win over derivation for that event (additive fields only)", () => {
    const ledger = summarizeTokenLedger([
      event({
        tokenLedger: [
          { kind: "section", name: "global", deliveredBytes: 40, estimatedTokens: 10 },
          { kind: "section", name: "global", deliveredBytes: 60, estimatedTokens: 15, cacheReadTokens: 5 },
        ],
      }),
    ]);
    const section = ledger.entries.section?.global;
    assert.equal(section?.deliveredBytes, 100);
    assert.equal(section?.estimatedTokens, 25);
    assert.equal(section?.cacheReadTokens, 5);
    // The same event's derived tool entry is not double-counted.
    assert.equal(ledger.entries.tool?.explore, undefined);
  });

  it("is telemetry-only: huge totals never cut off or error (no hard budget)", () => {
    const ledger = summarizeTokenLedger([
      event({ outputBytes: 4_000_000_000, tokenEstimate: { value: 1_000_000_000, label: "estimated", basis: "bytes/4", billing: "not-billing" } }),
    ]);
    assert.equal(ledger.totals.deliveredBytes, 4_000_000_000);
    assert.equal(ledger.totals.estimatedTokens, 1_000_000_000);
  });

  it("bounds distinct ledger keys and counts the omitted ones", () => {
    const events = Array.from({ length: 80 }, (_, i) =>
      event({
        callId: `c-${i}`,
        tokenLedger: [{ kind: "section", name: `sec-${i}`, deliveredBytes: 1, estimatedTokens: 1 }],
      }),
    );
    const ledger = summarizeTokenLedger(events);
    const kept = Object.keys(ledger.entries.section ?? {}).length;
    assert.ok(kept <= 64, `kept ${kept}`);
    assert.ok(ledger.omittedKeys > 0);
  });

  it("recorder sanitizes tokenLedger entries (bounded codes/counts, bad kinds dropped)", () => {
    const sink = createRecordingSink();
    const recorder = createTelemetryRecorder({ sink, runId: "r", sessionId: "s", now: steppedClock() });
    const span = recorder.begin({ operation: "explore", callId: "c1" });
    span.end({
      outcome: "ok",
      outputBytes: 10,
      tokenLedger: [
        { kind: "section", name: "Global Section!", deliveredBytes: 12.7, estimatedTokens: -5 } as never,
        { kind: "bogus", name: "x", deliveredBytes: 1, estimatedTokens: 1 } as never,
      ],
    });
    const recorded = sink.events.at(-1) as unknown as { tokenLedger?: unknown[] };
    assert.ok(Array.isArray(recorded.tokenLedger));
    assert.equal(recorded.tokenLedger?.length, 1);
    const entry = recorded.tokenLedger?.[0] as { name: string; deliveredBytes: number; estimatedTokens: number };
    assert.equal(entry.deliveredBytes, 12);
    assert.equal(entry.estimatedTokens, 0);
    assert.ok(!entry.name.includes(" "), entry.name);
    assert.equal(Value.Check(TelemetryEventWithResponseSchema, sink.events.at(-1)), true);
  });

  it("aggregate summary exposes the ledger beside the existing counters", () => {
    const summary = summarizeTelemetry([event({ callId: "a" })]);
    assert.equal(summary.ledger.totals.deliveredBytes, 400);
    assert.equal(summary.ledger.entries.tool?.explore?.estimatedTokens, 100);
  });
});
