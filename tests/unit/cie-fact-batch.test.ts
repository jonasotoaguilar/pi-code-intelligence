/**
 * T19/S50/S58: fact persistence in the indexer refresh loop is batched into
 * bounded transactions instead of one transaction per file (`putFact`).
 *
 * Covers:
 * (a) transaction count: a cold refresh of N files runs at most
 *     ceil(N / CIE_FACT_BATCH_SIZE) fact-batch transactions plus the single
 *     `replaceManifest` transaction — counted by wrapping
 *     `DatabaseSync.prototype.exec` (test-only spy, no production surface).
 * (b) behaviour preserved: grammar-keyed facts persist and are retrieved,
 *     transient grammar-unavailable is still never persisted.
 * (c) manifest CAS conflict: facts flushed before the publish may remain
 *     unreferenced (documented ordering, GC-grace handles them) but the
 *     published manifest is never overwritten by the stale refresh.
 * (d) cold-build timing on a >=60-file synthetic corpus is measured and
 *     reported (console.log); no timing assertion (brittle) — the
 *     transaction-count assertion in (a) is the deterministic guard.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";

import {
  CIE_FACT_BATCH_SIZE,
  CIE_FACTS_PARSER,
  CIE_FACTS_PARSER_VERSION,
  createCieIndexManager,
  type CieIndexManager,
  type CieWorkspaceHandle,
} from "../../lib/code-intelligence/indexer.ts";
import { openManifestStore } from "../../lib/code-intelligence/manifest.ts";
import { loadDefaultAstGrepBackend } from "../../lib/pi/tools/rewrite-ast.ts";
import { sha256Hex } from "../../lib/storage/hash.ts";
import { makeTempTree, type TempTree } from "./workspace/support.ts";

const text = (v: string) => new TextEncoder().encode(v);

async function realBackend() {
  const inner = (await loadDefaultAstGrepBackend()) as unknown as {
    parse: (g: string, s: string) => unknown;
    pattern: (g: string, s: string) => unknown;
    ensureLanguage?: (g: string) => Promise<boolean>;
  } | null;
  assert.ok(inner, "@ast-grep/napi backend expected in this environment");
  const w: any = {
    parses: 0,
    parse(g: string, s: string) { w.parses++; return inner.parse(g, s); },
    pattern: (g: string, s: string) => inner.pattern(g, s),
    ...(inner.ensureLanguage ? { ensureLanguage: (g: string) => inner.ensureLanguage!(g) } : {}),
  };
  return w;
}

function tempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(join(tmpdir(), "cie-fact-batch-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function openOk(m: CieIndexManager, input: Parameters<CieIndexManager["openWorkspace"]>[0]): Promise<CieWorkspaceHandle> {
  const o = await m.openWorkspace(input);
  assert.equal(o.status, "ready");
  if (o.status !== "ready") throw new Error("unreachable");
  return o.workspace;
}

function writeCorpus(tree: TempTree, n: number): void {
  for (let i = 0; i < n; i++) {
    tree.write(`src/f${i}.ts`, `export function fn${i}(): number { return ${i}; }\nexport const v${i} = fn${i}();\n`);
  }
}

/** Counts `BEGIN IMMEDIATE` executions across all DatabaseSync instances until `stop()`. */
function countWriteTransactions(): { readonly stop: () => number } {
  const proto = DatabaseSync.prototype as unknown as { exec: (sql: string) => unknown };
  const original = proto.exec;
  let count = 0;
  proto.exec = function (this: unknown, sql: string) {
    if (typeof sql === "string" && sql.trim().toUpperCase().startsWith("BEGIN IMMEDIATE")) count++;
    return original.call(this, sql);
  };
  return {
    stop: () => {
      proto.exec = original;
      return count;
    },
  };
}

const SRC = `export function alpha(): string { return "a"; }\n`;

describe("CIE fact batching (T19, S50, S58)", () => {
  test("(a) cold refresh of N files runs bounded fact-batch transactions, not one per file", async (t) => {
    const tree = makeTempTree("cie-fact-batch-"); t.after(() => tree.cleanup());
    const n = 70;
    writeCorpus(tree, n);
    const storePath = join(tempDir(t), "cie.db");
    const backend = await realBackend();
    const m = createCieIndexManager({ storePath, backend });
    t.after(async () => { await m.close().catch(() => undefined); });
    const ws = await openOk(m, { root: tree.root, workspaceKey: "wt-batch" });
    await m.start(); // schema init outside the counted window

    const counter = countWriteTransactions();
    const started = performance.now();
    const r = await m.refreshWorkspace(ws);
    const elapsedMs = performance.now() - started;
    const beginImmediate = counter.stop();

    assert.equal(r.status, "refreshed");
    if (r.status !== "refreshed") return;
    assert.equal(r.stats.parsed, n);
    const expectedFactBatches = Math.ceil(n / CIE_FACT_BATCH_SIZE);
    // 1 BEGIN IMMEDIATE per fact batch + 1 for replaceManifest.
    assert.equal(
      beginImmediate,
      expectedFactBatches + 1,
      `expected ${expectedFactBatches} fact-batch tx + 1 manifest tx, saw ${beginImmediate} BEGIN IMMEDIATE`,
    );
    console.log(`cie-fact-batch timing: ${n} files cold refresh ${elapsedMs.toFixed(1)} ms, BEGIN IMMEDIATE=${beginImmediate}`);
  });

  test("(a2) batch bound: > CIE_FACT_BATCH_SIZE persisted facts split into ceil(N/batch) transactions", async (t) => {
    const tree = makeTempTree("cie-fact-batch2-"); t.after(() => tree.cleanup());
    const n = CIE_FACT_BATCH_SIZE + 5;
    writeCorpus(tree, n);
    const storePath = join(tempDir(t), "cie.db");
    const backend = await realBackend();
    const m = createCieIndexManager({ storePath, backend });
    t.after(async () => { await m.close().catch(() => undefined); });
    const ws = await openOk(m, { root: tree.root, workspaceKey: "wt-batch2" });
    await m.start();

    const counter = countWriteTransactions();
    const r = await m.refreshWorkspace(ws);
    const beginImmediate = counter.stop();

    assert.equal(r.status, "refreshed");
    if (r.status !== "refreshed") return;
    assert.equal(r.stats.parsed, n);
    assert.equal(beginImmediate, 2 + 1, "2 fact batches (one full, one remainder) + 1 manifest tx");
  });

  test("(b) grammar-keyed facts persist/retrieve as before; transient grammar-unavailable never persists", async (t) => {
    const treeJs = makeTempTree("cie-fact-batch-js-"); const treeTs = makeTempTree("cie-fact-batch-ts-");
    t.after(() => { treeJs.cleanup(); treeTs.cleanup(); });
    treeJs.write("src/a.js", SRC);
    treeTs.write("src/a.ts", SRC);
    const storePath = join(tempDir(t), "cie.db");
    const hash = sha256Hex(text(SRC));

    // Transient: grammar unavailable -> nothing persisted under this hash.
    const inner = await realBackend();
    const unavailable: any = {
      parse: (g: string, s: string) => inner.parse(g, s),
      pattern: (g: string, s: string) => inner.pattern(g, s),
      ensureLanguage: async () => false,
    };
    const m0 = createCieIndexManager({ storePath, backend: unavailable });
    t.after(async () => { await m0.close().catch(() => undefined); });
    const r0 = await m0.refreshWorkspace(await openOk(m0, { root: treeJs.root, workspaceKey: "wt-trans" }));
    assert.equal(r0.status, "refreshed");
    await m0.close();

    const store0 = openManifestStore({ path: storePath });
    assert.equal(store0.status, "opened"); if (store0.status !== "opened") return;
    assert.equal(store0.store.listFacts().filter((f) => f.contentHash === hash).length, 0, "grammar-unavailable must not persist");
    store0.store.close();

    // Same bytes, two grammars: JS then TS must parse separately, each keyed by its grammar.
    const b1 = await realBackend();
    const m1 = createCieIndexManager({ storePath, backend: b1 });
    t.after(async () => { await m1.close().catch(() => undefined); });
    const r1 = await m1.refreshWorkspace(await openOk(m1, { root: treeJs.root, workspaceKey: "wt-js" }));
    assert.equal(r1.status, "refreshed");
    assert.equal(b1.parses, 1, "later-installed grammar must parse the JS file");

    const b2 = await realBackend();
    const m2 = createCieIndexManager({ storePath, backend: b2 });
    t.after(async () => { await m2.close().catch(() => undefined); });
    const r2 = await m2.refreshWorkspace(await openOk(m2, { root: treeTs.root, workspaceKey: "wt-ts" }));
    assert.equal(r2.status, "refreshed");
    assert.equal(b2.parses, 1, "TS grammar must not reuse JavaScript facts for identical bytes");

    const store = openManifestStore({ path: storePath });
    assert.equal(store.status, "opened"); if (store.status !== "opened") return;
    t.after(() => store.store.close());
    const facts = store.store.listFacts().filter((f) => f.contentHash === hash);
    const grammars = [...new Set(facts.map((f) => (f.payload as any)?.grammar))].sort();
    assert.deepEqual(grammars, ["JavaScript", "TypeScript"]);
    for (const fact of facts) {
      assert.equal(fact.parser, CIE_FACTS_PARSER);
      assert.equal(fact.parserVersion, CIE_FACTS_PARSER_VERSION);
      assert.ok(fact.kind.startsWith(`syntax:${(fact.payload as any).grammar}:`), `kind carries grammar: ${fact.kind}`);
      const got = store.store.getFact({ contentHash: hash, parser: fact.parser, parserVersion: fact.parserVersion, kind: fact.kind });
      assert.equal(got.status, "found");
    }

    // Warm refresh by a fresh manager reuses stored facts (parses nothing new for these blobs).
    const b3 = await realBackend();
    const m3 = createCieIndexManager({ storePath, backend: b3 });
    t.after(async () => { await m3.close().catch(() => undefined); });
    const r3 = await m3.refreshWorkspace(await openOk(m3, { root: treeTs.root, workspaceKey: "wt-ts" }));
    assert.equal(r3.status, "refreshed");
    if (r3.status === "refreshed") assert.equal(r3.stats.reused, 1);
    assert.equal(b3.parses, 0);
  });

  test("(c) manifest CAS conflict refuses stale publish; earlier-flushed facts stay unreferenced, manifest untouched", async (t) => {
    const tree = makeTempTree("cie-fact-batch-cas-"); t.after(() => tree.cleanup());
    tree.write("src/a.ts", SRC);
    const storePath = join(tempDir(t), "cie.db");
    const inner = await realBackend();
    const otherHash = sha256Hex(text("newer"));
    let injected = false;
    const slow: any = {
      parse(g: string, s: string) {
        if (!injected) {
          injected = true;
          const other = openManifestStore({ path: storePath, busyTimeoutMs: 5000 });
          if (other.status === "opened") {
            other.store.replaceManifest("wt-cas", [{ path: "src/newer.ts", contentHash: otherHash, sizeBytes: 9 }]);
            other.store.close();
          }
        }
        return inner.parse(g, s);
      },
      pattern: (g: string, s: string) => inner.pattern(g, s),
      ...(inner.ensureLanguage ? { ensureLanguage: (g: string) => inner.ensureLanguage!(g) } : {}),
    };
    const m = createCieIndexManager({ storePath, backend: slow });
    t.after(async () => { await m.close().catch(() => undefined); });
    const r = await m.refreshWorkspace(await openOk(m, { root: tree.root, workspaceKey: "wt-cas" }));
    assert.equal(r.status, "unavailable");
    if (r.status === "unavailable") assert.equal(r.reason, "manifest-conflict");

    const store = openManifestStore({ path: storePath });
    assert.equal(store.status, "opened"); if (store.status !== "opened") return;
    t.after(() => store.store.close());
    const man = store.store.readManifest("wt-cas");
    assert.equal(man.status, "found");
    if (man.status === "found") {
      assert.deepEqual(man.manifest.entries.map((e) => e.path), ["src/newer.ts"], "stale refresh must not overwrite the newer manifest");
    }
    // Documented ordering: facts are flushed in their own transactions BEFORE
    // the manifest publish (same as the old per-file putFact behaviour), so a
    // refused publish can leave unreferenced facts behind. They are inert
    // content-addressed cache rows, removed by pruneUnreferencedFacts after
    // its grace period; they never make the manifest incorrect.
    const hash = sha256Hex(text(SRC));
    const orphaned = store.store.listFacts().filter((f) => f.contentHash === hash);
    assert.equal(orphaned.length, 1, "batched fact flush before CAS publish leaves the fact stored but unreferenced");
    assert.deepEqual(store.store.pruneUnreferencedFacts(), { status: "pruned", deleted: 0 }, "grace period protects the fresh orphan from GC");
  });

  test("(store) putFactsBatch persists many facts in one call with per-item invalid results preserved", async (t) => {
    const storePath = join(tempDir(t), "cie.db");
    const opened = openManifestStore({ path: storePath });
    assert.equal(opened.status, "opened"); if (opened.status !== "opened") return;
    t.after(() => opened.store.close());
    const store = opened.store;
    const h = (s: string) => sha256Hex(text(s));
    const circular: Record<string, unknown> = {}; circular["self"] = circular;
    const results = store.putFactsBatch([
      { contentHash: h("one"), parser: "p", parserVersion: "v1", payload: { n: 1 } },
      { contentHash: "not-a-hash", parser: "p", parserVersion: "v1", payload: 2 },
      { contentHash: h("two"), parser: "p", parserVersion: "v1", kind: "imports", payload: [2] },
      { contentHash: h("three"), parser: "p", parserVersion: "v1", payload: circular },
    ]);
    assert.deepEqual(results.map((r) => r.status), ["stored", "invalid", "stored", "invalid"]);
    assert.equal(store.getFact({ contentHash: h("one"), parser: "p", parserVersion: "v1" }).status, "found");
    assert.deepEqual(
      (store.getFact({ contentHash: h("two"), parser: "p", parserVersion: "v1", kind: "imports" }) as any).fact?.payload,
      [2],
    );
    assert.equal(store.countFacts(), 2, "invalid batch items must not be stored and must not abort valid ones");
  });
});
