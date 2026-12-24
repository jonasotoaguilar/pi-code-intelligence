import assert from "node:assert/strict";
import { describe, test } from "node:test";

import type { Candidate } from "../../../../lib/intelligence/retrieval/candidates.ts";
import {
  enrichTestCandidates,
  enrichTestEvidence,
  testIntelligenceEvidenceRecords,
} from "../../../../lib/intelligence/retrieval/test-intelligence.ts";
import {
  classifyTestIntelligenceFiles,
  type TestIntelligenceFileInput,
} from "../../../../lib/code-intelligence/test-intelligence.ts";
import type { Evidence } from "../../../../contracts/evidence.ts";

function candidate(partial: Partial<Candidate> & { id: string }): Candidate {
  return {
    provider: "structural", operation: "search", kind: "symbol", relativePath: "src/a.test.ts",
    startLine: 1, endLine: 2, confidence: "verified", freshness: "current", contentHash: "x", rank: 0, depth: 0,
    ...partial,
  } as Candidate;
}

describe("retrieval test-intelligence adapter", () => {
  test("labels candidates from CIE model when supplied, with provenance/partialness", () => {
    const clean: TestIntelligenceFileInput[] = [
      { path: "src/a.test.ts", declarations: [{ name: "testAdd", kind: "function", signature: "testAdd()", text: "testAdd" }], calls: [], imports: [] },
      { path: "src/util.ts", declarations: [{ name: "targetAdd", kind: "function", signature: "targetAdd()", text: "targetAdd" }], calls: [], imports: [] },
    ];
    const model = classifyTestIntelligenceFiles(clean);
    const labels = enrichTestCandidates(
      [candidate({ id: "c1", symbol: "testAdd" }), candidate({ id: "c2", relativePath: "src/util.ts", symbol: "targetAdd" })],
      model,
    );
    assert.equal(labels[0]?.role, "test_case");
    assert.equal(labels[0]?.source, "model");
    assert.equal(labels[1]?.role, "production");
    assert.ok(labels.every((l) => l.provenance.length > 0 && l.confidence.length > 0));
    assert.ok(labels.every((l) => typeof l.partial === "boolean"));
    const records = testIntelligenceEvidenceRecords(labels);
    assert.ok(records.length >= 2);
    assert.ok(records.every((r) => r.id.length > 0 && r.provenance.length > 0));
  });

  test("labels from path/name signals only when no model supplied, marked partial", () => {
    const labels = enrichTestCandidates([candidate({ id: "c1", symbol: "testAdd" })]);
    assert.equal(labels[0]?.role, "test_case");
    assert.equal(labels[0]?.source, "signals");
    assert.equal(labels[0]?.partial, true);
    assert.ok((labels[0]?.limits.join(" ") ?? "").length > 0);
  });

  test("enriches evidence items by ref path/symbol", () => {
    const evidence: Evidence[] = [{
      id: "e1", kind: "symbol", name: "testAdd", symbolKind: "function",
      provenance: { provider: "cie", operation: "search", revision: "r1" },
      confidence: "verified", freshness: "current",
      refs: [{ workspaceId: "w", relativePath: "src/a.test.ts", contentHash: "h", startLine: 1, endLine: 1 }],
      text: undefined as never,
    } as never];
    const labels = enrichTestEvidence(evidence);
    assert.equal(labels[0]?.role, "test_case");
    assert.equal(labels[0]?.id, "e1");
  });

  test("does not mutate candidates", () => {
    const c = candidate({ id: "c1", symbol: "testAdd" });
    const before = JSON.stringify(c);
    enrichTestCandidates([c]);
    assert.equal(JSON.stringify(c), before);
  });
});
