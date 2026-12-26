import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createDeliveredFunctions } from "../../lib/context/delivered-functions.ts";
import {
  classifySufficiency,
  createEvidenceRegistry,
  type EvidenceRecordInput,
} from "../../lib/context/evidence/registry.ts";
import { createReadSnapshots } from "../../lib/context/read-snapshots.ts";
import { sessionIdsOf, type ToolSessionContext } from "../../lib/pi/tools/session-context.ts";
import { codeIntelligenceCacheKey } from "../../lib/providers/code-intelligence.ts";

/**
 * F02 (S42): Pi's `getLeafId()` is the current leaf entry — it changes on every appended
 * conversation entry. It must never identity a cache that depends only on code, nor the
 * evidence registration of a conversation branch. Pi exposes no stable branch id
 * (`node_modules/@earendil-works/pi-coding-agent/dist/core/session-manager.d.ts`:
 * `getLeafId()`, `getBranch(fromId?)` path-to-root, `getHeader()`), so the branch
 * identity is derived from the root of `getBranch()` — stable while appending on the
 * same branch, changed by session/fork (new `getSessionId()`), with the leaf only as a
 * fallback when `getBranch` is absent (test doubles).
 *
 * F15 (S55): registries are cleared on compact/tree/session change; an async operation
 * that started in the previous generation must not re-record when it finishes late.
 * Each registry carries a generation (advanced by `clearAll()`); writes may carry the
 * generation they started in and are dropped when it is stale.
 */

function fakeCtx(opts: {
  sessionId?: string;
  leafId?: string | null;
  branchRootId?: string | null;
  withBranch?: boolean;
}): ToolSessionContext {
  const entries =
    opts.branchRootId === null || opts.branchRootId === undefined
      ? []
      : [{ id: opts.branchRootId, parentId: null }, { id: opts.leafId ?? "leaf-x", parentId: opts.branchRootId }];
  return {
    cwd: "/ws",
    sessionManager: {
      getSessionId: () => opts.sessionId ?? "sess-1",
      getLeafId: () => opts.leafId ?? null,
      ...(opts.withBranch === false ? {} : { getBranch: () => entries }),
    } as ToolSessionContext["sessionManager"],
  };
}

describe("F02 identity model", () => {
  test("appending entries (leaf moves) keeps the same branch identity", () => {
    const before = sessionIdsOf(fakeCtx({ leafId: "leaf-1", branchRootId: "root-1" }));
    const after = sessionIdsOf(fakeCtx({ leafId: "leaf-2", branchRootId: "root-1" }));
    assert.equal(before.sessionId, "sess-1");
    assert.equal(after.sessionId, "sess-1");
    assert.equal(after.branchId, before.branchId);
    assert.notEqual(before.branchId, "leaf-1");
  });

  test("two sessions on the same repo do not collide; a fork (new session id) differs", () => {
    const a = sessionIdsOf(fakeCtx({ sessionId: "sess-a", leafId: "leaf-9", branchRootId: "root-9" }));
    const b = sessionIdsOf(fakeCtx({ sessionId: "sess-b", leafId: "leaf-9", branchRootId: "root-9" }));
    assert.notDeepEqual(a, b);
    // Fork: Pi mints a new persisted session id, entries (and root) are copied.
    const fork = sessionIdsOf(fakeCtx({ sessionId: "sess-fork", leafId: "leaf-9", branchRootId: "root-9" }));
    assert.notEqual(fork.sessionId, a.sessionId);
  });

  test("resume of the same session keeps identity after appends", () => {
    const first = sessionIdsOf(fakeCtx({ sessionId: "sess-1", leafId: "l1", branchRootId: "root-1" }));
    const resumed = sessionIdsOf(fakeCtx({ sessionId: "sess-1", leafId: "l55", branchRootId: "root-1" }));
    assert.deepEqual(resumed, first);
  });

  test("falls back to the leaf only when getBranch is absent", () => {
    const ids = sessionIdsOf(fakeCtx({ leafId: "only-leaf", withBranch: false }));
    assert.equal(ids.branchId, "only-leaf");
    const empty = sessionIdsOf(fakeCtx({ leafId: "only-leaf", branchRootId: null }));
    assert.equal(empty.branchId, "only-leaf");
  });

  test("evidence registered under the stable branch identity is reused after appends", () => {
    const registry = createEvidenceRegistry();
    const hash = "c".repeat(64);
    const atLeaf1 = sessionIdsOf(fakeCtx({ leafId: "leaf-1", branchRootId: "root-1" }));
    registry.record({
      workspace: "/ws", path: "src/a.ts", startLine: 1, endLine: 3, contentHash: hash,
      sourceTool: "read", complete: true, freshnessClass: "verified-range",
      sessionId: atLeaf1.sessionId, branchId: atLeaf1.branchId, observedInTranscript: true,
    } satisfies EvidenceRecordInput);
    const afterAppend = sessionIdsOf(fakeCtx({ leafId: "leaf-99", branchRootId: "root-1" }));
    const hits = registry.query({
      workspace: "/ws", path: "src/a.ts", sessionId: afterAppend.sessionId,
      branchId: afterAppend.branchId, currentHash: hash,
    });
    assert.equal(hits.length, 1);
    const otherSession = sessionIdsOf(fakeCtx({ sessionId: "sess-2", leafId: "leaf-99", branchRootId: "root-1" }));
    assert.equal(registry.query({
      workspace: "/ws", path: "src/a.ts", sessionId: otherSession.sessionId,
      branchId: otherSession.branchId, currentHash: hash,
    }).length, 0);
  });

  test("CIE cache key ignores transcript position but tracks workspace/head/git branch/scope", () => {
    const base = {
      workspace: { id: "ws-1", root: "/ws", head: "head-1", branch: "main" },
      authorizedScope: { readRoots: ["/ws"], policyVersion: 1 },
      branchId: "leaf-1",
    };
    const afterAppend = { ...base, branchId: "leaf-2" };
    assert.equal(codeIntelligenceCacheKey(afterAppend), codeIntelligenceCacheKey(base));
    assert.notEqual(codeIntelligenceCacheKey({ ...base, workspace: { ...base.workspace, head: "head-2" } }), codeIntelligenceCacheKey(base));
    assert.notEqual(codeIntelligenceCacheKey({ ...base, workspace: { ...base.workspace, branch: "feat" } }), codeIntelligenceCacheKey(base));
    assert.notEqual(codeIntelligenceCacheKey({ ...base, authorizedScope: { readRoots: ["/other"], policyVersion: 1 } }), codeIntelligenceCacheKey(base));
  });
});

describe("F15 context generations", () => {
  const hash = Buffer.alloc(32, 7).toString("hex");

  function evidenceInput(generation?: number): EvidenceRecordInput {
    return {
      workspace: "/ws", path: "src/a.ts", startLine: 1, endLine: 2, contentHash: "d".repeat(64),
      sourceTool: "read", complete: true, freshnessClass: "verified-range",
      sessionId: "s1", branchId: "root-1", observedInTranscript: true,
      ...(generation === undefined ? {} : { generation }),
    };
  }

  test("late evidence write from a previous generation is dropped after clearAll", () => {
    const registry = createEvidenceRegistry();
    const started = registry.generation();
    registry.clearAll(); // simulate compact/tree/session change
    assert.equal(registry.record(evidenceInput(started)), undefined);
    assert.equal(registry.size(), 0);
    assert.equal(registry.query({ workspace: "/ws", path: "src/a.ts", sessionId: "s1", branchId: "root-1", currentHash: "d".repeat(64) }).length, 0);
  });

  test("a write in the current generation still records normally", () => {
    const registry = createEvidenceRegistry();
    const id = registry.record(evidenceInput(registry.generation()));
    assert.notEqual(id, undefined);
    assert.equal(registry.size(), 1);
    // Unguarded legacy writes (no generation) keep working for callers outside the wired paths.
    const legacy = createEvidenceRegistry();
    assert.notEqual(legacy.record(evidenceInput()), undefined);
  });

  test("advanceGeneration alone also voids late writes; properties stay separate", () => {
    const registry = createEvidenceRegistry();
    const entry = evidenceInput(registry.generation());
    registry.record(entry);
    const before = registry.generation();
    registry.advanceGeneration();
    assert.equal(registry.record(evidenceInput(before)), undefined);
    // The cleared generation must not resurrect observedInTranscript: nothing is queryable.
    registry.clearAll();
    assert.equal(registry.size(), 0);
    assert.equal(registry.query({ workspace: "/ws", path: "src/a.ts", currentHash: "d".repeat(64) }).length, 0);
    assert.equal(classifySufficiency({ ...entry, observedInTranscript: undefined }, "d".repeat(64)).reusable, false);
    void hash;
  });

  test("late delivered-block and snapshot writes from a previous generation are dropped", () => {
    const delivered = createDeliveredFunctions();
    const dGen = delivered.generation();
    delivered.clearAll();
    delivered.record("/ws", "src/a.ts", { startLine: 1, endLine: 2, fingerprint: "fp", generation: dGen });
    assert.equal(delivered.lookup("/ws", "src/a.ts").length, 0);
    delivered.record("/ws", "src/a.ts", { startLine: 1, endLine: 2, fingerprint: "fp", generation: delivered.generation() });
    assert.equal(delivered.lookup("/ws", "src/a.ts").length, 1);

    const snapshots = createReadSnapshots();
    const sGen = snapshots.generation();
    snapshots.clearAll();
    snapshots.record("/ws/src/a.ts", new TextEncoder().encode("x"), "/ws", sGen);
    assert.equal(snapshots.lookup("/ws/src/a.ts", "/ws"), undefined);
    snapshots.record("/ws/src/a.ts", new TextEncoder().encode("x"), "/ws", snapshots.generation());
    assert.notEqual(snapshots.lookup("/ws/src/a.ts", "/ws"), undefined);
  });
});
