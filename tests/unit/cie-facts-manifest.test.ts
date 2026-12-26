import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { createCieIndexManager, type CieIndexManager, type CieWorkspaceHandle } from "../../lib/code-intelligence/indexer.ts";
import { openManifestStore, type ManifestStore } from "../../lib/code-intelligence/manifest.ts";
import { sha256Hex } from "../../lib/storage/hash.ts";
import { openDatabase } from "../../lib/storage/sqlite/database.ts";
import { migrate, type Migration } from "../../lib/storage/sqlite/migrations.ts";
import { loadDefaultAstGrepBackend } from "../../lib/pi/tools/rewrite-ast.ts";
import { makeTempTree } from "./workspace/support.ts";

const text = (v: string) => new TextEncoder().encode(v);
const HASH_A = sha256Hex(text("alpha"));
const HASH_B = sha256Hex(text("beta"));
const HASH_C = sha256Hex(text("gamma"));

// ---------- helpers ----------
function tempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(join(tmpdir(), "cie-t12-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function openStore(t: { after: (fn: () => void) => void }, path: string): ManifestStore {
  const opened = openManifestStore({ path, busyTimeoutMs: 5000 });
  assert.equal(opened.status, "opened");
  if (opened.status !== "opened") throw new Error("unreachable");
  t.after(() => opened.store.close());
  return opened.store;
}
async function realBackend() {
  const inner = (await loadDefaultAstGrepBackend()) as unknown as {
    parse: (g: string, s: string) => unknown; pattern: (g: string, s: string) => unknown;
    ensureLanguage?: (g: string) => Promise<boolean>;
  } | null;
  assert.ok(inner, "@ast-grep/napi backend expected");
  const w: any = {
    parses: 0,
    parse(g: string, s: string) { w.parses++; return inner.parse(g, s); },
    pattern: (g: string, s: string) => inner.pattern(g, s),
    ...(inner.ensureLanguage ? { ensureLanguage: (g: string) => inner.ensureLanguage!(g) } : {}),
  };
  return w;
}
async function openOk(m: CieIndexManager, input: Parameters<CieIndexManager["openWorkspace"]>[0]): Promise<CieWorkspaceHandle> {
  const o = await m.openWorkspace(input);
  assert.equal(o.status, "ready");
  if (o.status !== "ready") throw new Error("unreachable");
  return o.workspace;
}
const SRC = `export function alpha(): string { return "a"; }\n`;

// ---------- F05 ----------
test("F05 same bytes as .js then .ts do not share syntax facts", async (t) => {
  const wt1 = makeTempTree("cie-t12-js-"); const wt2 = makeTempTree("cie-t12-ts-");
  const storeDir = tempDir(t); const storePath = join(storeDir, "cie.db");
  t.after(() => { wt1.cleanup(); wt2.cleanup(); });
  wt1.write("src/a.js", SRC); wt2.write("src/a.ts", SRC);
  const b1 = await realBackend();
  const m1 = createCieIndexManager({ storePath, backend: b1 });
  t.after(async () => { await m1.close().catch(() => undefined); });
  const r1 = await m1.refreshWorkspace(await openOk(m1, { root: wt1.root, workspaceKey: "wt-js" }));
  assert.equal(r1.status, "refreshed");
  const b2 = await realBackend();
  const m2 = createCieIndexManager({ storePath, backend: b2 });
  t.after(async () => { await m2.close().catch(() => undefined); });
  const r2 = await m2.refreshWorkspace(await openOk(m2, { root: wt2.root, workspaceKey: "wt-ts" }));
  assert.equal(r2.status, "refreshed");
  assert.equal(b2.parses, 1, "TS grammar must reparse, not reuse JavaScript facts for identical bytes");
  const store = openStore(t, storePath);
  const facts = store.listFacts().filter((f) => f.contentHash === sha256Hex(text(SRC)));
  const grammars = new Set(facts.map((f) => (f.payload as any)?.grammar));
  assert.deepEqual([...grammars].sort(), ["JavaScript", "TypeScript"]);
});

test("F05 transient grammar-unavailable is not persisted; later-installed grammar parses", async (t) => {
  const wt = makeTempTree("cie-t12-trans-");
  const storeDir = tempDir(t); const storePath = join(storeDir, "cie.db");
  t.after(() => wt.cleanup());
  wt.write("src/a.js", SRC);
  const inner = await realBackend();
  const unavailable: any = {
    parse: (g: string, s: string) => inner.parse(g, s),
    pattern: (g: string, s: string) => inner.pattern(g, s),
    ensureLanguage: async () => false,
  };
  const m1 = createCieIndexManager({ storePath, backend: unavailable });
  t.after(async () => { await m1.close().catch(() => undefined); });
  const r1 = await m1.refreshWorkspace(await openOk(m1, { root: wt.root, workspaceKey: "wt-t" }));
  assert.equal(r1.status, "refreshed");
  const hash = sha256Hex(text(SRC));
  const store = openStore(t, storePath);
  assert.equal(store.listFacts().filter((f) => f.contentHash === hash).length, 0, "grammar-unavailable must not persist");
  const b2 = await realBackend();
  const m2 = createCieIndexManager({ storePath, backend: b2 });
  t.after(async () => { await m2.close().catch(() => undefined); });
  const r2 = await m2.refreshWorkspace(await openOk(m2, { root: wt.root, workspaceKey: "wt-t" }));
  assert.equal(r2.status, "refreshed");
  assert.equal(b2.parses, 1, "grammar installed later must be used");
});

// ---------- F09(a) consistent read ----------
test("F09a readManifest returns revision and rows from one consistent snapshot", async (t) => {
  const dir = tempDir(t); const dbPath = join(dir, "cie.db");
  const store = openStore(t, dbPath);
  store.replaceManifest("wt-1", [{ path: "src/a.ts", contentHash: HASH_A, sizeBytes: 5 }]);
  const writerPath = join(dir, "writer.mjs");
  writeFileSync(writerPath, `
    import { DatabaseSync } from "node:sqlite";
    const db = new DatabaseSync(${JSON.stringify(dbPath)});
    db.exec("PRAGMA busy_timeout=5000"); db.exec("PRAGMA journal_mode=WAL");
    const ra=${JSON.stringify(HASH_A)}, rb=${JSON.stringify(HASH_B)};
    for (;;) {
      db.exec("BEGIN IMMEDIATE");
      const rev = Number(db.prepare("SELECT revision FROM manifests WHERE workspace_key='wt-1'").get().revision);
      const next = rev + 1;
      db.prepare("DELETE FROM manifest_entries WHERE workspace_key='wt-1'").run();
      db.prepare("INSERT INTO manifest_entries VALUES ('wt-1', ?, ?, 5, NULL)").run(next % 2 ? "src/a.ts" : "src/b.ts", next % 2 ? ra : rb);
      db.prepare("UPDATE manifests SET revision=? WHERE workspace_key='wt-1'").run(next);
      db.exec("COMMIT");
    }
  `);
  const child: ChildProcess = spawn(process.execPath, [writerPath], { stdio: "ignore" });
  t.after(() => { child.kill("SIGKILL"); });
  await new Promise((r) => setTimeout(r, 200));
  // Initial revision from replaceManifest = 1 (odd => b-state after writer flips? derive from entry)
  for (let i = 0; i < 400; i++) {
    const m = store.readManifest("wt-1");
    assert.equal(m.status, "found");
    if (m.status !== "found") break;
    const isB = m.manifest.entries[0]?.path === "src/b.ts";
    // Writer: odd revision => b.ts, even => a.ts (starting rev1 replaced below may shift parity offset;
    // consistency invariant: the pair (revision parity, entry) must be one the writer wrote atomically,
    // i.e. entry hash must match parity mapping established by first observation's writer step.
    // We check via stored mapping consistency: collect mapping rev%2 -> path and require it stable.
    (globalThis as any).__map ??= {};
    const map = (globalThis as any).__map as Record<number, string>;
    const key = m.manifest.revision % 2;
    if (map[key] === undefined) map[key] = m.manifest.entries[0]!.path;
    assert.equal(m.manifest.entries[0]!.path, map[key], `inconsistent read at revision ${m.manifest.revision}`);
    assert.equal(m.manifest.entries.length, 1);
  }
  delete (globalThis as any).__map;
  child.kill("SIGKILL");
});

// ---------- F09(b) removeFile ----------
test("F09b removeFile from two connections publishes strictly increasing revisions", (t) => {
  const dir = tempDir(t); const dbPath = join(dir, "cie.db");
  const s1 = openStore(t, dbPath); const s2 = openStore(t, dbPath);
  s1.upsertFile("wt-1", { path: "src/a.ts", contentHash: HASH_A });
  s1.upsertFile("wt-1", { path: "src/b.ts", contentHash: HASH_B });
  const r1 = s1.removeFile("wt-1", "src/a.ts");
  const r2 = s2.removeFile("wt-1", "src/b.ts");
  assert.equal(r1.status, "removed"); assert.equal(r2.status, "removed");
  if (r1.status === "removed" && r2.status === "removed") assert.ok(r2.revision > r1.revision, `${r1.revision} -> ${r2.revision}`);
});

test("F09b removeFile bump is atomic w.r.t. revision changed during delete (trigger)", (t) => {
  const dir = tempDir(t); const dbPath = join(dir, "cie.db");
  const s1 = openStore(t, dbPath);
  s1.upsertFile("wt-1", { path: "src/a.ts", contentHash: HASH_A });
  const before = s1.readManifestRevision("wt-1");
  assert.equal(before.status, "found"); const rev = before.status === "found" ? before.revision : -1;
  const raw = new DatabaseSync(dbPath);
  t.after(() => raw.close());
  raw.exec(`CREATE TRIGGER bump_rev AFTER DELETE ON manifest_entries WHEN OLD.path='src/a.ts'
            BEGIN UPDATE manifests SET revision = revision + 10 WHERE workspace_key = OLD.workspace_key; END;`);
  const r = s1.removeFile("wt-1", "src/a.ts");
  assert.equal(r.status, "removed");
  if (r.status === "removed") assert.equal(r.revision, rev + 11, "trigger +10 plus remove bump +1, not stale+1");
  assert.deepEqual(s1.readManifestRevision("wt-1"), { status: "found", revision: rev + 11 });
});

// ---------- F09(c) migrations ----------
test("F09c concurrent migration does not replay when lock holder commits first", async (t) => {
  const dir = tempDir(t); const dbPath = join(dir, "db.sqlite");
  const holderPath = join(dir, "holder.mjs");
  writeFileSync(holderPath, `
    import { DatabaseSync } from "node:sqlite";
    const db = new DatabaseSync(${JSON.stringify(dbPath)});
    db.exec("PRAGMA busy_timeout=5000");
    db.exec("BEGIN IMMEDIATE");
    db.exec("CREATE TABLE alpha (id TEXT NOT NULL PRIMARY KEY)");
    db.exec("PRAGMA user_version = 1");
    console.log("locked");
    setTimeout(() => { db.exec("COMMIT"); }, 500);
  `);
  const opened = openDatabase({ path: dbPath, busyTimeoutMs: 5000 });
  assert.equal(opened.status, "opened"); if (opened.status !== "opened") return;
  t.after(() => opened.db.close());
  const child = spawn(process.execPath, [holderPath], { stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => { child.kill("SIGKILL"); });
  await new Promise<void>((resolve) => { child.stdout!.on("data", (d: Buffer) => { if (String(d).includes("locked")) resolve(); }); });
  const ALPHA: Migration = { version: 1, name: "alpha", sql: "CREATE TABLE alpha (id TEXT NOT NULL PRIMARY KEY);" };
  const res = migrate(opened.db, [ALPHA]);
  assert.deepEqual(res, { status: "migrated", from: 0, to: 1, applied: [] });
  await new Promise((r) => setTimeout(r, 700));
});

// ---------- F09(d) CAS ----------
test("F09d replaceManifest with stale expectedRevision refuses and leaves manifest unchanged", (t) => {
  const dir = tempDir(t); const store = openStore(t, join(dir, "cie.db"));
  const first = store.replaceManifest("wt-1", [{ path: "src/a.ts", contentHash: HASH_A, sizeBytes: 5 }]);
  assert.equal(first.status, "stored");
  const stale = first.status === "stored" ? first.revision - 1 : -1;
  const res = (store.replaceManifest as any)("wt-1", [{ path: "src/b.ts", contentHash: HASH_B, sizeBytes: 5 }], { expectedRevision: stale });
  assert.notEqual(res.status, "stored");
  const m = store.readManifest("wt-1");
  assert.equal(m.status, "found");
  if (m.status === "found") assert.deepEqual(m.manifest.entries.map((e) => e.path), ["src/a.ts"]);
  // Correct expected revision succeeds.
  const ok = (store.replaceManifest as any)("wt-1", [{ path: "src/b.ts", contentHash: HASH_B, sizeBytes: 5 }], { expectedRevision: first.status === "stored" ? first.revision : -1 });
  assert.equal(ok.status, "stored");
});

test("F09d stale indexer refresh does not overwrite a newer manifest", async (t) => {
  const wt = makeTempTree("cie-t12-stale-");
  const storeDir = tempDir(t); const storePath = join(storeDir, "cie.db");
  t.after(() => wt.cleanup());
  wt.write("src/a.ts", SRC);
  const inner = await realBackend();
  let injected = false;
  const slow: any = {
    parse(g: string, s: string) {
      if (!injected) {
        injected = true;
        const other = openManifestStore({ path: storePath, busyTimeoutMs: 5000 });
        if (other.status === "opened") {
          other.store.replaceManifest("wt-stale", [{ path: "src/newer.ts", contentHash: HASH_C, sizeBytes: 9 }]);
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
  const r = await m.refreshWorkspace(await openOk(m, { root: wt.root, workspaceKey: "wt-stale" }));
  assert.notEqual(r.status, "refreshed", "stale refresh must refuse to publish over newer revision");
  const store = openStore(t, storePath);
  const man = store.readManifest("wt-stale");
  assert.equal(man.status, "found");
  if (man.status === "found") assert.deepEqual(man.manifest.entries.map((e) => e.path), ["src/newer.ts"]);
});

// ---------- F10 ----------
test("F10 replaceManifest only rewrites changed rows (unchanged mtime preserved)", (t) => {
  const dir = tempDir(t); const store = openStore(t, join(dir, "cie.db"));
  store.replaceManifest("wt-1", [
    { path: "src/a.ts", contentHash: HASH_A, sizeBytes: 5, mtimeMs: 111 },
    { path: "src/b.ts", contentHash: HASH_B, sizeBytes: 5, mtimeMs: 222 },
  ]);
  store.replaceManifest("wt-1", [
    { path: "src/a.ts", contentHash: HASH_A, sizeBytes: 5, mtimeMs: 999 },
    { path: "src/b.ts", contentHash: HASH_C, sizeBytes: 5, mtimeMs: 333 },
  ]);
  const m = store.readManifest("wt-1");
  assert.equal(m.status, "found");
  if (m.status === "found") {
    assert.equal(m.manifest.entries.find((e) => e.path === "src/a.ts")?.mtimeMs, 111, "unchanged row must not be rewritten");
    assert.equal(m.manifest.entries.find((e) => e.path === "src/b.ts")?.mtimeMs, 333);
    assert.equal(m.manifest.entries.find((e) => e.path === "src/b.ts")?.contentHash, HASH_C);
  }
});

test("F10 GC keeps freshly written unpublished fact; prunes old unreferenced fact", (t) => {
  const dir = tempDir(t); const dbPath = join(dir, "cie.db");
  const store = openStore(t, dbPath);
  store.putFact({ contentHash: HASH_A, parser: "p", parserVersion: "v1", payload: 1 });
  assert.deepEqual(store.pruneUnreferencedFacts(), { status: "pruned", deleted: 0 });
  assert.equal(store.getFact({ contentHash: HASH_A, parser: "p", parserVersion: "v1" }).status, "found");
  // Age it beyond grace via raw update, then prune removes it.
  const raw = new DatabaseSync(dbPath); t.after(() => raw.close());
  raw.prepare("UPDATE blob_facts SET created_at = ?").run(new Date(Date.now() - 24 * 3600_000).toISOString());
  assert.deepEqual(store.pruneUnreferencedFacts(), { status: "pruned", deleted: 1 });
});
