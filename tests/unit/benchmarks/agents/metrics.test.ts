import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import {
  declaredTools,
  extractMetrics,
  summarizeToolResults,
  withSessionStats,
} from "../../../../benchmarks/agents/metrics.ts";
import type { RpcRecord } from "../../../../benchmarks/agents/rpc.ts";
import type { ObservedRecord } from "../../../../benchmarks/agents/types.ts";

/**
 * Metric extraction from the RPC event stream. The cases below are hand-built records with
 * explicit arrival times, so the expected counts and durations are derived from the event
 * contract (docs/json.md) rather than from the implementation.
 */

const STARTED_AT = 1_000;
const FINISHED_AT = 11_000;
const BACKEND_TOOLS = ["explore", "recall", "codegraph_query", "codegraph_callers", "codegraph_impact"];

function observed(type: string, atMs: number, fields: Record<string, unknown> = {}): ObservedRecord {
  const record: RpcRecord = { type, ...fields };
  return { record, atMs };
}

function assistantUsage(usage: Record<string, unknown>): ObservedRecord {
  return observed("message_end", 2_000, { message: { role: "assistant", content: [], usage } });
}

function usageRecord(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    input: 100,
    output: 20,
    cacheRead: 50,
    cacheWrite: 10,
    reasoning: 5,
    totalTokens: 180,
    cost: { input: 0.01, output: 0.02, cacheRead: 0.001, cacheWrite: 0.002, total: 0.033 },
    ...overrides,
  };
}

function stream(): readonly ObservedRecord[] {
  return [
    observed("agent_start", 1_050),
    observed("turn_start", 1_100),
    observed("turn_start", 4_000),
    observed("tool_execution_start", 1_200, { toolCallId: "call_1", toolName: "grep", args: {} }),
    observed("tool_execution_start", 1_900, { toolCallId: "call_2", toolName: "edit", args: {} }),
    observed("tool_execution_start", 2_500, { toolCallId: "call_3", toolName: "bash", args: {} }),
    observed("tool_execution_start", 3_000, {
      toolCallId: "call_4/1",
      parentToolCallId: "call_4",
      toolName: "read",
      args: {},
    }),
    observed("tool_execution_start", 3_500, { toolCallId: "call_5", toolName: "explore", args: {} }),
    assistantUsage(usageRecord()),
    observed("agent_end", 10_500, { messages: [], willRetry: false }),
    observed("agent_settled", 10_900, { aborted: false }),
  ];
}

test("counts turns and separates direct from nested tool calls", () => {
  const metrics = extractMetrics({
    records: stream(),
    startedAtMs: STARTED_AT,
    finishedAtMs: FINISHED_AT,
    backendTools: BACKEND_TOOLS,
  });
  assert.equal(metrics.turns, 2);
  assert.equal(metrics.directToolCalls, 4);
  assert.equal(metrics.nestedToolCalls, 1);
  assert.equal(metrics.commandExecutions, 1);
  assert.equal(metrics.backendCalls, 1);
  assert.deepEqual(metrics.toolCallsByName, { grep: 1, edit: 1, bash: 1, read: 1, explore: 1 });
  assert.deepEqual(
    metrics.toolSequence,
    ["grep", "edit", "bash", "read", "explore"],
    "the order the calls started in, so a flow can be read and not guessed",
  );
});

test("time to first edit is measured from the prompt to the first edit or write", () => {
  const metrics = extractMetrics({
    records: stream(),
    startedAtMs: STARTED_AT,
    finishedAtMs: FINISHED_AT,
    backendTools: BACKEND_TOOLS,
  });
  assert.equal(metrics.timeToFirstEditMs, 900);
  assert.equal(metrics.wallTimeMs, 10_000);
});

test("index preparation is added to the wall time and kept as its own field", () => {
  const metrics = extractMetrics({
    records: stream(),
    startedAtMs: STARTED_AT,
    finishedAtMs: FINISHED_AT,
    indexPrepMs: 2_500,
    backendTools: BACKEND_TOOLS,
  });
  assert.equal(metrics.indexPrepMs, 2_500);
  assert.equal(metrics.wallTimeMs, 12_500);
  assert.equal(metrics.timeToFirstEditMs, 900, "the preparation happens before the prompt is accepted");
});

test("an arm that needs no index reports zero preparation", () => {
  const metrics = extractMetrics({
    records: stream(),
    startedAtMs: STARTED_AT,
    finishedAtMs: FINISHED_AT,
    backendTools: BACKEND_TOOLS,
  });
  assert.equal(metrics.indexPrepMs, 0);
  assert.equal(metrics.wallTimeMs, 10_000);
});

test("time to first edit is absent when the run never edits", () => {
  const metrics = extractMetrics({
    records: [observed("tool_execution_start", 1_500, { toolCallId: "call_1", toolName: "read" })],
    startedAtMs: STARTED_AT,
    finishedAtMs: FINISHED_AT,
    backendTools: BACKEND_TOOLS,
  });
  assert.equal(metrics.timeToFirstEditMs, undefined);
});

test("provider usage is summed per assistant message and labeled", () => {
  const metrics = extractMetrics({
    records: [
      assistantUsage(usageRecord()),
      assistantUsage(usageRecord({ input: 10, output: 2, cacheRead: 0, cacheWrite: 0, reasoning: 1, totalTokens: 12 })),
    ],
    startedAtMs: STARTED_AT,
    finishedAtMs: FINISHED_AT,
    backendTools: BACKEND_TOOLS,
  });
  assert.equal(metrics.usage.input, 110);
  assert.equal(metrics.usage.output, 22);
  assert.equal(metrics.usage.cacheRead, 50);
  assert.equal(metrics.usage.cacheWrite, 10);
  assert.equal(metrics.usage.reasoning, 6);
  assert.equal(metrics.usage.total, 192);
  // Both messages report a cost total of 0.033, so the run cost is their sum.
  assert.ok(Math.abs((metrics.usage.costUsd ?? 0) - 0.066) < 1e-9);
  assert.equal(metrics.usageSource, "message-usage");
  assert.equal(metrics.costSource, "catalog-estimate");
});

test("a provider that reports no reasoning breakdown leaves the field undefined", () => {
  const metrics = extractMetrics({
    records: [assistantUsage(usageRecord({ reasoning: undefined }))],
    startedAtMs: STARTED_AT,
    finishedAtMs: FINISHED_AT,
    backendTools: BACKEND_TOOLS,
  });
  assert.equal(metrics.usage.reasoning, undefined);
});

test("a billed total reported by the provider is labeled as such", () => {
  const metrics = extractMetrics({
    records: [
      assistantUsage(
        usageRecord({
          cost: { input: 0.01, output: 0.02, cacheRead: 0, cacheWrite: 0, total: 0.03, totalFromProvider: true },
        }),
      ),
    ],
    startedAtMs: STARTED_AT,
    finishedAtMs: FINISHED_AT,
    backendTools: BACKEND_TOOLS,
  });
  assert.equal(metrics.costSource, "provider-billed");
});

test("no reported usage is labeled unreported instead of invented", () => {
  const metrics = extractMetrics({
    records: [observed("agent_start", 1_050)],
    startedAtMs: STARTED_AT,
    finishedAtMs: FINISHED_AT,
    backendTools: BACKEND_TOOLS,
  });
  assert.equal(metrics.usageSource, "unreported");
  assert.equal(metrics.costSource, "unreported");
  assert.equal(metrics.usage.total, 0);
  assert.equal(metrics.usage.costUsd, undefined);
});

test("session totals from get_session_stats override message sums", () => {
  const metrics = extractMetrics({
    records: [assistantUsage(usageRecord())],
    startedAtMs: STARTED_AT,
    finishedAtMs: FINISHED_AT,
    backendTools: BACKEND_TOOLS,
  });
  const merged = withSessionStats(metrics, {
    tokens: { input: 500, output: 60, cacheRead: 400, cacheWrite: 5, total: 965 },
    cost: 0.45,
  });
  assert.equal(merged.usageSource, "session-stats");
  assert.equal(merged.costSource, "session-total");
  assert.equal(merged.usage.input, 500);
  assert.equal(merged.usage.cacheRead, 400);
  assert.equal(merged.usage.costUsd, 0.45);
  assert.equal(merged.turns, metrics.turns, "session stats do not replace stream counts");
});

test("a session stats response without tokens leaves the message usage intact", () => {
  const metrics = extractMetrics({
    records: [assistantUsage(usageRecord())],
    startedAtMs: STARTED_AT,
    finishedAtMs: FINISHED_AT,
    backendTools: BACKEND_TOOLS,
  });
  const merged = withSessionStats(metrics, {});
  assert.equal(merged.usageSource, "message-usage");
  assert.equal(merged.usage.total, 180);
});

function systemMessage(tools: readonly string[]): ObservedRecord {
  return observed("message_end", 1_050, {
    message: { role: "system", content: "", toolsAdded: tools.map((name) => ({ name })) },
  });
}

test("the declared tool set is read from the leading system message", () => {
  const records = [systemMessage(["read", "write", "explore"]), assistantUsage(usageRecord())];
  assert.deepEqual(declaredTools(records), ["read", "write", "explore"]);
});

test("a stream without a system message has no declared tool set", () => {
  assert.equal(declaredTools([assistantUsage(usageRecord())]), undefined);
});

test("argument shapes are counted, so the same-name options are visible in the record", () => {
  const metrics = extractMetrics({
    records: [
      observed("tool_execution_start", 1_200, {
        toolName: "read",
        args: { path: "lib/a.js", reads: [{ offset: 1, limit: 5 }, { offset: 10, limit: 5 }] },
      }),
      observed("tool_execution_start", 1_300, { toolName: "read", args: { path: "lib/c.js", reads: [{ offset: 2, limit: 3 }] } }),
      observed("tool_execution_start", 1_400, {
        toolName: "edit",
        args: { files: [{ path: "lib/a.js", edits: [{}] }, { path: "lib/b.js", edits: [{}] }] },
      }),
      observed("tool_execution_start", 1_500, { toolName: "read", args: { path: "lib/d.md", section: "Usage" } }),
      observed("tool_execution_start", 1_600, { toolName: "read", args: { path: "config.json", key: "/a/b" } }),
      observed("tool_execution_start", 1_700, { toolName: "read", args: { symbol: "open" } }),
      observed("tool_execution_start", 1_800, { toolName: "grep", args: { pattern: "open", glob: "*.ts" } }),
    ],
    backendTools: BACKEND_TOOLS,
    startedAtMs: STARTED_AT,
    finishedAtMs: FINISHED_AT,
  });

  assert.deepEqual(metrics.argumentCounts.reads, { calls: 2, ranges: 3 });
  assert.deepEqual(metrics.argumentCounts.files, { calls: 1, files: 2 });
  assert.deepEqual(metrics.argumentCounts.selectors, {
    section: 1,
    key: 1,
    symbol: 1,
    pattern: 1,
    glob: 1,
  });
  // The selector arguments are recorded by name, never merged into one "selector" count.
  assert.deepEqual(metrics.argumentCounts.commandTokens, {});
});

test("bash commands are counted by their first token, so the shell habits are countable", () => {
  const metrics = extractMetrics({
    records: [
      observed("tool_execution_start", 1_200, { toolName: "bash", args: { command: "cat lib/a.js lib/b.js" } }),
      observed("tool_execution_start", 1_300, { toolName: "bash", args: { command: "  sed -n '1,20p' lib/a.js" } }),
      observed("tool_execution_start", 1_400, { toolName: "bash", args: { command: "cat lib/c.js | head" } }),
      observed("tool_execution_start", 1_500, { toolName: "bash", args: { command: "   " } }),
      observed("tool_execution_start", 1_600, { toolName: "bash", args: {} }),
      observed("tool_execution_start", 1_700, { toolName: "bash", args: { command: 42 } }),
    ],
    backendTools: BACKEND_TOOLS,
    startedAtMs: STARTED_AT,
    finishedAtMs: FINISHED_AT,
  });

  assert.equal(metrics.commandExecutions, 6, "every bash call stays a command execution");
  assert.deepEqual(metrics.argumentCounts.commandTokens, { cat: 2, sed: 1 });
});

test("a cell with no reads, files, selectors or bash records zeros instead of omitting them", () => {
  const metrics = extractMetrics({
    records: [observed("tool_execution_start", 1_200, { toolName: "read", args: { path: "lib/a.js" } })],
    backendTools: BACKEND_TOOLS,
    startedAtMs: STARTED_AT,
    finishedAtMs: FINISHED_AT,
  });

  assert.deepEqual(metrics.argumentCounts, {
    reads: { calls: 0, ranges: 0 },
    files: { calls: 0, files: 0 },
    selectors: { section: 0, key: 0, symbol: 0, pattern: 0, glob: 0 },
    commandTokens: {},
    commandCd: { calls: 0, first: 0 },
  });
  assert.deepEqual(metrics.filesRead, ["lib/a.js"], "the path-based file count is unchanged");
});

test("a cd word is counted anywhere in a bash command and only first when it leads", () => {
  const metrics = extractMetrics({
    records: [
      observed("tool_execution_start", 1_000, { toolName: "bash", args: { command: "cd src && ls" } }),
      observed("tool_execution_start", 1_100, { toolName: "bash", args: { command: "set -o pipefail; cd src && ls" } }),
      observed("tool_execution_start", 1_200, { toolName: "bash", args: { command: "ls -la" } }),
    ],
    backendTools: BACKEND_TOOLS,
    startedAtMs: STARTED_AT,
    finishedAtMs: FINISHED_AT,
  });
  assert.deepEqual(metrics.argumentCounts.commandCd, { calls: 2, first: 1 });
});

test("a same-file reads call counts its operations and its one path", () => {
  const metrics = extractMetrics({
    records: [
      observed("tool_execution_start", 1_200, {
        toolName: "read",
        args: { path: "lib/a.js", reads: [{ offset: 1, limit: 5 }, { offset: 9, limit: 2 }] },
      }),
    ],
    backendTools: BACKEND_TOOLS,
    startedAtMs: STARTED_AT,
    finishedAtMs: FINISHED_AT,
  });

  assert.deepEqual(metrics.argumentCounts.reads, { calls: 1, ranges: 2 });
  assert.deepEqual(metrics.filesRead, ["lib/a.js"], "filesRead reads the single top-level path argument");
});

test("time to first tool is measured from the prompt to the first tool call", () => {
  const metrics = extractMetrics({
    records: stream(),
    startedAtMs: STARTED_AT,
    finishedAtMs: FINISHED_AT,
    backendTools: BACKEND_TOOLS,
  });
  assert.equal(metrics.timeToFirstToolMs, 200, "first tool_execution_start at 1_200 against prompt at 1_000");

  const noTools = extractMetrics({
    records: [observed("turn_start", 1_100), assistantUsage(usageRecord())],
    startedAtMs: STARTED_AT,
    finishedAtMs: FINISHED_AT,
    backendTools: BACKEND_TOOLS,
  });
  assert.equal(noTools.timeToFirstToolMs, undefined, "a run with no tool call has no first tool time");
});

test("cache hit ratio divides cache reads by all reported prompt tokens", () => {
  const metrics = extractMetrics({
    records: [assistantUsage(usageRecord())],
    startedAtMs: STARTED_AT,
    finishedAtMs: FINISHED_AT,
    backendTools: BACKEND_TOOLS,
  });
  assert.ok(Math.abs((metrics.cacheHitRatio ?? -1) - 50 / 160) < 1e-12);

  const merged = withSessionStats(metrics, {
    tokens: { input: 500, output: 60, cacheRead: 400, cacheWrite: 5, total: 965 },
    cost: 0.45,
  });
  assert.ok(Math.abs((merged.cacheHitRatio ?? -1) - 400 / 905) < 1e-12, "session totals recompute the ratio");

  const unreported = extractMetrics({
    records: [observed("agent_start", 1_050)],
    startedAtMs: STARTED_AT,
    finishedAtMs: FINISHED_AT,
    backendTools: BACKEND_TOOLS,
  });
  assert.equal(unreported.cacheHitRatio, undefined, "no prompt tokens reported means no ratio, not zero");
});

test("tool result summaries record each result's text bytes and a 16-hex sha256 prefix", () => {
  const first = "alpha\nbeta\n";
  const second = "gamma";
  const results = summarizeToolResults([
    observed("tool_execution_end", 1_200, {
      toolName: "read",
      result: { content: [{ type: "text", text: first }] },
      isError: false,
    }),
    observed("tool_execution_end", 1_300, {
      toolName: "bash",
      result: { content: [{ type: "text", text: "gam" }, { type: "text", text: "ma" }] },
      isError: true,
    }),
    observed("tool_execution_end", 1_400, { toolName: "grep", result: { content: [] }, isError: false }),
  ]);
  const hash = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex").slice(0, 16);
  assert.deepEqual(results, [
    { tool: "read", bytes: Buffer.byteLength(first, "utf8"), hash: hash(first), nested: false },
    { tool: "bash", bytes: Buffer.byteLength(second, "utf8"), hash: hash(second), nested: false },
    { tool: "grep", bytes: 0, hash: hash(""), nested: false },
  ]);
});

test("distinct files read come from tool-call arguments, deduplicated and path-normalised", () => {
  const input = {
    records: [
      observed("tool_execution_start", 1_500, { toolName: "read", args: { path: "lib/a.js" } }),
      observed("tool_execution_start", 1_600, { toolName: "read", args: { path: "./lib/a.js" } }),
      observed("tool_execution_start", 1_700, { toolName: "edit", args: { path: "lib/b.js" } }),
      // A call that names no repository path is not a file read.
      observed("tool_execution_start", 1_800, { toolName: "bash", args: { command: "ls -la" } }),
      observed("tool_execution_start", 1_900, { toolName: "read", args: { path: "/etc/hosts" } }),
      observed("turn_start", 2_000),
    ],
    backendTools: BACKEND_TOOLS,
    startedAtMs: STARTED_AT,
    finishedAtMs: FINISHED_AT,
  } as Parameters<typeof extractMetrics>[0];

  const metrics = extractMetrics(input);
  assert.deepEqual(metrics.filesRead, ["lib/a.js", "lib/b.js"], "distinct, sorted, repository-relative");
  assert.equal(metrics.toolCallsByName["read"], 3, "the counts themselves are unchanged");
});
