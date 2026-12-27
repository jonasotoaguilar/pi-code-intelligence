import assert from "node:assert/strict";
import { test } from "node:test";

import {
  extractMetrics,
  tokensIO,
  tokensIoForCell,
  zeroArgumentCounts,
} from "../../../../benchmarks/agents/metrics.ts";
import { buildReport, formatReportSummary } from "../../../../benchmarks/agents/report.ts";
import type { CellMetrics, CellResult, ObservedRecord, TokenUsage } from "../../../../benchmarks/agents/types.ts";
import type { RpcRecord } from "../../../../benchmarks/agents/rpc.ts";

/**
 * GXP v1 §8 acceptance cases for the strict `tokensIO = input + output` metric (S79/T35):
 * applied per final provider response before any zero-defaulting, deduplicated, with
 * per-cell coverage/completeness. Unknown is never 0 and input is never rebuilt from total.
 */

function observed(type: string, atMs: number, fields: Record<string, unknown> = {}): ObservedRecord {
  const record: RpcRecord = { type, ...fields };
  return { record, atMs };
}

function assistant(usage: Record<string, unknown> | undefined, atMs: number): ObservedRecord {
  return observed("message_end", atMs, {
    message: {
      role: "assistant",
      content: [],
      ...(usage === undefined ? {} : { usage }),
    },
  });
}

function extract(records: readonly ObservedRecord[]): CellMetrics {
  return extractMetrics({ records, startedAtMs: 1_000, finishedAtMs: 11_000, backendTools: [] });
}

const FIRST = { input: 1200, output: 300, cacheRead: 8000, cacheWrite: 200, totalTokens: 9700 };
const SECOND = { input: 100, output: 50, cacheRead: 9500, totalTokens: 9650 };

test("tokensIO: input+output only, cache excluded, strict null on missing/non-safe/negative", () => {
  assert.equal(tokensIO({ input: 1200, output: 300, cacheRead: 8000, cacheWrite: 200 }), 1500);
  assert.equal(tokensIO({ input: 0, output: 100 }), 100);
  assert.equal(tokensIO({ totalTokens: 100 }), null, "input absent with total=100 is unknown, never rebuilt from total");
  assert.equal(tokensIO({ input: 100 }), null, "output absent is unknown");
  assert.equal(tokensIO({ output: 100 }), null, "input absent is unknown");
  assert.equal(tokensIO({ input: -1, output: 100 }), null);
  assert.equal(tokensIO({ input: 100, output: -5 }), null);
  assert.equal(tokensIO({ input: 1.5, output: 100 }), null, "non-integer is unknown");
  assert.equal(tokensIO({ input: Number.MAX_SAFE_INTEGER + 1, output: 0 }), null, "unsafe integer is unknown");
  assert.equal(tokensIO({ input: 100, output: 50, cacheRead: 9500 }), 150, "cacheRead does not enter the sum");
  assert.equal(
    tokensIO({ input: 100, output: 50, cacheRead: 1 }),
    tokensIO({ input: 100, output: 50, cacheRead: 999_999 }),
    "same input/output with different cacheRead gives the same tokensIO",
  );
});

test("cell tokensIO sums complete requests and excludes cache (reference volume stays in legacy total)", () => {
  const metrics = extract([assistant(FIRST, 2_000)]);
  assert.equal(metrics.tokensIO, 1500);
  assert.equal(metrics.tokensIoComplete, true);
  assert.equal(metrics.tokensIoCompleteRequests, 1);
  assert.equal(metrics.tokensIoIncompleteRequests, 0);
  assert.equal(metrics.usage.total, 9700, "historical totalTokens untouched: 1200+300+8000+200 when disjoint");
  assert.equal(metrics.usage.input + metrics.usage.output, 1500);
});

test("second request and a duplicated event: cell tokensIO stays 1650 (deduplicated per final response)", () => {
  const metrics = extract([
    assistant(FIRST, 2_000),
    observed("turn_start", 2_500),
    assistant(SECOND, 3_000),
    assistant(SECOND, 3_100),
  ]);
  assert.equal(metrics.tokensIO, 1650);
  assert.equal(metrics.tokensIoComplete, true);
  assert.equal(metrics.tokensIoCompleteRequests, 2);
  assert.equal(metrics.tokensIoIncompleteRequests, 0);
  assert.equal(metrics.usage.total, 9700 + 9650, "the duplicate final response is not accumulated at all");
});

test("partial usage: partial tokensIO sum kept, cell marked incomplete with the incomplete count", () => {
  const metrics = extract([
    assistant(FIRST, 2_000),
    observed("turn_start", 2_500),
    assistant({ output: 50, totalTokens: 100 }, 3_000),
  ]);
  assert.equal(metrics.tokensIO, 1500, "partial sum of the complete request only; input never rebuilt from total=100");
  assert.equal(metrics.tokensIoComplete, false);
  assert.equal(metrics.tokensIoCompleteRequests, 1);
  assert.equal(metrics.tokensIoIncompleteRequests, 1);
});

test("a request reporting no usage at all is incomplete, never zero", () => {
  const metrics = extract([assistant(FIRST, 2_000), observed("turn_start", 2_500), assistant(undefined, 3_000)]);
  assert.equal(metrics.tokensIO, 1500);
  assert.equal(metrics.tokensIoComplete, false);
  assert.equal(metrics.tokensIoIncompleteRequests, 1);
});

function cellResult(metrics: CellMetrics): CellResult {
  return {
    runId: "run",
    taskId: "t1",
    taskClass: "structural-edit",
    armId: "A",
    repetition: 0,
    armFeatures: { explore: true, recall: false, outputShaping: false },
    model: "example/model",
    provider: "example",
    thinking: "high",
    hostVersion: "1.0.0",
    fixtureCommit: "abc",
    prompt: "p",
    limits: { maxTurns: 10, wallTimeMs: 60_000 },
    startedAt: "2026-12-12T00:00:00.000Z",
    finishedAt: "2026-12-12T00:00:01.000Z",
    outcome: "verified-pass",
    metrics,
    verifier: { passed: true, probe: "p.test.ts", exitCode: 0, failures: [], output: "" },
    ownership: { read: "native", grep: "native", edit: "native", bash: "native" },
    resultTools: [],
    warmCache: false,
    errors: [],
  } as unknown as CellResult;
}

test("report keeps both tokensIO (strict, with completeness) and legacy inputOutputTokens, printed together", () => {
  const metrics = extract([assistant(FIRST, 2_000), observed("turn_start", 2_500), assistant(SECOND, 3_000)]);
  const report = buildReport([cellResult(metrics)]);
  const tokens = report.arms[0]?.adoption.tokens;
  assert.equal(tokens?.tokensIO, 1650);
  assert.equal(tokens?.tokensIoComplete, true);
  assert.equal(tokens?.tokensIoIncompleteRequests, 0);
  assert.equal(tokens?.inputOutputTokens, 1650, "existing tokenSplit field kept alongside tokensIO");
  assert.equal(report.byArmAndTask[0]?.tokenSplit.tokensIO?.median, 1650);
  const line = formatReportSummary(report);
  assert.match(line, /tokensIO=1650/);
  assert.match(line, /inputOutputTokens=1650/);
  assert.match(line, /cacheRead=17500/);
});

test("report fallback for a partial cell reports the partial sum with tokensIoComplete=false", () => {
  const metrics = extract([
    assistant(FIRST, 2_000),
    observed("turn_start", 2_500),
    assistant({ output: 50, totalTokens: 100 }, 3_000),
  ]);
  const report = buildReport([cellResult(metrics)]);
  const line = formatReportSummary(report);
  assert.match(line, /tokensIO=1500/);
  assert.match(line, /tokensIoComplete=false/);
  assert.equal(report.arms[0]?.adoption.tokens.tokensIO, 1500);
  assert.equal(report.arms[0]?.adoption.tokens.tokensIoComplete, false);
  assert.equal(report.arms[0]?.adoption.tokens.tokensIoIncompleteRequests, 1);
});

test("report fallback for legacy cells without stored coverage: strict helper, unverified completeness, null when unreported", () => {
  const usage: TokenUsage = {
    input: 1000,
    output: 200,
    cacheRead: 8000,
    cacheWrite: 500,
    reasoning: 50,
    total: 9700,
    costUsd: 0.01,
  };
  const legacy = {
    turns: 1,
    directToolCalls: 0,
    nestedToolCalls: 0,
    backendCalls: 0,
    commandExecutions: 0,
    timeToFirstEditMs: undefined,
    timeToFirstToolMs: undefined,
    wallTimeMs: 1000,
    indexPrepMs: 0,
    toolCallsByName: {},
    toolSequence: [],
    filesRead: [],
    argumentCounts: zeroArgumentCounts(),
    usage,
    usageSource: "message-usage",
    costSource: "provider-billed",
    cacheHitRatio: 8000 / 9500,
  } as CellMetrics;
  const covered = tokensIoForCell(legacy);
  assert.equal(covered.tokensIO, 1200, "fallback applies tokensIO to the reported usage before any zero-default split");
  assert.equal(covered.tokensIoComplete, false, "legacy records carry no per-request coverage, so completeness is unverified");

  const unreported = { ...legacy, usageSource: "unreported" } as CellMetrics;
  assert.deepEqual(tokensIoForCell(unreported), {
    tokensIO: null,
    tokensIoComplete: false,
    tokensIoCompleteRequests: 0,
    tokensIoIncompleteRequests: 0,
  });
});
