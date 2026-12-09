import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { openStorage } from "../../../lib/storage/index.ts";
import {
  deltaInput,
  makeTempRoot,
  openTestStores,
  registerTestScope,
  removeTempRoot,
  resultDeltaRecord,
  storageScope,
} from "./support.ts";

function storedRows(db: DatabaseSync): number {
  const row = db.prepare("SELECT count(*) AS total FROM result_deltas").get();
  return typeof row?.["total"] === "number" ? row["total"] : 0;
}

test("a recorded delta round-trips with its counters, kinds and window movement", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));
  const stores = openTestStores(root);
  t.after(() => stores.db.close());
  const scope = registerTestScope(stores);

  const input = resultDeltaRecord(scope, { baselineId: "tr-0" });
  const written = stores.deltas.record(input);
  assert.equal(written.status, "found");
  if (written.status !== "found") return;
  assert.deepEqual(written.value, input);

  const read = stores.deltas.byId(storageScope(scope), "rd-1");
  assert.equal(read.status, "found");
  if (read.status !== "found") return;
  assert.deepEqual(read.value.delta, {
    state: "changed",
    changes: ["items-added"],
    total: 8,
    added: 2,
    removed: 0,
    modified: 0,
    unchanged: 6,
    outsideWindow: 2,
    completeness: "complete",
  });
  assert.equal(read.value.snapshotId, "tr-1");
  assert.equal(read.value.baselineId, "tr-0");
});

test("latest returns the newest delta of one operation in one branch, and nothing else", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));
  const stores = openTestStores(root);
  t.after(() => stores.db.close());
  const scope = registerTestScope(stores);

  const first = deltaInput(scope, { state: "unchanged", changes: [], unchanged: 8, added: 0, outsideWindow: 0 });
  assert.equal(stores.deltas.record(first).status, "found");
  const second = deltaInput(scope, { added: 3, unchanged: 5, outsideWindow: 3 });
  const secondRecord = { ...second, id: "rd-2" };
  assert.equal(stores.deltas.record(secondRecord).status, "found");
  const otherOperation = { ...resultDeltaRecord(scope), id: "rd-3", operationHash: "1".repeat(64) };
  assert.equal(stores.deltas.record(otherOperation).status, "found");

  const latest = stores.deltas.latest(storageScope(scope), scope.branchId, "0".repeat(64));
  assert.equal(latest.status, "found");
  if (latest.status !== "found") return;
  assert.equal(latest.value.id, "rd-2");
  assert.equal(latest.value.delta.added, 3);

  assert.deepEqual(stores.deltas.latest(storageScope(scope), "other-branch", "0".repeat(64)), { status: "not-found" });
  assert.deepEqual(stores.deltas.latest(storageScope(scope), scope.branchId, "2".repeat(64)), { status: "not-found" });
});

test("a delta outside the caller's scope is denied and never returned", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));
  const stores = openTestStores(root);
  t.after(() => stores.db.close());
  const owner = registerTestScope(stores);
  const other = registerTestScope(stores, { sessionId: "s-2" });
  assert.equal(stores.deltas.record(resultDeltaRecord(owner)).status, "found");

  assert.deepEqual(stores.deltas.byId(storageScope(other), "rd-1"), { status: "denied", reason: "cross-scope" });
  assert.deepEqual(stores.deltas.latest(storageScope(other), owner.branchId, "0".repeat(64)), {
    status: "not-found",
  });
});

test("a delta row that cannot be true is rejected instead of stored", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));
  const stores = openTestStores(root);
  t.after(() => stores.db.close());
  const scope = registerTestScope(stores);

  const invalid: ReadonlyArray<[string, ReturnType<typeof resultDeltaRecord>]> = [
    ["missing-delta-identity", resultDeltaRecord(scope, { id: "" })],
    ["invalid-operation-hash", resultDeltaRecord(scope, { operationHash: "op-1" })],
    ["invalid-timestamp", resultDeltaRecord(scope, { createdAt: "yesterday" })],
    ["invalid-state", deltaInput(scope, { state: "full" as never })],
    ["invalid-completeness", deltaInput(scope, { completeness: "maybe" as never })],
    ["unknown-change-kind", deltaInput(scope, { changes: ["surprise" as never] })],
    ["duplicate-change-kind", deltaInput(scope, { changes: ["counts", "counts"] })],
    ["unchanged-with-changes", deltaInput(scope, { state: "unchanged", changes: ["counts"] })],
    ["changed-without-changes", deltaInput(scope, { state: "changed", changes: [] })],
    ["unknown-without-reason", deltaInput(scope, { state: "unknown", changes: ["completeness"] })],
    ["reason-without-unknown", deltaInput(scope, { reason: "fingerprint-mismatch" })],
    ["unknown-reason", deltaInput(scope, { state: "unknown", changes: ["completeness"], reason: "vibes" as never })],
    ["invalid-counts", deltaInput(scope, { added: -1 })],
    ["invalid-counts", deltaInput(scope, { total: 1.5 })],
  ];

  for (const [reason, record] of invalid) {
    assert.deepEqual(stores.deltas.record(record), { status: "invalid", reason }, reason);
  }
  assert.equal(storedRows(stores.db), 0);
});

test("deleting the session removes its deltas and leaves the other session's rows", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));
  const stores = openTestStores(root);
  t.after(() => stores.db.close());
  const owner = registerTestScope(stores);
  const other = registerTestScope(stores, { sessionId: "s-2" });
  assert.equal(stores.deltas.record(resultDeltaRecord(owner)).status, "found");
  assert.equal(stores.deltas.record(resultDeltaRecord(other, { id: "rd-2" })).status, "found");

  stores.db
    .prepare("DELETE FROM sessions WHERE workspace_id = ? AND session_id = ?")
    .run(owner.workspaceId, owner.sessionId);

  assert.deepEqual(stores.deltas.byId(storageScope(owner), "rd-1"), { status: "not-found" });
  assert.equal(stores.deltas.byId(storageScope(other), "rd-2").status, "found");
});

test("the composition root exposes the delta repository beside the other stores", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));
  const opened = openStorage({
    databasePath: root.databasePath,
    blobRoot: root.blobRoot,
    retainRaw: false,
    retentionDays: 7,
    maxStoreMiB: 8,
  });
  assert.equal(opened.status, "opened");
  if (opened.status !== "opened") return;
  t.after(() => opened.storage.close());

  const scope = registerTestScope(opened.storage);
  assert.equal(opened.storage.deltas.record(resultDeltaRecord(scope)).status, "found");
  assert.equal(opened.storage.deltas.byId(storageScope(scope), "rd-1").status, "found");
});
