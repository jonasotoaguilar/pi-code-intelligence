import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  classifySufficiency,
  createEvidenceRegistry,
  EVIDENCE_MAX_ENTRIES,
  type EvidenceRecordInput,
} from "../../../../lib/context/evidence/registry.ts";

/**
 * ADR-0016 B/D: one honest, session-scoped evidence view. Reuse is allowed only for a
 * complete, byte-current (hash-equal), transcript-observed range in a stable freshness
 * class; every other class (`unknown` included) is a locator at best and is never upgraded.
 */

const HASH = "a".repeat(64);
const OTHER_HASH = "b".repeat(64);

function record(overrides: Partial<EvidenceRecordInput> = {}): EvidenceRecordInput {
  return {
    workspace: "/ws",
    path: "src/a.ts",
    startLine: 10,
    endLine: 12,
    contentHash: HASH,
    sourceTool: "read",
    complete: true,
    freshnessClass: "verified-range",
    sessionId: "s1",
    branchId: "leaf-1",
    observedInTranscript: true,
    ...overrides,
  };
}

function query(overrides: Record<string, unknown> = {}): Parameters<ReturnType<typeof createEvidenceRegistry>["query"]>[0] {
  return {
    workspace: "/ws",
    path: "src/a.ts",
    sessionId: "s1",
    branchId: "leaf-1",
    currentHash: HASH,
    ...overrides,
  } as never;
}

describe("the evidence registry", () => {
  test("returns only complete, hash-current, transcript-observed verified ranges", () => {
    const registry = createEvidenceRegistry();
    registry.record(record());
    const hits = registry.query(query());
    assert.equal(hits.length, 1);
    assert.equal(hits[0]?.sourceTool, "read");
    assert.equal(hits[0]?.freshnessClass, "verified-range");
  });

  test("a stale hash never returns the entry, however fresh it claims to be", () => {
    const registry = createEvidenceRegistry();
    registry.record(record());
    assert.deepEqual(registry.query(query({ currentHash: OTHER_HASH })), []);
    assert.equal(classifySufficiency(record(), OTHER_HASH).reusable, false);
    assert.match(classifySufficiency(record(), OTHER_HASH).reason, /stale|hash/i);
  });

  test("incomplete/cropped entries are locators; the unshown remainder is never implied", () => {
    const registry = createEvidenceRegistry();
    registry.record(record({ complete: false, freshnessClass: "partial-cropped" }));
    assert.deepEqual(registry.query(query()), [], "a cropped entry is never reusable as a whole block");
    const decision = classifySufficiency(record({ complete: false, freshnessClass: "partial-cropped" }), HASH);
    assert.equal(decision.reusable, false);
    assert.equal(decision.bucket, "retrieve-selectively");
  });

  test("textual locators, shell output and unknown freshness are never upgraded to reusable", () => {
    for (const freshnessClass of ["textual-locator", "shell-dynamic", "unknown", "recall"] as const) {
      const registry = createEvidenceRegistry();
      registry.record(record({ freshnessClass, sourceTool: freshnessClass === "shell-dynamic" ? "bash" : "search" }));
      assert.deepEqual(registry.query(query()), [], `${freshnessClass} must not be reusable`);
      assert.equal(classifySufficiency(record({ freshnessClass }), HASH).reusable, false);
    }
  });

  test("bash/dynamic output is never reusable evidence, even complete and observed", () => {
    const decision = classifySufficiency(record({ sourceTool: "bash", freshnessClass: "shell-dynamic" }), HASH);
    assert.equal(decision.reusable, false);
    assert.equal(decision.bucket, "retrieve-selectively");
  });

  test("visibility claims are bounded: unobserved evidence needs selective retrieval", () => {
    const registry = createEvidenceRegistry();
    registry.record(record({ observedInTranscript: false }));
    assert.deepEqual(registry.query(query()), []);
    const decision = classifySufficiency(record({ observedInTranscript: false }), HASH);
    assert.equal(decision.reusable, false);
    assert.match(decision.reason, /transcript/i);
  });

  test("scope is exact: workspace, session, branch, worktree and revision never leak", () => {
    const registry = createEvidenceRegistry();
    registry.record(record({ worktree: "/wt-a", revision: "rev-1" }));
    assert.equal(registry.query(query({ workspace: "/other" })).length, 0);
    assert.equal(registry.query(query({ sessionId: "s2" })).length, 0, "another session sees nothing");
    assert.equal(registry.query(query({ branchId: "leaf-2" })).length, 0, "another branch sees nothing");
    assert.equal(registry.query(query({ worktree: "/wt-b" })).length, 0, "another worktree sees nothing");
    assert.equal(registry.query(query({ revision: "rev-2" })).length, 0, "another revision sees nothing");
    assert.equal(registry.query(query({ worktree: "/wt-a", revision: "rev-1" })).length, 1);
  });

  test("a range query needs an entry wholly covering it (partial overlap retrieves)", () => {
    const registry = createEvidenceRegistry();
    registry.record(record({ startLine: 5, endLine: 9 }));
    assert.equal(registry.query(query({ range: { startLine: 6, endLine: 8 } })).length, 1, "wholly inside is covered");
    assert.equal(registry.query(query({ range: { startLine: 8, endLine: 12 } })).length, 0, "spilling past the end is not");
    assert.equal(registry.query(query({ range: { startLine: 1, endLine: 6 } })).length, 0, "spilling before the start is not");
  });

  test("re-recording the same key replaces rather than duplicates; clear is scoped", () => {
    const registry = createEvidenceRegistry();
    registry.record(record());
    registry.record(record({ contentHash: OTHER_HASH }));
    assert.equal(registry.size(), 1);
    assert.equal(registry.query(query({ currentHash: OTHER_HASH })).length, 1);
    registry.clear({ sessionId: "s2" });
    assert.equal(registry.size(), 1, "clearing another session leaves this one");
    registry.clear({ sessionId: "s1" });
    assert.equal(registry.size(), 0);
    registry.record(record());
    registry.clearAll();
    assert.equal(registry.size(), 0);
  });

  test("the map is bounded FIFO and re-recording refreshes position", () => {
    const registry = createEvidenceRegistry();
    for (let index = 1; index <= EVIDENCE_MAX_ENTRIES + 1; index += 1) {
      registry.record(record({ path: `src/f${String(index)}.ts` }));
    }
    assert.equal(registry.size(), EVIDENCE_MAX_ENTRIES);
    assert.equal(registry.query(query({ path: "src/f1.ts" })).length, 0, "the oldest entry was evicted");
    assert.equal(registry.query(query({ path: `src/f${String(EVIDENCE_MAX_ENTRIES + 1)}.ts` })).length, 1);
  });

  test("metrics are bounded counters: recorded, hits, misses, rejected", () => {
    const registry = createEvidenceRegistry();
    registry.record(record());
    registry.query(query());
    registry.query(query({ currentHash: OTHER_HASH }));
    registry.query(query({ sessionId: "nope" }));
    const metrics = registry.metrics();
    assert.equal(metrics.recorded, 1);
    assert.equal(metrics.hits, 1);
    assert.equal(metrics.misses, 2);
    assert.ok(metrics.rejected >= 1, "the stale-hash exclusion is counted, not silent");
  });

  test("path spellings normalize the way the delivered registry does", () => {
    const registry = createEvidenceRegistry();
    registry.record(record({ path: "./src/a.ts" }));
    assert.equal(registry.query(query({ path: "src/a.ts" })).length, 1);
  });

  test("T8: minted evidenceIds are distinct for same bytes in two files, stable per range+hash, new on changed bytes", () => {
    const registry = createEvidenceRegistry();
    const first = registry.record(record({ path: "src/a.ts" }));
    const second = registry.record(record({ path: "src/b.ts" }));
    assert.equal(typeof first, "string");
    assert.equal(typeof second, "string");
    assert.notEqual(first, second, "same bytes in different files are distinct evidence");
    assert.ok((first ?? "").length > 0 && !(first ?? "").includes("src/a.ts"), "opaque: no path in the id");
    const again = registry.record(record({ path: "src/a.ts" }));
    assert.equal(again, first, "re-recording identical range+hash keeps the stable id");
    const changed = registry.record(record({ path: "src/a.ts", contentHash: OTHER_HASH }));
    assert.notEqual(changed, first, "changed bytes at the same range mint a new id");
    assert.equal(registry.byEvidenceId(first ?? ""), undefined, "the superseded id no longer resolves");
    assert.equal(registry.byEvidenceId(changed ?? "")?.path, "src/a.ts");
    assert.equal(registry.byEvidenceId(second ?? "")?.path, "src/b.ts");
  });

  test("T8: a caller-supplied evidenceId colliding with a live different record is rejected", () => {
    const registry = createEvidenceRegistry();
    assert.equal(registry.record(record({ evidenceId: "ev-fixed", path: "src/a.ts" })), "ev-fixed");
    assert.equal(registry.record(record({ evidenceId: "ev-fixed", path: "src/b.ts" })), undefined, "collision rejected, not silently aliased");
    assert.equal(registry.size(), 1);
    assert.equal(registry.byEvidenceId("ev-fixed")?.path, "src/a.ts");
  });

  test("T8: containment helpers and findContaining use exact recorded ranges", () => {
    const registry = createEvidenceRegistry();
    registry.record(record({ startLine: 5, endLine: 9, toolCallId: "call-1" }));
    const hits = registry.findContaining({ workspace: "/ws", path: "src/a.ts", sessionId: "s1", branchId: "leaf-1", startLine: 6, endLine: 8 });
    assert.equal(hits.length, 1);
    assert.equal(hits[0]?.toolCallId, "call-1", "source call provenance is carried");
    assert.equal(registry.findContaining({ workspace: "/ws", path: "src/a.ts", sessionId: "s1", branchId: "leaf-1", startLine: 8, endLine: 12 }).length, 0);
    assert.equal(registry.findContaining({ workspace: "/ws", path: "src/other.ts", sessionId: "s1", branchId: "leaf-1", startLine: 6, endLine: 8 }).length, 0, "path must match");
  });

  test("T8: clear, eviction and invalidatePath drop evidenceIds; the 512 cap holds", () => {
    const registry = createEvidenceRegistry();
    const id = registry.record(record()) ?? "";
    assert.equal(registry.invalidatePath({ workspace: "/ws", path: "src/a.ts", sessionId: "s1", branchId: "leaf-1" }), 1);
    assert.equal(registry.byEvidenceId(id), undefined);
    const id2 = registry.record(record()) ?? "";
    registry.clear({ sessionId: "s1" });
    assert.equal(registry.byEvidenceId(id2), undefined, "scoped clear drops ids");
    for (let index = 1; index <= EVIDENCE_MAX_ENTRIES + 1; index += 1) {
      registry.record(record({ path: `src/f${String(index)}.ts` }));
    }
    assert.equal(registry.size(), EVIDENCE_MAX_ENTRIES, "bounded 512 cap preserved");
  });

  test("handoff evidence reuses only when revision-matched and re-verified (hash-current)", () => {
    const registry = createEvidenceRegistry();
    registry.record(record({ freshnessClass: "handoff", sourceTool: "handoff", revision: "rev-1" }));
    assert.equal(registry.query(query({ revision: "rev-1" })).length, 1);
    assert.equal(registry.query(query({ revision: "rev-2" })).length, 0);
    assert.equal(registry.query(query({ revision: "rev-1", currentHash: OTHER_HASH })).length, 0);
  });
});
