import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  abstentionOutcome,
  budgetedPrefix,
  distractorHits,
  estimateTokens,
  meanScores,
  percentile,
  precisionFiles,
  precisionRanges,
  reciprocalRank,
  recallFiles,
  recallRanges,
  relationPrecision,
  relationRecall,
  scoreQuery,
} from "../../../benchmarks/retrieval/metrics.ts";
import type { GoldRange, GoldRelation, RetrievedItem } from "../../../benchmarks/retrieval/types.ts";

/**
 * Hand-computed metric cases. Every expectation below is derived from the BENCHMARKS §5 formulas
 * by hand, not from the implementation, so a change in the metric code cannot silently move it.
 */

const GOLD: readonly GoldRange[] = [
  { file: "a.ts", startLine: 10, endLine: 20, anchor: "a" },
  { file: "b.ts", startLine: 5, endLine: 8, anchor: "b" },
];

function item(file: string, startLine: number, endLine: number, extra: Partial<RetrievedItem> = {}): RetrievedItem {
  return { file, startLine, endLine, cost: 8, step: 0, ...extra };
}

describe("estimateTokens", () => {
  it("uses bytes/4 rounded up and counts UTF-8 bytes, not characters", () => {
    assert.equal(estimateTokens(""), 0);
    assert.equal(estimateTokens("abcd"), 1);
    assert.equal(estimateTokens("abcde"), 2);
    assert.equal(estimateTokens("á"), 1); // 2 bytes
    assert.equal(estimateTokens("ááá"), 2); // 6 bytes
  });
});

describe("recall@k", () => {
  it("counts a gold file at file level even when the returned range does not overlap", () => {
    const items = [item("a.ts", 1, 2), item("x.ts", 1, 1)];
    assert.equal(recallFiles(items, GOLD, 5), 0.5);
  });

  it("requires a real overlap at range level", () => {
    const items = [item("a.ts", 1, 2), item("a.ts", 15, 16), item("b.ts", 6, 6)];
    assert.equal(recallRanges(items, GOLD, 5), 1);
    assert.equal(recallRanges([item("a.ts", 1, 2)], GOLD, 5), 0);
  });

  it("respects k, so a gold item beyond k is not counted", () => {
    const items = [item("x.ts", 1, 1), item("y.ts", 1, 1), item("a.ts", 15, 15)];
    assert.equal(recallRanges(items, GOLD, 2), 0);
    assert.equal(recallRanges(items, GOLD, 3), 0.5);
  });

  it("returns 0 for an empty gold set instead of dividing by zero", () => {
    assert.equal(recallFiles([item("a.ts", 1, 1)], [], 5), 0);
    assert.equal(recallRanges([item("a.ts", 1, 1)], [], 5), 0);
  });
});

describe("precision@k", () => {
  it("divides relevant retrieved by retrieved count at range level", () => {
    const items = [item("a.ts", 15, 15), item("x.ts", 1, 1), item("b.ts", 5, 5), item("y.ts", 1, 1)];
    assert.equal(precisionRanges(items, GOLD, 4), 0.5);
    assert.equal(precisionRanges(items, GOLD, 2), 0.5);
    assert.equal(precisionRanges([], GOLD, 4), 0);
  });

  it("counts each distinct file once at file level", () => {
    const items = [item("a.ts", 15, 15), item("a.ts", 16, 16), item("x.ts", 1, 1)];
    assert.equal(precisionFiles(items, GOLD, 10), 0.5);
  });
});

describe("MRR", () => {
  it("is the reciprocal rank of the first matching item", () => {
    const items = [item("x.ts", 1, 1), item("a.ts", 15, 15), item("b.ts", 5, 5)];
    assert.equal(reciprocalRank(items, GOLD, "range"), 0.5);
    assert.equal(reciprocalRank(items, GOLD, "file"), 0.5);
  });

  it("is 0 when nothing matches", () => {
    assert.equal(reciprocalRank([item("x.ts", 1, 1)], GOLD, "range"), 0);
  });
});

describe("token-budgeted recall", () => {
  it("keeps the prefix whose cumulative cost stays inside the budget", () => {
    const items = [
      { ...item("x.ts", 1, 1), cost: 10 },
      { ...item("a.ts", 15, 15), cost: 10 },
      { ...item("b.ts", 5, 5), cost: 10 },
    ];
    assert.deepEqual(
      budgetedPrefix(items, 25).map((entry) => entry.file),
      ["x.ts", "a.ts"],
    );
    assert.deepEqual(
      budgetedPrefix(items, 30).map((entry) => entry.file),
      ["x.ts", "a.ts", "b.ts"],
    );
  });

  it("always keeps the first item, so a single oversized hit is still visible", () => {
    const items = [{ ...item("a.ts", 15, 15), cost: 5_000 }];
    assert.equal(budgetedPrefix(items, 2_000).length, 1);
  });

  it("scores recall over the budgeted prefix, not the whole list", () => {
    const items = [
      { ...item("x.ts", 1, 1), cost: 1 },
      { ...item("a.ts", 15, 15), cost: 1_999 },
      { ...item("b.ts", 5, 5), cost: 1 },
    ];
    const score = scoreQuery(items, GOLD, 2_000);
    assert.equal(score.ranges.recallAtBudget, 0.5);
    assert.equal(score.files.recallAtBudget, 0.5);
    assert.equal(score.ranges.recallAt10, 1);
  });
});

describe("relation precision and recall", () => {
  const RELATIONS: readonly GoldRelation[] = [
    {
      callerFile: "a.ts",
      callerStartLine: 10,
      callerEndLine: 20,
      callerSymbol: "callerA",
      calleeSymbol: "target",
    },
    {
      callerFile: "b.ts",
      callerStartLine: 5,
      callerEndLine: 8,
      callerSymbol: "callerB",
      calleeSymbol: "target",
    },
  ];

  it("counts a verified caller pair once, including a file-level import entry as a miss", () => {
    const items = [
      item("a.ts", 10, 20, { symbol: "callerA", relation: "calls" }),
      item("b.ts", 1, 1, { symbol: "b.ts", relation: "references" }),
      item("c.ts", 1, 1, { symbol: "other", relation: "calls" }),
    ];
    const precision = relationPrecision(items, RELATIONS);
    assert.deepEqual(precision, { returned: 3, correct: 1, precision: 1 / 3 });
  });

  it("reports undefined precision for an arm with no relation-typed evidence", () => {
    const precision = relationPrecision([item("a.ts", 10, 20, { symbol: "callerA" })], RELATIONS);
    assert.deepEqual(precision, { returned: 0, correct: 0, precision: undefined });
  });

  it("computes relation recall over the verified pairs", () => {
    const items = [item("a.ts", 12, 12, { symbol: "callerA", relation: "calls" })];
    assert.equal(relationRecall(items, RELATIONS), 0.5);
  });
});

describe("distractor hits", () => {
  it("counts only items naming a declared near-miss symbol", () => {
    const items = [
      item("a.ts", 1, 12, { symbol: "target" }),
      item("a.ts", 30, 40, { symbol: "targetLegacy" }),
      item("a.ts", 1, 1),
    ];
    assert.equal(distractorHits(items, ["targetLegacy"]), 1);
    assert.equal(distractorHits(items, []), 0);
  });
});

describe("abstention scoring", () => {
  it("is correct only for a no-gold query that returned nothing", () => {
    assert.equal(abstentionOutcome(true, 0), "correct");
    assert.equal(abstentionOutcome(true, 3), "false-positive");
  });

  it("marks a gold query that returned nothing as a false abstention", () => {
    assert.equal(abstentionOutcome(false, 0), "false-abstention");
    assert.equal(abstentionOutcome(false, 2), "not-applicable");
  });
});

describe("percentile", () => {
  it("uses nearest-rank without interpolation", () => {
    assert.equal(percentile([10, 20, 30, 40], 0.5), 20);
    assert.equal(percentile([10, 20, 30, 40], 0.95), 40);
    assert.equal(percentile([], 0.5), 0);
    assert.equal(percentile([7], 0.95), 7);
  });
});

describe("meanScores", () => {
  const run1 = scoreQuery([item("a.ts", 15, 15)], GOLD, 2_000);
  const run2 = scoreQuery([item("x.ts", 1, 1), item("b.ts", 5, 5)], GOLD, 2_000);

  it("averages each metric over the repetitions instead of keeping one ordering", () => {
    const mean = meanScores([run1, run2]);
    assert.equal(mean.files.recallAt10, 0.5); // 0.5 and 0.5
    assert.equal(mean.ranges.recallAt10, 0.5); // 0.5 and 0.5
    assert.equal(mean.ranges.mrr, (1 + 0.5) / 2); // first item in run1, second in run2
    assert.equal(mean.ranges.precisionAt10, (1 + 0.5) / 2);
    assert.equal(mean.ranges.recallAtBudget, (0.5 + 0.5) / 2);
  });

  it("returns zeros for an empty repetition list", () => {
    const mean = meanScores([]);
    assert.equal(mean.files.recallAt10, 0);
    assert.equal(mean.ranges.mrr, 0);
  });
});
