/**
 * ADR-0018 T3 persistence (provider): comment facts extracted cold are
 * stored in the existing blob_facts via CieIndexManager and reused warm
 * across new provider/manager/session/worktrees without re-extraction;
 * corrupt/wrong-tier/oversize fall back honestly with named gaps; gate-off
 * writes nothing and stays byte-identical.
 */
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { describe, test } from "node:test";

import type { EvidenceOutcome } from "../../../contracts/evidence.ts";
import {
  CIE_COMMENT_FACTS_PARSER,
  createCieIndexManager,
  type CieIndexManager,
} from "../../../lib/code-intelligence/indexer.ts";
import { openManifestStore } from "../../../lib/code-intelligence/manifest.ts";
import { createCodeIntelligenceProvider } from "../../../lib/providers/code-intelligence.ts";
import { contextFor, makeTempTree, sha256Hex, type TempTree } from "../workspace/support.ts";

const AUTH = [
  "/**",
  " * Validates session tokens before refresh and checks expiry.",
  " * @param token raw bearer token",
  " */",
  "export function validateSessionToken(token: string): boolean {",
  "  // TODO: replace regex expiry check GH-12",
  "  return token.length > 0;",
  "}",
  "",
].join("\n");
const TERM = "validates session tokens before refresh expiry";

interface CountingManager {
  readonly manager: CieIndexManager;
  readonly counts: { get: number; found: number; store: number; stored: number };
}

function countingManager(storePath: string, options: { maxPayloadBytes?: number } = {}): CountingManager {
  const manager = createCieIndexManager({
    storePath,
    ...(options.maxPayloadBytes !== undefined ? { maxPayloadBytes: options.maxPayloadBytes } : {}),
  });
  const counts = { get: 0, found: 0, store: 0, stored: 0 };
  const origGet = manager.getStoredCommentFacts.bind(manager);
  const origStore = manager.storeCommentFacts.bind(manager);
  manager.getStoredCommentFacts = (input) => {
    counts.get += 1;
    const hit = origGet(input);
    if (hit.status === "found") counts.found += 1;
    return hit;
  };
  manager.storeCommentFacts = (input) => {
    counts.store += 1;
    const result = origStore(input);
    if (result.status === "stored") counts.stored += 1;
    return result;
  };
  return { manager, counts };
}

function fixture(): TempTree {
  const tree = makeTempTree();
  tree.write("package.json", JSON.stringify({ name: "demo", type: "module" }));
  tree.write("src/auth.ts", AUTH);
  return tree;
}

function itemsOf(outcome: EvidenceOutcome): readonly Record<string, unknown>[] {
  assert.ok("value" in outcome, JSON.stringify(outcome).slice(0, 400));
  return (outcome as { value: { items: readonly Record<string, unknown>[] } }).value.items;
}

function limitsOf(outcome: EvidenceOutcome): readonly string[] {
  const value = outcome as { limits?: readonly string[]; value?: { limits?: readonly string[] } };
  return value.limits ?? value.value?.limits ?? [];
}

describe("comment fact persistence (provider)", () => {
  test("cold extraction stores facts; warm new session reuses them without re-extraction or re-store", async () => {
    const tree = fixture();
    const storeTree = makeTempTree();
    const storePath = join(storeTree.root, "cie.db");
    try {
      const cold = countingManager(storePath);
      const p1 = createCodeIntelligenceProvider({ fieldedLexical: true, indexManager: cold.manager });
      try {
        const out = await p1.search(contextFor(tree.root), { term: TERM });
        assert.ok(itemsOf(out).some((i) => i["name"] === "validateSessionToken"), JSON.stringify(itemsOf(out)));
        assert.ok(cold.counts.get >= 1, "cold build looked up stored comment facts");
        assert.ok(cold.counts.stored >= 1, `cold build stored extracted facts, got ${JSON.stringify(cold.counts)}`);
      } finally { await p1.close(); await cold.manager.close(); }

      const warm = countingManager(storePath);
      const p2 = createCodeIntelligenceProvider({ fieldedLexical: true, indexManager: warm.manager });
      try {
        const out = await p2.search(contextFor(tree.root), { term: TERM });
        assert.ok(itemsOf(out).some((i) => i["name"] === "validateSessionToken"), JSON.stringify(itemsOf(out)));
        assert.ok(warm.counts.found >= 1, `warm build served stored facts, got ${JSON.stringify(warm.counts)}`);
        assert.equal(warm.counts.store, 0, "warm reuse performs no extraction/store");
      } finally { await p2.close(); await warm.manager.close(); }

      // Cross-worktree: same bytes at a different relative path rebind.
      const tree2 = makeTempTree();
      try {
        tree2.write("package.json", JSON.stringify({ name: "demo2", type: "module" }));
        tree2.write("lib/renamed-auth.ts", AUTH);
        const warm2 = countingManager(storePath);
        const p3 = createCodeIntelligenceProvider({ fieldedLexical: true, indexManager: warm2.manager });
        try {
          const out = await p3.search(contextFor(tree2.root), { term: TERM });
          const hit = itemsOf(out).find((i) => i["name"] === "validateSessionToken");
          assert.ok(hit, JSON.stringify(itemsOf(out)));
          const refs = hit["refs"] as readonly Record<string, unknown>[];
          assert.equal(refs[0]?.["relativePath"], "lib/renamed-auth.ts");
          assert.equal(refs[0]?.["contentHash"], sha256Hex(AUTH));
          assert.equal(warm2.counts.store, 0, "cross-worktree reuse without re-extraction");
        } finally { await p3.close(); await warm2.manager.close(); }
      } finally { tree2.cleanup(); }
    } finally { tree.cleanup(); storeTree.cleanup(); }
  });

  test("gate-off with a manager writes no comment facts and output is byte-identical to no-manager", async () => {
    const tree = fixture();
    const storeTree = makeTempTree();
    const storePath = join(storeTree.root, "cie.db");
    try {
      const counted = countingManager(storePath);
      const off = createCodeIntelligenceProvider({ fieldedLexical: false, indexManager: counted.manager });
      const plain = createCodeIntelligenceProvider();
      try {
        for (const term of ["validateSessionToken", TERM]) {
          const a = await off.search(contextFor(tree.root), { term });
          const b = await plain.search(contextFor(tree.root), { term });
          assert.equal(JSON.stringify(a), JSON.stringify(b), `gate-off parity for ${term}`);
        }
        assert.equal(counted.counts.get, 0, "gate-off performs no comment-fact lookup");
        assert.equal(counted.counts.store, 0, "gate-off performs no comment-fact write");
      } finally { await off.close(); await plain.close(); await counted.manager.close(); }
      const opened = openManifestStore({ path: storePath });
      assert.equal(opened.status, "opened");
      if (opened.status === "opened") {
        try {
          const rows = opened.store.listFacts().filter((f) => f.parser === CIE_COMMENT_FACTS_PARSER);
          assert.equal(rows.length, 0, "gate-off wrote no cie-comments rows");
        } finally { opened.store.close(); }
      }
    } finally { tree.cleanup(); storeTree.cleanup(); }
  });

  test("gate-on without a manager keeps in-memory behaviour and names no persistence gaps", async () => {
    const tree = fixture();
    const provider = createCodeIntelligenceProvider({ fieldedLexical: true });
    try {
      const out = await provider.search(contextFor(tree.root), { term: TERM });
      assert.ok(itemsOf(out).some((i) => i["name"] === "validateSessionToken"));
      assert.ok(!limitsOf(out).some((l) => l.startsWith("comment-fact-")), JSON.stringify(limitsOf(out)));
    } finally { tree.cleanup(); await provider.close(); }
  });

  test("corrupt stored JSON and wrong-tier payloads fall back with named gaps, re-extract and overwrite", async () => {
    const tree = fixture();
    const storeTree = makeTempTree();
    const storePath = join(storeTree.root, "cie.db");
    try {
      // Cold build stores good facts.
      const cold = countingManager(storePath);
      const p1 = createCodeIntelligenceProvider({ fieldedLexical: true, indexManager: cold.manager });
      try {
        await p1.search(contextFor(tree.root), { term: TERM });
      } finally { await p1.close(); await cold.manager.close(); }

      // Corrupt the JSON payload itself.
      const db = new DatabaseSync(storePath);
      db.prepare("UPDATE blob_facts SET payload_json = '{' WHERE parser = ?").run(CIE_COMMENT_FACTS_PARSER);
      db.close();

      const repair = countingManager(storePath);
      const p2 = createCodeIntelligenceProvider({ fieldedLexical: true, indexManager: repair.manager });
      try {
        const out = await p2.search(contextFor(tree.root), { term: TERM });
        assert.ok(itemsOf(out).some((i) => i["name"] === "validateSessionToken"), "re-extraction recovers facts");
        assert.ok(limitsOf(out).some((l) => l.includes("comment-fact-unusable:src/auth.ts")), JSON.stringify(limitsOf(out)));
        assert.ok(repair.counts.stored >= 1, "corrupt row overwritten with fresh facts");
      } finally { await p2.close(); await repair.manager.close(); }

      // Wrong tier inside an otherwise well-formed payload.
      const opened = openManifestStore({ path: storePath });
      assert.equal(opened.status, "opened");
      if (opened.status !== "opened") return;
      const rows = opened.store.listFacts({ contentHash: sha256Hex(AUTH) }).filter((f) => f.parser === CIE_COMMENT_FACTS_PARSER);
      assert.ok(rows.length >= 1);
      for (const row of rows) {
        const payload = row.payload as { facts: Record<string, unknown>[] };
        const tampered = { ...payload, facts: payload.facts.map((f, i) => i === 0 ? { ...f, tier: "textual-partial" } : f) };
        assert.equal(opened.store.putFact({ contentHash: row.contentHash, parser: row.parser, parserVersion: row.parserVersion, kind: row.kind, payload: tampered }).status, "stored");
      }
      opened.store.close();

      const repair2 = countingManager(storePath);
      const p3 = createCodeIntelligenceProvider({ fieldedLexical: true, indexManager: repair2.manager });
      try {
        const out = await p3.search(contextFor(tree.root), { term: TERM });
        assert.ok(itemsOf(out).some((i) => i["name"] === "validateSessionToken"), "wrong-tier re-extraction recovers");
        assert.ok(limitsOf(out).some((l) => l.includes("comment-fact-unusable:src/auth.ts")), JSON.stringify(limitsOf(out)));
      } finally { await p3.close(); await repair2.manager.close(); }

      // Overwritten rows now serve warm with no store writes.
      const warm = countingManager(storePath);
      const p4 = createCodeIntelligenceProvider({ fieldedLexical: true, indexManager: warm.manager });
      try {
        const out = await p4.search(contextFor(tree.root), { term: TERM });
        assert.ok(itemsOf(out).some((i) => i["name"] === "validateSessionToken"));
        assert.equal(warm.counts.store, 0);
      } finally { await p4.close(); await warm.manager.close(); }
    } finally { tree.cleanup(); storeTree.cleanup(); }
  });

  test("oversized comment payloads are named not-cached gaps and answers still come from fresh extraction", async () => {
    const tree = fixture();
    const storeTree = makeTempTree();
    const storePath = join(storeTree.root, "cie.db");
    try {
      const tiny = countingManager(storePath, { maxPayloadBytes: 128 });
      const p1 = createCodeIntelligenceProvider({ fieldedLexical: true, indexManager: tiny.manager });
      try {
        const out = await p1.search(contextFor(tree.root), { term: TERM });
        assert.ok(itemsOf(out).some((i) => i["name"] === "validateSessionToken"), "in-memory facts still answer");
        assert.ok(
          limitsOf(out).some((l) => l.includes("comment-fact-not-cached:src/auth.ts:payload-too-large")),
          JSON.stringify(limitsOf(out)),
        );
      } finally { await p1.close(); await tiny.manager.close(); }
    } finally { tree.cleanup(); storeTree.cleanup(); }
  });
});
