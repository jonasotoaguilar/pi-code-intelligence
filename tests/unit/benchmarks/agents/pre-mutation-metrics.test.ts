import assert from "node:assert/strict";
import { test } from "node:test";

import { extractMetrics, withSessionStats } from "../../../../benchmarks/agents/metrics.ts";
import type { RpcRecord } from "../../../../benchmarks/agents/rpc.ts";
import type { ObservedRecord } from "../../../../benchmarks/agents/types.ts";

/**
 * Pre-first-successful-mutation metrics: what a cell paid (time, tool calls, source-exposure
 * bytes, tokens, cost) before its first edit/write/rewrite actually landed. The snapshot is
 * taken when the successful mutation call starts (its decision point); failed attempts and
 * post-mutation activity never enter it, and a cell with no successful mutation records none.
 */

const STARTED_AT = 1_000;
const FINISHED_AT = 20_000;

function observed(type: string, atMs: number, fields: Record<string, unknown> = {}): ObservedRecord {
  const record: RpcRecord = { type, ...fields };
  return { record, atMs };
}

function start(id: string, toolName: string, atMs: number, args: Record<string, unknown> = {}): ObservedRecord {
  return observed("tool_execution_start", atMs, { toolCallId: id, toolName, args });
}

function end(
  id: string,
  toolName: string,
  atMs: number,
  text: string,
  extra: Record<string, unknown> = {},
): ObservedRecord {
  return observed("tool_execution_end", atMs, {
    toolCallId: id,
    toolName,
    result: { content: [{ type: "text", text }] },
    isError: false,
    ...extra,
  });
}

function usageAt(
  atMs: number,
  overrides: Record<string, unknown> = {},
): ObservedRecord {
  return observed("message_end", atMs, {
    message: {
      role: "assistant",
      content: [],
      usage: {
        input: 100,
        output: 20,
        cacheRead: 50,
        cacheWrite: 10,
        reasoning: 5,
        totalTokens: 180,
        cost: { input: 0.01, output: 0.02, cacheRead: 0.001, cacheWrite: 0.002, total: 0.033 },
        ...overrides,
      },
    },
  });
}

function metrics(records: readonly ObservedRecord[]) {
  return extractMetrics({ records, startedAtMs: STARTED_AT, finishedAtMs: FINISHED_AT, backendTools: [] });
}

test("pre-mutation metrics snapshot the successful edit's decision point and exclude later activity", () => {
  const result = metrics([
    observed("turn_start", 1_100),
    start("r1", "read", 1_200, { path: "src/a.ts" }),
    end("r1", "read", 1_300, "hello"),
    start("g1", "grep", 1_400, { pattern: "x" }),
    end("g1", "grep", 1_500, "abc"),
    usageAt(1_600),
    start("e1", "edit", 2_000, { path: "src/a.ts" }),
    end("e1", "edit", 2_600, "Successfully replaced 1 occurrence(s) in src/a.ts."),
    start("b1", "bash", 3_000, { command: "npm test" }),
    end("b1", "bash", 3_100, "post-mutation bytes"),
    usageAt(3_200, { input: 999, totalTokens: 999 }),
  ]);

  const pre = result.preMutation;
  assert.ok(pre, "a successful edit records pre-mutation metrics");
  assert.equal(pre.timeToFirstSuccessfulMutationMs, 1_600, "prompt to the edit landing at 2_600");
  assert.equal(pre.toolCallsBeforeMutation, 2, "read and grep started before the edit");
  assert.equal(pre.sourceExposureBytes, 8, "5 read bytes + 3 grep bytes; the mutation and later results excluded");
  assert.equal(pre.usage.total, 180, "only usage reported before the mutation decision");
  assert.equal(pre.usage.input, 100);
  assert.ok(Math.abs((pre.usage.costUsd ?? -1) - 0.033) < 1e-9);
  assert.equal(pre.usageSource, "message-usage");
  assert.equal(pre.costSource, "catalog-estimate", "a catalog cost total is labeled estimated, not billed");
  assert.equal(result.timeToFirstEditMs, 1_000, "the start-based first-edit time keeps its old meaning");
});

test("a failed edit before the successful one counts as a call but its result is no exposure", () => {
  const result = metrics([
    start("r1", "read", 1_200, { path: "src/a.ts" }),
    end("r1", "read", 1_300, "abcd"),
    start("g1", "grep", 1_400),
    end("g1", "grep", 1_500, "xy"),
    start("e1", "edit", 1_600, { path: "src/a.ts" }),
    end("e1", "edit", 1_700, "no match found", { isError: true }),
    usageAt(1_800),
    start("e2", "edit", 2_000, { path: "src/a.ts" }),
    end("e2", "edit", 2_400, "ok"),
  ]);

  const pre = result.preMutation;
  assert.ok(pre);
  assert.equal(pre.timeToFirstSuccessfulMutationMs, 1_400);
  assert.equal(pre.toolCallsBeforeMutation, 3, "read, grep and the failed edit all started before the successful edit");
  assert.equal(pre.sourceExposureBytes, 6, "the failed edit's own result text is not source exposure");
  assert.equal(pre.usage.total, 180, "usage reported after the failure and before the retry is included");
});

test("write counts as a successful mutation, as do multi-item and replace_all edits", () => {
  const writeResult = metrics([
    start("r1", "read", 1_200, { path: "notes.md" }),
    end("r1", "read", 1_300, "hi"),
    start("w1", "write", 1_500, { path: "answer.json" }),
    end("w1", "write", 1_900, "Successfully wrote 12 bytes."),
  ]);
  assert.equal(writeResult.preMutation?.timeToFirstSuccessfulMutationMs, 900);
  assert.equal(writeResult.preMutation?.toolCallsBeforeMutation, 1);

  const multiItem = metrics([
    start("e1", "edit", 1_500, { path: "a.ts", edits: [{ oldText: "a", newText: "b" }, { range: { startLine: 1, endLine: 2 }, content: "c" }] }),
    end("e1", "edit", 2_000, "Successfully edited a.ts with 2 edits."),
  ]);
  assert.equal(multiItem.preMutation?.timeToFirstSuccessfulMutationMs, 1_000, "the multi-item edit is one mutation call");
  assert.equal(multiItem.preMutation?.toolCallsBeforeMutation, 0);

  const replaceAll = metrics([
    start("e1", "edit", 1_500, { path: "a.ts", edits: [{ oldText: "a", newText: "b", replace_all: true }] }),
    end("e1", "edit", 1_800, "Successfully replaced 4 occurrence(s) in a.ts."),
  ]);
  assert.equal(replaceAll.preMutation?.timeToFirstSuccessfulMutationMs, 800, "a successful replace_all edit counts");
});

test("a rewrite preview is not a mutation; the applied rewrite is", () => {
  const result = metrics([
    start("r1", "read", 1_200, { path: "src/a.ts" }),
    end("r1", "read", 1_300, "data"),
    start("rw1", "rewrite", 1_500, { scope: "src", oldText: "a", newText: "b" }),
    end("rw1", "rewrite", 1_800, "preview ready", {
      result: {
        content: [{ type: "text", text: "preview ready" }],
        structuredContent: { outcome: "preview", edited: 0 },
      },
    }),
    start("rw2", "rewrite", 2_200, { planRef: "plan-1" }),
    end("rw2", "rewrite", 2_900, "applied", {
      result: {
        content: [{ type: "text", text: "applied" }],
        structuredContent: { outcome: "applied", edited: 3 },
      },
    }),
  ]);

  const pre = result.preMutation;
  assert.ok(pre, "the applied rewrite is the first successful mutation");
  assert.equal(pre.timeToFirstSuccessfulMutationMs, 1_900);
  assert.equal(pre.toolCallsBeforeMutation, 2, "read and the preview started before the apply");
  assert.equal(pre.sourceExposureBytes, 4, "the preview result is a mutation-tool result, not exposure");
});

test("a not-changed edit result does not count as a successful mutation", () => {
  const result = metrics([
    start("e1", "edit", 1_500, { path: "a.txt", edits: [{ oldText: "z", newText: "y" }] }),
    end("e1", "edit", 1_800, "edit: edits[0] matched 0 times in a.txt; nothing was changed."),
    start("e2", "edit", 2_500, { path: "a.ts" }),
    end("e2", "edit", 2_800, "Successfully replaced 1 occurrence(s) in a.ts."),
  ]);
  assert.equal(result.preMutation?.timeToFirstSuccessfulMutationMs, 1_800, "only the later real edit lands the mutation");
  assert.equal(result.preMutation?.toolCallsBeforeMutation, 1, "the not-changed attempt is a prior call");

  const onlyNoChange = metrics([
    start("e1", "edit", 1_500, { path: "a.ts" }),
    end("e1", "edit", 1_800, "edit: edits[0] produced no change in a.ts; nothing was changed."),
  ]);
  assert.equal(onlyNoChange.preMutation, undefined, "no successful mutation means no pre-mutation metrics, honestly absent");
});

test("no successful mutation leaves pre-mutation metrics undefined while first-edit timing survives", () => {
  const readsOnly = metrics([
    start("r1", "read", 1_200, { path: "src/a.ts" }),
    end("r1", "read", 1_300, "hello"),
  ]);
  assert.equal(readsOnly.preMutation, undefined);

  const startedButNeverEnded = metrics([start("e1", "edit", 1_900, { path: "src/a.ts" })]);
  assert.equal(startedButNeverEnded.timeToFirstEditMs, 900, "the existing start-based metric is unchanged");
  assert.equal(startedButNeverEnded.preMutation, undefined, "an edit that never landed is not a successful mutation");
});

test("missing usage before the mutation stays unreported; provider-billed cost keeps its label", () => {
  const unreported = metrics([
    start("r1", "read", 1_200, { path: "src/a.ts" }),
    end("r1", "read", 1_300, "hello"),
    start("w1", "write", 1_500, { path: "out.md" }),
    end("w1", "write", 1_800, "ok"),
    usageAt(2_500),
  ]);
  const pre = unreported.preMutation;
  assert.ok(pre);
  assert.equal(pre.usage.total, 0);
  assert.equal(pre.usage.costUsd, undefined, "no reported cost before the mutation is unknown, not zero");
  assert.equal(pre.usageSource, "unreported");
  assert.equal(pre.costSource, "unreported");

  const billed = metrics([
    usageAt(1_200, {
      cost: { input: 0.01, output: 0.02, cacheRead: 0, cacheWrite: 0, total: 0.03, totalFromProvider: true },
    }),
    start("e1", "edit", 1_500, { path: "a.ts" }),
    end("e1", "edit", 1_800, "ok"),
  ]);
  assert.equal(billed.preMutation?.costSource, "provider-billed");
  assert.ok(Math.abs((billed.preMutation?.usage.costUsd ?? -1) - 0.03) < 1e-9);
});

test("session totals replace whole-run usage without rewriting the pre-mutation snapshot", () => {
  const base = metrics([
    usageAt(1_200),
    start("e1", "edit", 1_500, { path: "a.ts" }),
    end("e1", "edit", 1_800, "ok"),
    usageAt(2_500, { input: 500, totalTokens: 900 }),
  ]);
  const merged = withSessionStats(base, {
    tokens: { input: 500, output: 60, cacheRead: 400, cacheWrite: 5, total: 965 },
    cost: 0.45,
  });
  assert.equal(merged.usage.total, 965, "whole-run totals still come from session stats");
  assert.equal(merged.preMutation?.usage.total, 180, "the snapshot has no session-stat split and keeps its message-usage values");
  assert.equal(merged.preMutation?.costSource, "catalog-estimate");
});

test("pre-mutation usage does not manufacture a cost when token counts alone were reported", () => {
  const { preMutation } = metrics([
    start("r", "read", 1_100), end("r", "read", 1_200, "ñ🙂"),
    usageAt(1_300, { input: 4, output: 1, totalTokens: 5, cost: undefined }),
    start("e", "edit", 1_400, { path: "example.ts", range: { start: 1, end: 2 } }),
    end("e", "edit", 1_500, "updated range"),
  ]);
  assert.ok(preMutation);
  assert.equal(preMutation.sourceExposureBytes, 6);
  assert.equal(preMutation.usage.total, 5);
  assert.equal(preMutation.usageSource, "message-usage");
  assert.equal(preMutation.usage.costUsd, undefined);
  assert.equal(preMutation.costSource, "unreported");
});
