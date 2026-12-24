import assert from "node:assert/strict";
import { describe, test } from "node:test";

import Value from "typebox/value";

import {
  TELEMETRY_SCHEMA_VERSION,
  NonCodeProviderCountersSchema,
  TelemetryEventSchema,
  type NonCodeProviderCounters,
  type TelemetryEvent,
} from "../../../contracts/telemetry.ts";
import { estimateTokens } from "../../../lib/telemetry/redaction.ts";

function event(overrides: Partial<TelemetryEvent> = {}): Record<string, unknown> {
  return {
    schemaVersion: TELEMETRY_SCHEMA_VERSION,
    runId: "run-1",
    sessionId: "session-1",
    callId: "call-1",
    nested: false,
    operation: "explore",
    outcome: "ok",
    durationMs: 12,
    outputBytes: 400,
    tokenEstimate: estimateTokens(400),
    recordedAt: "2026-01-01T00:00:00.000Z",
    fallbacks: [],
    limitations: [],
    ...overrides,
  };
}

describe("telemetry event schema", () => {
  test("is versioned and validates one complete tool event", () => {
    const value = event({
      scope: "src/index.ts",
      prompt: "where is refreshSession",
      source: "export function refreshSession() {}",
      commandWord: "git",
      argumentCount: 3,
      redactedArgumentCount: 1,
    });
    assert.equal(Value.Check(TelemetryEventSchema, value), true, JSON.stringify(value));
  });

  test("a cie backend operation is defined and validates", () => {
    assert.equal(Value.Check(TelemetryEventSchema, event({ operation: "cie", nested: true, parentCallId: "call-0" })), true);
  });

  test("a version or operation nobody defined is rejected", () => {
    assert.equal(Value.Check(TelemetryEventSchema, event({ schemaVersion: 2 as never })), false);
    assert.equal(Value.Check(TelemetryEventSchema, event({ operation: "search" as never })), false);
    assert.equal(Value.Check(TelemetryEventSchema, event({ outcome: "cancelled" as never })), false);
  });

  test("the token estimate is labeled estimated and never billing", () => {
    const estimate = estimateTokens(400);
    assert.deepEqual(estimate, {
      value: 100,
      label: "estimated",
      basis: "bytes/4",
      billing: "not-billing",
    });
    assert.equal(Value.Check(TelemetryEventSchema, event({ outputBytes: 401, tokenEstimate: estimate })), true);
    assert.equal(Value.Check(TelemetryEventSchema, event({ tokenEstimate: { ...estimate, label: "exact" as never } })), false);
    assert.equal(Value.Check(TelemetryEventSchema, event({ tokenEstimate: { ...estimate, value: -1 } })), false);
  });

  test("free text in a bounded code field is rejected instead of stored", () => {
    assert.equal(Value.Check(TelemetryEventSchema, event({ limitations: ["secret token abc"] })), false);
    assert.equal(Value.Check(TelemetryEventSchema, event({ fallbacks: ["raw-fallback"] })), true);
  });
});

describe("non-code retrieval counters", () => {
  test("every F05 counter exists as a zero-able optional field", () => {
    const zero: NonCodeProviderCounters = {
      provider: "knowledge",
      contentKind: "document",
      calls: 0,
      units: 0,
      extraction: { structured: 0, fallback: 0 },
      decisions: [],
      conflicts: 0,
      indexHits: 0,
      indexMisses: 0,
    };
    assert.equal(Value.Check(NonCodeProviderCountersSchema, zero), true);

    assert.equal(
      Value.Check(
        TelemetryEventSchema,
        event({
          nonCode: {
            providers: [
              {
                ...zero,
                calls: 2,
                units: 9,
                extraction: { structured: 1, fallback: 1 },
                decisions: [
                  { decision: "annotate", reason: "stale-document", count: 1 },
                  { decision: "omit", reason: "outside-scope", count: 2 },
                ],
                conflicts: 1,
                indexHits: 3,
                indexMisses: 1,
              },
            ],
          },
        }),
      ),
      true,
    );
  });

  test("a counter cannot carry a negative value or an unknown decision", () => {
    const base = {
      provider: "knowledge",
      contentKind: "document",
      calls: 0,
      units: 0,
      extraction: { structured: 0, fallback: 0 },
      decisions: [],
      conflicts: 0,
      indexHits: 0,
      indexMisses: 0,
    };
    assert.equal(Value.Check(NonCodeProviderCountersSchema, { ...base, calls: -1 }), false);
    assert.equal(
      Value.Check(NonCodeProviderCountersSchema, {
        ...base,
        decisions: [{ decision: "rewrite", reason: "x", count: 1 }],
      }),
      false,
    );
  });
});
