import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { sha256Hex } from "../../../lib/storage/hash.ts";
import {
  manifestEntriesFromBytes,
  openManifestStore,
  validateWorkspaceRelativePath,
  verifyFreshness,
  type ManifestStore,
} from "../../../lib/code-intelligence/manifest.ts";

const text = (v: string) => new TextEncoder().encode(v);

function tempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(join(tmpdir(), "pi-cie-manifest-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function openStore(t: { after: (fn: () => void) => void }, dir: string): ManifestStore {
  const opened = openManifestStore({ path: join(dir, "cie.db"), busyTimeoutMs: 250 });
  assert.equal(opened.status, "opened", opened.status === "unavailable" ? opened.reason : "");
  if (opened.status !== "opened") throw new Error("unreachable");
  t.after(() => opened.store.close());
  return opened.store;
}

const HASH_A = sha256Hex(text("alpha"));
const HASH_B = sha256Hex(text("beta"));

test("same blob hash in two worktree manifests shares one fact row; manifests list distinct files", (t) => {
  const dir = tempDir(t);
  const store = openStore(t, dir);

  const put = store.putFact({ contentHash: HASH_A, parser: "ast-grep", parserVersion: "1", payload: { symbols: ["a"] } });
  assert.equal(put.status, "stored");
  // Same hash+parser+version again (e.g. from the other worktree) must not duplicate the row.
  assert.equal(store.putFact({ contentHash: HASH_A, parser: "ast-grep", parserVersion: "1", payload: { symbols: ["a"] } }).status, "stored");
  assert.equal(store.countFacts(), 1);

  assert.equal(store.upsertFile("wt-1", { path: "src/a.ts", contentHash: HASH_A, sizeBytes: 5 }).status, "stored");
  assert.equal(store.upsertFile("wt-2", { path: "src/a.ts", contentHash: HASH_A, sizeBytes: 5 }).status, "stored");
  assert.equal(store.upsertFile("wt-2", { path: "src/b.ts", contentHash: HASH_B, sizeBytes: 4 }).status, "stored");

  assert.equal(store.countFacts(), 1);
  assert.equal(store.countManifests(), 2);

  const m1 = store.readManifest("wt-1");
  assert.equal(m1.status, "found");
  if (m1.status === "found") assert.deepEqual(m1.manifest.entries.map((e) => e.path), ["src/a.ts"]);
  const m2 = store.readManifest("wt-2");
  assert.equal(m2.status, "found");
  if (m2.status === "found") assert.deepEqual(m2.manifest.entries.map((e) => e.path), ["src/a.ts", "src/b.ts"]);

  const byHash = store.listFilesByHash(HASH_A);
  assert.equal(byHash.status, "found");
  if (byHash.status === "found") {
    assert.deepEqual(
      byHash.files.map((f) => `${f.workspaceKey}:${f.path}`).sort(),
      ["wt-1:src/a.ts", "wt-2:src/a.ts"],
    );
  }
});

test("editing one worktree changes only its manifest; delete and rename are reflected", (t) => {
  const dir = tempDir(t);
  const store = openStore(t, dir);
  store.upsertFile("wt-1", { path: "src/a.ts", contentHash: HASH_A });
  store.upsertFile("wt-2", { path: "src/a.ts", contentHash: HASH_A });

  const before = store.readManifest("wt-1");
  assert.equal(before.status, "found");
  const revBefore = before.status === "found" ? before.manifest.revision : -1;

  // Edit in wt-1 only.
  assert.equal(store.upsertFile("wt-1", { path: "src/a.ts", contentHash: HASH_B }).status, "stored");
  const after = store.readManifest("wt-1");
  assert.equal(after.status, "found");
  if (after.status === "found") {
    assert.equal(after.manifest.entries[0]?.contentHash, HASH_B);
    assert.ok(after.manifest.revision > revBefore, "revision must advance on edit");
  }
  // wt-2 untouched.
  const other = store.readManifest("wt-2");
  assert.equal(other.status, "found");
  if (other.status === "found") assert.equal(other.manifest.entries[0]?.contentHash, HASH_A);

  // Rename: remove old path, add new path; then delete.
  store.removeFile("wt-1", "src/a.ts");
  store.upsertFile("wt-1", { path: "src/renamed.ts", contentHash: HASH_B });
  let m = store.readManifest("wt-1");
  assert.equal(m.status, "found");
  if (m.status === "found") assert.deepEqual(m.manifest.entries.map((e) => e.path), ["src/renamed.ts"]);
  store.removeFile("wt-1", "src/renamed.ts");
  m = store.readManifest("wt-1");
  assert.equal(m.status, "found");
  if (m.status === "found") assert.deepEqual(m.manifest.entries, []);
  assert.deepEqual(store.readManifest("wt-missing"), { status: "not-found" });

  // Revision-only read: same revision readManifest reports, without entries.
  const full = store.readManifest("wt-1");
  assert.equal(full.status, "found");
  const rev = store.readManifestRevision("wt-1");
  assert.equal(rev.status, "found");
  if (full.status === "found" && rev.status === "found") assert.equal(rev.revision, full.manifest.revision);
  assert.deepEqual(store.readManifestRevision("wt-missing"), { status: "not-found" });
  assert.deepEqual(store.readManifestRevision(""), { status: "invalid", reason: "invalid-workspace-key" });
});

test("facts roundtrip payload, separate by parser version, and delete explicitly", (t) => {
  const dir = tempDir(t);
  const store = openStore(t, dir);
  const payload = { symbols: [{ name: "x", line: 3 }], nested: { ok: true } };

  assert.equal(store.putFact({ contentHash: HASH_A, parser: "p", parserVersion: "v1", payload }).status, "stored");
  assert.equal(store.putFact({ contentHash: HASH_A, parser: "p", parserVersion: "v2", kind: "imports", payload: ["i"] }).status, "stored");
  assert.equal(store.countFacts(), 2);

  const got = store.getFact({ contentHash: HASH_A, parser: "p", parserVersion: "v1" });
  assert.equal(got.status, "found");
  if (got.status === "found") assert.deepEqual(got.fact.payload, payload);
  assert.deepEqual(store.getFact({ contentHash: HASH_A, parser: "p", parserVersion: "v9" }), { status: "not-found" });
  assert.equal(store.getFact({ contentHash: "not-a-hash", parser: "p", parserVersion: "v1" }).status, "invalid");
  assert.equal(store.listFacts({ contentHash: HASH_A }).length, 2);
  assert.equal(store.listFacts().length, 2);

  const unserializable: Record<string, unknown> = {};
  unserializable.self = unserializable;
  assert.equal(store.putFact({ contentHash: HASH_B, parser: "p", parserVersion: "v1", payload: unserializable }).status, "invalid");
  assert.equal(store.countFacts(), 2, "rejected payload must not be stored");

  assert.deepEqual(store.deleteFact({ contentHash: HASH_A, parser: "p", parserVersion: "v2", kind: "imports" }), {
    status: "deleted",
    deleted: 1,
  });
  assert.deepEqual(store.deleteFact({ contentHash: HASH_A, parser: "p", parserVersion: "v2", kind: "imports" }), {
    status: "deleted",
    deleted: 0,
  });
  assert.equal(store.countFacts(), 1);
});

test("invalid workspace-relative paths are rejected and a rejected replace leaves the manifest unchanged", (t) => {
  const dir = tempDir(t);
  const store = openStore(t, dir);
  store.upsertFile("wt-1", { path: "src/a.ts", contentHash: HASH_A });

  for (const bad of ["", "/abs/path.ts", "../escape.ts", "src/../../escape.ts", "src//a.ts", "./src/a.ts", "src/./a.ts", "C:\\win.ts", "src\\a.ts", "a\u0000b.ts", "src/a.ts/", "bad\u0001.ts"]) {
    assert.equal(validateWorkspaceRelativePath(bad), false, JSON.stringify(bad));
    assert.equal(store.upsertFile("wt-1", { path: bad, contentHash: HASH_A }).status, "invalid", JSON.stringify(bad));
  }
  assert.equal(validateWorkspaceRelativePath("src/deep/file.test.ts"), true);

  const res = store.replaceManifest("wt-1", [
    { path: "src/ok.ts", contentHash: HASH_B },
    { path: "../evil.ts", contentHash: HASH_B },
  ]);
  assert.equal(res.status, "invalid");
  const m = store.readManifest("wt-1");
  assert.equal(m.status, "found");
  if (m.status === "found") {
    assert.deepEqual(m.manifest.entries.map((e) => e.path), ["src/a.ts"], "atomic replace must not partially apply");
    assert.equal(m.manifest.revision, 1);
  }

  // Non-sha256 content hashes and empty workspace keys are rejected too.
  assert.equal(store.upsertFile("wt-1", { path: "src/x.ts", contentHash: "abc" }).status, "invalid");
  assert.equal(store.upsertFile("", { path: "src/x.ts", contentHash: HASH_A }).status, "invalid");
  assert.equal(store.upsertFile("wt-1", { path: "src/x.ts", contentHash: HASH_A, sizeBytes: -1 }).status, "invalid");
});

test("prune deletes only unreferenced facts and only when explicitly called", (t) => {
  const dir = tempDir(t);
  const store = openStore(t, dir);
  store.putFact({ contentHash: HASH_A, parser: "p", parserVersion: "v1", payload: 1 });
  store.putFact({ contentHash: HASH_B, parser: "p", parserVersion: "v1", payload: 2 });
  store.upsertFile("wt-1", { path: "a.ts", contentHash: HASH_A });

  // Removing the manifest entry must not silently GC the fact.
  store.removeFile("wt-1", "a.ts");
  assert.equal(store.countFacts(), 2);

  // A freshly written fact is inside the F10 grace window, so pruning needs an explicit cutoff.
  assert.deepEqual(store.pruneUnreferencedFacts({ graceMs: 0 }), { status: "pruned", deleted: 2 });
  assert.equal(store.countFacts(), 0);

  // Referenced facts survive pruning.
  store.putFact({ contentHash: HASH_A, parser: "p", parserVersion: "v1", payload: 1 });
  store.putFact({ contentHash: HASH_B, parser: "p", parserVersion: "v1", payload: 2 });
  store.upsertFile("wt-1", { path: "a.ts", contentHash: HASH_A });
  assert.deepEqual(store.pruneUnreferencedFacts({ graceMs: 0 }), { status: "pruned", deleted: 1 });
  assert.equal(store.getFact({ contentHash: HASH_A, parser: "p", parserVersion: "v1" }).status, "found");
  assert.equal(store.getFact({ contentHash: HASH_B, parser: "p", parserVersion: "v1" }).status, "not-found");
});

test("reopen persists data; a second connection reads committed data; schema version is refused when unsupported", (t) => {
  const dir = tempDir(t);
  const dbPath = join(dir, "cie.db");
  const first = openManifestStore({ path: dbPath, busyTimeoutMs: 250 });
  assert.equal(first.status, "opened");
  if (first.status !== "opened") return;
  first.store.putFact({ contentHash: HASH_A, parser: "p", parserVersion: "v1", payload: { n: 1 } });
  first.store.upsertFile("wt-1", { path: "a.ts", contentHash: HASH_A });

  // Second simultaneous connection reads committed data (WAL).
  const second = openManifestStore({ path: dbPath, busyTimeoutMs: 250 });
  assert.equal(second.status, "opened");
  if (second.status === "opened") {
    assert.equal(second.store.getFact({ contentHash: HASH_A, parser: "p", parserVersion: "v1" }).status, "found");
    assert.equal(second.store.readManifest("wt-1").status, "found");
    second.store.close();
  }
  first.store.close();

  // Idempotent reopen after close.
  const third = openManifestStore({ path: dbPath, busyTimeoutMs: 250 });
  assert.equal(third.status, "opened");
  if (third.status === "opened") {
    assert.equal(third.store.countFacts(), 1);
    third.store.close();
    third.store.close(); // close is idempotent
  }

  // A newer schema version must be refused, never silently downgraded.
  const futurePath = join(dir, "future.db");
  const raw = new DatabaseSync(futurePath);
  raw.exec("PRAGMA user_version = 999");
  raw.close();
  const future = openManifestStore({ path: futurePath, busyTimeoutMs: 250 });
  assert.equal(future.status, "unavailable");
  if (future.status === "unavailable") assert.equal(future.reason, "unsupported-schema-version");

  // user_version=1 claim without our tables is an invalid schema, also refused.
  const liarPath = join(dir, "liar.db");
  const liar = new DatabaseSync(liarPath);
  liar.exec("CREATE TABLE unrelated (x INTEGER); PRAGMA user_version = 1");
  liar.close();
  const liarOpen = openManifestStore({ path: liarPath, busyTimeoutMs: 250 });
  assert.equal(liarOpen.status, "unavailable");
  if (liarOpen.status === "unavailable") assert.equal(liarOpen.reason, "invalid-schema");
});

test("manifest scan helper builds entries from a map/array of bytes and replaces atomically", (t) => {
  const dir = tempDir(t);
  const store = openStore(t, dir);

  const built = manifestEntriesFromBytes(new Map([["src/a.ts", text("alpha")], ["src/b.ts", text("beta")]]));
  assert.equal(built.status, "ok");
  if (built.status === "ok") {
    assert.deepEqual(
      built.entries.map((e) => [e.path, e.contentHash, e.sizeBytes]),
      [
        ["src/a.ts", HASH_A, 5],
        ["src/b.ts", HASH_B, 4],
      ],
    );
  }

  assert.equal(
    store.replaceManifestFromBytes("wt-1", [
      { path: "src/a.ts", bytes: text("alpha") },
      { path: "src/b.ts", bytes: text("beta") },
    ]).status,
    "stored",
  );
  const m = store.readManifest("wt-1");
  assert.equal(m.status, "found");
  if (m.status === "found") assert.deepEqual(m.manifest.entries.map((e) => e.path), ["src/a.ts", "src/b.ts"]);

  assert.equal(manifestEntriesFromBytes(new Map([["../evil.ts", text("x")]])).status, "invalid");
});

test("identical replaceManifest is a no-op: same path→hash/size keeps the stored revision; only content/path/size changes bump it", (t) => {
  const dir = tempDir(t);
  const store = openStore(t, dir);
  const entries = [
    { path: "src/a.ts", contentHash: HASH_A, sizeBytes: 5 },
    { path: "src/b.ts", contentHash: HASH_B, sizeBytes: 4 },
  ];
  const first = store.replaceManifest("wt-1", entries);
  assert.equal(first.status, "stored");
  const rev = first.status === "stored" ? first.revision : -1;
  // Identical set (even reordered) must not bump or rewrite.
  const again = store.replaceManifest("wt-1", [...entries].reverse());
  assert.equal(again.status, "stored");
  assert.equal(again.status === "stored" ? again.revision : -1, rev, "identical replace must keep revision");
  const m = store.readManifest("wt-1");
  assert.equal(m.status, "found");
  if (m.status === "found") assert.equal(m.manifest.revision, rev);
  // Size-only change bumps.
  const resized = store.replaceManifest("wt-1", [{ ...entries[0]!, sizeBytes: 6 }, entries[1]!]);
  assert.equal(resized.status, "stored");
  assert.ok(resized.status === "stored" && resized.revision > rev, "size change must bump revision");
  // Hash change bumps.
  const rev2 = resized.status === "stored" ? resized.revision : -1;
  const hashed = store.replaceManifest("wt-1", [{ path: "src/a.ts", contentHash: HASH_B, sizeBytes: 6 }, entries[1]!]);
  assert.ok(hashed.status === "stored" && hashed.revision > rev2, "hash change must bump revision");
});

test("freshness verifies current bytes: fresh, changed, missing, directory, symlink escape and size cap", async (t) => {
  const dir = tempDir(t);
  const root = join(dir, "wt");
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src", "a.ts"), text("alpha"));
  const outside = join(dir, "outside.txt");
  writeFileSync(outside, text("secret"));
  symlinkSync(outside, join(root, "src", "escape.ts"));

  assert.deepEqual(await verifyFreshness({ root, relativePath: "src/a.ts", expectedHash: HASH_A }), {
    status: "fresh",
    contentHash: HASH_A,
    sizeBytes: 5,
  });
  // Never claims fresh on mismatch (mtime is not trusted).
  assert.deepEqual(await verifyFreshness({ root, relativePath: "src/a.ts", expectedHash: HASH_B }), {
    status: "changed",
    contentHash: HASH_A,
    sizeBytes: 5,
  });
  assert.deepEqual(await verifyFreshness({ root, relativePath: "src/gone.ts", expectedHash: HASH_A }), { status: "missing" });

  const dirRes = await verifyFreshness({ root, relativePath: "src", expectedHash: HASH_A });
  assert.equal(dirRes.status, "denied");
  if (dirRes.status === "denied") assert.equal(dirRes.reason, "not-regular-file");

  const escapeRes = await verifyFreshness({
    root,
    relativePath: "src/escape.ts",
    expectedHash: sha256Hex(text("secret")),
  });
  assert.equal(escapeRes.status, "denied");
  if (escapeRes.status === "denied") assert.equal(escapeRes.reason, "symlink-escape");

  assert.equal((await verifyFreshness({ root, relativePath: "../outside.txt", expectedHash: HASH_A })).status, "denied");
  assert.equal((await verifyFreshness({ root, relativePath: "/etc/passwd", expectedHash: HASH_A })).status, "denied");
  assert.equal((await verifyFreshness({ root, relativePath: "src/a.ts", expectedHash: "nope" })).status, "denied");

  const capped = await verifyFreshness({ root, relativePath: "src/a.ts", expectedHash: HASH_A, maxBytes: 2 });
  assert.equal(capped.status, "too-large");
  if (capped.status === "too-large") assert.equal(capped.maxBytes, 2);

  // After an edit on disk, a previously fresh hash is now changed, not fresh.
  writeFileSync(join(root, "src", "a.ts"), text("alpha-edited"));
  const stale = await verifyFreshness({ root, relativePath: "src/a.ts", expectedHash: HASH_A });
  assert.equal(stale.status, "changed");
});
