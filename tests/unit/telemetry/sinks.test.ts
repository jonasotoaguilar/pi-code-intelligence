import assert from "node:assert/strict";
import { after, describe, test } from "node:test";

import type { TelemetryEvent, TelemetrySink } from "../../../contracts/telemetry.ts";
import type { TelemetryRepository } from "../../../contracts/ports.ts";
import { createRepositoryTelemetrySink, createMemoryTelemetrySink } from "../../../lib/telemetry/sinks.ts";
import { estimateTokens } from "../../../lib/telemetry/redaction.ts";
import { makeTempRoot, openTestStores, removeTempRoot, registerTestScope } from "../storage/support.ts";

const RECORDED_AT = "2026-01-01T00:00:00.000Z";
const roots: Array<ReturnType<typeof makeTempRoot>> = [];

after(() => {
  for (const root of roots) {
    removeTempRoot(root);
  }
});

function event(overrides: Partial<TelemetryEvent> = {}): TelemetryEvent {
  return {
    schemaVersion: 1,
    runId: "run-1",
    sessionId: "session-1",
    callId: "call-1",
    nested: false,
    operation: "explore",
    outcome: "ok",
    durationMs: 7,
    outputBytes: 400,
    tokenEstimate: estimateTokens(400),
    recordedAt: RECORDED_AT,
    fallbacks: [],
    limitations: [],
    ...overrides,
  };
}

describe("memory sink", () => {
  test("keeps the bounded events it was handed", () => {
    const sink = createMemoryTelemetrySink();
    sink.write(event());
    sink.write(event({ callId: "call-2" }));
    assert.equal(sink.events.length, 2);
    assert.equal(sink.events[0]?.durationMs, 7);
    assert.equal(sink.omitted, 0);
  });

  test("a bounded sink keeps the bound and counts what it did not retain", () => {
    const sink = createMemoryTelemetrySink({ max: 2 });
    sink.write(event({ callId: "call-1" }));
    sink.write(event({ callId: "call-2" }));
    sink.write(event({ callId: "call-3" }));

    assert.deepEqual(
      sink.events.map((entry) => entry.callId),
      ["call-1", "call-2"],
    );
    assert.equal(sink.omitted, 1);
  });
});

describe("SQLite telemetry sink", () => {
  test("flattens one rich event into dotted rows the existing table accepts", (t) => {
    const root = makeTempRoot();
    roots.push(root);
    const stores = openTestStores(root);
    t.after(() => stores.db.close());
    const scope = registerTestScope(stores);
    const sink = createRepositoryTelemetrySink(stores.telemetry, {
      scope: { workspaceId: scope.workspaceId, sessionId: scope.sessionId },
    });

    sink.write(
      event({
        operation: "bash-shaping",
        shaping: "shaped",
        commandWord: "npx",
        argumentCount: 2,
        redactedArgumentCount: 0,
        outputBytes: 800,
        limitations: ["adapter-not-recognized"],
        fallbacks: ["raw-fallback"],
      }),
    );
    sink.write(event({ callId: "child-1", operation: "codegraph", nested: true, parentCallId: "call-1", durationMs: 3 }));
    sink.write(event({ callId: "telemetry-1", operation: "telemetry", outcome: "partial", dropped: 2 }));

    assert.equal(stores.telemetry.countByEvent(scope, "bash-shaping.ok"), 1);
    assert.equal(stores.telemetry.countByEvent(scope, "bash-shaping.shape.shaped"), 1);
    assert.equal(stores.telemetry.countByEvent(scope, "bash-shaping.limit.adapter-not-recognized"), 1);
    assert.equal(stores.telemetry.countByEvent(scope, "bash-shaping.fallback.raw-fallback"), 1);
    assert.equal(stores.telemetry.countByEvent(scope, "bash-shaping.command.npx"), 1);
    assert.equal(stores.telemetry.countByEvent(scope, "bash-shaping.command.redacted"), 0);
    assert.equal(stores.telemetry.countByEvent(scope, "codegraph.ok"), 1);
    assert.equal(stores.telemetry.countByEvent(scope, "telemetry.dropped"), 2);
  });

  test("bounds a long reason code into an event name the repository accepts", (t) => {
    const root = makeTempRoot();
    roots.push(root);
    const stores = openTestStores(root);
    t.after(() => stores.db.close());
    const scope = registerTestScope(stores);
    const sink = createRepositoryTelemetrySink(stores.telemetry, {
      scope: { workspaceId: scope.workspaceId, sessionId: scope.sessionId },
    });

    sink.write(
      event({
        operation: "recall",
        limitations: ["a-very-long-limitation-code-that-would-overflow-the-event-name-limit"],
        nonCode: {
          providers: [
            {
              provider: "Knowledge Provider",
              contentKind: "doc file",
              calls: 1,
              units: 2,
              extraction: { structured: 1, fallback: 0 },
              decisions: [{ decision: "omit", reason: "outside scope", count: 1 }],
              conflicts: 0,
              indexHits: 1,
              indexMisses: 0,
            },
          ],
        },
      }),
    );

    const rows = stores.db.prepare("SELECT event, event_count FROM telemetry_events ORDER BY id").all() as Array<{
      event: string;
      event_count: number;
    }>;
    assert.ok(rows.length > 0);
    for (const row of rows) {
      assert.match(row.event, /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/);
      assert.equal(row.event.length <= 64, true, row.event);
    }
    assert.equal(rows.some((row) => row.event.startsWith("knowledge-provider.calls.doc-file")), true);
  });

  test("a repository that throws never makes the sink throw", () => {
    const repository: TelemetryRepository = {
      append: () => {
        throw new Error("database is closed");
      },
      countByEvent: () => 0,
    };
    const sink: TelemetrySink = createRepositoryTelemetrySink(repository);
    assert.doesNotThrow(() => sink.write(event()));
  });
});
