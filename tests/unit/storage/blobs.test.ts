import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import type { StorageScope } from "../../../contracts/ports.ts";
import { blobFilePath, scopeDirectoryName } from "../../../lib/storage/blobs/paths.ts";
import { createBlobStore, type BlobStoreImplementation } from "../../../lib/storage/blobs/store.ts";
import {
  makeTempRoot,
  openTestStores,
  registerTestScope,
  removeTempRoot,
  sha256Hex,
  storageScope,
  textBytes,
  toolResultRecord,
  type TempRoot,
  type TestStores,
} from "./support.ts";

interface BlobFixture {
  stores: TestStores;
  store: BlobStoreImplementation;
  scope: StorageScope;
}

function openBlobStore(
  root: TempRoot,
  options: Partial<
    Pick<
      Parameters<typeof createBlobStore>[0],
      "retainRaw" | "maxStoreMiB" | "maxBlobBytes" | "staleTempMs" | "retentionDays"
    >
  > = {},
): BlobFixture {
  const stores = openTestStores(root);
  const store = createBlobStore({
    db: stores.db,
    root: root.blobRoot,
    retainRaw: true,
    retentionDays: 7,
    maxStoreMiB: 1,
    ...options,
  });
  return { stores, store, scope: storageScope(registerTestScope(stores)) };
}

function inDays(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString();
}

test("a blob write is atomic: a crash after the temporary write leaves no visible blob", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));
  const { stores, store, scope } = openBlobStore(root, { staleTempMs: 0 });
  t.after(() => stores.db.close());

  const bytes = textBytes("payload");
  const contentHash = sha256Hex(bytes);
  const staged = store.stage({ contentHash, bytes });
  assert.equal(staged.status, "staged");
  if (staged.status !== "staged") return;

  // The process dies here, between the temporary write and the rename.
  assert.deepEqual(store.get(scope, contentHash), { status: "not-found" });
  assert.equal(store.usageBytes(), 0);
  assert.ok(existsSync(staged.staged.tempPath));

  const swept = store.sweep(new Date(Date.now() + 1_000));
  assert.equal(swept.deletedTempFiles, 1);
  assert.equal(swept.deletedBlobs, 0);
  assert.equal(existsSync(staged.staged.tempPath), false);
  assert.deepEqual(store.get(scope, contentHash), { status: "not-found" });
});

test("put stores bytes once and get verifies them before returning", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));
  const { stores, store, scope } = openBlobStore(root);
  t.after(() => stores.db.close());

  const bytes = textBytes("exact captured output");
  const contentHash = sha256Hex(bytes);

  const stored = store.put(scope, { contentHash, bytes });
  assert.equal(stored.status, "stored");
  if (stored.status !== "stored") return;
  assert.equal(stored.blob.contentHash, contentHash);
  assert.equal(stored.blob.sizeBytes, bytes.byteLength);
  assert.deepEqual(stored.blob.scope, scope);
  assert.ok(Date.parse(stored.blob.expiresAt) > Date.now());

  const found = store.get(scope, contentHash);
  assert.equal(found.status, "found");
  if (found.status !== "found") return;
  assert.deepEqual(found.value.bytes, bytes);
  assert.equal(store.usageBytes(), bytes.byteLength);

  const again = store.put(scope, { contentHash, bytes });
  assert.equal(again.status, "stored");
  assert.equal(store.usageBytes(), bytes.byteLength);
});

test("a corrupted blob file is reported, never returned", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));
  const { stores, store, scope } = openBlobStore(root);
  t.after(() => stores.db.close());

  const bytes = textBytes("exact captured output");
  const contentHash = sha256Hex(bytes);
  assert.equal(store.put(scope, { contentHash, bytes }).status, "stored");

  writeFileSync(blobFilePath(root.blobRoot, scope, contentHash), textBytes("tampered"));
  assert.deepEqual(store.get(scope, contentHash), {
    status: "unavailable",
    reason: "blob-hash-mismatch",
  });
});

test("bytes that do not match the declared hash are rejected", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));
  const { stores, store, scope } = openBlobStore(root);
  t.after(() => stores.db.close());

  const bytes = textBytes("payload");
  const declared = sha256Hex(textBytes("something else"));

  assert.deepEqual(store.put(scope, { contentHash: declared, bytes }), {
    status: "invalid",
    reason: "content-hash-mismatch",
  });
  assert.equal(store.usageBytes(), 0);
  assert.deepEqual(store.get(scope, declared), { status: "not-found" });
  assert.deepEqual(store.get(scope, sha256Hex(bytes)), { status: "not-found" });
});

test("a blob larger than the per-blob bound is rejected without throwing", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));
  const { stores, store, scope } = openBlobStore(root, { maxBlobBytes: 8 });
  t.after(() => stores.db.close());

  const bytes = textBytes("more than eight bytes");
  assert.deepEqual(store.put(scope, { contentHash: sha256Hex(bytes), bytes }), {
    status: "rejected",
    reason: "too-large",
  });
  assert.equal(store.usageBytes(), 0);
});

test("a write beyond the store budget is rejected and the store keeps working", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));
  const { stores, store, scope } = openBlobStore(root, {
    maxStoreMiB: 1,
    maxBlobBytes: 2 * 1024 * 1024,
  });
  t.after(() => stores.db.close());

  const first = new Uint8Array(600 * 1024).fill(1);
  const second = new Uint8Array(600 * 1024).fill(2);
  assert.equal(store.put(scope, { contentHash: sha256Hex(first), bytes: first }).status, "stored");
  assert.deepEqual(store.put(scope, { contentHash: sha256Hex(second), bytes: second }), {
    status: "rejected",
    reason: "budget-exceeded",
  });
  assert.equal(store.usageBytes(), first.byteLength);
  assert.equal(store.get(scope, sha256Hex(first)).status, "found");
  assert.deepEqual(store.get(scope, sha256Hex(second)), { status: "not-found" });
});

test("expiry then sweep deletes only expired unreferenced blobs and leaves foreign files alone", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));
  const { stores, store, scope } = openBlobStore(root);
  t.after(() => stores.db.close());

  const expired = textBytes("expired output");
  const kept = textBytes("kept output");
  const referenced = textBytes("referenced output");
  const expiredHash = sha256Hex(expired);
  const keptHash = sha256Hex(kept);
  const referencedHash = sha256Hex(referenced);

  assert.equal(
    store.put(scope, { contentHash: expiredHash, bytes: expired, expiresAt: inDays(-1) }).status,
    "stored",
  );
  assert.equal(store.put(scope, { contentHash: keptHash, bytes: kept, expiresAt: inDays(1) }).status, "stored");
  assert.equal(
    store.put(scope, { contentHash: referencedHash, bytes: referenced, expiresAt: inDays(-1) }).status,
    "stored",
  );

  const testScope = { workspaceId: scope.workspaceId, sessionId: scope.sessionId, branchId: "main" };
  const recorded = stores.toolResults.record(
    toolResultRecord(testScope, {
      rawBlobId: referencedHash,
      contentHash: referencedHash,
      receivedAt: new Date().toISOString(),
    }),
  );
  assert.equal(recorded.status, "found");

  const foreignRoot = join(root.blobRoot, "notes.txt");
  const scopeDir = join(root.blobRoot, "blobs", scopeDirectoryName(scope));
  mkdirSync(scopeDir, { recursive: true });
  const foreignScoped = join(scopeDir, "keep.txt");
  const agedOrphan = join(scopeDir, `${"f".repeat(64)}.blob`);
  const freshOrphan = join(scopeDir, `${"e".repeat(64)}.blob`);
  writeFileSync(foreignRoot, "keep me");
  writeFileSync(foreignScoped, "keep me too");
  writeFileSync(agedOrphan, "orphan blob file");
  writeFileSync(freshOrphan, "orphan blob file");
  // Age one orphan past the sweep grace period; the other may belong to a live write.
  const anHourAgo = new Date(Date.now() - 3_600_000);
  utimesSync(agedOrphan, anHourAgo, anHourAgo);

  const swept = store.sweep(new Date());
  assert.equal(swept.deletedBlobs, 1);
  assert.equal(swept.deletedOrphanFiles, 1);

  assert.deepEqual(store.get(scope, expiredHash), { status: "not-found" });
  assert.equal(store.get(scope, keptHash).status, "found");
  assert.deepEqual(store.get(scope, referencedHash), { status: "expired" });

  assert.equal(existsSync(blobFilePath(root.blobRoot, scope, expiredHash)), false);
  assert.equal(existsSync(blobFilePath(root.blobRoot, scope, keptHash)), true);
  assert.equal(existsSync(blobFilePath(root.blobRoot, scope, referencedHash)), true);
  assert.equal(existsSync(agedOrphan), false);
  assert.equal(existsSync(freshOrphan), true);
  assert.equal(readFileSync(foreignRoot, "utf8"), "keep me");
  assert.equal(readFileSync(foreignScoped, "utf8"), "keep me too");

  const laterSweep = store.sweep(new Date(Date.now() + 120_000));
  assert.equal(laterSweep.deletedOrphanFiles, 1);
  assert.equal(existsSync(freshOrphan), false);
});

test("a blob is never served outside its workspace and session", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));
  const { stores, store, scope } = openBlobStore(root);
  t.after(() => stores.db.close());

  const otherSession = storageScope(registerTestScope(stores, { sessionId: "s-2" }));
  const otherWorkspace = storageScope(registerTestScope(stores, { workspaceId: "ws-2", sessionId: "s-2" }));

  const bytes = textBytes("scoped output");
  const contentHash = sha256Hex(bytes);
  assert.equal(store.put(scope, { contentHash, bytes }).status, "stored");

  assert.deepEqual(store.get(otherSession, contentHash), { status: "denied", reason: "cross-scope" });
  assert.deepEqual(store.get(otherWorkspace, contentHash), { status: "denied", reason: "cross-scope" });
  assert.equal(store.get(scope, contentHash).status, "found");
});

test("path traversal blob ids are rejected", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));
  const { stores, store, scope } = openBlobStore(root);
  t.after(() => stores.db.close());

  for (const id of ["../../etc/passwd", "..\\..\\windows", `${"a".repeat(64)}/../../x`, "A".repeat(64), ""]) {
    assert.deepEqual(store.get(scope, id), { status: "denied", reason: "invalid-blob-id" });
  }
  assert.deepEqual(store.put(scope, { contentHash: "../../escape", bytes: textBytes("x") }), {
    status: "invalid",
    reason: "invalid-content-hash",
  });
  assert.deepEqual(store.put(scope, { contentHash: "abc", bytes: textBytes("x") }), {
    status: "invalid",
    reason: "invalid-content-hash",
  });
  assert.deepEqual(store.get(scope, "not-a-path"), { status: "denied", reason: "invalid-blob-id" });

  const outside = join(root.dir, "outside.txt");
  writeFileSync(outside, "keep");
  assert.deepEqual(
    store.commit(scope, {
      contentHash: sha256Hex(textBytes("x")),
      sizeBytes: 1,
      tempPath: outside,
    }),
    { status: "denied", reason: "staged-path-outside-store" },
  );
  assert.equal(readFileSync(outside, "utf8"), "keep");
});

test("retainRaw=false stores nothing and says so", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));
  const { stores, store, scope } = openBlobStore(root, { retainRaw: false });
  t.after(() => stores.db.close());

  const bytes = textBytes("raw output");
  const contentHash = sha256Hex(bytes);

  assert.deepEqual(store.put(scope, { contentHash, bytes }), {
    status: "disabled",
    reason: "raw-retention-disabled",
  });
  assert.deepEqual(store.stage({ contentHash, bytes }), {
    status: "disabled",
    reason: "raw-retention-disabled",
  });
  assert.equal(store.usageBytes(), 0);
  assert.deepEqual(store.get(scope, contentHash), { status: "not-found" });
  assert.equal(existsSync(join(root.blobRoot, "blobs")), false);

  const swept = store.sweep(new Date());
  assert.equal(swept.deletedBlobs, 0);
  assert.equal(swept.deletedTempFiles, 0);
});

test("the store never follows a symlink out of its root", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));
  const { stores, store, scope } = openBlobStore(root);
  t.after(() => stores.db.close());

  const bytes = textBytes("symlinked output");
  const contentHash = sha256Hex(bytes);
  assert.equal(store.put(scope, { contentHash, bytes }).status, "stored");

  const outside = join(root.dir, "outside.txt");
  writeFileSync(outside, "keep");
  const blobPath = blobFilePath(root.blobRoot, scope, contentHash);
  unlinkSync(blobPath);
  symlinkSync(outside, blobPath);

  assert.deepEqual(store.get(scope, contentHash), {
    status: "unavailable",
    reason: "blob-not-regular-file",
  });

  const swept = store.sweep(new Date(Date.now() + 8 * 86_400_000));
  assert.equal(swept.deletedBlobs, 1);
  assert.equal(swept.deletedOrphanFiles, 0);
  assert.equal(readFileSync(outside, "utf8"), "keep");
});
