import assert from "node:assert/strict";
import { test } from "node:test";

import { openStorage } from "../../../lib/storage/index.ts";
import { openDatabase } from "../../../lib/storage/sqlite/database.ts";
import { LATEST_SCHEMA_VERSION } from "../../../lib/storage/sqlite/migrations.ts";
import {
  makeTempRoot,
  registerTestScope,
  removeTempRoot,
  sha256Hex,
  storageScope,
  textBytes,
  toolResultRecord,
  type TempRoot,
} from "./support.ts";

function options(root: TempRoot) {
  return {
    databasePath: root.databasePath,
    blobRoot: root.blobRoot,
    retainRaw: true,
    retentionDays: 7,
    maxStoreMiB: 8,
  };
}

test("openStorage enables WAL, migrates and reopens the same database idempotently", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));

  const first = openStorage(options(root));
  assert.equal(first.status, "opened");
  if (first.status !== "opened") return;
  assert.equal(first.report.schemaVersion, LATEST_SCHEMA_VERSION);
  assert.equal(first.report.journalMode, "wal");
  assert.deepEqual(first.report.warnings, []);
  first.storage.close();

  const second = openStorage(options(root));
  assert.equal(second.status, "opened");
  if (second.status !== "opened") return;
  t.after(() => second.storage.close());
  assert.equal(second.report.schemaVersion, LATEST_SCHEMA_VERSION);
  assert.deepEqual(second.report.warnings, []);
});

test("openStorage refuses a database written by a newer build", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));

  const opened = openDatabase({ path: root.databasePath, busyTimeoutMs: 250 });
  assert.equal(opened.status, "opened");
  if (opened.status !== "opened") return;
  opened.db.exec("PRAGMA user_version = 99");
  opened.db.close();

  const result = openStorage(options(root));
  assert.equal(result.status, "unavailable");
  if (result.status !== "unavailable") return;
  assert.equal(result.reason, "schema-version-newer");
  assert.match(result.detail ?? "", /99/);

  // The refusal released the connection: another open still succeeds normally.
  const reopened = openDatabase({ path: root.databasePath, busyTimeoutMs: 250 });
  assert.equal(reopened.status, "opened");
  if (reopened.status !== "opened") return;
  reopened.db.close();
});

test("openStorage reports a WAL fallback instead of failing", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));

  const result = openStorage({ ...options(root), databasePath: ":memory:" });
  assert.equal(result.status, "opened");
  if (result.status !== "opened") return;
  t.after(() => result.storage.close());

  assert.deepEqual(
    result.report.warnings.map((warning) => warning.code),
    ["wal-unavailable"],
  );
  assert.equal(result.report.journalMode, "memory");
});

test("captured results and blobs survive a close and reopen", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));

  const first = openStorage(options(root));
  assert.equal(first.status, "opened");
  if (first.status !== "opened") return;

  const scope = registerTestScope(first.storage);
  const bytes = textBytes("output that survives restart");
  const contentHash = sha256Hex(bytes);
  const stored = first.storage.blobs.put(storageScope(scope), { contentHash, bytes });
  assert.equal(stored.status, "stored");

  const recorded = first.storage.toolResults.record(
    toolResultRecord(scope, { rawBlobId: contentHash, contentHash }),
  );
  assert.equal(recorded.status, "found");
  first.storage.close();

  const second = openStorage(options(root));
  assert.equal(second.status, "opened");
  if (second.status !== "opened") return;
  t.after(() => second.storage.close());

  const foundBytes = second.storage.blobs.get(storageScope(scope), contentHash);
  assert.equal(foundBytes.status, "found");
  if (foundBytes.status !== "found") return;
  assert.deepEqual(foundBytes.value.bytes, bytes);

  const foundResult = second.storage.toolResults.byCall(storageScope(scope), "main", "call-1");
  assert.equal(foundResult.status, "found");
  if (foundResult.status !== "found") return;
  assert.equal(foundResult.value.rawBlobId, contentHash);
});
