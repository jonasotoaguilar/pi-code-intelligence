/**
 * L0 host/protocol closure (odd/tasks/context-engine-optimization.md T6, S13-L0, S12).
 *
 * This file covers ONLY the gaps a bounded inventory of `tests/` found among the six L0 items:
 *  1. tool registration + exposed tool schema property names — host registration itself is covered
 *     by tests/integration/request-surface/replacement-surface.test.ts and root-shape by
 *     tests/unit/pi/tools/schemas-root.test.ts, but only `edit` pins exact top-level property
 *     names; every other tool is asserted merely non-empty. Gap 1 below pins all of them.
 *  2. CodeMode/programmatic contract equality with the direct call — covered on the real host by
 *     tests/integration/compat/codemode-parity.test.ts. No gap.
 *  3. prepareArguments legacy normalization (behaviour) — covered for read
 *     (tests/unit/pi/tools/read-batch.test.ts) and edit (tests/unit/pi/tools/edit.test.ts).
 *     No test pins WHICH tools expose the shim at all. Gap 2 pins that set.
 *  4. permission/scope refusal — covered by tests/unit/pi/tools/search.test.ts (escaping scope,
 *     symlink, path query, include patterns) and tests/unit/cie-scope-isolation.test.ts. No gap.
 *  5. freshness wiring — covered by tests/unit/cie-provider-freshness.test.ts and
 *     tests/integration/explore/explore-host.test.ts (freshness: "current"). No gap.
 *  6. instrumentation cost — telemetry behaviour (tests/unit/telemetry/recorder.test.ts,
 *     tests/unit/pi/tools/explore-telemetry.test.ts) proves output invariance but nothing
 *     measures recorder cost. Gap 3 measures it with a generous, non-flaky bound.
 *
 * Offline, deterministic, no model/host process: factories are constructed exactly as
 * lib/pi/index.ts constructs them, plus the host bash definition it spreads.
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createBashToolDefinition } from "@earendil-works/pi-coding-agent";

import { createEditReplacementTool } from "../../lib/pi/tools/edit.ts";
import { createExploreTool } from "../../lib/pi/tools/explore.ts";
import { createGrepReplacementTool } from "../../lib/pi/tools/grep.ts";
import { createReadReplacementTool } from "../../lib/pi/tools/read.ts";
import { createRecallTool } from "../../lib/pi/tools/recall.ts";
import { createRewriteTool } from "../../lib/pi/tools/rewrite-tool.ts";
import { createSearchTool } from "../../lib/pi/tools/search.ts";
import { createTestEvidenceTool } from "../../lib/pi/tools/test-evidence.ts";
import { createTelemetryRecorder } from "../../lib/telemetry/recorder.ts";
import type { WorkspaceResolution } from "../../lib/workspace/identity.ts";
import { createRecordingSink } from "../unit/telemetry/support.ts";

async function unresolvedWorkspace(cwd: string): Promise<WorkspaceResolution> {
  return { status: "unresolved", reason: "cwd-unresolvable", detail: `${cwd} is not a workspace` };
}

interface Surface {
  readonly label: string;
  readonly name: string;
  readonly properties: string[];
  readonly required: string[];
  readonly hasPrepareArguments: boolean;
}

function surfaceOf(label: string, definition: { readonly name: string; readonly parameters?: unknown; readonly prepareArguments?: unknown }): Surface {
  const parameters = definition.parameters as { properties?: Record<string, unknown>; required?: string[] };
  return {
    label,
    name: definition.name,
    properties: Object.keys(parameters.properties ?? {}).sort(),
    required: [...(parameters.required ?? [])].sort(),
    hasPrepareArguments: typeof definition.prepareArguments === "function",
  };
}

/** Every registered surface, built as in tests/unit/pi/tools/schemas-root.test.ts. */
function registeredSurfaces(): Surface[] {
  return [
    surfaceOf("read", createReadReplacementTool({ resolveWorkspace: unresolvedWorkspace })),
    surfaceOf("grep", createGrepReplacementTool({ resolveWorkspace: unresolvedWorkspace })),
    surfaceOf("edit", createEditReplacementTool()),
    surfaceOf("bash(host)", createBashToolDefinition(process.cwd())),
    surfaceOf("explore", createExploreTool({ resolveWorkspace: unresolvedWorkspace })),
    surfaceOf("explore(knowledge)", createExploreTool({ resolveWorkspace: unresolvedWorkspace, knowledgeRetrieval: true })),
    surfaceOf("search(query-first)", createSearchTool({ resolveWorkspace: unresolvedWorkspace })),
    surfaceOf("search(operations)", createSearchTool({ resolveWorkspace: unresolvedWorkspace, searchOperations: true })),
    surfaceOf("recall", createRecallTool({ recallService: () => undefined })),
    surfaceOf("test_evidence", createTestEvidenceTool({ enabled: () => false, store: () => undefined, workspaceId: () => undefined })),
    surfaceOf("rewrite", createRewriteTool({ activeWorkspace: async () => undefined }).definition),
  ];
}

describe("L0 gap 1: exact exposed top-level schema property names for every registered tool", () => {
  test("each surface declares exactly the pinned property set and required set", () => {
    const byLabel = new Map(registeredSurfaces().map((s) => [s.label, s]));
    const expected: Record<string, { name: string; properties: string[]; required: string[] }> = {
      read: { name: "read", properties: ["path", "reads"], required: ["path"] },
      grep: { name: "grep", properties: ["context", "glob", "ignoreCase", "limit", "literal", "path", "pattern"], required: ["pattern"] },
      edit: { name: "edit", properties: ["edits", "path"], required: ["edits", "path"] },
      "bash(host)": { name: "bash", properties: ["command", "timeout"], required: ["command"] },
      explore: { name: "explore", properties: ["query", "scope"], required: ["query"] },
      "explore(knowledge)": { name: "explore", properties: ["content", "query", "scope"], required: ["query"] },
      "search(query-first)": {
        name: "search",
        properties: ["context", "exclude", "ignoreCase", "include", "limit", "offset", "output_mode", "query", "regex", "scope", "workdir"],
        required: ["query"],
      },
      "search(operations)": { name: "search", properties: ["queries", "scope", "workdir"], required: ["queries"] },
      recall: { name: "recall", properties: ["id", "limit", "offset", "query"], required: ["id"] },
      test_evidence: { name: "test_evidence", properties: ["limit", "offset", "ref"], required: ["ref"] },
      rewrite: { name: "rewrite", properties: ["newText", "oldText", "pattern", "planRef", "replacement", "scope"], required: [] },
    };
    assert.deepEqual([...byLabel.keys()].sort(), Object.keys(expected).sort(), "surface inventory");
    for (const [label, want] of Object.entries(expected)) {
      const got = byLabel.get(label);
      assert.ok(got !== undefined, `${label} is registered`);
      assert.equal(got.name, want.name, `${label}: registered name`);
      assert.deepEqual(got.properties, want.properties, `${label}: top-level property names`);
      assert.deepEqual(got.required, want.required, `${label}: required property names`);
    }
  });
});

describe("L0 gap 2: the set of tools exposing a prepareArguments legacy shim is pinned", () => {
  test("only read and edit expose prepareArguments; every other registered surface exposes none", () => {
    const withShim = registeredSurfaces()
      .filter((s) => s.hasPrepareArguments)
      .map((s) => s.label)
      .sort();
    assert.deepEqual(withShim, ["edit", "read"]);
  });
});

describe("L0 gap 3: measured telemetry recorder cost", () => {
  test("2000 parent+child spans record fully, with the cost reported and bounded", (t) => {
    const sink = createRecordingSink();
    const recorder = createTelemetryRecorder({
      sink,
      runId: "l0-cost",
      sessionId: "l0-cost",
      workspaceRoot: "/work/project",
      now: () => 0,
    });
    const spans = 2000;
    const started = performance.now();
    for (let i = 0; i < spans; i += 1) {
      const span = recorder.begin({ operation: "explore", callId: `call-${String(i)}` });
      span.child({ operation: "cie", outcome: "ok", outputBytes: 0 });
      span.end({ outcome: "ok", outputBytes: 120 });
    }
    const flushed = recorder.flush();
    const elapsedMs = performance.now() - started;
    t.diagnostic(
      `telemetry recorder: ${spans} spans (parent+child) in ${elapsedMs.toFixed(2)} ms ` +
        `(${(elapsedMs / spans).toFixed(4)} ms/span, ${(elapsedMs * 1000 / spans).toFixed(1)} us/span); ` +
        `sinkEvents=${sink.events.length} flushWritten=${flushed.written} dropped=${flushed.dropped} failed=${flushed.failed}`,
    );
    // Spans write synchronously when the parent ends (child events ride with it); flush()
    // only drains leftovers, so a clean run reports zero there and every event in the sink.
    assert.deepEqual(flushed, { written: 0, dropped: 0, failed: 0 });
    assert.equal(sink.events.length, spans * 2);
    // Generous ceiling: this proves the recorder is not a pathological per-call cost on any
    // plausible CI machine; the diagnostic line above is the measured value, this is only a guard.
    assert.ok(elapsedMs < 5000, `recorder cost ${elapsedMs.toFixed(1)} ms for ${spans} spans exceeds the 5000 ms guard`);
  });
});
