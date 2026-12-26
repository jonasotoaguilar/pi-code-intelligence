/**
 * S57 / F09-F10: cross-instance CIE concurrency against the production
 * modules in REAL separate processes (node child processes running the
 * actual `CieIndexManager` / manifest store), never two handles in one
 * process pretending to be two instances.
 *
 * Scenarios (highest risk first):
 *  1. Two processes indexing the same workspace concurrently: no crash,
 *     manifest revision monotonic, never a torn manifest (the revision a
 *     reader sees always pairs with that revision's entry set).
 *  2. Two simultaneous SQLite initializations/migrations of the same
 *     database: the schema migration is applied exactly once.
 *  3. One process stores a fact and publishes its manifest while another
 *     prunes unreferenced facts: the freshly written (not yet published)
 *     fact survives inside the prune grace window.
 *  4. One process holds an index while another process's edit lands on
 *     disk: the holder observes the change (stale on verification, then
 *     fresh content on the next refresh).
 *
 * Production code is NOT changed by this file: a failure here records a
 * production defect for the parent to disposition.
 */

import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve as resolvePath } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { openManifestStore } from "../../lib/code-intelligence/manifest.ts";
import { MANIFEST_SCHEMA_VERSION } from "../../lib/code-intelligence/manifest.ts";
import { DatabaseSync } from "node:sqlite";

const REPO_ROOT = resolvePath(dirname(fileURLToPath(import.meta.url)), "../..");
const INDEXER_URL = pathToFileURL(join(REPO_ROOT, "lib/code-intelligence/indexer.ts")).href;
const MANIFEST_URL = pathToFileURL(join(REPO_ROOT, "lib/code-intelligence/manifest.ts")).href;
const HASH_URL = pathToFileURL(join(REPO_ROOT, "lib/storage/hash.ts")).href;

const roots: string[] = [];
after(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

interface ChildResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Spawns a long-lived child; resolution never rejects on a non-zero exit. */
function spawnChild(script: string, args: readonly string[]): { child: ChildProcess; done: Promise<ChildResult> } {
  const child = spawn(process.execPath, [script, ...args], { stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout?.setEncoding("utf8");
  child.stderr?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => { stdout += chunk; });
  child.stderr?.on("data", (chunk: string) => { stderr += chunk; });
  const done = new Promise<ChildResult>((resolvePromise) => {
    child.once("error", (error) => resolvePromise({ code: -1, stdout, stderr: `${stderr}\nspawn-error: ${String(error)}` }));
    child.once("close", (code) => resolvePromise({ code, stdout, stderr }));
  });
  return { child, done };
}

async function runChild(script: string, args: readonly string[], timeoutMs = 45_000): Promise<ChildResult> {
  const { child, done } = spawnChild(script, args);
  const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
  timer.unref();
  try {
    return await done;
  } finally {
    clearTimeout(timer);
  }
}

async function waitForFile(path: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!existsSync(path)) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for marker file: ${path}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

/**
 * One worker script used by every scenario. It imports the production
 * modules by absolute file URL and takes (mode, storePath, root,
 * workspaceKey, markerDir) as argv. Modes print one JSON line per event.
 */
function workerScript(): string {
  return `
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createCieIndexManager } from ${JSON.stringify(INDEXER_URL)};
import { openManifestStore } from ${JSON.stringify(MANIFEST_URL)};
import { sha256Hex } from ${JSON.stringify(HASH_URL)};

const [mode, storePath, root, workspaceKey, markerDir, payload] = process.argv.slice(2);
const NO_BACKEND = {
  parse() { throw new Error("no grammar in multiprocess tests"); },
  pattern() { throw new Error("no grammar in multiprocess tests"); },
  async ensureLanguage() { return false; },
};
const emit = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
const waitGo = async (name) => {
  const deadline = Date.now() + 30000;
  while (!existsSync(join(markerDir, name))) {
    if (Date.now() > deadline) throw new Error("worker timed out waiting for " + name);
    await new Promise((r) => setTimeout(r, 20));
  }
};
const mark = (name) => writeFileSync(join(markerDir, name), "ready\\n");

try {
  if (mode === "index-loop") {
    const manager = createCieIndexManager({ storePath, backend: NO_BACKEND, debounceMs: 10 });
    const opened = await manager.openWorkspace({ root, workspaceKey });
    if (opened.status !== "ready") throw new Error("openWorkspace: " + JSON.stringify(opened));
    const ws = opened.workspace;
    // Expected entry set (files are static during this scenario).
    const files = JSON.parse(payload);
    const expected = new Map(files.map((f) => [f.path, sha256Hex(new TextEncoder().encode(readFileSync(join(root, f.path))))]));
    const revisions = [];
    let torn = 0;
    for (let i = 0; i < 5; i++) {
      const refreshed = await manager.refreshWorkspace(ws);
      if (refreshed.status !== "refreshed") throw new Error("refresh: " + JSON.stringify(refreshed));
      revisions.push(refreshed.manifestRevision);
      // Independent connection: revision must pair with its own entry set.
      const reader = openManifestStore({ path: storePath });
      if (reader.status !== "opened") throw new Error("reader open failed");
      const m = reader.store.readManifest(workspaceKey);
      reader.store.close();
      if (m.status !== "found") { torn++; continue; }
      const got = new Map(m.manifest.entries.map((e) => [e.path, e.contentHash]));
      const matches = got.size === expected.size && [...expected.entries()].every(([p, h]) => got.get(p) === h);
      if (!matches) torn++;
      // Revision read right after must not go backwards relative to ours.
      const revReader = openManifestStore({ path: storePath });
      if (revReader.status === "opened") {
        const rev = revReader.store.readManifestRevision(workspaceKey);
        revReader.store.close();
        if (rev.status === "found" && rev.revision < refreshed.manifestRevision) torn++;
      }
    }
    emit({ event: "index-loop-done", revisions, torn });
    await manager.close();
  } else if (mode === "init-only") {
    const opened = openManifestStore({ path: storePath, busyTimeoutMs: 15000 });
    if (opened.status !== "opened") throw new Error("open failed: " + JSON.stringify(opened));
    const hash = sha256Hex(new TextEncoder().encode(payload));
    const put = opened.store.putFact({ contentHash: hash, parser: "mp-test", parserVersion: "1", kind: "facts", payload: { ok: true } });
    const up = opened.store.upsertFile(workspaceKey, { path: "src/init.ts", contentHash: hash, sizeBytes: payload.length });
    emit({ event: "init-done", put: put.status, upsert: up.status, revision: up.status === "stored" ? up.revision : null });
    opened.store.close();
  } else if (mode === "fact-writer") {
    const opened = openManifestStore({ path: storePath, busyTimeoutMs: 15000 });
    if (opened.status !== "opened") throw new Error("open failed");
    const hash = sha256Hex(new TextEncoder().encode("fresh-unpublished-fact"));
    const put = opened.store.putFact({ contentHash: hash, parser: "mp-test", parserVersion: "1", kind: "facts", payload: { fresh: true } });
    if (put.status !== "stored") throw new Error("putFact failed: " + JSON.stringify(put));
    mark("writer-ready");
    await waitGo("go-publish");
    const published = opened.store.replaceManifest(workspaceKey, [
      { path: "src/fresh.ts", contentHash: hash, sizeBytes: 24 },
    ]);
    const afterPrune = opened.store.getFact({ contentHash: hash, parser: "mp-test", parserVersion: "1", kind: "facts" });
    emit({ event: "writer-done", published: published.status, factAfterPrune: afterPrune.status });
    opened.store.close();
  } else if (mode === "prune-only") {
    const opened = openManifestStore({ path: storePath, busyTimeoutMs: 15000 });
    if (opened.status !== "opened") throw new Error("open failed");
    const pruned = opened.store.pruneUnreferencedFacts();
    emit({ event: "prune-done", deleted: pruned.deleted });
    opened.store.close();
  } else if (mode === "reuse-waiter") {
    const manager = createCieIndexManager({ storePath, backend: NO_BACKEND, debounceMs: 10 });
    const opened = await manager.openWorkspace({ root, workspaceKey });
    if (opened.status !== "ready") throw new Error("openWorkspace failed");
    const ws = opened.workspace;
    const first = await manager.refreshWorkspace(ws);
    if (first.status !== "refreshed") throw new Error("first refresh failed");
    const entryOf = (snap) => snap.entries.find((e) => e.path === payload);
    const beforeHash = entryOf(first.snapshot)?.contentHash ?? null;
    mark("waiter-ready");
    await waitGo("go-check");
    const observed = await manager.getWorkspaceSnapshot(ws);
    const held = manager.heldWorkspaceSnapshot(ws);
    const refreshed = await manager.refreshWorkspace(ws);
    let afterHash = null; let modified = -1;
    if (refreshed.status === "refreshed") {
      afterHash = entryOf(refreshed.snapshot)?.contentHash ?? null;
      modified = refreshed.stats.modified;
    }
    emit({
      event: "reuse-done",
      beforeHash,
      observedStatus: observed.status,
      staleReasons: observed.status === "stale" ? observed.staleReasons : [],
      heldNull: held === null,
      afterHash,
      modified,
      refreshStatus: refreshed.status,
    });
    await manager.close();
  } else {
    throw new Error("unknown mode: " + mode);
  }
} catch (error) {
  emit({ event: "worker-error", message: error instanceof Error ? error.message : String(error) });
  process.exitCode = 3;
}
`;
}

function fixture(label: string): { root: string; wsRoot: string; storePath: string; markerDir: string; script: string } {
  const root = tempRoot(label);
  const wsRoot = join(root, "ws");
  mkdirSync(join(wsRoot, "src"), { recursive: true });
  writeFileSync(join(wsRoot, "package.json"), JSON.stringify({ name: "mp", type: "module" }) + "\n");
  writeFileSync(join(wsRoot, "src/a.ts"), "export const a = 1;\n");
  writeFileSync(join(wsRoot, "src/b.ts"), "export const b = 2;\n");
  const markerDir = join(root, "markers");
  mkdirSync(markerDir, { recursive: true });
  const script = join(root, "worker.ts");
  writeFileSync(script, workerScript());
  return { root, wsRoot, storePath: join(root, "cie.db"), markerDir, script };
}

const STATIC_FILES = [
  { path: "package.json" },
  { path: "src/a.ts" },
  { path: "src/b.ts" },
];

function jsonLines(stdout: string): Record<string, unknown>[] {
  return stdout.split("\n").filter((l) => l.trim().startsWith("{")).map((l) => JSON.parse(l) as Record<string, unknown>);
}

describe("CIE multiprocess integration (S57)", () => {
  test("two processes indexing one workspace concurrently: no crash, monotonic revision, no torn manifest", async () => {
    const f = fixture("pi-cie-mp-index-");
    const args = ["index-loop", f.storePath, f.wsRoot, "ws-mp-index", f.markerDir, JSON.stringify(STATIC_FILES)];
    const [r1, r2] = await Promise.all([runChild(f.script, args), runChild(f.script, args)]);
    for (const [label, r] of [["proc-1", r1], ["proc-2", r2]] as const) {
      assert.equal(r.code, 0, `${label} crashed (exit ${r.code}):\nstdout=${r.stdout}\nstderr=${r.stderr}`);
      const done = jsonLines(r.stdout).find((e) => e["event"] === "index-loop-done");
      assert.ok(done, `${label} produced no completion event:\n${r.stdout}\n${r.stderr}`);
      const revisions = done["revisions"] as number[];
      assert.equal(revisions.length, 5, `${label} revisions: ${JSON.stringify(revisions)}`);
      for (let i = 1; i < revisions.length; i++) {
        const prev = revisions[i - 1];
        const curr = revisions[i];
        assert.ok(prev !== undefined && curr !== undefined && curr >= prev,
          `${label} manifest revision went backwards: ${JSON.stringify(revisions)}`);
      }
      assert.equal(done["torn"], 0, `${label} observed a torn manifest (revision/entry mismatch)`);
    }
    // Final state from a fresh connection: entries hash to the real bytes.
    const opened = openManifestStore({ path: f.storePath });
    assert.equal(opened.status, "opened");
    assert.ok(opened.status === "opened");
    const manifest = opened.store.readManifest("ws-mp-index");
    opened.store.close();
    assert.equal(manifest.status, "found", JSON.stringify(manifest));
    assert.ok(manifest.status === "found");
    assert.ok(manifest.manifest.revision >= 1, `final revision ${manifest.manifest.revision}`);
    const byPath = new Map(manifest.manifest.entries.map((e) => [e.path, e.contentHash]));
    for (const file of STATIC_FILES) {
      assert.equal(byPath.get(file.path), sha256(readFileSync(join(f.wsRoot, file.path), "utf8")),
        `manifest entry for ${file.path} does not hash to the file bytes`);
    }
  });

  test("two simultaneous SQLite initializations: migration applied once, both open cleanly", async () => {
    const f = fixture("pi-cie-mp-init-");
    const args = ["init-only", f.storePath, f.wsRoot, "ws-mp-init", f.markerDir, "export const init = true;\n"];
    const results = await Promise.all([
      runChild(f.script, args), runChild(f.script, args),
      runChild(f.script, args), runChild(f.script, args),
    ]);
    for (const [i, r] of results.entries()) {
      assert.equal(r.code, 0, `initializer ${i} failed (exit ${r.code}):\nstdout=${r.stdout}\nstderr=${r.stderr}`);
      const done = jsonLines(r.stdout).find((e) => e["event"] === "init-done");
      assert.ok(done, `initializer ${i} produced no completion event:\n${r.stdout}`);
      assert.equal(done["put"], "stored");
      assert.equal(done["upsert"], "stored");
    }
    // Exactly one schema: user_version is the current version and the CIE
    // tables exist once (a replayed migration would have thrown or left
    // the version inconsistent).
    const db = new DatabaseSync(f.storePath, { readOnly: true });
    try {
      const version = db.prepare("PRAGMA user_version").get() as Record<string, unknown>;
      assert.equal(Object.values(version)[0], MANIFEST_SCHEMA_VERSION, "user_version after concurrent init");
      const tables = db.prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('blob_facts','manifests','manifest_entries') ORDER BY name",
      ).all() as Record<string, unknown>[];
      assert.deepEqual(tables.map((t) => t["name"]), ["blob_facts", "manifest_entries", "manifests"]);
      const manifests = db.prepare("SELECT revision FROM manifests WHERE workspace_key = 'ws-mp-init'").get() as Record<string, unknown> | undefined;
      assert.ok(manifests !== undefined, "manifest row exists after concurrent init");
      assert.ok(Number(manifests["revision"]) >= 1);
    } finally {
      db.close();
    }
  });

  test("fact written but not yet published survives a concurrent prune inside the grace window", async () => {
    const f = fixture("pi-cie-mp-prune-");
    const writer = spawnChild(f.script, ["fact-writer", f.storePath, f.wsRoot, "ws-mp-prune", f.markerDir, ""]);
    const timer = setTimeout(() => writer.child.kill("SIGKILL"), 45_000);
    timer.unref();
    try {
      // Writer has stored the fact but has NOT published any manifest yet.
      await waitForFile(join(f.markerDir, "writer-ready"));
      const pruned = await runChild(f.script, ["prune-only", f.storePath, f.wsRoot, "ws-mp-prune", f.markerDir, ""]);
      assert.equal(pruned.code, 0, `prune process failed (exit ${pruned.code}):\nstdout=${pruned.stdout}\nstderr=${pruned.stderr}`);
      const pruneDone = jsonLines(pruned.stdout).find((e) => e["event"] === "prune-done");
      assert.ok(pruneDone, `prune produced no event:\n${pruned.stdout}`);
      assert.equal(pruneDone["deleted"], 0,
        "prune deleted the writer's freshly stored (unpublished) fact inside the grace window");

      // Now let the writer publish; the fact must still be there and usable.
      writeFileSync(join(f.markerDir, "go-publish"), "go\n");
      const writerResult = await writer.done;
      assert.equal(writerResult.code, 0, `writer failed (exit ${writerResult.code}):\nstdout=${writerResult.stdout}\nstderr=${writerResult.stderr}`);
      const done = jsonLines(writerResult.stdout).find((e) => e["event"] === "writer-done");
      assert.ok(done, `writer produced no completion event:\n${writerResult.stdout}`);
      assert.equal(done["published"], "stored");
      assert.equal(done["factAfterPrune"], "found", "freshly written fact was deleted by the concurrent prune");
    } finally {
      clearTimeout(timer);
      if (writer.child.exitCode === null) writer.child.kill("SIGKILL");
    }
  });

  test("a holder process observes another process's file change (stale, then fresh on refresh)", async () => {
    const f = fixture("pi-cie-mp-reuse-");
    const waiter = spawnChild(f.script, ["reuse-waiter", f.storePath, f.wsRoot, "ws-mp-reuse", f.markerDir, "src/a.ts"]);
    const timer = setTimeout(() => waiter.child.kill("SIGKILL"), 45_000);
    timer.unref();
    try {
      await waitForFile(join(f.markerDir, "waiter-ready"));
      // External edit while the holder process is alive with a warm index.
      writeFileSync(join(f.wsRoot, "src/a.ts"), "export const a = 42; // changed by another process\n");
      writeFileSync(join(f.markerDir, "go-check"), "go\n");
      const result = await waiter.done;
      assert.equal(result.code, 0, `waiter failed (exit ${result.code}):\nstdout=${result.stdout}\nstderr=${result.stderr}`);
      const done = jsonLines(result.stdout).find((e) => e["event"] === "reuse-done");
      assert.ok(done, `waiter produced no completion event:\n${result.stdout}\n${result.stderr}`);
      assert.notEqual(done["beforeHash"], sha256("export const a = 42; // changed by another process\n"),
        "waiter started from the post-edit hash; scenario setup is wrong");
      // Freshness observed: verification flags the change stale (this is
      // the deterministic path; the watcher path is covered by unit tests).
      assert.equal(done["observedStatus"], "stale",
        `holder did not observe the external edit as stale: ${JSON.stringify(done)}`);
      assert.ok((done["staleReasons"] as string[]).some((r) => r.includes("src/a.ts")),
        `stale reasons do not name the changed file: ${JSON.stringify(done["staleReasons"])}`);
      assert.equal(done["heldNull"], true, "held snapshot still served after the change was observed stale");
      // Next refresh picks the new bytes up exactly once.
      assert.equal(done["refreshStatus"], "refreshed");
      assert.equal(done["afterHash"], sha256("export const a = 42; // changed by another process\n"));
      assert.equal(done["modified"], 1, `refresh should report exactly one modified file: ${JSON.stringify(done)}`);
    } finally {
      clearTimeout(timer);
      if (waiter.child.exitCode === null) waiter.child.kill("SIGKILL");
    }
  });
});
