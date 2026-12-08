import assert from "node:assert/strict";
import { test } from "node:test";

import {
  makeTempRoot,
  openTestStores,
  registerTestScope,
  removeTempRoot,
  sha256Hex,
  storageScope,
  textBytes,
  toolResultRecord,
} from "./support.ts";

test("a canonical root belongs to one workspace only", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));
  const stores = openTestStores(root);
  t.after(() => stores.db.close());

  const registered = stores.workspaces.register({
    id: "ws-1",
    root: "/repo/one",
    gitCommonDir: "/repo/one/.git",
  });
  assert.equal(registered.status, "found");
  if (registered.status !== "found") return;
  assert.equal(registered.value.root, "/repo/one");
  assert.equal(registered.value.gitCommonDir, "/repo/one/.git");

  const refreshed = stores.workspaces.register({ id: "ws-1", root: "/repo/one", head: "abc123" });
  assert.equal(refreshed.status, "found");
  if (refreshed.status !== "found") return;
  assert.equal(refreshed.value.head, "abc123");

  assert.deepEqual(stores.workspaces.register({ id: "ws-2", root: "/repo/one" }), {
    status: "conflict",
    reason: "duplicate",
  });
  assert.deepEqual(stores.workspaces.byId("ws-2"), { status: "not-found" });

  const byRoot = stores.workspaces.byRoot("/repo/one");
  assert.equal(byRoot.status, "found");
  if (byRoot.status !== "found") return;
  assert.equal(byRoot.value.id, "ws-1");
  assert.deepEqual(stores.workspaces.byRoot("/repo/two"), { status: "not-found" });
});

test("a session is recorded once per workspace, session and branch", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));
  const stores = openTestStores(root);
  t.after(() => stores.db.close());

  const scope = registerTestScope(stores);
  assert.deepEqual(stores.sessions.record({ ...scope, startedAt: new Date(0).toISOString() }), {
    status: "conflict",
    reason: "duplicate",
  });

  const otherBranch = registerTestScope(stores, { branchId: "feature" });
  const found = stores.sessions.get(otherBranch);
  assert.equal(found.status, "found");
  if (found.status !== "found") return;
  assert.equal(found.value.branchId, "feature");

  assert.deepEqual(stores.sessions.get({ ...scope, branchId: "missing" }), { status: "not-found" });
  assert.equal(scope.workspaceId, otherBranch.workspaceId);
});

test("a call id is recorded once per workspace, session and branch", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));
  const stores = openTestStores(root);
  t.after(() => stores.db.close());

  const scope = registerTestScope(stores);
  const first = stores.toolResults.record(toolResultRecord(scope));
  assert.equal(first.status, "found");

  assert.deepEqual(stores.toolResults.record(toolResultRecord(scope, { id: "tr-2" })), {
    status: "conflict",
    reason: "duplicate",
  });

  const byCall = stores.toolResults.byCall(storageScope(scope), "main", "call-1");
  assert.equal(byCall.status, "found");
  if (byCall.status !== "found") return;
  assert.equal(byCall.value.id, "tr-1");

  const feature = registerTestScope(stores, { branchId: "feature" });
  const sameCallOtherBranch = stores.toolResults.record(
    toolResultRecord(feature, { id: "tr-3", callId: "call-1" }),
  );
  assert.equal(sameCallOtherBranch.status, "found");
});

test("a stored result is invisible outside its workspace and session", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));
  const stores = openTestStores(root);
  t.after(() => stores.db.close());

  const scope = registerTestScope(stores);
  const otherWorkspace = registerTestScope(stores, { workspaceId: "ws-2", sessionId: "s-2" });
  const otherSession = registerTestScope(stores, { sessionId: "s-2" });

  const contentHash = sha256Hex(textBytes("captured output"));
  const recorded = stores.toolResults.record(
    toolResultRecord(scope, {
      rawBlobId: contentHash,
      normalizedBlobId: "b".repeat(64),
      renderedBlobId: undefined,
    }),
  );
  assert.equal(recorded.status, "found");

  assert.deepEqual(stores.toolResults.byId(storageScope(otherWorkspace), "tr-1"), {
    status: "denied",
    reason: "cross-scope",
  });
  assert.deepEqual(stores.toolResults.byId(storageScope(otherSession), "tr-1"), {
    status: "denied",
    reason: "cross-scope",
  });
  assert.deepEqual(stores.toolResults.byCall(storageScope(otherWorkspace), "main", "call-1"), {
    status: "denied",
    reason: "cross-scope",
  });

  assert.deepEqual(stores.toolResults.byId(storageScope(scope), "tr-9"), { status: "not-found" });
  assert.deepEqual(stores.toolResults.byCall(storageScope(scope), "main", "call-9"), {
    status: "not-found",
  });

  const found = stores.toolResults.byId(storageScope(scope), "tr-1");
  assert.equal(found.status, "found");
  if (found.status !== "found") return;
  assert.deepEqual(found.value.execution, {
    executed: true,
    status: "success",
    exitCode: 0,
    durationMs: 12,
  });
  assert.equal(found.value.captureLevel, "host-received");
  assert.equal(found.value.completeness, "complete");
  assert.equal(found.value.rawBlobId, contentHash);
  assert.equal(found.value.normalizedBlobId, "b".repeat(64));
  assert.equal(found.value.renderedBlobId, undefined);
  assert.equal(found.value.receivedAt, new Date(0).toISOString());
});

test("recording a result for an unknown workspace or session is rejected, not thrown", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));
  const stores = openTestStores(root);
  t.after(() => stores.db.close());

  const scope = registerTestScope(stores);
  assert.deepEqual(
    stores.toolResults.record(
      toolResultRecord(scope, { scope: { workspaceId: "ws-9", sessionId: "s-9" } }),
    ),
    { status: "invalid", reason: "unknown-reference" },
  );
  assert.deepEqual(
    stores.toolResults.record(
      toolResultRecord(scope, { scope: { workspaceId: scope.workspaceId, sessionId: "s-9" } }),
    ),
    { status: "invalid", reason: "unknown-reference" },
  );
});

test("telemetry keeps counts and hashes for one scope", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));
  const stores = openTestStores(root);
  t.after(() => stores.db.close());

  const scope = registerTestScope(stores);
  const contentHash = sha256Hex(textBytes("output"));
  const recordedAt = new Date(0).toISOString();

  const appended = stores.telemetry.append({
    scope: storageScope(scope),
    callId: "call-1",
    event: "recall.hit",
    count: 2,
    bytes: 10,
    contentHash,
    durationMs: 3,
    recordedAt,
  });
  assert.equal(appended.status, "found");
  if (appended.status !== "found") return;
  assert.equal(typeof appended.value.id, "number");
  assert.equal(appended.value.event, "recall.hit");

  stores.telemetry.append({ event: "recall.hit", count: 3, recordedAt });
  stores.telemetry.append({ event: "recall.miss", count: 1, recordedAt });

  assert.equal(stores.telemetry.countByEvent(storageScope(scope), "recall.hit"), 2);
  assert.equal(stores.telemetry.countByEvent(undefined, "recall.hit"), 5);
  assert.equal(stores.telemetry.countByEvent(undefined, "recall.miss"), 1);
  assert.equal(stores.telemetry.countByEvent(undefined, "recall.unknown"), 0);
});

test("telemetry rejects free text names and impossible counts", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));
  const stores = openTestStores(root);
  t.after(() => stores.db.close());

  const recordedAt = new Date(0).toISOString();
  assert.deepEqual(
    stores.telemetry.append({ event: "Recall Hit: secret", count: 1, recordedAt }),
    { status: "invalid", reason: "invalid-event-name" },
  );
  assert.deepEqual(stores.telemetry.append({ event: "recall.hit", count: -1, recordedAt }), {
    status: "invalid",
    reason: "invalid-count",
  });
  assert.deepEqual(
    stores.telemetry.append({ event: "recall.hit", count: 1, contentHash: "not-a-hash", recordedAt }),
    { status: "invalid", reason: "invalid-content-hash" },
  );
  assert.equal(stores.telemetry.countByEvent(undefined, "recall.hit"), 0);
});
