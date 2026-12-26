import assert from "node:assert/strict";
import { test } from "node:test";

import {
  extractMetrics,
  summarizeToolResults,
} from "../../../../benchmarks/agents/metrics.ts";
import type { RpcRecord } from "../../../../benchmarks/agents/rpc.ts";
import type { ObservedRecord } from "../../../../benchmarks/agents/types.ts";

function observed(type: string, atMs: number, fields: Record<string, unknown> = {}): ObservedRecord {
  const record: RpcRecord = { type, ...fields };
  return { record, atMs };
}

function bashStart(callId: string, atMs: number, command: string): ObservedRecord {
  return observed("tool_execution_start", atMs, {
    toolCallId: callId,
    toolName: "bash",
    args: { command },
  });
}

function toolEnd(callId: string, atMs: number, toolName = "bash", text = ""): ObservedRecord {
  return observed("tool_execution_end", atMs, {
    callId,
    toolCallId: callId,
    toolName,
    result: { content: [{ type: "text", text }] },
    isError: false,
  });
}

function metricsFor(records: readonly ObservedRecord[]) {
  return extractMetrics({
    records,
    startedAtMs: 0,
    finishedAtMs: 10_000,
    backendTools: [],
  });
}

test("a compound cd && rg command counts its second program as discovery", () => {
  const metrics = metricsFor([
    bashStart("c1", 1_000, "cd packages/core && rg 'resolveScope' src"),
    toolEnd("c1", 1_200),
  ]);
  assert.equal(metrics.searchAdoption?.bashDiscoveryCalls, 1);
  assert.equal(metrics.searchAdoption?.discoveryCalls, 1);
  assert.deepEqual(metrics.shellCommands?.programs, { cd: 1, rg: 1 });
  assert.equal(metrics.shellCommands?.segments, 2);
});

test("a pipeline and an env-prefixed program both classify by the program that ran", () => {
  const metrics = metricsFor([
    bashStart("c1", 1_000, "rg 'resolveScope' src | head -20"),
    toolEnd("c1", 1_100),
    bashStart("c2", 2_000, "FOO=1 rg 'resolveScope' src"),
    toolEnd("c2", 2_100),
  ]);
  assert.equal(metrics.searchAdoption?.bashDiscoveryCalls, 2);
  assert.equal(metrics.shellCommands?.segments, 3);
  assert.equal(metrics.shellCommands?.programs["rg"], 2);
  assert.equal(metrics.shellCommands?.programs["head"], 1);
  assert.equal(metrics.shellCommands?.programs["FOO=1"], undefined);
});

test("sed -i is a mutation signal, never discovery, and opens the pre-mutation window", () => {
  const metrics = metricsFor([
    bashStart("c1", 1_000, "cat src/a.ts"),
    toolEnd("c1", 1_200, "bash", "export const a = 1;"),
    bashStart("c2", 2_000, "sed -i 's/alpha/beta/' src/a.ts"),
    toolEnd("c2", 2_400, "bash", ""),
  ]);
  assert.equal(metrics.shellCommands?.mutationCalls, 1);
  assert.equal(metrics.searchAdoption?.bashDiscoveryCalls, 1);
  assert.equal(metrics.preMutation?.timeToFirstSuccessfulMutationMs, 2_400);
  assert.equal(metrics.preMutation?.toolCallsBeforeMutation, 1);
});

test("an opaque python script is marked unknown and never counted as a landed mutation", () => {
  const metrics = metricsFor([
    bashStart("c1", 1_000, `python3 -c "import pathlib; pathlib.Path('a').write_text('x')"`),
    toolEnd("c1", 1_300, "bash", ""),
  ]);
  assert.equal(metrics.shellCommands?.opaqueCalls, 1);
  assert.equal(metrics.shellCommands?.possibleMutationCalls, 1);
  assert.equal(metrics.shellCommands?.mutationCalls, 0);
  assert.equal(metrics.searchAdoption?.bashDiscoveryCalls, 0);
  assert.equal(metrics.preMutation, undefined);
});

test("a provider that reports tokens but no cost is unreported, not free", () => {
  const metrics = metricsFor([
    observed("message_end", 1_000, {
      message: {
        role: "assistant",
        usage: { input: 100, output: 50, cacheRead: 10, cacheWrite: 5 },
      },
    }),
  ]);
  assert.equal(metrics.usage.total, 165);
  assert.equal(metrics.usage.costUsd, undefined);
  assert.equal(metrics.costSource, "unreported");
});

test("a reported provider cost stays provider-billed", () => {
  const metrics = metricsFor([
    observed("message_end", 1_000, {
      message: {
        role: "assistant",
        usage: { input: 100, output: 50, totalTokens: 150, cost: { total: 0.42, totalFromProvider: true } },
      },
    }),
  ]);
  assert.equal(metrics.usage.costUsd, 0.42);
  assert.equal(metrics.costSource, "provider-billed");
});

test("result summaries tag nested results and record structured payload bytes", () => {
  const summaries = summarizeToolResults([
    observed("tool_execution_end", 1_000, {
      toolCallId: "t1",
      toolName: "search",
      result: {
        content: [{ type: "text", text: "abc" }],
        structuredContent: { a: 1 },
      },
    }),
    observed("tool_execution_end", 2_000, {
      toolCallId: "t2",
      parentToolCallId: "p1",
      toolName: "read",
      result: { content: [{ type: "text", text: "de" }] },
    }),
  ]);
  assert.equal(summaries.length, 2);
  assert.equal(summaries[0]?.nested, false);
  assert.equal(summaries[0]?.structuredBytes, Buffer.byteLength(JSON.stringify({ a: 1 }), "utf8"));
  assert.equal(summaries[1]?.nested, true);
});

test("a compound line still classifies the test runner it contains", () => {
  const metrics = metricsFor([
    bashStart("c1", 1_000, "cd packages/core && node --test"),
    toolEnd("c1", 5_000, "bash", "# pass 3"),
  ]);
  assert.equal(metrics.testCommandsFull, 1);
  assert.equal(metrics.testCommandsUnknown, 0);
});
