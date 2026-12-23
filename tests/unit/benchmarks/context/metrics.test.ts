import assert from "node:assert/strict";
import { describe, test } from "node:test";

import type { Evidence } from "../../../../contracts/evidence.ts";
import type { ContextBundle } from "../../../../lib/intelligence/context/engine.ts";
import {
  aggregateStratum,
  fmt,
  percentile,
  scoreCase,
  stratify,
  type CaseScore,
} from "../../../../benchmarks/context/metrics.ts";
import { sha256 } from "../../../../benchmarks/context/provider.ts";

/**
 * Pure slice-0 metrics: range-overlap precision/recall/F1, the gold-use
 * utilization proxy, abstention outcomes, duplicate/stale accounting, and
 * micro/macro stratification. No I/O, no network, no model.
 */

function evidence(id: string, file: string, startLine: number, endLine: number, hash: string, freshness: Evidence["freshness"] = "current"): Evidence {
  return {
    id,
    kind: "text-match",
    mode: "literal",
    line: startLine,
    preview: "x",
    provenance: { provider: "test", operation: "text", revision: "r" },
    confidence: "inferred",
    freshness,
    refs: [{ workspaceId: "ws", relativePath: file, contentHash: hash, startLine, endLine }],
  } as Evidence;
}

function bundleOf(evidenceItems: readonly Evidence[]): ContextBundle {
  return {
    codeEvidence: evidenceItems,
    budget: { estimatedTokens: 42, maxItems: 24, maxBytes: 9999, maxModelTokens: 2000, usedItems: evidenceItems.length, usedBytes: 0, stopReason: "complete" },
    stopReason: "complete",
    coverage: { status: "complete-within-scope", limits: [], unresolved: [], truncated: false },
  } as unknown as ContextBundle;
}

const FILES = { "src/a.ts": "export function alpha() {}\n", "src/b.ts": "export function beta() {}\n" };
const HASH_A = sha256(FILES["src/a.ts"] ?? "");
const HASH_B = sha256(FILES["src/b.ts"] ?? "");

describe("scoreCase range metrics", () => {
  test("precision/recall/F1 use inclusive same-file overlap", () => {
    const score = scoreCase({
      id: "c1",
      gold: [
        { file: "src/a.ts", startLine: 1, endLine: 1 },
        { file: "src/b.ts", startLine: 1, endLine: 1 },
      ],
      expectAbstain: false,
      bundle: bundleOf([evidence("e1", "src/a.ts", 1, 1, HASH_A), evidence("e2", "src/b.ts", 3, 3, HASH_B)]),
      latencyMs: 1,
      files: FILES,
    });
    assert.equal(score.matchedDelivered, 1);
    assert.equal(score.matchedGold, 1);
    assert.equal(score.precision, 0.5);
    assert.equal(score.recall, 0.5);
    assert.equal(score.f1, 0.5);
    assert.equal(score.filePrecision, 1);
    assert.equal(score.fileRecall, 1);
  });

  test("empty delivery on a gold query is a false abstention with zeroed scores", () => {
    const score = scoreCase({
      id: "c2",
      gold: [{ file: "src/a.ts", startLine: 1, endLine: 1 }],
      expectAbstain: false,
      bundle: bundleOf([]),
      latencyMs: 0,
      files: FILES,
    });
    assert.equal(score.abstention, "false-abstention");
    assert.equal(score.precision, 0);
    assert.equal(score.recall, 0);
    assert.equal(score.f1, 0);
  });

  test("empty delivery on a no-gold query is a correct abstention", () => {
    const score = scoreCase({
      id: "c3",
      gold: [],
      expectAbstain: true,
      bundle: bundleOf([]),
      latencyMs: 0,
      files: FILES,
    });
    assert.equal(score.abstention, "correct");
  });

  test("any delivery on a no-gold query is a false positive", () => {
    const score = scoreCase({
      id: "c4",
      gold: [],
      expectAbstain: true,
      bundle: bundleOf([evidence("e1", "src/a.ts", 1, 1, HASH_A)]),
      latencyMs: 0,
      files: FILES,
    });
    assert.equal(score.abstention, "false-positive");
  });

  test("utilization is the delivered-gold∩goldUsed proxy, not a recall restatement", () => {
    const gold = [
      { file: "src/a.ts", startLine: 1, endLine: 1 },
      { file: "src/b.ts", startLine: 1, endLine: 1 },
    ];
    const score = scoreCase({
      id: "c5",
      gold,
      goldUsed: [gold[0] as (typeof gold)[number]],
      expectAbstain: false,
      bundle: bundleOf([evidence("e1", "src/a.ts", 1, 1, HASH_A), evidence("e2", "src/b.ts", 1, 1, HASH_B)]),
      latencyMs: 0,
      files: FILES,
    });
    assert.equal(score.recall, 1);
    assert.equal(score.utilization, 0.5);
  });

  test("duplicated and stale deliveries are counted separately", () => {
    const staleHash = "0".repeat(64);
    const score = scoreCase({
      id: "c6",
      gold: [{ file: "src/a.ts", startLine: 1, endLine: 1 }],
      expectAbstain: false,
      bundle: bundleOf([
        evidence("e1", "src/a.ts", 1, 1, HASH_A),
        evidence("e1-dup", "src/a.ts", 1, 1, HASH_A),
        evidence("e2", "src/b.ts", 1, 1, staleHash),
        evidence("e3", "src/b.ts", 1, 1, HASH_B, "stale"),
      ]),
      latencyMs: 0,
      files: FILES,
    });
    assert.equal(score.duplicated, 2);
    assert.equal(score.stale, 2);
  });
});

function caseScore(over: Partial<CaseScore>): CaseScore {
  return {
    id: "x", delivered: 4, goldTotal: 2, matchedDelivered: 2, matchedGold: 1,
    precision: 0.5, recall: 0.5, f1: 0.5, filePrecision: 0, fileRecall: 0,
    utilization: 1, abstention: "not-applicable", estimatedTokens: 100,
    bundleTokens: 0, duplicated: 0, stale: 0, latencyMs: 10,
    stopReason: "complete", coverageStatus: "complete-within-scope",
    ...over,
  };
}

describe("stratified aggregation", () => {
  test("micro pools TP/FP/FN while macro averages per query", () => {
    const row = aggregateStratum(
      { language: "typescript", family: "js-ts-web", tier: "verified-syntax", corpus: "retrieval-pinned" },
      [
        caseScore({ id: "a", precision: 1, recall: 1, f1: 1, matchedDelivered: 1, delivered: 1, matchedGold: 1, goldTotal: 1 }),
        caseScore({ id: "b", precision: 0, recall: 0, f1: 0, matchedDelivered: 0, delivered: 3, matchedGold: 0, goldTotal: 1 }),
      ],
    );
    assert.equal(row.precisionMicro, 0.25);
    assert.equal(row.recallMicro, 0.5);
    assert.equal(row.precisionMacro, 0.5);
    assert.equal(row.recallMacro, 0.5);
    assert.equal(row.n, 2);
  });

  test("abstention queries are excluded from gold-bearing aggregates but counted", () => {
    const row = aggregateStratum(
      { language: "typescript", family: "js-ts-web", tier: "verified-syntax", corpus: "retrieval-pinned" },
      [
        caseScore({ id: "g" }),
        caseScore({ id: "n", goldTotal: 0, matchedDelivered: 0, delivered: 0, matchedGold: 0, abstention: "correct" }),
      ],
    );
    assert.equal(row.goldQueries, 1);
    assert.equal(row.abstentionQueries, 1);
    assert.equal(row.abstentionCorrect, 1);
  });

  test("stratify groups by the picked dimension in sorted order", () => {
    const grouped = stratify(
      [
        { score: caseScore({ id: "1" }), key: { language: "rust", family: "systems", tier: "verified-syntax", corpus: "x" } },
        { score: caseScore({ id: "2" }), key: { language: "typescript", family: "js-ts-web", tier: "verified-syntax", corpus: "x" } },
        { score: caseScore({ id: "3" }), key: { language: "rust", family: "systems", tier: "verified-syntax", corpus: "x" } },
      ],
      (key) => key.language,
    );
    assert.deepEqual([...grouped.keys()], ["rust", "typescript"]);
    assert.equal(grouped.get("rust")?.n, 2);
    assert.equal(grouped.get("rust")?.language, "rust");
  });

  test("percentile is the nearest-rank order statistic", () => {
    assert.equal(percentile([10, 2, 6, 4, 8], 0.5), 6);
    assert.equal(percentile([], 0.95), 0);
    assert.equal(fmt(0.12345), "0.123");
  });
});
