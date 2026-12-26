import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  EMPTY_EXPECTED_RECALL,
  setMetrics,
} from "../../benchmarks/cie/compare.ts";
import { protectedPathChanges } from "../../benchmarks/agents/verify.ts";
import { probePartialScoreWithSource } from "../../benchmarks/agents/score.ts";
import { scoreCell, type InterfaceCellResult } from "../../benchmarks/interface/verify.ts";
import { toolResultsFromRecords } from "../../benchmarks/interface/runner.ts";
import { promptById } from "../../benchmarks/interface/prompts.ts";
import {
  EMPTY_GOLD_RECALL,
  deterministicArmA,
  recallFiles,
  recallRanges,
  type QueryScore,
} from "../../benchmarks/retrieval/metrics.ts";
import type { RetrievedItem } from "../../benchmarks/retrieval/types.ts";

// --- Defect 1: arm A must not be oracle-selected by gold recall@10 ---

const item = (file: string, line: number): RetrievedItem => ({
  file, startLine: line, endLine: line, cost: 1, step: 0,
});

test("defect 1: deterministicArmA picks the first (identifier) extraction, never the gold-best", () => {
  const identifier = { arm: "A", items: [item("miss.ts", 1)] };
  const literal = { arm: "A", items: [item("hit.ts", 1)] };
  // literal would win by gold recall here; an agent cannot know that.
  assert.equal(deterministicArmA([identifier, literal]), identifier);
  // Even for no-gold queries the fewest-items variant must not be oracle-picked.
  const many = { arm: "A", items: [item("a.ts", 1), item("b.ts", 1)] };
  const few = { arm: "A", items: [item("a.ts", 1)] };
  assert.equal(deterministicArmA([many, few]), many);
  assert.throws(() => deterministicArmA([]), /arm A produced no output/);
});

// --- Defect 2: empty-gold recall convention explicit and distinct across harnesses ---

test("defect 2: empty-gold recall conventions are named constants and differ by design", () => {
  assert.equal(EMPTY_GOLD_RECALL, 0, "retrieval harness: no gold => recall 0 (abstention scored separately)");
  assert.equal(EMPTY_EXPECTED_RECALL, 1, "cie harness: empty expected set => vacuous recall 1");
  assert.equal(recallFiles([item("a.ts", 1)], [], 10), EMPTY_GOLD_RECALL);
  assert.equal(recallRanges([item("a.ts", 1)], [], 10), EMPTY_GOLD_RECALL);
  assert.equal(setMetrics([], []).recall, EMPTY_EXPECTED_RECALL);
  assert.equal(setMetrics([], ["a.ts"]).recall, EMPTY_EXPECTED_RECALL);
});

// --- Defect 3: editable exemption honoured for single protected files ---

test("defect 3: a single protected file listed in editable may change; others may not", () => {
  const root = mkdtempSync(join(tmpdir(), "benchmark-defects-"));
  try {
    const fixture = join(root, "fixture");
    const worktree = join(root, "worktree");
    for (const dir of [fixture, worktree]) {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "allowed.ts"), "original\n");
      writeFileSync(join(dir, "src", "guarded.ts"), "original\n");
    }
    writeFileSync(join(worktree, "src", "allowed.ts"), "changed by agent\n");
    writeFileSync(join(worktree, "src", "guarded.ts"), "changed by agent\n");

    const changes = protectedPathChanges(
      fixture, worktree, ["src/allowed.ts", "src/guarded.ts"], ["src/allowed.ts"],
    );
    assert.deepEqual(changes, ["protected path changed: src/guarded.ts"]);
    // ./-prefixed editable spelling exempts too.
    assert.deepEqual(
      protectedPathChanges(fixture, worktree, ["src/allowed.ts"], ["./src/allowed.ts"]),
      [],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// --- Defect 4: every tool-call result in the sequence is captured and scored ---

test("defect 4: toolResultsFromRecords captures every call's result, matched by id, in end order", () => {
  const rec = (record: Record<string, unknown>) => ({ record: record as never, atMs: 0 });
  const results = toolResultsFromRecords([
    rec({ type: "tool_execution_start", toolCallId: "c1", toolName: "read", args: {} }),
    rec({ type: "tool_execution_start", toolCallId: "c2", toolName: "grep", args: {} }),
    // Results arrive out of order; capture must follow arrival, matched by toolCallId.
    rec({ type: "tool_execution_end", toolCallId: "c2", toolName: "grep", result: { content: [{ type: "text", text: "second" }] }, isError: false }),
    rec({ type: "tool_execution_end", toolCallId: "c1", toolName: "read", result: { content: [{ type: "text", text: "first" }] }, isError: true }),
    rec({ type: "tool_execution_end", toolCallId: "stray", toolName: "read", result: { content: [{ type: "text", text: "stray" }] }, isError: false }),
  ]);
  assert.equal(results.length, 2, "both calls captured, stray end ignored");
  assert.deepEqual(results.map((r) => r.text), ["second", "first"]);
  assert.equal(results[0]?.toolName, "grep");
  assert.equal(results[1]?.isError, true);
});

test("defect 4: scoreCell scores the whole result sequence, not only the first result", () => {
  const prompt = promptById("unchanged-failing-test");
  const cell = {
    runId: "r", promptId: prompt.id, case: prompt.case, variantId: "I0",
    model: "example/model", provider: undefined, thinking: undefined,
    hostVersion: "test", fixtureCommit: "x", prompt: prompt.text, limits: prompt.limits,
    outcome: "observed", variantApplied: true, variantEvidence: "test",
    firstCall: { toolName: "read", args: { path: "src/pipeline/retry.ts" } },
    firstResult: { text: "FILE BODY", isError: false },
    toolResults: [
      { toolCallId: "c1", toolName: "read", text: "FILE BODY", isError: false },
      { toolCallId: "c2", toolName: "grep", text: "boom", isError: true },
    ],
    assistantText: "answer", toolCalls: ["read", "grep"], declaredTools: [],
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: undefined, total: 0, costUsd: undefined },
    errors: [], startedAt: "", finishedAt: "",
  } satisfies InterfaceCellResult;
  const score = scoreCell(cell, prompt, () => "return 200 * attempt;");
  assert.equal(score.toolResultCount, 2);
  assert.equal(score.toolResultErrors, 1);
});

// --- Defect 5: partial-score source is explicit, never silently shared ---

const tap = (...lines: string[]) => lines.join("\n");

test("defect 5: editable-files, tap-summary and missing cases carry distinct source tags", () => {
  const allFiles = tap(
    "ok 1 - the final bytes of src/a.ts match",
    "ok 2 - the final bytes of src/b.ts match",
    "# tests 2", "# pass 2",
  );
  const tagged = probePartialScoreWithSource(allFiles, ["src/a.ts", "src/b.ts"]);
  assert.deepEqual(tagged, { score: 1, source: "editable-files" });

  // A file with no probe test: previously fell through to the TAP fraction silently.
  const missingFile = tap(
    "ok 1 - the final bytes of src/a.ts match",
    "not ok 2 - some other assertion",
    "# tests 4", "# pass 3",
  );
  assert.deepEqual(
    probePartialScoreWithSource(missingFile, ["src/a.ts", "src/b.ts"]),
    { score: 0.75, source: "tap-summary" },
  );

  assert.deepEqual(
    probePartialScoreWithSource(missingFile),
    { score: 0.75, source: "tap-summary" },
  );
  assert.equal(probePartialScoreWithSource("probe crashed"), undefined);
});

// QueryScore type is exercised through metrics helpers above; keep import meaningful.
void (undefined as unknown as QueryScore);
