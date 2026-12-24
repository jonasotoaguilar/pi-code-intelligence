import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { codegraphLanguageMatrix } from "../../../../benchmarks/cie/compare.ts";
import { contextCases, unmeasuredStrata } from "../../../../benchmarks/context/corpus.ts";
import { runCase, runContextEval } from "../../../../benchmarks/context/harness.ts";
import { lexicalCodeProvider, searchTerms } from "../../../../benchmarks/context/provider.ts";
import { LANGUAGE_TIERS, tierCounts, tierForLanguage } from "../../../../benchmarks/context/tiers.ts";
import type { Evidence } from "../../../../contracts/evidence.ts";
import type { CodeEvidenceProvider } from "../../../../lib/intelligence/context/engine.ts";

/**
 * Offline slice-0 harness proofs: tier table cannot drift from the CIE
 * matrix, every gold anchor verifies against the committed bytes, the
 * lexical provider is deterministic and honestly `inferred`, the facade
 * reports absent sources as unavailable, and duplicate/stale deliveries
 * from a hostile provider are still counted by the metrics.
 */

describe("language tiers", () => {
  test("canonical 41 languages split 33 verified / 4 delegated / 4 textual", () => {
    assert.deepEqual(tierCounts(), {
      "verified-syntax": 33,
      "delegated-ast": 4,
      "textual-partial": 4,
    });
  });

  test("every tier row agrees with the CIE codegraphLanguageMatrix", () => {
    const matrix = new Map(codegraphLanguageMatrix().map((row) => [row.language, row.confidenceTier]));
    assert.equal(matrix.size, 41);
    for (const [language, tier] of matrix) {
      assert.equal(tierForLanguage(language).tier, tier, `${language} tier drift`);
    }
  });

  test("unknown languages abstain as textual-partial/unknown, never upgraded", () => {
    const row = tierForLanguage("brainfuck");
    assert.equal(row.family, "unknown");
    assert.equal(row.tier, "textual-partial");
    assert.ok(LANGUAGE_TIERS.some((entry) => entry.language === "typescript"));
  });
});

describe("corpus", () => {
  test("measured cases come only from committed gold: 25 retrieval + 7 CIE-embedded + 6 polyglot", () => {
    const cases = contextCases();
    assert.equal(cases.length, 38);
    assert.equal(cases.filter((c) => c.corpus === "retrieval-pinned").length, 20);
    assert.equal(cases.filter((c) => c.corpus === "retrieval-heldout").length, 5);
    assert.equal(cases.filter((c) => c.corpus === "cie-embedded").length, 7);
    assert.equal(cases.filter((c) => c.corpus === "polyglot-fixture").length, 6);
    assert.equal(new Set(cases.map((c) => c.id)).size, cases.length);
  });

  test("every gold anchor appears inside its range in the case files", () => {
    for (const testCase of contextCases()) {
      for (const range of testCase.gold) {
        const content = testCase.files[range.file];
        assert.ok(content !== undefined, `${testCase.id}: missing file ${range.file}`);
        const lines = content.split("\n");
        const slice = lines.slice(range.startLine - 1, range.endLine).join("\n");
        if (range.anchor !== undefined) {
          assert.ok(slice.includes(range.anchor), `${testCase.id}: anchor not in ${range.file}:${range.startLine}-${range.endLine}`);
        }
      }
    }
  });

  test("polyglot fixture stratifies ts, json and markdown docs in one repo", () => {
    const poly = contextCases().filter((c) => c.corpus === "polyglot-fixture");
    assert.deepEqual([...new Set(poly.map((c) => c.language))].sort(), ["json", "markdown", "typescript"]);
    assert.ok(poly.every((c) => c.repoLabel.includes("polyglot")));
    assert.equal(poly.find((c) => c.id === "poly-no-gold-checkout")?.expectAbstain, true);
  });

  test("unmeasured strata name corpus-less languages and offline-blind dimensions", () => {
    const strata = unmeasuredStrata(contextCases());
    const names = new Set(strata.map((s) => s.stratum));
    for (const expected of ["language:python", "language:rust", "language:java", "language:vue", "large repos (>=1k files)", "cold/warm CIE index", "task outcome / adoption / billed cost"]) {
      assert.ok(names.has(expected), `missing unmeasured stratum ${expected}`);
    }
    // Measured languages must not also be reported unmeasured.
    for (const language of ["typescript", "arkts", "razor", "cfml", "cfscript", "cfquery", "cobol", "objc", "json"]) {
      assert.ok(!names.has(`language:${language}`), `${language} is measured but listed unmeasured`);
    }
    assert.ok(strata.every((s) => s.reason.length > 20));
  });
});

describe("lexical provider", () => {
  test("searchTerms keeps quoted literals exact and drops stopwords", () => {
    const { literals, terms } = searchTerms('"x-gw/2.3" refreshSession');
    assert.deepEqual(literals, ["x-gw/2.3"]);
    assert.ok(terms.includes("refreshSession"));
    assert.ok(!terms.includes("how"));
    assert.ok(searchTerms("TokenStore.put").terms.includes("put"));
  });

  test("provider is deterministic and labels hits inferred text-match", async () => {
    const testCase = contextCases().find((c) => c.id === "poly-locate-refresh");
    assert.ok(testCase);
    const provider = lexicalCodeProvider(testCase.files);
    const request = {
      query: "refreshSession",
      plan: undefined as never,
      operations: [] as never,
      changedPaths: [],
      limit: 24,
      signal: new AbortController().signal,
      deadlineMs: 1000,
    };
    const first = await provider(request);
    const second = await provider(request);
    assert.deepEqual(first.evidence?.map((e) => e.id), second.evidence?.map((e) => e.id));
    assert.ok((first.evidence?.length ?? 0) > 0);
    for (const item of first.evidence ?? []) {
      assert.equal(item.kind, "text-match");
      assert.equal(item.confidence, "inferred");
      assert.equal(item.freshness, "current");
    }
  });
});

describe("harness through buildContext", () => {
  test("runs the facade, reports absent sources unavailable, and abstains correctly on no-gold", async () => {
    const testCase = contextCases().find((c) => c.id === "poly-no-gold-checkout");
    assert.ok(testCase);
    const { bundle, score } = await runCase(testCase);
    assert.equal(score.abstention, "correct");
    assert.equal(score.delivered, 0);
    const knowledge = bundle.sections.find((s) => s.source === "knowledge-engram");
    assert.ok(knowledge === undefined || knowledge.status === "unavailable" || knowledge.count === 0);
    const code = bundle.sections.find((s) => s.source === "code-graph");
    assert.equal(code?.count, 0);
  });

  test("the same case run twice delivers identical evidence order", async () => {
    const testCase = contextCases().find((c) => c.id === "q01-locate-refresh-session");
    assert.ok(testCase);
    const first = await runCase(testCase);
    const second = await runCase(testCase);
    assert.deepEqual(
      first.bundle.codeEvidence.map((e) => e.id),
      second.bundle.codeEvidence.map((e) => e.id),
    );
    assert.equal(first.score.recall, second.score.recall);
  });

  test("a hostile provider's duplicate and stale deliveries are counted, not hidden", async () => {
    const testCase = contextCases().find((c) => c.id === "poly-locate-refresh");
    assert.ok(testCase);
    const ref = {
      workspaceId: "ws",
      relativePath: "src/session.ts",
      contentHash: "0".repeat(64),
      startLine: 10,
      endLine: 10,
    };
    const dup: Evidence = {
      id: "dup-1",
      kind: "text-match",
      mode: "literal",
      line: 10,
      preview: "export function refreshSession",
      provenance: { provider: "hostile", operation: "text", revision: "r" },
      confidence: "inferred",
      freshness: "stale",
      refs: [ref],
    } as Evidence;
    const hostile: CodeEvidenceProvider = async () => ({
      status: "ok",
      evidence: [dup, { ...dup, id: "dup-2" }],
      completeness: "complete-within-scope",
      limits: [],
      unresolved: [],
    });
    const { score } = await runCase(testCase, { providerFor: () => hostile });
    assert.equal(score.delivered, 2);
    assert.equal(score.duplicated, 1);
    assert.equal(score.stale, 2);
  });

  test("runContextEval stratifies by language, family, tier and corpus", async () => {
    const summary = await runContextEval(contextCases().filter((c) => c.corpus === "cie-embedded"));
    assert.equal(summary.total.n, 7);
    assert.equal(summary.byLanguage.get("razor")?.tier, "delegated-ast");
    assert.equal(summary.byTier.get("delegated-ast")?.n, 1);
    assert.equal(summary.byCorpus.get("cie-embedded")?.n, 7);
    assert.ok(summary.byFamily.has("dotnet"));
    assert.equal(summary.total.stale, 0);
  });
});
