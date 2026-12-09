/**
 * Workspace leases: one live owner per workspace, takeover only after expiry, renewal
 * without a second row, scope isolation and a migration that adds the table to an
 * existing database without touching its rows.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import type { LeaseOwner, StorageScope } from "../../../contracts/ports.ts";
import { openDatabase } from "../../../lib/storage/sqlite/database.ts";
import {
  LATEST_SCHEMA_VERSION,
  MIGRATIONS,
  migrate,
  readSchemaVersion,
} from "../../../lib/storage/sqlite/migrations.ts";
import {
  makeTempRoot,
  openTestStores,
  registerTestScope,
  removeTempRoot,
  type TempRoot,
} from "./support.ts";

const T0 = "2026-01-01T00:00:00.000Z";

/** An instant `offsetMs` after `T0`. Stored timestamps are canonical ISO strings. */
function at(offsetMs: number): string {
  return new Date(Date.parse(T0) + offsetMs).toISOString();
}

function owner(sessionId: string, processId = "p-1"): LeaseOwner {
  return { sessionId, processId };
}

function scopeOf(workspaceId: string, sessionId: string): StorageScope {
  return { workspaceId, sessionId };
}

function leaseRows(db: ReturnType<typeof openTestStores>["db"]): readonly Record<string, unknown>[] {
  return db
    .prepare("SELECT workspace_id, session_id, process_id, acquired_at, expires_at FROM leases")
    .all()
    .map((row) => ({ ...row }));
}

test("acquire stores one lease and release removes it", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));
  const stores = openTestStores(root);
  t.after(() => stores.db.close());
  const scope = registerTestScope(stores);
  const mine = owner(scope.sessionId);

  const acquired = stores.leases.acquire(scopeOf(scope.workspaceId, scope.sessionId), {
    workspaceId: scope.workspaceId,
    owner: mine,
    ttlMs: 60_000,
    now: T0,
  });
  assert.equal(acquired.status, "found");
  if (acquired.status !== "found") return;
  assert.deepEqual(acquired.value, {
    workspaceId: scope.workspaceId,
    owner: mine,
    acquiredAt: T0,
    expiresAt: at(60_000),
  });

  const found = stores.leases.byWorkspace(scopeOf(scope.workspaceId, scope.sessionId), scope.workspaceId);
  assert.equal(found.status, "found");
  assert.deepEqual(found.status === "found" ? found.value : undefined, acquired.value);

  const released = stores.leases.release(scopeOf(scope.workspaceId, scope.sessionId), {
    workspaceId: scope.workspaceId,
    owner: mine,
  });
  assert.equal(released.status, "found");
  assert.deepEqual(leaseRows(stores.db), []);
  assert.deepEqual(
    stores.leases.byWorkspace(scopeOf(scope.workspaceId, scope.sessionId), scope.workspaceId),
    { status: "not-found" },
  );
  assert.deepEqual(
    stores.leases.release(scopeOf(scope.workspaceId, scope.sessionId), { workspaceId: scope.workspaceId, owner: mine }),
    { status: "expired" },
  );
});

test("a second owner is refused while the lease is live", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));
  const stores = openTestStores(root);
  t.after(() => stores.db.close());
  const first = registerTestScope(stores);
  const second = registerTestScope(stores, { sessionId: "s-2" });

  assert.equal(
    stores.leases.acquire(scopeOf(first.workspaceId, first.sessionId), {
      workspaceId: first.workspaceId,
      owner: owner(first.sessionId),
      ttlMs: 60_000,
      now: T0,
    }).status,
    "found",
  );

  assert.deepEqual(
    stores.leases.acquire(scopeOf(second.workspaceId, second.sessionId), {
      workspaceId: second.workspaceId,
      owner: owner(second.sessionId),
      ttlMs: 60_000,
      now: at(1_000),
    }),
    { status: "conflict", reason: "live-lease-held" },
  );

  const held = stores.leases.byWorkspace(scopeOf(second.workspaceId, second.sessionId), second.workspaceId);
  assert.equal(held.status, "found");
  assert.deepEqual(held.status === "found" ? held.value.owner : undefined, owner(first.sessionId));
  assert.equal(leaseRows(stores.db).length, 1);
});

test("an expired lease is taken over by exactly one new owner", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));
  const stores = openTestStores(root);
  t.after(() => stores.db.close());
  const first = registerTestScope(stores);
  const second = registerTestScope(stores, { sessionId: "s-2" });
  const third = registerTestScope(stores, { sessionId: "s-3" });
  const ttlMs = 60_000;

  stores.leases.acquire(scopeOf(first.workspaceId, first.sessionId), {
    workspaceId: first.workspaceId,
    owner: owner(first.sessionId),
    ttlMs,
    now: T0,
  });

  const takeover = stores.leases.acquire(scopeOf(second.workspaceId, second.sessionId), {
    workspaceId: second.workspaceId,
    owner: owner(second.sessionId),
    ttlMs,
    now: at(ttlMs + 1),
  });
  assert.equal(takeover.status, "found");
  if (takeover.status !== "found") return;
  assert.equal(takeover.value.owner.sessionId, second.sessionId);
  assert.equal(takeover.value.acquiredAt, at(ttlMs + 1));
  assert.equal(takeover.value.expiresAt, at(ttlMs * 2 + 1));

  assert.deepEqual(
    stores.leases.acquire(scopeOf(third.workspaceId, third.sessionId), {
      workspaceId: third.workspaceId,
      owner: owner(third.sessionId),
      ttlMs,
      now: at(ttlMs + 2),
    }),
    { status: "conflict", reason: "live-lease-held" },
  );
  assert.equal(leaseRows(stores.db).length, 1);
});

test("a crashed owner stops blocking others after its expiry", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));
  const stores = openTestStores(root);
  t.after(() => stores.db.close());
  const crashed = registerTestScope(stores);
  const next = registerTestScope(stores, { sessionId: "s-2" });
  const ttlMs = 30_000;

  // The crashed process acquires and never releases; its row is the blocker.
  stores.leases.acquire(scopeOf(crashed.workspaceId, crashed.sessionId), {
    workspaceId: crashed.workspaceId,
    owner: owner(crashed.sessionId, "pid-crashed"),
    ttlMs,
    now: T0,
  });
  assert.equal(
    stores.leases.acquire(scopeOf(next.workspaceId, next.sessionId), {
      workspaceId: next.workspaceId,
      owner: owner(next.sessionId, "pid-next"),
      ttlMs,
      now: at(ttlMs - 1),
    }).status,
    "conflict",
  );

  const afterExpiry = stores.leases.acquire(scopeOf(next.workspaceId, next.sessionId), {
    workspaceId: next.workspaceId,
    owner: owner(next.sessionId, "pid-next"),
    ttlMs,
    now: at(ttlMs),
  });
  assert.equal(afterExpiry.status, "found");
  assert.equal(leaseRows(stores.db).length, 1);

  // The crashed owner's renewal is refused instead of resurrecting its lease.
  assert.deepEqual(
    stores.leases.renew(scopeOf(crashed.workspaceId, crashed.sessionId), {
      workspaceId: crashed.workspaceId,
      owner: owner(crashed.sessionId, "pid-crashed"),
      ttlMs,
      now: at(ttlMs + 1),
    }),
    { status: "conflict", reason: "live-lease-held" },
  );
});

test("renewal extends the live lease without creating a second row", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));
  const stores = openTestStores(root);
  t.after(() => stores.db.close());
  const scope = registerTestScope(stores);
  const mine = owner(scope.sessionId);
  const scoped = scopeOf(scope.workspaceId, scope.sessionId);

  const acquired = stores.leases.acquire(scoped, {
    workspaceId: scope.workspaceId,
    owner: mine,
    ttlMs: 60_000,
    now: T0,
  });
  assert.equal(acquired.status, "found");
  if (acquired.status !== "found") return;

  const renewed = stores.leases.renew(scoped, {
    workspaceId: scope.workspaceId,
    owner: mine,
    ttlMs: 60_000,
    now: at(30_000),
  });
  assert.equal(renewed.status, "found");
  if (renewed.status !== "found") return;
  assert.equal(renewed.value.expiresAt, at(90_000));
  assert.equal(renewed.value.acquiredAt, T0, "renewal keeps the acquisition time");
  assert.deepEqual(leaseRows(stores.db), [
    {
      workspace_id: scope.workspaceId,
      session_id: mine.sessionId,
      process_id: mine.processId,
      acquired_at: T0,
      expires_at: at(90_000),
    },
  ]);

  // A lapsed lease is not resurrected by renewal: acquiring again is the honest path.
  assert.deepEqual(
    stores.leases.renew(scoped, {
      workspaceId: scope.workspaceId,
      owner: mine,
      ttlMs: 60_000,
      now: at(120_000),
    }),
    { status: "expired" },
  );
});

test("a workspace outside the caller's scope is denied and never returned", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));
  const stores = openTestStores(root);
  t.after(() => stores.db.close());
  const first = registerTestScope(stores);
  const second = registerTestScope(stores, { workspaceId: "ws-2", sessionId: "s-2" });
  const firstScoped = scopeOf(first.workspaceId, first.sessionId);
  const secondScoped = scopeOf(second.workspaceId, second.sessionId);

  stores.leases.acquire(firstScoped, {
    workspaceId: first.workspaceId,
    owner: owner(first.sessionId),
    ttlMs: 60_000,
    now: T0,
  });

  // Workspace isolation: the other scope cannot read the row at all.
  const foreignRead = stores.leases.byWorkspace(secondScoped, first.workspaceId);
  assert.equal(foreignRead.status, "denied");
  assert.equal("value" in foreignRead, false, "a denied read carries no row");

  // Session isolation: a scope only ever acts for its own session.
  assert.equal(
    stores.leases.acquire(secondScoped, {
      workspaceId: second.workspaceId,
      owner: owner(first.sessionId),
      ttlMs: 60_000,
      now: T0,
    }).status,
    "denied",
  );
  assert.equal(
    stores.leases.acquire(secondScoped, {
      workspaceId: first.workspaceId,
      owner: owner(second.sessionId),
      ttlMs: 60_000,
      now: T0,
    }).status,
    "denied",
  );
  assert.equal(
    stores.leases.release(secondScoped, { workspaceId: first.workspaceId, owner: owner(first.sessionId) }).status,
    "denied",
  );
  assert.equal(
    stores.leases.renew(secondScoped, {
      workspaceId: first.workspaceId,
      owner: owner(first.sessionId),
      ttlMs: 60_000,
      now: at(1_000),
    }).status,
    "denied",
  );

  // Each workspace still holds its own lease independently.
  assert.equal(
    stores.leases.acquire(secondScoped, {
      workspaceId: second.workspaceId,
      owner: owner(second.sessionId),
      ttlMs: 60_000,
      now: T0,
    }).status,
    "found",
  );
  assert.equal(leaseRows(stores.db).length, 2);
});

test("the sweep deletes expired rows only", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));
  const stores = openTestStores(root);
  t.after(() => stores.db.close());
  const live = registerTestScope(stores);
  const lapsed = registerTestScope(stores, { workspaceId: "ws-2", sessionId: "s-2" });

  stores.leases.acquire(scopeOf(live.workspaceId, live.sessionId), {
    workspaceId: live.workspaceId,
    owner: owner(live.sessionId),
    ttlMs: 60_000,
    now: T0,
  });
  stores.leases.acquire(scopeOf(lapsed.workspaceId, lapsed.sessionId), {
    workspaceId: lapsed.workspaceId,
    owner: owner(lapsed.sessionId),
    ttlMs: 10_000,
    now: T0,
  });

  assert.deepEqual(stores.leases.sweep(at(20_000)), {
    status: "found",
    value: { deletedLeases: 1 },
  });
  assert.deepEqual(
    leaseRows(stores.db).map((row) => row["workspace_id"]),
    [live.workspaceId],
  );
});

test("the lease migration upgrades an existing database and keeps its rows", (t) => {
  const root: TempRoot = makeTempRoot();
  t.after(() => removeTempRoot(root));

  const gate = openDatabase({ path: root.databasePath, busyTimeoutMs: 250 });
  assert.equal(gate.status, "opened");
  if (gate.status !== "opened") return;
  t.after(() => gate.db.close());

  // A database at the gate schema, already holding a workspace and a session.
  const [gateMigration] = MIGRATIONS;
  assert.ok(gateMigration !== undefined);
  assert.deepEqual(migrate(gate.db, [gateMigration]), { status: "migrated", from: 0, to: 1, applied: [1] });
  gate.db
    .prepare("INSERT INTO workspaces (id, root, created_at) VALUES (?, ?, ?)")
    .run("ws-1", "/repo/ws-1", T0);
  gate.db
    .prepare(
      "INSERT INTO sessions (workspace_id, session_id, branch_id, started_at) VALUES (?, ?, ?, ?)",
    )
    .run("ws-1", "s-1", "main", T0);

  const upgraded = migrate(gate.db);
  assert.deepEqual(upgraded, {
    status: "migrated",
    from: 1,
    to: LATEST_SCHEMA_VERSION,
    applied: MIGRATIONS.slice(1).map((migration) => migration.version),
  });
  assert.equal(readSchemaVersion(gate.db), LATEST_SCHEMA_VERSION);
  assert.deepEqual(
    gate.db.prepare("SELECT id, root FROM workspaces").all().map((row) => ({ ...row })),
    [{ id: "ws-1", root: "/repo/ws-1" }],
  );
  assert.deepEqual(
    gate.db.prepare("SELECT session_id FROM sessions").all().map((row) => ({ ...row })),
    [{ session_id: "s-1" }],
  );

  // The migrated database takes a lease for the rows it already had.
  const leases = openTestStores(root);
  t.after(() => leases.db.close());
  const acquired = leases.leases.acquire(scopeOf("ws-1", "s-1"), {
    workspaceId: "ws-1",
    owner: owner("s-1"),
    ttlMs: 1_000,
    now: T0,
  });
  assert.equal(acquired.status, "found");
});
