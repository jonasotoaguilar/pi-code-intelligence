import assert from "node:assert/strict";
import { test } from "node:test";

import { extractMetrics } from "../../benchmarks/agents/metrics.ts";
import type { RpcRecord } from "../../benchmarks/agents/rpc.ts";
import type { ObservedRecord } from "../../benchmarks/agents/types.ts";
import { lineF1, linePrecision, lineRecall, scoreQuery } from "../../benchmarks/retrieval/metrics.ts";
import type { GoldRange, RetrievedItem } from "../../benchmarks/retrieval/types.ts";

/**
 * T5/S7/S9/S11 instrumentation gaps: span-level (line) retrieval metrics that do not
 * credit a 1-line hit as a fully recalled multi-line gold range, an explicit
 * wall-time decomposition, per-request context growth, and repeated evidence.
 * Units are stated per assertion: lines for retrieval, milliseconds for wall
 * time, and provider-reported prompt tokens for context growth.
 */

const STARTED_AT = 1_000;
const FINISHED_AT = 11_000; // 10_000 ms prompt-to-settle window

function observed(type: string, atMs: number, fields: Record<string, unknown> = {}): ObservedRecord {
  const record: RpcRecord = { type, ...fields };
  return { record, atMs };
}

function assistantUsage(prompt: { input: number; cacheRead: number; cacheWrite: number }, atMs = 2_000): ObservedRecord {
  return observed("message_end", atMs, {
    message: {
      role: "assistant",
      content: [],
      usage: { ...prompt, output: 10, totalTokens: prompt.input + prompt.cacheRead + prompt.cacheWrite + 10 },
    },
  });
}

function toolResult(text: string, atMs: number, toolName = "read"): ObservedRecord {
  return observed("tool_execution_end", atMs, {
    toolCallId: `call_${atMs}`,
    toolName,
    result: { content: [{ type: "text", text }] },
    isError: false,
  });
}

function metricsFor(records: readonly ObservedRecord[], indexPrepMs?: number) {
  return extractMetrics({ records, startedAtMs: STARTED_AT, finishedAtMs: FINISHED_AT, indexPrepMs, backendTools: [] });
}

// --- 1. Range-level line metrics (S11) ---

const GOLD_30: readonly GoldRange[] = [{ file: "a.ts", startLine: 10, endLine: 39, anchor: "x" }]; // 30 lines

function item(file: string, startLine: number, endLine: number): RetrievedItem {
  return { file, startLine, endLine, cost: 1, step: 0 };
}

test("a 1-line hit on a 30-line gold range is 1/30 line recall, not full recall", () => {
  const items = [item("a.ts", 15, 15)];
  // Existing boolean range metric still credits the overlap...
  assert.equal(scoreQuery(items, GOLD_30, 2_000).ranges.recallAt10, 1);
  // ...but the span-level metric measures covered lines / gold lines.
  assert.ok(Math.abs(lineRecall(items, GOLD_30, 10) - 1 / 30) < 1e-12);
  assert.equal(linePrecision(items, GOLD_30, 10), 1, "the single returned line is a gold line");
  const expectedF1 = (2 * (1 / 30) * 1) / (1 / 30 + 1);
  assert.ok(Math.abs(lineF1(items, GOLD_30, 10) - expectedF1) < 1e-12);
  const scored = scoreQuery(items, GOLD_30, 2_000);
  assert.ok(Math.abs(scored.spanLines.recall - 1 / 30) < 1e-12);
});

test("a full hit on the gold range scores line recall and precision of 1", () => {
  const items = [item("a.ts", 10, 39)];
  assert.equal(lineRecall(items, GOLD_30, 10), 1);
  assert.equal(linePrecision(items, GOLD_30, 10), 1);
  assert.equal(lineF1(items, GOLD_30, 10), 1);
});

test("line precision divides covered gold lines by returned lines in gold files only", () => {
  const items = [item("a.ts", 10, 19), item("b.ts", 1, 100)]; // b.ts has no gold: excluded from the denominator
  assert.ok(Math.abs(lineRecall(items, GOLD_30, 10) - 10 / 30) < 1e-12);
  assert.equal(linePrecision(items, GOLD_30, 10), 1);
  const wide = [item("a.ts", 1, 39)]; // 29 returned lines outside gold, 30 covered
  assert.equal(lineRecall(wide, GOLD_30, 10), 1);
  assert.ok(Math.abs(linePrecision(wide, GOLD_30, 10) - 30 / 39) < 1e-12);
});

// --- 2. Wall-time decomposition (S9) ---

test("activeWallTimeMs is wallTimeMs minus indexPrepMs, and equals wallTimeMs without prep", () => {
  const withPrep = metricsFor([], 2_500);
  assert.equal(withPrep.wallTimeMs, 12_500);
  assert.equal(withPrep.indexPrepMs, 2_500);
  assert.equal(withPrep.activeWallTimeMs, 10_000);

  const withoutPrep = metricsFor([]);
  assert.equal(withoutPrep.wallTimeMs, 10_000);
  assert.equal(withoutPrep.indexPrepMs, 0);
  assert.equal(withoutPrep.activeWallTimeMs, 10_000);
});

// --- 3. Context growth (S7) ---

test("contextGrowth tracks prompt tokens (input+cacheRead+cacheWrite) across assistant requests", () => {
  const metrics = metricsFor([
    assistantUsage({ input: 100, cacheRead: 50, cacheWrite: 10 }, 2_000), // 160
    assistantUsage({ input: 20, cacheRead: 200, cacheWrite: 0 }, 3_000), // 220
    assistantUsage({ input: 0, cacheRead: 300, cacheWrite: 5 }, 4_000), // 305
  ]);
  assert.deepEqual(metrics.contextGrowth, {
    requests: 3,
    firstPromptTokens: 160,
    lastPromptTokens: 305,
    deltaTokens: 145,
  });
});

test("a cell with no assistant usage records no contextGrowth (absent, not zeros)", () => {
  assert.equal(metricsFor([observed("turn_start", 1_100)]).contextGrowth, undefined);
  assert.equal(metricsFor([]).contextGrowth, undefined);
});

// --- 4. Repeated evidence delivered (S11) ---

test("repeatedResultCount counts results repeating an already-delivered identical text", () => {
  const metrics = metricsFor([
    toolResult("same evidence\n", 2_000),
    toolResult("same evidence\n", 3_000),
    toolResult("different evidence\n", 4_000),
  ]);
  assert.equal(metrics.repeatedResultCount, 1);
});

test("repeatedResultCount is zero when every delivered text differs (preserve)", () => {
  const metrics = metricsFor([toolResult("alpha\n", 2_000), toolResult("beta\n", 3_000), toolResult("gamma\n", 4_000)]);
  assert.equal(metrics.repeatedResultCount, 0);
});
