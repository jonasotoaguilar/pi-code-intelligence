import assert from "node:assert/strict";
import { describe, test } from "node:test";

import Value from "typebox/value";

import type { TelemetryEventInput, TelemetryRepository } from "../../../contracts/ports.ts";
import {
  TelemetryEventWithResponseSchema,
  type TelemetryEventWithResponse,
} from "../../../lib/telemetry/types.ts";
import { summarizeTelemetry } from "../../../lib/telemetry/aggregate.ts";
import { createTelemetryRecorder } from "../../../lib/telemetry/recorder.ts";
import { sanitizeProviderUsage } from "../../../lib/telemetry/redaction.ts";
import { estimateTokens } from "../../../lib/telemetry/redaction.ts";
import { createRepositoryTelemetrySink } from "../../../lib/telemetry/sinks.ts";
import { instrumentProviders } from "../../../lib/pi/tools/instrumented-providers.ts";
import { createRecordingSink } from "./support.ts";

const REPORTED = {
  input: 120,
  output: 45,
  cacheRead: 30,
  cacheWrite: 10,
  cacheWrite1h: 4,
  reasoning: 12,
  totalTokens: 205,
  cost: { input: 0.0012, output: 0.003, cacheRead: 0.0003, cacheWrite: 0.0001, total: 0.0046, totalFromProvider: true },
};

function recorderFor(sink = createRecordingSink(), overrides: Record<string, unknown> = {}) {
  return {
    recorder: createTelemetryRecorder({
      sink,
      runId: "run-1",
      sessionId: "session-1",
      now: () => 1_700_000_000_000,
      ...overrides,
    } as never),
    sink,
  };
}

describe("provider usage sanitization (pinned Pi 1.10 Usage shape)", () => {
  test("provider-reported total is labeled provider-reported, never estimated", () => {
    const usage = sanitizeProviderUsage(REPORTED);
    assert.equal(usage?.costSource, "provider-reported");
    assert.equal(usage?.cost?.total, 0.0046);
    assert.equal(usage?.input, 120);
    assert.equal(usage?.cacheWrite1h, 4);
    assert.equal(usage?.reasoning, 12);
    // totalFromProvider is a host-internal flag; it must not leak into the record.
    assert.equal(JSON.stringify(usage).includes("totalFromProvider"), false);
  });

  test("catalog cost without totalFromProvider stays catalog-estimated", () => {
    const usage = sanitizeProviderUsage({
      input: 10,
      output: 5,
      totalTokens: 15,
      cost: { input: 0.0001, output: 0.0002, cacheRead: 0, cacheWrite: 0, total: 0.0003 },
    });
    assert.equal(usage?.costSource, "catalog-estimated");
    assert.equal(usage?.cost?.total, 0.0003);
  });

  test("tokens without any cost are unknown-source, with no fabricated cost", () => {
    const usage = sanitizeProviderUsage({ input: 10, output: 5, totalTokens: 15 });
    assert.equal(usage?.costSource, "unknown");
    assert.equal(usage?.cost, undefined);
  });

  test("invalid, negative, non-finite and non-numeric values are dropped, never coerced", () => {
    const usage = sanitizeProviderUsage({
      input: -1,
      output: Number.NaN,
      cacheRead: "30",
      cacheWrite: Number.POSITIVE_INFINITY,
      totalTokens: 20.9,
      cost: { total: -0.5, input: 0.01 },
    });
    assert.equal(usage?.input, undefined);
    assert.equal(usage?.output, undefined);
    assert.equal(usage?.cacheRead, undefined);
    assert.equal(usage?.cacheWrite, undefined);
    assert.equal(usage?.totalTokens, 20, "a reported float token count floors, it does not round up");
    assert.equal(usage?.cost?.total, undefined);
    assert.equal(usage?.cost?.input, 0.01);
    assert.equal(usage?.costSource, "unknown", "a component without a usable total has unknown total provenance");
  });

  test("provider usage with a component cost but no usable total has unknown total provenance", () => {
    const usage = sanitizeProviderUsage({
      input: 9, output: Infinity, reasoning: -1,
      cost: { input: 0.001, total: NaN, totalFromProvider: true },
    });
    assert.ok(usage);
    assert.equal(usage.input, 9);
    assert.equal(usage.output, undefined);
    assert.equal(usage.reasoning, undefined);
    assert.equal(usage.cost?.total, undefined);
    assert.equal(usage.costSource, "unknown");
  });

  test("no readable tokens means unreported, not a zero-usage record", () => {
    assert.equal(sanitizeProviderUsage(undefined), undefined);
    assert.equal(sanitizeProviderUsage(null), undefined);
    assert.equal(sanitizeProviderUsage("usage"), undefined);
    assert.equal(sanitizeProviderUsage({}), undefined);
    assert.equal(sanitizeProviderUsage({ input: -3, cost: { total: 1 } }), undefined);
  });

  test("content fields on a hostile usage object never survive sanitization", () => {
    const usage = sanitizeProviderUsage({
      input: 10,
      output: 5,
      totalTokens: 15,
      prompt: "secret prompt text",
      content: [{ type: "text", text: "secret completion" }],
      apiKey: "sk-secret",
      cost: { total: 0.01, totalFromProvider: true, note: "secret" },
    });
    assert.ok(usage !== undefined);
    const serialized = JSON.stringify(usage);
    for (const secret of ["secret prompt text", "secret completion", "sk-secret"]) {
      assert.equal(serialized.includes(secret), false, secret);
    }
    assert.equal(usage.costSource, "provider-reported");
  });
});

describe("recorder provider-response events", () => {
  test("one response event round-trips through the extended schema with usage and TTFT", () => {
    const { recorder, sink } = recorderFor();
    recorder.begin({ operation: "provider-response", callId: "response-1" }).end({
      outcome: "ok",
      providerUsage: REPORTED,
      ttftMs: 250,
      turnDurationMs: 900,
    });
    assert.equal(sink.events.length, 1);
    const event = sink.events[0] as unknown as TelemetryEventWithResponse;
    assert.equal(event.operation, "provider-response");
    assert.equal(event.providerUsage?.costSource, "provider-reported");
    assert.equal(event.providerUsage?.cost?.total, 0.0046);
    assert.equal(event.ttftMs, 250);
    assert.equal(event.turnDurationMs, 900);
    assert.equal(Value.Check(TelemetryEventWithResponseSchema, event), true, JSON.stringify(event));
    // The bytes/4 estimate stays explicitly not-billing beside real provider numbers.
    assert.deepEqual(event.tokenEstimate, { value: 0, label: "estimated", basis: "bytes/4", billing: "not-billing" });
  });

  test("unreported usage stays absent (no fabricated zeros) and TTFT is sanitized", () => {
    const { recorder, sink } = recorderFor();
    recorder.begin({ operation: "provider-response", callId: "response-1" }).end({
      outcome: "partial",
      providerUsage: { input: "many" },
      ttftMs: -12,
      turnDurationMs: Number.NaN,
      limitations: ["provider-usage-unreported"],
    });
    const event = sink.events[0] as unknown as TelemetryEventWithResponse;
    assert.equal(event.providerUsage, undefined);
    assert.equal(event.ttftMs, undefined);
    assert.equal(event.turnDurationMs, undefined);
    assert.equal("providerUsage" in event, false);
    assert.deepEqual(event.limitations, ["provider-usage-unreported"]);
    assert.equal(Value.Check(TelemetryEventWithResponseSchema, event), true);
  });

  test("a disabled recorder writes no response event and reads no clock", () => {
    let reads = 0;
    const { recorder, sink } = recorderFor(createRecordingSink(), {
      enabled: false,
      now: () => {
        reads += 1;
        return 0;
      },
    });
    const span = recorder.begin({ operation: "provider-response", callId: "response-1" });
    span.end({ outcome: "ok", providerUsage: REPORTED, ttftMs: 10 });
    assert.equal(span.recording, false);
    assert.deepEqual(sink.events, []);
    assert.equal(reads, 0);
  });

  test("the bounded queue still drops excess queued events with a counted marker, parent usage survives", () => {
    const { recorder, sink } = recorderFor(createRecordingSink(), { maxQueue: 2 });
    const span = recorder.begin({ operation: "provider-response", callId: "response-1" });
    span.child({ operation: "codegraph", outcome: "ok" });
    span.child({ operation: "codegraph", outcome: "ok" });
    span.child({ operation: "codegraph", outcome: "ok" });
    const report = span.end({ outcome: "ok", providerUsage: REPORTED, ttftMs: 100 });
    assert.ok(report.dropped >= 1, "dropped queued events are counted, not silently lost");
    const parent = sink.events.find((event) => event.callId === "response-1") as unknown as TelemetryEventWithResponse | undefined;
    assert.ok(parent !== undefined, "the parent response event survives a full queue");
    assert.equal(parent.providerUsage?.input, 120);
    assert.equal(parent.ttftMs, 100);
    const marker = sink.events.at(-1);
    assert.ok(marker !== undefined);
    assert.equal(marker.operation, "telemetry");
  });
});

describe("instrumented structural providers", () => {
  test("a cie provider's calls are recorded as cie, never mislabeled codegraph", async () => {
    const { recorder, sink } = recorderFor(createRecordingSink());
    const ok = async () => ({ status: "ok", value: {} });
    const cie = {
      providerName: "cie",
      capabilities: () => ({ languages: [], consistentSnapshot: false }),
      open: ok,
      search: ok,
      inspect: ok,
      relationships: ok,
      impact: ok,
      status: ok,
      synchronize: ok,
      snapshot: async () => ({ status: "unsupported" }),
    };
    const span = recorder.begin({ operation: "explore", callId: "call-cie" });
    const wrapped = instrumentProviders({ structural: cie as never }, recorder, span);
    assert.ok(wrapped.structural);
    await wrapped.structural.search({} as never, {} as never);
    span.end({ outcome: "ok" });
    const child = sink.events.find((e) => e.parentCallId === "call-cie");
    assert.equal(child?.operation, "cie", JSON.stringify(sink.events.map((e) => e.operation)));
    const summary = summarizeTelemetry(sink.events as never);
    assert.equal(summary.backends["cie"]?.calls, 1);
    assert.equal(summary.backends["codegraph"], undefined);
  });

  test("a codegraph provider's calls stay recorded as codegraph", async () => {
    const { recorder, sink } = recorderFor(createRecordingSink());
    const ok = async () => ({ status: "ok", value: {} });
    const cg = {
      providerName: "codegraph",
      capabilities: () => ({ languages: [], consistentSnapshot: false }),
      open: ok,
      search: ok,
      inspect: ok,
      relationships: ok,
      impact: ok,
      status: ok,
      synchronize: ok,
      snapshot: async () => ({ status: "unsupported" }),
    };
    const span = recorder.begin({ operation: "explore", callId: "call-cg" });
    const wrapped = instrumentProviders({ structural: cg as never }, recorder, span);
    assert.ok(wrapped.structural);
    await wrapped.structural.search({} as never, {} as never);
    span.end({ outcome: "ok" });
    const child = sink.events.find((e) => e.parentCallId === "call-cg");
    assert.equal(child?.operation, "codegraph");
  });
});

describe("provider telemetry aggregation", () => {
  function responseEvent(overrides: Partial<TelemetryEventWithResponse> = {}): TelemetryEventWithResponse {
    return {
      schemaVersion: 1,
      runId: "run-1",
      sessionId: "session-1",
      callId: "response-1",
      nested: false,
      operation: "provider-response",
      outcome: "ok",
      durationMs: 900,
      outputBytes: 0,
      tokenEstimate: estimateTokens(0),
      recordedAt: "2026-01-01T00:00:00.000Z",
      fallbacks: [],
      limitations: [],
      ...overrides,
    };
  }

  test("totals sum per token field and per cost source, TTFT samples only observed values", () => {
    const summary = summarizeTelemetry([
      responseEvent({
        callId: "response-1",
        providerUsage: sanitizeProviderUsage(REPORTED),
        ttftMs: 250,
        turnDurationMs: 900,
      }),
      responseEvent({
        callId: "response-2",
        providerUsage: sanitizeProviderUsage({
          input: 80,
          output: 20,
          totalTokens: 100,
          cost: { total: 0.002 },
        }),
        ttftMs: 150,
      }),
      responseEvent({ callId: "response-3", outcome: "partial", limitations: ["provider-usage-unreported"] }),
    ] as never);

    assert.equal(summary.events, 3, "response events count as events");
    assert.equal(summary.responses.responses, 3);
    assert.equal(summary.responses.reported, 2);
    assert.equal(summary.responses.unreported, 1);
    assert.equal(summary.responses.inputTokens, 200);
    assert.equal(summary.responses.outputTokens, 65);
    assert.equal(summary.responses.cacheReadTokens, 30);
    assert.equal(summary.responses.cacheWriteTokens, 10);
    assert.equal(summary.responses.reasoningTokens, 12);
    assert.equal(summary.responses.totalTokens, 305);
    assert.equal(summary.responses.tokenReports.cacheWrite, 1, "a field reported once is not a fabricated zero field");
    assert.equal(summary.responses.tokenReports.input, 2);
    assert.equal(summary.responses.cost["provider-reported"].totalUsd, 0.0046);
    assert.equal(summary.responses.cost["provider-reported"].totalsReported, 1);
    assert.equal(summary.responses.cost["catalog-estimated"].totalUsd, 0.002);
    assert.equal(summary.responses.cost.unknown.responses, 1, "the unreported response has unknown cost source");
    assert.equal(summary.responses.cost.unknown.totalUsd, 0);
    assert.deepEqual(summary.responses.ttft, { count: 2, totalMs: 400, maxMs: 250 });
    assert.deepEqual(summary.responses.turnDuration, { count: 1, totalMs: 900, maxMs: 900 });
    assert.equal(summary.directCalls, 0, "responses are not tool calls");
    assert.equal(summary.bytes, 0, "response events add no tool bytes");
  });

  test("a run without responses reports an empty provider block, not invented zeros with samples", () => {
    const empty = summarizeTelemetry([]).responses;
    assert.equal(empty.responses, 0);
    assert.equal(empty.ttft.count, 0);
    assert.equal(empty.cost["provider-reported"].totalsReported, 0);
  });
});

describe("repository sink provider rows", () => {
  test("tokens and TTFT persist as integer rows; cost source persists as a count row, never a float count", () => {
    const rows: TelemetryEventInput[] = [];
    const repository: TelemetryRepository = {
      append: (row) => {
        rows.push(row);
        return { status: "found", value: { ...row, id: rows.length } };
      },
      countByEvent: () => 0,
    };
    const sink = createRepositoryTelemetrySink(repository);
    sink.write({
      schemaVersion: 1,
      runId: "run-1",
      sessionId: "session-1",
      callId: "response-1",
      nested: false,
      operation: "provider-response",
      outcome: "ok",
      durationMs: 900,
      outputBytes: 0,
      tokenEstimate: estimateTokens(0),
      recordedAt: "2026-01-01T00:00:00.000Z",
      fallbacks: [],
      limitations: [],
      providerUsage: sanitizeProviderUsage(REPORTED),
      ttftMs: 250,
      turnDurationMs: 900,
    } as never);

    const byEvent = new Map(rows.map((row) => [row.event, row]));
    assert.equal(byEvent.get("provider-response.ok")?.count, 1);
    assert.equal(byEvent.get("provider-response.tokens.input")?.count, 120);
    assert.equal(byEvent.get("provider-response.tokens.output")?.count, 45);
    assert.equal(byEvent.get("provider-response.tokens.cache-read")?.count, 30);
    assert.equal(byEvent.get("provider-response.cost.provider-reported")?.count, 1);
    assert.equal(byEvent.get("provider-response.ttft")?.durationMs, 250);
    assert.equal(byEvent.get("provider-response.turn-duration")?.durationMs, 900);
    for (const row of rows) {
      assert.equal(Number.isInteger(row.count), true, row.event);
      assert.equal(row.event.length <= 64, true, row.event);
    }
    assert.equal(JSON.stringify(rows).includes("0.0046"), false, "float dollars never enter integer count columns");
  });
});
