import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";

import { blobFilePath, scopeDirectoryName, tempDirectory } from "../../../../lib/storage/blobs/paths.ts";
import { openStorage, type OpenedStorage } from "../../../../lib/storage/index.ts";
import {
  cleanupRecallStore,
  formatCleanupReport,
  type CleanupOptions,
} from "../../../../lib/pi/commands/cleanup.ts";
import { recallStorePaths, readStoreSchema, type StorePaths } from "../../../../lib/pi/commands/store.ts";
import { LATEST_SCHEMA_VERSION } from "../../../../lib/storage/sqlite/migrations.ts";
import { sha256Hex, textBytes } from "../../storage/support.ts";

const roots: string[] = [];
const SCOPE = { workspaceId: "ws-1", sessionId: "s-1" };
const STORE_SETTINGS = { retainRaw: true, retentionDays: 7, maxStoreMiB: 64 };

after(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
});

interface Fixture {
  agentDir: string;
  paths: StorePaths;
}

function fixture(): Fixture {
  const dir = mkdtempSync(join(tmpdir(), "pi-ci-cleanup-"));
  roots.push(dir);
  const agentDir = join(dir, "agent");
  return { agentDir, paths: recallStorePaths(agentDir) };
}

/** Opens the store the way the runtime does, registers one scope and returns it. */
function openStore(paths: StorePaths): OpenedStorage {
  const opened = openStorage({
    databasePath: paths.database,
    blobRoot: paths.blobs,
    ...STORE_SETTINGS,
  });
  assert.equal(opened.status, "opened");
  if (opened.status !== "opened") {
    throw new Error("store did not open");
  }
  assert.equal(opened.storage.workspaces.register({ id: SCOPE.workspaceId, root: "/repo/one" }).status, "found");
  assert.equal(
    opened.storage.sessions.record({
      ...SCOPE,
      branchId: "main",
      startedAt: new Date(0).toISOString(),
    }).status,
    "found",
  );
  return opened.storage;
}

function age(path: string, ms: number): void {
  const when = new Date(Date.now() - ms);
  utimesSync(path, when, when);
}

function putBlob(store: OpenedStorage, text: string, expiresAt: string): string {
  const bytes = textBytes(text);
  const contentHash = sha256Hex(bytes);
  const stored = store.blobs.put(SCOPE, { contentHash, bytes, expiresAt });
  assert.equal(stored.status, "stored");
  return contentHash;
}

function inDays(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString();
}

function cleanupOptions(fixture: Fixture): CleanupOptions {
  return { agentDir: fixture.agentDir, ...STORE_SETTINGS };
}

test("cleanup deletes expired blobs, orphan files and stale temp files, and nothing else", () => {
  const { agentDir, paths } = fixture();
  const store = openStore(paths);
  const expired = putBlob(store, "expired output", inDays(-1));
  const kept = putBlob(store, "kept output", inDays(1));
  store.close();

  const scopeDir = join(paths.blobs, "blobs", scopeDirectoryName(SCOPE));
  mkdirSync(scopeDir, { recursive: true });
  const agedOrphan = join(scopeDir, `${"f".repeat(64)}.blob`);
  const freshOrphan = join(scopeDir, `${"e".repeat(64)}.blob`);
  writeFileSync(agedOrphan, "orphan blob file");
  writeFileSync(freshOrphan, "orphan blob file");
  age(agedOrphan, 3_600_000);

  const foreignRoot = join(paths.blobs, "notes.txt");
  const foreignScoped = join(scopeDir, "keep.txt");
  writeFileSync(foreignRoot, "keep me");
  writeFileSync(foreignScoped, "keep me too");

  mkdirSync(tempDirectory(paths.blobs), { recursive: true });
  const staleTemp = join(tempDirectory(paths.blobs), "stale-write.blob");
  const freshTemp = join(tempDirectory(paths.blobs), "live-write.blob");
  writeFileSync(staleTemp, "stale temporary file");
  writeFileSync(freshTemp, "live temporary file");
  age(staleTemp, 3_600_000);

  const report = cleanupRecallStore(cleanupOptions({ agentDir, paths }));

  assert.deepEqual(report, {
    status: "cleaned",
    deletedBlobs: 1,
    deletedOrphanFiles: 1,
    deletedTempFiles: 1,
  });
  assert.equal(existsSync(blobFilePath(paths.blobs, SCOPE, expired)), false);
  assert.equal(existsSync(blobFilePath(paths.blobs, SCOPE, kept)), true);
  assert.equal(existsSync(agedOrphan), false);
  assert.equal(existsSync(freshOrphan), true);
  assert.equal(readFileSync(foreignRoot, "utf8"), "keep me");
  assert.equal(readFileSync(foreignScoped, "utf8"), "keep me too");
  assert.equal(existsSync(staleTemp), false);
  assert.equal(existsSync(freshTemp), true);
  assert.equal(
    formatCleanupReport(report),
    "cleanup: deleted expired blobs: 1, orphan files: 1, stale temp files: 1",
  );
});

test("cleanup refuses and deletes nothing when the store's own database is absent", () => {
  const { agentDir, paths } = fixture();
  mkdirSync(tempDirectory(paths.blobs), { recursive: true });
  const staleTemp = join(tempDirectory(paths.blobs), "stale-write.blob");
  writeFileSync(staleTemp, "stale temporary file");
  age(staleTemp, 3_600_000);

  const report = cleanupRecallStore(cleanupOptions({ agentDir, paths }));

  assert.deepEqual(report, { status: "refused", reason: "no-store-database" });
  assert.equal(
    formatCleanupReport(report),
    "cleanup: refused (no store database at the recall store root; nothing was deleted)",
  );
  assert.equal(existsSync(staleTemp), true);
});

test("cleanup refuses a database written by a newer build instead of touching it", () => {
  const { agentDir, paths } = fixture();
  openStore(paths).close();
  const db = new DatabaseSync(paths.database);
  db.exec("PRAGMA user_version = 99");
  db.close();

  mkdirSync(tempDirectory(paths.blobs), { recursive: true });
  const staleTemp = join(tempDirectory(paths.blobs), "stale-write.blob");
  writeFileSync(staleTemp, "stale temporary file");
  age(staleTemp, 3_600_000);

  const report = cleanupRecallStore(cleanupOptions({ agentDir, paths }));

  assert.deepEqual(report, {
    status: "refused",
    reason: "storage-unavailable",
    detail: `database schema 99 is newer than supported ${LATEST_SCHEMA_VERSION}`,
  });
  assert.equal(
    formatCleanupReport(report),
    `cleanup: refused (store unavailable: database schema 99 is newer than supported ${LATEST_SCHEMA_VERSION}; nothing was deleted)`,
  );
  assert.equal(existsSync(staleTemp), true);
});

test("a store with nothing to delete reports zero counts", () => {
  const { agentDir, paths } = fixture();
  const store = openStore(paths);
  putBlob(store, "live output", inDays(1));
  store.close();

  const report = cleanupRecallStore(cleanupOptions({ agentDir, paths }));

  assert.deepEqual(report, {
    status: "cleaned",
    deletedBlobs: 0,
    deletedOrphanFiles: 0,
    deletedTempFiles: 0,
  });
  assert.equal(
    formatCleanupReport(report),
    "cleanup: deleted expired blobs: 0, orphan files: 0, stale temp files: 0",
  );
});

test("the store schema report reads the version and the warnings of the store it opened", () => {
  const { paths } = fixture();
  openStore(paths).close();

  const schema = readStoreSchema(paths.database);

  assert.ok(schema);
  assert.equal(schema.schemaVersion, LATEST_SCHEMA_VERSION);
  assert.ok(Array.isArray(schema.warnings));
});

test("a database that cannot be opened reports no schema instead of a guess", () => {
  const { paths } = fixture();
  mkdirSync(paths.root, { recursive: true });
  writeFileSync(paths.database, "not a database");

  assert.equal(readStoreSchema(paths.database), undefined);
});

test("refusal text for a missing runtime and a failed sweep", () => {
  assert.equal(
    formatCleanupReport({ status: "refused", reason: "no-runtime" }),
    "cleanup: refused (no store runtime in this session; nothing was deleted)",
  );
  assert.equal(
    formatCleanupReport({ status: "refused", reason: "error", detail: "sweep exploded" }),
    "cleanup: refused (error: sweep exploded; the sweep may be incomplete)",
  );
  assert.equal(
    formatCleanupReport({ status: "refused", reason: "storage-unavailable" }),
    "cleanup: refused (store unavailable: unknown reason; nothing was deleted)",
  );
});
