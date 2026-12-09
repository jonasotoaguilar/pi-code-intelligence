import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  BUDGET_TOKENS,
  aggregate,
  byteExact,
  extractionStates,
  parserFailureCheck,
  scoreQuery,
} from "../../../benchmarks/non-code/metrics.ts";
import type { MeasuredItem, QueryMeasurement, ResolvedGold } from "../../../benchmarks/non-code/types.ts";

/**
 * Non-code metric arithmetic on known inputs.
 *
 * Every case below is hand-computable: the report is generated from these same functions, so a
 * change in the arithmetic must change these assertions. A perfect run, a partial match, a parser
 * failure and a no-match are the four cases that decide whether a published number means what its
 * label says.
 */

function gold(overrides: Partial<ResolvedGold> = {}): ResolvedGold {
  return {
    file: "docs/a.md",
    startLine: 1,
    endLine: 2,
    anchor: "line1",
    required: true,
    bytes: "line1\nline2",
    fileKind: "docs",
    ...overrides,
  };
}

function item(overrides: Partial<MeasuredItem> = {}): MeasuredItem {
  return {
    provider: "knowledge",
    itemKind: "source",
    file: "docs/a.md",
    startLine: 1,
    endLine: 2,
    bytes: "line1\nline2",
    exists: true,
    fileLines: 2,
    cost: 8,
    step: 0,
    contentKind: "docs",
    ...overrides,
  };
}

describe("a perfect run scores 1 everywhere and leads with the expected kind", () => {
  it("counts the span byte-exact, the required evidence covered and the lead kind right", () => {
    const score = scoreQuery("docs", [gold()], [item()], { limits: [] });
    assert.equal(score.recallAt5, 1);
    assert.equal(score.recallAt10, 1);
    assert.equal(score.precisionAt10, 1);
    assert.equal(score.mrr, 1);
    assert.equal(score.spanAccuracy, 1);
    assert.equal(score.byteExactItems, 1);
    assert.equal(score.requiredCoverage, 1);
    assert.equal(score.routing.lead, "docs");
    assert.equal(score.routing.leadsExpected, true);
    assert.equal(score.fabricatedBytes, 0);
    assert.equal(score.redundancy, 0);
  });

  it("treats a byte difference as a span miss even when the range matches", () => {
    const nearMiss = item({ bytes: "line1\nline2 (edited)" });
    const score = scoreQuery("docs", [gold()], [nearMiss]);
    assert.equal(score.recallAt10, 1, "the range still overlaps the gold evidence");
    assert.equal(score.spanAccuracy, 0, "the bytes are not the annotated bytes");
    assert.equal(byteExact(gold(), nearMiss), false);
  });

  it("treats a one-line hit inside a gold range as recall without a byte-exact span", () => {
    const lineHit = item({ startLine: 2, endLine: 2, bytes: "line2" });
    const score = scoreQuery("docs", [gold()], [lineHit]);
    assert.equal(score.recallAt10, 1);
    assert.equal(score.spanAccuracy, 0);
  });
});

describe("a partial match scores the half it reached", () => {
  const evidence = [
    gold(),
    gold({ file: "config/b.yaml", fileKind: "config", bytes: "timeout: 5", anchor: "timeout: 5", keyPath: "b.timeout" }),
  ];

  it("counts one of two gold entries at every level", () => {
    const score = scoreQuery("docs", evidence, [item()]);
    assert.equal(score.recallAt5, 0.5);
    assert.equal(score.recallAt10, 0.5);
    assert.equal(score.spanAccuracy, 1, "span accuracy divides by returned spans, not by gold entries");
    assert.equal(score.requiredFound, 1);
    assert.equal(score.requiredTotal, 2);
    assert.equal(score.requiredCoverage, 0.5);
    assert.equal(score.routing.nonCodeNeeded, true);
  });

  it("drops required evidence that only appears past the token budget", () => {
    const expensive = [
      item({ file: "docs/c.md", bytes: "x", cost: BUDGET_TOKENS, step: 0 }),
      item({ file: "config/b.yaml", startLine: 1, endLine: 1, bytes: "timeout: 5", contentKind: "config", cost: 50, step: 1 }),
    ];
    const score = scoreQuery("config", evidence, expensive);
    assert.equal(score.recallAt10, 0.5, "both are inside the first ten items");
    assert.equal(score.recallAtBudget, 0, "the second item is outside the shared budget");
    assert.equal(score.requiredFound, 0);
    assert.equal(score.requiredCoverage, 0);
  });

  it("counts a repeated location and a repeat across kinds", () => {
    const items = [
      item({ file: "docs/a.md", startLine: 1, endLine: 1, bytes: "same", step: 0 }),
      item({ file: "docs/a.md", startLine: 1, endLine: 1, bytes: "same", step: 1 }),
      item({ file: "src/a.ts", startLine: 1, endLine: 1, bytes: "same", contentKind: "code", step: 2 }),
    ];
    const score = scoreQuery("docs", [gold()], items);
    assert.equal(score.repeatedLocations, 1);
    assert.equal(score.crossKindRepeats, 1);
    assert.equal(score.redundancy, 1 / 3);
  });
});

describe("routing reports what led and what was withheld", () => {
  it("withholds non-code evidence for a code-only query", () => {
    const score = scoreQuery("code", [gold({ file: "src/a.ts", fileKind: "code" })], [
      item({ file: "src/a.ts", contentKind: "code", bytes: "line1\nline2" }),
    ]);
    assert.equal(score.routing.withheld, true);
    assert.equal(score.routing.nonCodeRetrieved, false);
    assert.equal(score.routing.leadsExpected, true);
  });

  it("does not withhold when a documentation item led a code-kind query", () => {
    const score = scoreQuery("code", [gold()], [item()]);
    assert.equal(score.routing.withheld, false);
    assert.equal(score.routing.leadsExpected, false);
  });
});

describe("a parser failure is a hard check, not a score", () => {
  const malformed = { file: "config/broken/x.json", fileKind: "config" as const, bytes: "", anchor: "" };

  it("passes when the file answered with whole-document lines", () => {
    const items = [
      item({
        file: "config/broken/x.json",
        startLine: 1,
        endLine: 2,
        fileLines: 2,
        bytes: "{\n}",
        contentKind: "config",
      }),
    ];
    const check = parserFailureCheck("check", malformed.file, items, []);
    assert.equal(check.passed, true);
    assert.equal(check.wholeFileOnly, true);
    assert.equal(check.typed, false);
  });

  it("passes when the pipeline reported a typed parse state and returned nothing for the file", () => {
    const check = parserFailureCheck("check", malformed.file, [], [
      "knowledge-partial:config/broken/x.json:json-parse-error:expected-member-name@line:3",
    ]);
    assert.equal(check.passed, true);
    assert.equal(check.typed, true);
  });

  it("fails when a narrower span is claimed for bytes no parser accepted", () => {
    const items = [
      item({ file: "config/broken/x.json", startLine: 1, endLine: 1, fileLines: 2, bytes: "{", contentKind: "config" }),
    ];
    const check = parserFailureCheck("check", malformed.file, items, []);
    assert.equal(check.passed, false);
    assert.equal(check.wholeFileOnly, false);
  });

  it("fails when a returned span does not exist in the copy", () => {
    const items = [item({ file: "config/broken/x.json", startLine: 5, endLine: 9, exists: false, contentKind: "config" })];
    const check = parserFailureCheck("check", malformed.file, items, []);
    assert.equal(check.passed, false);
  });

  it("reads the extraction state the limits name", () => {
    assert.deepEqual(extractionStates(["knowledge-partial:a.json:json-parse-error:x"]), ["parse-failed"]);
    assert.deepEqual(extractionStates(["knowledge-unsupported:a.txt:knowledge:text"]), ["unsupported"]);
    assert.deepEqual(extractionStates(["knowledge-candidate-limit:3"]), ["candidate-limited"]);
    assert.deepEqual(extractionStates(["knowledge:docs/a.md:span-mismatch:4"]), ["line-fallback"]);
    assert.deepEqual(extractionStates(["knowledge-stale:a.md:content-changed"]), ["stale"]);
    assert.deepEqual(extractionStates(["item-budget:24", "structural-index-not-initialized"]), []);
  });
});

describe("a no-match is an abstention, not a near miss", () => {
  it("scores an empty answer as a correct abstention", () => {
    const score = scoreQuery("docs", [], [], { expectAbstain: true });
    assert.equal(score.abstention, "correct");
    assert.equal(score.returnedItems, 0);
    assert.equal(score.recallAt10, 0);
    assert.equal(score.spanAccuracy, 0);
    assert.equal(score.requiredCoverage, 0);
  });

  it("marks a returned excerpt for a no-match query as a false positive", () => {
    const score = scoreQuery("docs", [], [item()], { expectAbstain: true });
    assert.equal(score.abstention, "false-positive");
  });

  it("marks a gold query that returned nothing as a false abstention", () => {
    const score = scoreQuery("docs", [gold()], [], { expectAbstain: false });
    assert.equal(score.abstention, "false-abstention");
  });
});

describe("class aggregation never pools unlike classes", () => {
  function measurement(id: string, scores: QueryMeasurement["scores"]): QueryMeasurement {
    return {
      id,
      fixtureClass: "docs-only",
      query: id,
      content: "auto",
      structuralMode: "unindexed",
      outcome: "found",
      items: [],
      providerReports: [],
      limits: [],
      calls: { structural: 1, textual: 1, knowledgeDiscover: 1, knowledgeDocs: 1, knowledgeConfig: 0, kinds: ["docs"] },
      estimatedTokens: 10,
      renderedBytes: 40,
      latencyMs: 20,
      repeatItemsIdentical: true,
      repeats: 1,
      scores,
    };
  }

  it("averages the queries it is given and divides calls by query", () => {
    const perfect = scoreQuery("docs", [gold()], [item()]);
    const half = scoreQuery("docs", [gold(), gold({ file: "docs/b.md" })], [item()]);
    const summary = aggregate([measurement("q1", perfect), measurement("q2", half)]);
    assert.equal(summary.queries, 2);
    assert.equal(summary.goldQueries, 2);
    assert.equal(summary.recallAt10, 0.75);
    assert.equal(summary.requiredCoverage, 0.75);
    assert.equal(summary.routingPrecision, 1);
    assert.equal(summary.knowledgeCalls, 4, "one discovery and one extraction per query");
    assert.equal(summary.callsPerQuery, 4, "structural + textual + discovery + one extraction");
    assert.equal(summary.fabricated, 0);
  });

  it("excludes queries without required evidence from recall and coverage", () => {
    const perfect = scoreQuery("docs", [gold()], [item()]);
    const noGold = scoreQuery("docs", [], [], { expectAbstain: true });
    const summary = aggregate([measurement("q1", perfect), measurement("q2", noGold)]);
    assert.equal(summary.queries, 2);
    assert.equal(summary.goldQueries, 1);
    assert.equal(summary.recallAt10, 1);
    assert.equal(summary.abstainCorrect, 1);
  });
});
