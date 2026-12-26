import assert from "node:assert/strict";
import { test } from "node:test";

import {
  armDifference,
  buildTurns,
  classifyBashCommand,
  classifySegment,
  decomposeConsumption,
  evidenceMetrics,
  outerVisibleBytes,
  redactSecrets,
  turnsToJsonl,
  unionDurationMs,
  type TurnIdentity,
} from "../../../../benchmarks/agents/trajectory.ts";
import type { RpcRecord } from "../../../../benchmarks/agents/rpc.ts";
import type { ObservedRecord } from "../../../../benchmarks/agents/types.ts";

const IDENTITY: TurnIdentity = { run: "r1", arm: "A", task: "t1", family: "exploration", rep: 1 };

function observed(type: string, atMs: number, fields: Record<string, unknown> = {}): ObservedRecord {
  const record: RpcRecord = { type, ...fields };
  return { record, atMs };
}

function toolStart(id: string, atMs: number, toolName: string, args: Record<string, unknown>, parent?: string): ObservedRecord {
  return observed("tool_execution_start", atMs, {
    toolCallId: id,
    toolName,
    args,
    ...(parent === undefined ? {} : { parentToolCallId: parent }),
  });
}

function toolEnd(id: string, atMs: number, toolName: string, text = "", extra: Record<string, unknown> = {}): ObservedRecord {
  return observed("tool_execution_end", atMs, {
    toolCallId: id,
    toolName,
    result: { content: [{ type: "text", text }] },
    isError: false,
    ...extra,
  });
}

function assistant(atMs: number, usage?: Record<string, unknown>, content?: unknown): ObservedRecord {
  return observed("message_end", atMs, {
    message: {
      role: "assistant",
      ...(usage === undefined ? {} : { usage }),
      ...(content === undefined ? {} : { content }),
    },
  });
}

test("a compound cd && rg bash is one call, discovery, with both segments counted", () => {
  const classified = classifyBashCommand("cd packages/core && rg 'resolveScope' src");
  assert.equal(classified.segments.length, 2);
  assert.deepEqual(classified.segments.map((s) => s.program), ["cd", "rg"]);
  assert.equal(classified.intent, "discovery");
  assert.ok(classified.categories.includes("discovery"));

  const turns = buildTurns([
    observed("turn_start", 0),
    toolStart("c1", 100, "bash", { command: "cd packages/core && rg 'resolveScope' src" }),
    toolEnd("c1", 300, "bash", "src/a.ts:1: resolveScope"),
    assistant(400, { input: 100, output: 10 }),
  ], IDENTITY);
  assert.equal(turns.length, 1);
  assert.equal(turns[0]?.calls.length, 1);
  assert.equal(turns[0]?.calls[0]?.intent, "discovery");
});

test("a five-segment bash is one call and one round, not five rounds", () => {
  const command = "cd x && rg y src | head -20 && wc -l src/a.ts | cat";
  const classified = classifyBashCommand(command);
  assert.equal(classified.segments.length, 5);
  const turns = buildTurns([
    observed("turn_start", 0),
    toolStart("c1", 10, "bash", { command }),
    toolEnd("c1", 50, "bash", "hit\n"),
    assistant(60, { input: 10, output: 5 }),
  ], IDENTITY);
  assert.equal(turns[0]?.calls.length, 1);
  assert.equal(evidenceMetrics(turns).totalRounds, 1);
  assert.equal(evidenceMetrics(turns).explorationRounds, 1);
});

test("git reads are history, grep on files is discovery", () => {
  assert.equal(classifySegment("git log --oneline -5"), "history");
  assert.equal(classifySegment("git show HEAD:src/a.ts"), "history");
  assert.equal(classifySegment("git blame src/a.ts"), "history");
  assert.equal(classifySegment("rg 'parseConfig' src"), "discovery");
  assert.equal(classifySegment("grep -rn parseConfig src"), "discovery");
  assert.equal(classifyBashCommand("git log -3 && rg x src").intent, "history");
});

test("mutation, test and validate are distinct categories", () => {
  assert.equal(classifySegment("sed -i 's/a/b/' src/a.ts"), "mutate");
  assert.equal(classifySegment("git apply patch.diff"), "mutate");
  assert.equal(classifyBashCommand("echo x > src/out.ts").intent, "mutate");
  assert.equal(classifySegment("node --test tests/a.test.ts"), "test");
  assert.equal(classifySegment("npm test"), "test");
  assert.equal(classifySegment("cd x && npm run test -- a"), "test");
  assert.equal(classifySegment("npx tsc --noEmit"), "validate");
  assert.equal(classifySegment("npm run typecheck"), "validate");
  assert.equal(classifySegment("npm run lint"), "validate");
  // The categories list keeps every segment's bucket alongside the primary intent.
  const mixed = classifyBashCommand("rg x src && sed -i 's/a/b/' src/a.ts");
  assert.equal(mixed.intent, "mutate");
  assert.ok(mixed.categories.includes("discovery"));
  assert.ok(mixed.categories.includes("mutate"));
});

test("an opaque inline script is unknown, never guessed as mutation or discovery", () => {
  assert.equal(classifySegment(`python3 -c "print(1)"`, true), "unknown");
  assert.equal(classifyBashCommand(`python3 -c "import pathlib; pathlib.Path('a').write_text('x')"`).intent, "unknown");
});

test("Code Mode: nested calls are kept with parent, but only outer bytes are model-visible", () => {
  const turns = buildTurns([
    observed("turn_start", 0),
    toolStart("outer", 100, "codemode", { code: "return await read('src/a.ts')" }),
    toolStart("inner", 120, "read", { path: "src/a.ts" }, "outer"),
    toolEnd("inner", 200, "read", "export const a = 1;\n".repeat(10), { parentToolCallId: "outer" }),
    toolEnd("outer", 260, "codemode", "src/a.ts: export const a"),
    assistant(300, { input: 50, output: 5 }),
  ], IDENTITY);
  const calls = turns[0]?.calls ?? [];
  assert.equal(calls.length, 2);
  const inner = calls.find((c) => c.id === "inner");
  const outer = calls.find((c) => c.id === "outer");
  assert.equal(inner?.parent, "outer");
  assert.equal(inner?.intent, "inspect");
  assert.equal(outer?.deliveredBytes, Buffer.byteLength("src/a.ts: export const a", "utf8"));
  assert.equal(inner?.deliveredBytes, 0);
  assert.ok((inner?.rawBytes ?? 0) > (outer?.deliveredBytes ?? 0));
  assert.equal(outerVisibleBytes(turns[0] as never), outer?.deliveredBytes);
  assert.equal(outerVisibleBytes(calls), outer?.deliveredBytes);
});

test("interval union never sums parallel tool time sequentially", () => {
  assert.equal(unionDurationMs([{ start: 0, end: 100 }, { start: 50, end: 150 }]), 150);
  assert.equal(unionDurationMs([{ start: 0, end: 10 }, { start: 20, end: 35 }]), 25);
  assert.equal(unionDurationMs([]), 0);

  // Two parallel calls in one turn: wall time is the union 100..400, not 200+250.
  const turns = buildTurns([
    observed("turn_start", 0),
    toolStart("a", 100, "read", { path: "src/a.ts" }),
    toolStart("b", 150, "read", { path: "src/b.ts" }),
    toolEnd("a", 300, "read", "a\n"),
    toolEnd("b", 400, "read", "b\n"),
    assistant(500, { input: 10, output: 1 }),
  ], IDENTITY);
  assert.equal(turns[0]?.toolWallMs, 300);
  assert.equal(turns[0]?.calls.length, 2);
});

test("unknown provider values stay null, never zero", () => {
  const turns = buildTurns([
    observed("turn_start", 0),
    toolStart("c1", 100, "read", { path: "src/a.ts" }),
    toolEnd("c1", 200, "read", "line\n"),
    assistant(300),
  ], IDENTITY);
  const turn = turns[0];
  assert.equal(turn?.promptTokens, null);
  assert.equal(turn?.cacheRead, null);
  assert.equal(turn?.cacheWrite, null);
  assert.equal(turn?.outputTokens, null);
  assert.equal(turn?.reasoningTokens, null);
  assert.equal(turn?.thinkingBlocks, null);
  assert.equal(turn?.ttftMs, null);
  assert.equal(turn?.modelMs, null);

  // Partial usage: cache fields stay null individually; reasoning absent stays null.
  const partial = buildTurns([
    observed("turn_start", 0),
    assistant(100, { input: 120, output: 30 }, [{ type: "text", text: "hi" }]),
  ], IDENTITY)[0];
  assert.equal(partial?.promptTokens, 120);
  assert.equal(partial?.cacheRead, null);
  assert.equal(partial?.reasoningTokens, null);
  assert.equal(partial?.thinkingBlocks, 0); // content present, no thinking blocks: known zero.
  assert.equal(partial?.modelMs, 100);

  const full = buildTurns([
    observed("turn_start", 0),
    assistant(250, { input: 100, cacheRead: 40, cacheWrite: 10, output: 20, reasoning: 7 }, [
      { type: "thinking", thinking: "…" },
      { type: "text", text: "done" },
    ]),
  ], IDENTITY)[0];
  assert.equal(full?.promptTokens, 150);
  assert.equal(full?.cacheRead, 40);
  assert.equal(full?.reasoningTokens, 7);
  assert.equal(full?.thinkingBlocks, 1);
  assert.equal(full?.modelMs, 250);
});

test("redaction strips key/token/authorization values and API-key-like tokens before persisting", () => {
  const dirty = {
    nested: { OPENAI_API_KEY: "sk-live-1234567890abcdef", note: "token ghp_1234567890abcdef done" },
    header: "Authorization: Bearer abcdef1234567890",
    plain: "MY_TOKEN=supersecretvalue",
    keep: "ordinary text",
  };
  const clean = redactSecrets(dirty) as typeof dirty;
  assert.equal(clean.nested.OPENAI_API_KEY, "[REDACTED]");
  assert.ok(!JSON.stringify(clean).includes("sk-live"));
  assert.ok(!JSON.stringify(clean).includes("ghp_"));
  assert.ok(!JSON.stringify(clean).includes("supersecretvalue"));
  assert.ok(!JSON.stringify(clean).includes("abcdef1234567890"));
  assert.equal(clean.keep, "ordinary text");
  assert.equal(dirty.nested.OPENAI_API_KEY, "sk-live-1234567890abcdef"); // input untouched

  const turns = buildTurns([
    observed("turn_start", 0),
    toolStart("c1", 10, "bash", { command: "echo sk-1234567890abcdef" }),
    toolEnd("c1", 20, "bash", "leaked AKIAIOSFODNN7EXAMPLE here"),
    assistant(30, { input: 1, output: 1 }),
  ], IDENTITY);
  const jsonl = turnsToJsonl(turns);
  assert.ok(!jsonl.includes("sk-1234567890abcdef"));
  assert.ok(!jsonl.includes("AKIAIOSFODNN7EXAMPLE"));
  assert.ok(jsonl.endsWith("\n"));
  const parsed = JSON.parse(jsonl.trim()) as Record<string, unknown>;
  assert.equal(parsed["run"], "r1");
  assert.equal(parsed["promptTokens"], 1);
});

test("evidence metrics: first evidence, first edit, no-new-evidence steps and repeats", () => {
  const turns = buildTurns([
    observed("turn_start", 0),
    toolStart("c1", 10, "read", { path: "src/a.ts", offset: 1, limit: 3 }),
    toolEnd("c1", 20, "read", "one\ntwo\nthree\n"),
    assistant(30, { input: 10, output: 2 }),
    observed("turn_start", 100),
    // Same evidence id (same range) but textually different new lines: a repeat returning to it.
    toolStart("c2", 110, "read", { path: "src/a.ts", offset: 1, limit: 3 }),
    toolEnd("c2", 120, "read", "one\ntwo changed\nfour\n"),
    assistant(130, { input: 20, output: 2 }),
    observed("turn_start", 200),
    // Adds nothing new: identical lines already seen.
    toolStart("c3", 210, "read", { path: "src/a.ts", offset: 1, limit: 3 }),
    toolEnd("c3", 220, "read", "one\n"),
    assistant(230, { input: 30, output: 2 }),
    observed("turn_start", 300),
    toolStart("c4", 310, "edit", { path: "src/a.ts" }),
    toolEnd("c4", 320, "edit", "applied"),
    assistant(330, { input: 40, output: 2 }),
  ], IDENTITY);
  const metrics = evidenceMetrics(turns);
  assert.equal(metrics.callsToFirstUsefulEvidence, 0);
  assert.equal(metrics.callsToFirstEdit, 3);
  assert.equal(metrics.explorationRounds, 3);
  assert.equal(metrics.totalRounds, 4);
  assert.equal(metrics.uniqueFilesRead, 1);
  assert.equal(metrics.overlappingRanges, 2);
  assert.equal(metrics.textuallyDifferentRepeats, 1);
  assert.equal(metrics.stepsAddingNoNewEvidence, 1);
  assert.equal(metrics.truncatedResults, 0);
  assert.equal(metrics.goldCoveragePerTurn, null);
  assert.equal(metrics.firstSatisfyingTurn, null);
});

test("truncated results are counted, and a turn without line data reports null no-new-evidence", () => {
  const turns = buildTurns([
    observed("turn_start", 0),
    toolStart("c1", 10, "read", { path: "src/big.ts" }),
    toolEnd("c1", 20, "read", "partial output truncated…"),
    assistant(30, { input: 5, output: 1 }),
  ], IDENTITY);
  assert.equal(turns[0]?.calls[0]?.truncated, true);
  assert.equal(evidenceMetrics(turns).truncatedResults, 1);

  // No tool results at all: newLines unknown for every call, so the count is null, not 0.
  const bare = buildTurns([
    observed("turn_start", 0),
    toolStart("c1", 10, "read", { path: "src/a.ts" }),
    assistant(20, { input: 5, output: 1 }),
  ], IDENTITY);
  assert.equal(bare[0]?.calls[0]?.newLines, null);
  assert.equal(evidenceMetrics(bare).stepsAddingNoNewEvidence, null);
  assert.equal(evidenceMetrics(bare).callsToFirstUsefulEvidence, null);
});

test("gold span coverage accumulates per turn and finds the first satisfying turn", () => {
  const turns = buildTurns([
    observed("turn_start", 0),
    toolStart("c1", 10, "read", { path: "src/a.ts", offset: 1, limit: 10 }),
    toolEnd("c1", 20, "read", "a1\n"),
    assistant(30, { input: 10, output: 1 }),
    observed("turn_start", 100),
    toolStart("c2", 110, "read", { path: "src/b.ts", offset: 5, limit: 10 }),
    toolEnd("c2", 120, "read", "b1\n"),
    assistant(130, { input: 20, output: 1 }),
    observed("turn_start", 200),
    toolStart("c3", 210, "grep", { path: "src/c.ts" }),
    toolEnd("c3", 220, "grep", "c1\n"),
    assistant(230, { input: 30, output: 1 }),
    observed("turn_start", 300),
    toolStart("c4", 310, "edit", { path: "src/a.ts" }),
    toolEnd("c4", 320, "edit", "applied"),
    assistant(330, { input: 40, output: 1 }),
  ], IDENTITY);
  const metrics = evidenceMetrics(turns, {
    gold: [
      { path: "src/a.ts", startLine: 1, endLine: 10 },
      { path: "src/b.ts", startLine: 5, endLine: 15 },
      { path: "src/c.ts" },
    ],
  });
  assert.deepEqual(metrics.goldCoveragePerTurn, [1 / 3, 2 / 3, 1, 1]);
  assert.equal(metrics.firstSatisfyingTurn, 3);
  // One exploration call (turn 3, after sufficiency at its own turn end) then the edit: no
  // outer calls sit strictly between the satisfying turn and the edit turn here, so delay is 0
  // for calls in later turns before the edit — turn 3's grep completed the gold itself.
  assert.equal(metrics.callsAfterSufficientEvidenceBeforeEdit, 0);
  assert.equal(metrics.callsToFirstEdit, 3);
});

test("delay after sufficient evidence counts exploration before the first edit", () => {
  const turns = buildTurns([
    observed("turn_start", 0),
    toolStart("c1", 10, "read", { path: "src/a.ts", offset: 1, limit: 5 }),
    toolEnd("c1", 20, "read", "a\n"),
    assistant(30, { input: 10, output: 1 }),
    observed("turn_start", 100),
    toolStart("c2", 110, "read", { path: "src/other.ts" }),
    toolEnd("c2", 120, "read", "other\n"),
    assistant(130, { input: 20, output: 1 }),
    observed("turn_start", 200),
    toolStart("c3", 210, "edit", { path: "src/a.ts" }),
    toolEnd("c3", 220, "edit", "applied"),
    assistant(230, { input: 30, output: 1 }),
  ], IDENTITY);
  const metrics = evidenceMetrics(turns, { gold: [{ path: "src/a.ts", startLine: 1, endLine: 5 }] });
  assert.equal(metrics.firstSatisfyingTurn, 1);
  assert.equal(metrics.callsAfterSufficientEvidenceBeforeEdit, 1);
});

test("decomposition identity: n*P_1 + variableInput reconstructs total input exactly", () => {
  const decomposition = decomposeConsumption([100, 130, 160], 45, 0.12);
  assert.equal(decomposition.requests, 3);
  assert.equal(decomposition.prefixFirst, 100);
  assert.equal(decomposition.nTimesFirst, 300);
  assert.equal(decomposition.variableInput, 90);
  assert.equal(decomposition.nTimesFirst !== null && decomposition.variableInput !== null
    ? decomposition.nTimesFirst + decomposition.variableInput
    : null, 390);
  assert.equal(decomposition.output, 45);
  assert.equal(decomposition.billedCost, 0.12);

  const unknown = decomposeConsumption([], null, null);
  assert.equal(unknown.prefixFirst, null);
  assert.equal(unknown.nTimesFirst, null);
  assert.equal(unknown.variableInput, null);
  const withHole = decomposeConsumption([100, null], 10, null);
  assert.equal(withHole.nTimesFirst, null);
});

test("arm difference follows n_A*(B_S-B_A) + (n_S-n_A)*B_S + variable diff + output diff", () => {
  // nA=3, BS-BA=50 -> 150; (nS-nA)=1 * BS=150 -> 150; variable diff 20; output diff -10 => 310.
  assert.equal(armDifference({
    nA: 3, nS: 4, prefixA: 100, prefixS: 150,
    variableA: 90, variableS: 110, outputA: 45, outputS: 35,
  }), 310);
  // Equal arms: zero.
  assert.equal(armDifference({
    nA: 2, nS: 2, prefixA: 80, prefixS: 80,
    variableA: 10, variableS: 10, outputA: 5, outputS: 5,
  }), 0);
  // Any unknown bucket makes the whole difference unknown, never a partial sum.
  assert.equal(armDifference({
    nA: 2, nS: 2, prefixA: 80, prefixS: null,
    variableA: 10, variableS: 10, outputA: 5, outputS: 5,
  }), null);
});

test("turn records carry the section-3 shape with nulls and one row per request in JSONL", () => {
  const turns = buildTurns([
    observed("turn_start", 0),
    toolStart("c1", 10, "search", { query: "parseConfig" }),
    toolEnd("c1", 20, "search", "src/a.ts:1\n"),
    assistant(30, { input: 200, cacheRead: 50, cacheWrite: 0, output: 12 }),
    observed("turn_start", 100),
    assistant(150, { input: 220, output: 8 }),
  ], IDENTITY, { promptTexts: ["system prompt", "system prompt"] });
  assert.equal(turns.length, 2);
  assert.equal(turns[0]?.promptHash.length, 64);
  assert.equal(turns[0]?.prefixBytes, 13);
  assert.equal(turns[0]?.cacheWrite, 0); // reported zero stays zero; only missing becomes null.
  assert.equal(turns[1]?.cacheRead, null);
  assert.deepEqual(turns[1]?.calls, []);
  assert.equal(turns[1]?.toolWallMs, 0);

  const lines = turnsToJsonl(turns).trim().split("\n");
  assert.equal(lines.length, 2);
  const first = JSON.parse(lines[0] as string) as Record<string, unknown>;
  for (const key of ["run", "arm", "task", "family", "rep", "request", "promptHash", "toolsHash", "prefixBytes", "promptTokens", "cacheRead", "cacheWrite", "outputTokens", "reasoningTokens", "thinkingBlocks", "ttftMs", "modelMs", "toolWallMs", "calls", "end"]) {
    assert.ok(key in first, `missing ${key}`);
  }
  const call = (first["calls"] as Record<string, unknown>[])[0] as Record<string, unknown>;
  for (const key of ["id", "parent", "name", "intent", "paths", "ranges", "status", "truncated", "rawBytes", "deliveredBytes", "newLines", "overlappingLines", "evidenceIds"]) {
    assert.ok(key in call, `missing call.${key}`);
  }
  assert.equal(call["parent"], null);
});
