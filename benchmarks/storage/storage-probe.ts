/**
 * Storage/indexing probe (T19, S56/S58): measures the CURRENT storage code
 * (ManifestStore in lib/code-intelligence/manifest.ts over node:sqlite WAL,
 * plus the CIE indexer fact/manifest persistence paths) instead of
 * migrating anything. Offline, temp dirs only, cleans up after itself.
 *
 * Run:  node benchmarks/storage/storage-probe.ts [--json] [--synthetic=N]
 *       [--no-repo] [--repo-root=DIR]
 *
 * Statement counting honesty: ManifestStore owns its DatabaseSync privately,
 * so its internal SQL statements cannot be wrapped without changing
 * production code. This probe therefore reports (a) exact store API call
 * counts, (b) a lower-bound statement estimate derived from the code paths
 * in manifest.ts, and (c) exact statement counts for the raw comparison
 * databases it creates itself (single-transaction batch, FTS5), where a
 * counting wrapper is possible.
 */
import { readdirSync, statSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

import { createCieIndexManager } from "../../lib/code-intelligence/indexer.ts";
import {
  openManifestStore,
  type ManifestEntryInput,
  type ManifestStore,
} from "../../lib/code-intelligence/manifest.ts";
import { sha256Hex } from "../../lib/storage/hash.ts";

// ---------------------------------------------------------------- helpers
const nowMs = (): number => performance.now();
const round3 = (v: number): number => Math.round(v * 1000) / 1000;
const MB = 1024 * 1024;

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return Number.NaN;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx] ?? Number.NaN;
}
function latencyStats(samplesMs: readonly number[]): { n: number; p50: number; p95: number; max: number; mean: number } {
  const sorted = [...samplesMs].sort((a, b) => a - b);
  const sum = sorted.reduce((a, b) => a + b, 0);
  return {
    n: sorted.length,
    p50: round3(percentile(sorted, 50)),
    p95: round3(percentile(sorted, 95)),
    max: round3(sorted[sorted.length - 1] ?? Number.NaN),
    mean: sorted.length ? round3(sum / sorted.length) : Number.NaN,
  };
}
/** Deterministic LCG word stream so corpora are reproducible across runs. */
function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}
const WORDS = [
  "manifest", "revision", "contentHash", "storageProbe", "indexer", "snapshot",
  "workspace", "factStore", "walCheckpoint", "eventLoop", "tokenizer", "parser",
  "grammar", "symbol", "relation", "freshness", "worktree", "queryPlan",
] as const;

export interface CorpusDoc { readonly path: string; readonly text: string; readonly bytes: number }
export interface CorpusMeasurement {
  readonly label: string;
  readonly fileCount: number;
  readonly totalBytes: number;
  readonly coldBuildMs: number;
  readonly warmReopenReadMs: number;
  readonly manifestNoChange: { readonly ms: number; readonly revisionBefore: number; readonly revisionAfter: number; readonly rowsWritten: number };
  readonly manifestOneChange: { readonly ms: number; readonly revisionBefore: number; readonly revisionAfter: number; readonly rowsWritten: number; readonly unchangedRowsRewritten: number };
  readonly facts: {
    readonly perFileWriteMs: number; readonly perFileLookupMs: number;
    readonly totalWriteMs: number; readonly apiCalls: number; readonly count: number;
  };
  readonly latency: {
    readonly manifestRead: ReturnType<typeof latencyStats>;
    readonly factLookup: ReturnType<typeof latencyStats>;
  };
  readonly storage: {
    readonly dbBytes: number; readonly walBytesBeforeCheckpoint: number;
    readonly walBytesAfterCheckpoint: number; readonly checkpointMs: number;
    readonly journalMode: string;
  };
  readonly comparison: {
    readonly singleTxBatchFactsMs: number; readonly singleTxBatchManifestMs: number;
    readonly rawStatements: number;
  };
}
export interface StorageProbeReport {
  readonly generatedAt: string;
  readonly nodeVersion: string;
  readonly sqliteVersion: string;
  readonly synthetic: {
    readonly fileCount: number; readonly totalBytes: number;
    readonly indexer: {
      readonly available: boolean; readonly note?: string;
      readonly coldMs?: number; readonly warmMs?: number; readonly oneModifiedMs?: number;
      readonly coldParsed?: number; readonly warmParsed?: number; readonly oneModifiedParsed?: number;
      readonly coldEventLoopMaxMs?: number; readonly coldEventLoopP95Ms?: number;
    };
    readonly corpus: CorpusMeasurement;
  };
  readonly repoCorpus: CorpusMeasurement | { readonly skipped: true; readonly reason: string };
  readonly eventLoop: { readonly p95Ms: number; readonly maxMs: number; readonly meanMs: number };
  readonly memory: { readonly rssBeforeMb: number; readonly rssPeakMb: number; readonly rssAfterMb: number; readonly peakDeltaMb: number };
  readonly fts5: {
    readonly available: boolean; readonly skippedReason?: string;
    readonly buildMs?: number; readonly dbBytes?: number; readonly statementCount?: number;
    readonly queryLatency?: ReturnType<typeof latencyStats>; readonly resultCount?: number;
  };
  readonly statementsNote: string;
  readonly scratchDirsRemoved: true;
}

export interface StorageProbeOptions {
  readonly syntheticFileCount?: number;
  readonly includeRepo?: boolean;
  readonly repoRoot?: string;
  readonly repoMaxFiles?: number;
  readonly iterations?: number;
}

function syntheticDocs(fileCount: number): CorpusDoc[] {
  const rnd = makeRng(0xc0ffee);
  const docs: CorpusDoc[] = [];
  for (let i = 0; i < fileCount; i++) {
    const lines: string[] = [
      `// synthetic module ${i} storageprobeunicorn${i % 7 === 0 ? " rareterm" : ""}`,
      `export const module${i}Value = ${i};`,
    ];
    for (let j = 0; j < 24; j++) {
      const words = Array.from({ length: 8 }, () => WORDS[Math.floor(rnd() * WORDS.length)]).join(" ");
      lines.push(`export function fn${i}_${j}(): string { return "${words}"; }`);
    }
    const text = lines.join("\n") + "\n";
    docs.push({ path: `src/module-${String(i).padStart(3, "0")}.ts`, text, bytes: Buffer.byteLength(text) });
  }
  return docs;
}

async function repoDocs(repoRoot: string, maxFiles: number): Promise<CorpusDoc[]> {
  const roots = ["lib", "contracts", "extensions", "tests", "scripts"];
  const found: string[] = [];
  const walk = (dir: string): void => {
    let names: string[];
    try { names = readdirSync(dir); } catch { return; }
    for (const name of names.sort()) {
      if (name === "node_modules" || name === ".git" || name.startsWith(".")) continue;
      const full = join(dir, name);
      let st;
      try { st = statSync(full); } catch { continue; }
      if (st.isDirectory()) walk(full);
      else if (st.isFile() && name.endsWith(".ts") && st.size <= 512 * 1024) found.push(full);
    }
  };
  for (const r of roots) walk(join(repoRoot, r));
  found.sort();
  const docs: CorpusDoc[] = [];
  for (const full of found.slice(0, maxFiles)) {
    const text = await readFile(full, "utf8");
    docs.push({
      path: relative(repoRoot, full).split(sep).join("/"),
      text,
      bytes: Buffer.byteLength(text),
    });
  }
  return docs;
}

function entriesOf(docs: readonly CorpusDoc[], hashes: ReadonlyMap<string, string>): ManifestEntryInput[] {
  return docs.map((d) => ({ path: d.path, contentHash: hashes.get(d.path) ?? "", sizeBytes: d.bytes, mtimeMs: 1000 }));
}
function openStoreAt(path: string): ManifestStore {
  const opened = openManifestStore({ path, busyTimeoutMs: 5000 });
  if (opened.status !== "opened") throw new Error(`manifest store unavailable at ${path}: ${opened.reason}`);
  return opened.store;
}
function fileSize(path: string): number {
  try { return statSync(path).size; } catch { return 0; }
}

/** Counting wrapper over a raw DatabaseSync (comparison DBs only). */
class CountingDb {
  statements = 0;
  readonly db: DatabaseSync;
  constructor(db: DatabaseSync) { this.db = db; }
  exec(sql: string): void { this.statements++; this.db.exec(sql); }
  prepare(sql: string) {
    this.statements++;
    const stmt = this.db.prepare(sql);
    const self = this;
    return {
      run(...args: unknown[]) { self.statements++; return stmt.run(...(args as never[])); },
      get(...args: unknown[]) { self.statements++; return stmt.get(...(args as never[])); },
      all(...args: unknown[]) { self.statements++; return stmt.all(...(args as never[])); },
    };
  }
}

async function measureCorpus(
  label: string,
  docs: readonly CorpusDoc[],
  dir: string,
  iterations: number,
): Promise<CorpusMeasurement> {
  const hashes = new Map(docs.map((d) => [d.path, sha256Hex(new TextEncoder().encode(d.text))]));
  const entries = entriesOf(docs, hashes);
  const dbPath = join(dir, `${label}.db`);
  let apiCalls = 0;

  // --- cold build: fresh DB, putFact per file + initial replaceManifest.
  let store = openStoreAt(dbPath);
  const tCold = nowMs();
  let factWriteTotal = 0;
  for (const d of docs) {
    const t0 = nowMs();
    const r = store.putFact({
      contentHash: hashes.get(d.path) ?? "",
      parser: "storage-probe", parserVersion: "v1", kind: "facts",
      payload: { path: d.path, symbols: [d.path], size: d.bytes },
    });
    apiCalls++;
    factWriteTotal += nowMs() - t0;
    if (r.status !== "stored") throw new Error(`putFact failed for ${d.path}`);
  }
  const putManifest = store.replaceManifest(label, entries);
  apiCalls++;
  const coldBuildMs = nowMs() - tCold;
  if (putManifest.status !== "stored") throw new Error("initial replaceManifest failed");
  const revision1 = putManifest.revision;

  // --- no-change manifest write: identical entries (bogus mtimes must be ignored).
  const bogusMtime = entries.map((e) => ({ ...e, mtimeMs: 999_999 }));
  const tNoChange = nowMs();
  const noChange = store.replaceManifest(label, bogusMtime);
  apiCalls++;
  const noChangeMs = nowMs() - tNoChange;
  if (noChange.status !== "stored") throw new Error("no-change replaceManifest failed");

  // --- one-change: mutate one entry's hash/size/mtime; others carry bogus mtimes.
  // Proof of "only changed rows written": unchanged rows keep mtimeMs=1000
  // (replaceManifest skips them); the changed row takes the new mtime.
  const changedIdx = 0;
  const changedDoc = docs[changedIdx];
  if (!changedDoc) throw new Error("empty corpus");
  const changedHash = sha256Hex(new TextEncoder().encode(changedDoc.text + "\n//changed"));
  const oneChangeEntries = bogusMtime.map((e, i) =>
    i === changedIdx ? { ...e, contentHash: changedHash, sizeBytes: e.sizeBytes ?? 0, mtimeMs: 4242 } : e);
  const tOne = nowMs();
  const oneChange = store.replaceManifest(label, oneChangeEntries);
  apiCalls++;
  const oneChangeMs = nowMs() - tOne;
  if (oneChange.status !== "stored") throw new Error("one-change replaceManifest failed");

  const afterOne = store.readManifest(label);
  apiCalls++;
  if (afterOne.status !== "found") throw new Error("readManifest after one-change failed");
  let unchangedRewritten = 0;
  for (const e of afterOne.manifest.entries) {
    if (e.path !== changedDoc.path && e.mtimeMs !== 1000) unchangedRewritten++;
  }

  // --- fact lookup latency + per-file lookup cost.
  const lookupSamples: number[] = [];
  let factLookupTotal = 0;
  for (let i = 0; i < iterations; i++) {
    const d = docs[i % docs.length];
    if (!d) break;
    const t0 = nowMs();
    const got = store.getFact({ contentHash: hashes.get(d.path) ?? "", parser: "storage-probe", parserVersion: "v1", kind: "facts" });
    const dt = nowMs() - t0;
    lookupSamples.push(dt);
    factLookupTotal += dt;
    apiCalls++;
    if (got.status !== "found") throw new Error(`getFact miss for ${d.path}`);
  }

  // --- warm manifest read latency.
  const readSamples: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const t0 = nowMs();
    const m = store.readManifest(label);
    readSamples.push(nowMs() - t0);
    apiCalls++;
    if (m.status !== "found") throw new Error("warm readManifest failed");
  }
  const journalMode = (() => {
    try {
      const raw = new DatabaseSync(dbPath, { readOnly: true });
      const row = raw.prepare("PRAGMA journal_mode").get() as Record<string, unknown> | undefined;
      raw.close();
      return String(row?.journal_mode ?? "unknown");
    } catch { return "unknown"; }
  })();
  const dbBytesBeforeClose = fileSize(dbPath);
  // Capture WAL size BEFORE close: closing the last connection checkpoints
  // and removes the -wal file, which would hide the pre-checkpoint size.
  const walBeforeClose = fileSize(`${dbPath}-wal`);
  store.close();

  // --- warm reopen timing (fresh connection to the same DB file).
  const tWarm = nowMs();
  store = openStoreAt(dbPath);
  const warmRead = store.readManifest(label);
  apiCalls++;
  const warmReopenReadMs = nowMs() - tWarm;
  if (warmRead.status !== "found") throw new Error("warm reopen read failed");
  store.close();

  // --- DB / WAL sizes and checkpoint.
  const walBefore = walBeforeClose;
  const tCkpt = nowMs();
  const raw = new DatabaseSync(dbPath);
  raw.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  raw.close();
  const checkpointMs = nowMs() - tCkpt;
  const walAfter = fileSize(`${dbPath}-wal`);
  const dbBytes = fileSize(dbPath) || dbBytesBeforeClose;

  // --- comparison (a): same facts + manifest through ONE raw transaction.
  const cmp = new CountingDb(new DatabaseSync(join(dir, `${label}-batch.db`)));
  cmp.exec("PRAGMA journal_mode=WAL");
  cmp.exec("BEGIN IMMEDIATE");
  cmp.exec(`CREATE TABLE blob_facts (content_hash TEXT, parser TEXT, parser_version TEXT, kind TEXT, payload_json TEXT, created_at TEXT, PRIMARY KEY (content_hash, parser, parser_version, kind))`);
  cmp.exec(`CREATE TABLE manifests (workspace_key TEXT PRIMARY KEY, revision INTEGER, updated_at TEXT)`);
  cmp.exec(`CREATE TABLE manifest_entries (workspace_key TEXT, path TEXT, content_hash TEXT, size_bytes INTEGER, mtime_ms REAL, PRIMARY KEY (workspace_key, path))`);
  const tBatchFacts = nowMs();
  const insFact = cmp.prepare(`INSERT INTO blob_facts VALUES (?,?,?,?,?,?)`);
  for (const d of docs) {
    insFact.run(hashes.get(d.path) ?? "", "storage-probe", "v1", "facts",
      JSON.stringify({ path: d.path, symbols: [d.path], size: d.bytes }), new Date(0).toISOString());
  }
  const batchFactsMs = nowMs() - tBatchFacts;
  const tBatchManifest = nowMs();
  cmp.prepare(`INSERT INTO manifests VALUES (?,?,?)`).run(label, 1, new Date(0).toISOString());
  const insEntry = cmp.prepare(`INSERT INTO manifest_entries VALUES (?,?,?,?,?)`);
  for (const e of entries) insEntry.run(label, e.path, e.contentHash, e.sizeBytes ?? null, e.mtimeMs ?? null);
  cmp.exec("COMMIT");
  const batchManifestMs = nowMs() - tBatchManifest;
  const rawStatements = cmp.statements;
  cmp.db.close();

  return {
    label,
    fileCount: docs.length,
    totalBytes: docs.reduce((a, d) => a + d.bytes, 0),
    coldBuildMs: round3(coldBuildMs),
    warmReopenReadMs: round3(warmReopenReadMs),
    manifestNoChange: {
      ms: round3(noChangeMs), revisionBefore: revision1, revisionAfter: noChange.revision,
      rowsWritten: noChange.revision === revision1 ? 0 : docs.length,
    },
    manifestOneChange: {
      ms: round3(oneChangeMs), revisionBefore: noChange.revision, revisionAfter: oneChange.revision,
      rowsWritten: oneChange.revision === noChange.revision ? 0 : 1,
      unchangedRowsRewritten: unchangedRewritten,
    },
    facts: {
      perFileWriteMs: round3(docs.length ? factWriteTotal / docs.length : 0),
      perFileLookupMs: round3(docs.length ? factLookupTotal / lookupSamples.length : 0),
      totalWriteMs: round3(factWriteTotal),
      apiCalls,
      count: docs.length,
    },
    latency: {
      manifestRead: latencyStats(readSamples),
      factLookup: latencyStats(lookupSamples),
    },
    storage: {
      dbBytes,
      walBytesBeforeCheckpoint: walBefore,
      walBytesAfterCheckpoint: walAfter,
      checkpointMs: round3(checkpointMs),
      journalMode,
    },
    comparison: {
      singleTxBatchFactsMs: round3(batchFactsMs),
      singleTxBatchManifestMs: round3(batchManifestMs),
      rawStatements,
    },
  };
}

/** Indexer cold/warm/one-modified build on the synthetic workspace. */
async function measureIndexer(
  docs: readonly CorpusDoc[],
  dir: string,
  monitor: { rssPeak: () => number },
): Promise<StorageProbeReport["synthetic"]["indexer"]> {
  const wsDir = join(dir, "ws");
  const { mkdir } = await import("node:fs/promises");
  await mkdir(join(wsDir, "src"), { recursive: true });
  for (const d of docs) await writeFile(join(wsDir, d.path), d.text, "utf8");
  const storePath = join(dir, "indexer.db");
  try {
    const m1 = createCieIndexManager({ storePath });
    const tCold = nowMs();
    const coldMonitor = monitorEventLoopDelay({ resolution: 10 });
    coldMonitor.enable();
    const o1 = await m1.openWorkspace({ root: wsDir, workspaceKey: "probe-ws" });
    if (o1.status !== "ready") { coldMonitor.disable(); await m1.close(); return { available: false, note: `openWorkspace: ${o1.status}` }; }
    const r1 = await m1.refreshWorkspace(o1.workspace);
    coldMonitor.disable();
    const coldHist = coldMonitor as unknown as { percentile: (p: number) => number; max: number };
    const coldEventLoopMaxMs = round3(coldHist.max / 1e6);
    const coldEventLoopP95Ms = round3(coldHist.percentile(95) / 1e6);
    const coldMs = nowMs() - tCold;
    await m1.close();
    if (r1.status !== "refreshed") return { available: false, note: `cold refresh: ${r1.status}` };
    void monitor;

    const m2 = createCieIndexManager({ storePath });
    const o2 = await m2.openWorkspace({ root: wsDir, workspaceKey: "probe-ws" });
    if (o2.status !== "ready") { await m2.close(); return { available: false, note: `openWorkspace warm: ${o2.status}` }; }
    const tWarm = nowMs();
    const r2 = await m2.refreshWorkspace(o2.workspace);
    const warmMs = nowMs() - tWarm;
    if (r2.status !== "refreshed") { await m2.close(); return { available: false, note: `warm refresh: ${r2.status}` }; }

    const first = docs[0];
    if (!first) { await m2.close(); return { available: false, note: "empty corpus" }; }
    await writeFile(join(wsDir, first.path), first.text + "\n// modified by probe\n", "utf8");
    const tOne = nowMs();
    const r3 = await m2.refreshWorkspace(o2.workspace);
    const oneMs = nowMs() - tOne;
    await m2.close();
    if (r3.status !== "refreshed") return { available: false, note: `one-modified refresh: ${r3.status}` };

    return {
      available: true,
      coldMs: round3(coldMs), warmMs: round3(warmMs), oneModifiedMs: round3(oneMs),
      coldParsed: r1.stats.parsed, warmParsed: r2.stats.parsed, oneModifiedParsed: r3.stats.parsed,
      coldEventLoopMaxMs, coldEventLoopP95Ms,
    };
  } catch (e) {
    return { available: false, note: e instanceof Error ? e.message : String(e) };
  }
}

/** Comparison (b): FTS5 lexical index over the same documents, if exposed. */
function measureFts5(docs: readonly CorpusDoc[], dir: string, iterations: number) {
  const dbPath = join(dir, "fts5.db");
  const db = new CountingDb(new DatabaseSync(dbPath));
  try {
    db.exec("CREATE VIRTUAL TABLE docs USING fts5(path, content)");
  } catch (e) {
    db.db.close();
    return { available: false, skippedReason: `fts5 not exposed by bundled SQLite: ${e instanceof Error ? e.message : String(e)}` } as const;
  }
  const t0 = nowMs();
  db.exec("BEGIN");
  const ins = db.prepare("INSERT INTO docs(path, content) VALUES (?, ?)");
  for (const d of docs) ins.run(d.path, d.text);
  db.exec("COMMIT");
  const buildMs = nowMs() - t0;
  const stmtCount = db.statements;
  const query = db.prepare("SELECT path FROM docs WHERE docs MATCH ? LIMIT 10");
  const first = query.get("rareterm") as Record<string, unknown> | undefined;
  const samples: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const t1 = nowMs();
    query.all("rareterm");
    samples.push(nowMs() - t1);
  }
  db.db.close();
  return {
    available: true as const,
    buildMs: round3(buildMs),
    dbBytes: fileSize(dbPath),
    statementCount: stmtCount,
    queryLatency: latencyStats(samples),
    resultCount: first ? 1 : 0,
  };
}

export async function runStorageProbe(options: StorageProbeOptions = {}): Promise<StorageProbeReport> {
  const syntheticFileCount = options.syntheticFileCount ?? 60;
  const iterations = options.iterations ?? 200;
  const repoRoot = resolve(options.repoRoot ?? new URL("../..", import.meta.url).pathname);
  const dir = await mkdtemp(join(tmpdir(), "storage-probe-"));
  const rssBefore = process.memoryUsage().rss;
  let rssPeak = rssBefore;
  const rssTimer = setInterval(() => {
    const r = process.memoryUsage().rss;
    if (r > rssPeak) rssPeak = r;
  }, 5);
  rssTimer.unref?.();
  const monitor = monitorEventLoopDelay({ resolution: 10 });
  monitor.enable();
  try {
    const docs = syntheticDocs(syntheticFileCount);
    // Sequential: parallel builds would skew the timings being measured.
    const corpus = await measureCorpus("synthetic", docs, dir, iterations);
    const indexer = await measureIndexer(docs, join(dir, "indexer-run"), { rssPeak: () => rssPeak });
    const repo = options.includeRepo === false
      ? { skipped: true as const, reason: "includeRepo=false" }
      : await (async (): Promise<CorpusMeasurement | { skipped: true; reason: string }> => {
          try {
            const rdocs = await repoDocs(repoRoot, options.repoMaxFiles ?? 800);
            if (rdocs.length === 0) return { skipped: true, reason: `no .ts files found under ${repoRoot}` };
            return await measureCorpus("repo", rdocs, dir, iterations);
          } catch (e) {
            return { skipped: true, reason: e instanceof Error ? e.message : String(e) };
          }
        })();
    const fts5 = measureFts5(docs, dir, iterations);
    monitor.disable();
    const hist = monitor as unknown as { percentile: (p: number) => number; max: number; mean: number; reset?: () => void };
    const sqliteVersion = (() => {
      const db = new DatabaseSync(":memory:");
      const row = db.prepare("SELECT sqlite_version() AS v").get() as Record<string, unknown> | undefined;
      db.close();
      return String(row?.v ?? "unknown");
    })();
    const rssAfter = process.memoryUsage().rss;
    return {
      generatedAt: new Date().toISOString(),
      nodeVersion: process.version,
      sqliteVersion,
      synthetic: {
        fileCount: docs.length,
        totalBytes: docs.reduce((a, d) => a + d.bytes, 0),
        indexer,
        corpus,
      },
      repoCorpus: repo,
      eventLoop: {
        p95Ms: round3(hist.percentile(95) / 1e6),
        maxMs: round3(hist.max / 1e6),
        meanMs: round3(hist.mean / 1e6),
      },
      memory: {
        rssBeforeMb: round3(rssBefore / MB),
        rssPeakMb: round3(rssPeak / MB),
        rssAfterMb: round3(rssAfter / MB),
        peakDeltaMb: round3((rssPeak - rssBefore) / MB),
      },
      fts5,
      statementsNote: "ManifestStore internal SQL is not wrappable (private DatabaseSync); " +
        "report counts store API calls and raw comparison-DB statements exactly. Lower-bound " +
        "per code path in manifest.ts: putFact=BEGIN IMMEDIATE+INSERT+SELECT created_at+COMMIT (4), " +
        "getFact=1 SELECT (+JSON parse), replaceManifest changed=tx(SELECT revision, SELECT entries, " +
        "DELETEs, INSERTs, UPDATE rev, SELECT rev, COMMIT) vs no-change=tx(SELECT revision, SELECT entries, COMMIT).",
      scratchDirsRemoved: true,
    };
  } finally {
    clearInterval(rssTimer);
    try { monitor.disable(); } catch { /* already disabled */ }
    await rm(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- CLI
function fmtCorpus(c: CorpusMeasurement): Record<string, unknown> {
  return {
    label: c.label, fileCount: c.fileCount, totalBytes: c.totalBytes,
    coldBuildMs: c.coldBuildMs, warmReopenReadMs: c.warmReopenReadMs,
    manifestNoChange: c.manifestNoChange, manifestOneChange: c.manifestOneChange,
    facts: c.facts, latency: c.latency, storage: c.storage, comparison: c.comparison,
  };
}
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const syntheticArg = args.find((a) => a.startsWith("--synthetic="));
  const report = await runStorageProbe({
    syntheticFileCount: syntheticArg ? Number(syntheticArg.slice("--synthetic=".length)) : undefined,
    includeRepo: !args.includes("--no-repo"),
  });
  const plain = {
    ...report,
    synthetic: { ...report.synthetic, corpus: fmtCorpus(report.synthetic.corpus) },
    repoCorpus: "skipped" in report.repoCorpus ? report.repoCorpus : fmtCorpus(report.repoCorpus),
  };
  process.stdout.write(`${JSON.stringify(plain, null, 2)}\n`);
}

const isMain = (() => {
  const entry = process.argv[1];
  if (!entry) return false;
  try { return import.meta.url === pathToFileURL(resolve(entry)).href; } catch { return false; }
})();
if (isMain) {
  main().catch((e: unknown) => {
    process.stderr.write(`storage-probe failed: ${e instanceof Error ? e.stack ?? e.message : String(e)}\n`);
    process.exitCode = 1;
  });
}
