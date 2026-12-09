import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

import { scoreQuery } from "../../../benchmarks/non-code/metrics.ts";
import { readResults, renderReport } from "../../../benchmarks/non-code/report.ts";
import type {
  MeasuredItem,
  ParserCheck,
  QueryMeasurement,
  ResolvedGold,
  RunManifest,
  RunRecord,
} from "../../../benchmarks/non-code/types.ts";

/**
 * The report is generated from measurements, never transcribed.
 *
 * Two records that differ by one gold entry must produce two different headline numbers, and the
 * numbers in the markdown must be the ones the scorer computed. A hand-written report cannot pass
 * these tests, which is what keeps the committed file from drifting away from the code.
 */

const scratch: string[] = [];

after(() => {
  for (const directory of scratch) {
    rmSync(directory, { recursive: true, force: true });
  }
});

const manifest: RunManifest = {
  generatedAt: "2026-01-02T03:04:05.000Z",
  environment: {
    node: "v22.0.0",
    platform: "linux x64",
    cpus: "4",
    packageVersion: "fixture@0.0.0",
    packageCommit: "abc1234",
    codegraph: "1.6.5 (exit 0)",
    ripgrep: "ripgrep 14.1.1 (exit 0)",
    git: "git version 2.0.0 (exit 0)",
  },
  fixtureDigest: "f".repeat(64),
  goldDigest: "0".repeat(64),
  budgetTokens: 2_000,
  repeats: 1,
  queries: 2,
  wallMs: 1_500,
  fixtureCopies: 2,
  indexed: true,
  indexNote: "indexed",
};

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

function measurement(
  id: string,
  fixtureClass: QueryMeasurement["fixtureClass"],
  golds: readonly ResolvedGold[],
  items: readonly MeasuredItem[],
  options: { readonly decoys?: readonly string[]; readonly knowledgeDiscover?: number; readonly kinds?: QueryMeasurement["calls"]["kinds"] } = {},
): QueryMeasurement {
  return {
    id,
    fixtureClass,
    query: id,
    content: "auto",
    structuralMode: "unindexed",
    outcome: items.length === 0 ? "empty" : "found",
    items,
    providerReports: [],
    limits: [],
    calls: {
      structural: 0,
      textual: 1,
      knowledgeDiscover: options.knowledgeDiscover ?? 1,
      knowledgeDocs: 1,
      knowledgeConfig: 0,
      kinds: options.kinds ?? ["docs"],
    },
    estimatedTokens: 16,
    renderedBytes: 64,
    latencyMs: 10,
    repeatItemsIdentical: true,
    repeats: 1,
    scores: scoreQuery("docs", golds, items, {
      expectAbstain: golds.length === 0,
      ...(options.decoys === undefined ? {} : { decoys: options.decoys }),
    }),
  };
}

const parser: ParserCheck = {
  id: "check",
  file: "config/broken/x.json",
  passed: true,
  typed: true,
  wholeFileOnly: false,
  detail: "no evidence and a typed parse/unsupported state; fabricated spans: 0",
};

function record(queries: readonly QueryMeasurement[], mutations: RunRecord["mutations"] = []): RunRecord {
  return { manifest: { ...manifest, queries: queries.length }, queries, mutations, parser: [parser] };
}

describe("the report renders the numbers the scorer computed", () => {
  it("prints a perfect class as 1.00 and a partial one as 0.50", () => {
    const perfect = record([measurement("q1", "docs-only", [gold()], [item()])]);
    const partial = record([
      measurement("q1", "docs-only", [gold(), gold({ file: "config/b.yaml", fileKind: "config", bytes: "t: 5" })], [item()]),
    ]);

    const perfectReport = renderReport(perfect);
    const partialReport = renderReport(partial);

    assert.match(perfectReport, /\| docs-only \| 1 \| 1\.00 \| 1\.00 \| 1\.00 \| 1\.00 \| 1\.00 \|/);
    // One returned item that is byte-exact: recall and coverage are halves, precision and span are 1.
    assert.match(partialReport, /\| docs-only \| 1 \| 0\.50 \| 0\.50 \| 1\.00 \| 1\.00 \| 0\.50 \|/);
    assert.ok(perfectReport !== partialReport, "the report must follow the data");
  });

  it("carries the exact versions and digests of the run it renders", () => {
    const report = renderReport(record([measurement("q1", "docs-only", [gold()], [item()])]));
    assert.ok(report.includes("Node v22.0.0"));
    assert.ok(report.includes("fixture@0.0.0 at commit `abc1234`"));
    assert.ok(report.includes("`codegraph`: 1.6.5 (exit 0)"));
    assert.ok(report.includes("`" + "f".repeat(64) + "`"));
  });

  it("states a no-match run as a correct abstention and counts the parser check", () => {
    const report = renderReport(record([measurement("q1", "no-match", [], [])]));
    assert.match(report, /Abstention queries answered correctly: 1\/1/);
    assert.match(report, /Parser-failure checks passed: 1\/1/);
    assert.match(report, /Fabricated spans: 0 \(must be zero\)/);
  });

  it("never claims a property the record does not support", () => {
    const report = renderReport(record([measurement("q1", "docs-only", [gold()], [item()])]));
    assert.ok(report.includes("No policy comparison"));
    assert.ok(report.includes("No statistical claim"));
    assert.ok(report.includes("One repository"));
    assert.ok(report.includes("No model"));
  });
});

describe("the report re-checks the earlier findings instead of dropping them", () => {
  const DECOY = "docs/decoy.md";

  function nc08(answered: boolean) {
    const golds = [gold()];
    const decoy = item({ file: DECOY, bytes: "a restatement of the query", contentKind: "docs" });
    const items = answered ? [item(), { ...decoy, step: 1 }] : [decoy];
    return measurement("nc08-adversarial-readme-crowding", "adversarial-readme", golds, items, {
      decoys: [DECOY],
    });
  }

  function nc13(asked: boolean) {
    return measurement("nc13-multilingual-spanish-key-path", "multilingual", [gold({ fileKind: "config", file: "config/a.json" })], [], {
      knowledgeDiscover: asked ? 1 : 0,
      kinds: asked ? ["config"] : [],
    });
  }

  it("states a finding this run no longer shows as resolved, with this run's numbers", () => {
    const report = renderReport(record([nc08(true), nc13(true)]));
    assert.ok(report.includes("## 10. Earlier findings, re-checked"), report);
    assert.match(report, /nc08-adversarial-readme-crowding[^\n]*\| required evidence 1\/1[^\n]*\| resolved \|/);
    assert.match(report, /nc08-adversarial-readme-crowding[^\n]*no declared decoy leads the answer[^\n]*\| resolved \|/);
    assert.match(report, /nc13-multilingual-spanish-key-path[^\n]*\| resolved \|/);
  });

  it("states a finding this run still shows as open, and why", () => {
    const report = renderReport(record([nc08(false), nc13(false)]));
    assert.match(report, /nc08-adversarial-readme-crowding[^\n]*required evidence 0\/1[^\n]*\| open \|/);
    assert.match(report, /nc08-adversarial-readme-crowding[^\n]*a declared decoy leads the answer[^\n]*\| open \|/);
    assert.match(report, /nc13-multilingual-spanish-key-path[^\n]*asked nothing[^\n]*\| open \|/);
  });

  it("never claims a status for a query this run did not measure", () => {
    const report = renderReport(record([measurement("q1", "docs-only", [gold()], [item()])]));
    assert.match(report, /nc08-adversarial-readme-crowding[^\n]*\| not measured \|/);
  });
});

describe("results round-trip through the same generator", () => {
  it("reads a run directory back into the record it was written from", () => {
    const queries = [
      measurement("q1", "docs-only", [gold()], [item()]),
      measurement("q2", "no-match", [], []),
    ];
    const mutations: RunRecord["mutations"] = [
      {
        id: "mut-x",
        query: "q",
        content: null,
        mutation: "nothing",
        passed: true,
        detail: "observed",
      },
    ];
    const original = record(queries, mutations);
    const directory = mkdtempSync(join(tmpdir(), "pi-non-code-report-"));
    scratch.push(directory);
    writeFileSync(join(directory, "manifest.json"), JSON.stringify(original.manifest));
    writeFileSync(
      join(directory, "results.jsonl"),
      [
        JSON.stringify({ type: "manifest", ...original.manifest }),
        ...queries.map((query) => JSON.stringify({ type: "query", ...query })),
        JSON.stringify({ type: "parser", ...parser }),
        ...mutations.map((mutation) => JSON.stringify({ type: "mutation", ...mutation })),
      ].join("\n"),
    );

    const reloaded = readResults(directory);
    assert.equal(reloaded.manifest.queries, 2);
    assert.equal(reloaded.queries.length, 2);
    assert.equal(reloaded.parser.length, 1);
    assert.equal(reloaded.mutations.length, 1);
    assert.equal(renderReport(reloaded), renderReport(original));
  });
});
