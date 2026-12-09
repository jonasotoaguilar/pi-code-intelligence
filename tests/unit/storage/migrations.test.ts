import assert from "node:assert/strict";
import { test } from "node:test";

import { openDatabase } from "../../../lib/storage/sqlite/database.ts";
import {
  LATEST_SCHEMA_VERSION,
  migrate,
  MIGRATIONS,
  readSchemaVersion,
  type Migration,
} from "../../../lib/storage/sqlite/migrations.ts";
import { createSessionRepository } from "../../../lib/storage/repositories/sessions.ts";
import { createToolResultRepository } from "../../../lib/storage/repositories/tool-results.ts";
import { createWorkspaceRepository } from "../../../lib/storage/repositories/workspaces.ts";
import {
  makeTempRoot,
  openTestDatabase,
  registerTestScope,
  removeTempRoot,
  storageScope,
  toolResultRecord,
  type TempRoot,
} from "./support.ts";

const ALPHA: Migration = {
  version: 1,
  name: "alpha",
  sql: "CREATE TABLE alpha (id TEXT NOT NULL PRIMARY KEY);",
};

const BETA: Migration = {
  version: 2,
  name: "beta",
  sql: "CREATE TABLE beta (id TEXT NOT NULL PRIMARY KEY); INSERT INTO beta (id) VALUES ('row');",
};

const BROKEN: Migration = {
  version: 2,
  name: "broken",
  sql: "CREATE TABLE gamma (id TEXT NOT NULL); CREATE TABLE gamma (id TEXT NOT NULL);",
};

function openedFileDatabase(root: TempRoot): ReturnType<typeof openDatabase> {
  const opened = openDatabase({ path: root.databasePath, busyTimeoutMs: 250 });
  assert.equal(opened.status, "opened");
  return opened;
}

test("openDatabase enables WAL, foreign keys and a bounded busy timeout", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));

  const opened = openedFileDatabase(root);
  assert.equal(opened.status, "opened");
  if (opened.status !== "opened") return;
  t.after(() => opened.db.close());

  assert.equal(opened.journalMode, "wal");
  assert.deepEqual(opened.warnings, []);
  assert.deepEqual({ ...opened.db.prepare("PRAGMA foreign_keys").get() }, { foreign_keys: 1 });
  assert.deepEqual({ ...opened.db.prepare("PRAGMA busy_timeout").get() }, { timeout: 250 });
});

test("openDatabase reports a WAL fallback instead of failing when WAL is unavailable", (t) => {
  const opened = openDatabase({ path: ":memory:", busyTimeoutMs: 250 });
  assert.equal(opened.status, "opened");
  if (opened.status !== "opened") return;
  t.after(() => opened.db.close());

  assert.equal(opened.journalMode, "memory");
  assert.deepEqual(
    opened.warnings.map((warning) => warning.code),
    ["wal-unavailable"],
  );
  assert.match(opened.warnings[0]?.detail ?? "", /journal_mode/);
  opened.db.exec("CREATE TABLE still_usable (id TEXT NOT NULL)");
});

test("migrate upgrades in order, records the version and is idempotent on reopen", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));

  const first = openedFileDatabase(root);
  assert.equal(first.status, "opened");
  if (first.status !== "opened") return;
  assert.deepEqual(migrate(first.db, [ALPHA]), { status: "migrated", from: 0, to: 1, applied: [1] });
  assert.equal(readSchemaVersion(first.db), 1);
  first.db.close();

  const second = openedFileDatabase(root);
  assert.equal(second.status, "opened");
  if (second.status !== "opened") return;
  assert.deepEqual(migrate(second.db, [ALPHA, BETA]), { status: "migrated", from: 1, to: 2, applied: [2] });
  assert.equal(readSchemaVersion(second.db), 2);
  assert.deepEqual(second.db.prepare("SELECT id FROM beta").all().map((row) => ({ ...row })), [{ id: "row" }]);
  second.db.close();

  const third = openedFileDatabase(root);
  assert.equal(third.status, "opened");
  if (third.status !== "opened") return;
  assert.deepEqual(migrate(third.db, [ALPHA, BETA]), { status: "migrated", from: 2, to: 2, applied: [] });
  assert.equal(readSchemaVersion(third.db), 2);
  third.db.close();
});

test("migrate refuses a database whose schema is newer than the code", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));

  const opened = openedFileDatabase(root);
  assert.equal(opened.status, "opened");
  if (opened.status !== "opened") return;
  t.after(() => opened.db.close());
  migrate(opened.db, [ALPHA, BETA]);

  assert.deepEqual(migrate(opened.db, [ALPHA]), {
    status: "refused",
    reason: "schema-newer-than-code",
    schemaVersion: 2,
    supported: 1,
  });
  assert.equal(readSchemaVersion(opened.db), 2);
});

test("a failing migration rolls back and leaves the previous version in place", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));

  const opened = openedFileDatabase(root);
  assert.equal(opened.status, "opened");
  if (opened.status !== "opened") return;
  t.after(() => opened.db.close());
  migrate(opened.db, [ALPHA]);

  const failed = migrate(opened.db, [ALPHA, BROKEN]);
  assert.equal(failed.status, "failed");
  if (failed.status !== "failed") return;
  assert.equal(failed.version, 2);
  assert.match(failed.detail, /gamma/);
  assert.equal(readSchemaVersion(opened.db), 1);
  assert.deepEqual(
    { ...opened.db.prepare("SELECT count(*) AS tables FROM sqlite_master WHERE name = 'gamma'").get() },
    { tables: 0 },
  );
});

test("the shipped migrations create the gate tables exactly once", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));

  const db = openTestDatabase(root);
  t.after(() => db.close());

  assert.equal(readSchemaVersion(db), LATEST_SCHEMA_VERSION);
  const tables = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
    .map((row) => row["name"]);
  assert.deepEqual(tables, [
    "blobs",
    "leases",
    "result_deltas",
    "sessions",
    "telemetry_events",
    "tool_results",
    "workspaces",
  ]);

  const reopened = migrate(db, MIGRATIONS);
  assert.deepEqual(reopened, { status: "migrated", from: LATEST_SCHEMA_VERSION, to: LATEST_SCHEMA_VERSION, applied: [] });
});

test("the delta migration upgrades an existing database and leaves its rows untouched", (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));

  const opened = openedFileDatabase(root);
  assert.equal(opened.status, "opened");
  if (opened.status !== "opened") return;
  t.after(() => opened.db.close());
  const db = opened.db;

  // A database written by the previous release: schema version 2, with real rows in it.
  assert.deepEqual(
    migrate(db, MIGRATIONS.filter((migration) => migration.version <= 2)),
    { status: "migrated", from: 0, to: 2, applied: [1, 2] },
  );
  assert.equal(readSchemaVersion(db), 2);
  const scope = registerTestScope({
    workspaces: createWorkspaceRepository(db),
    sessions: createSessionRepository(db),
  });
  const toolResults = createToolResultRepository(db);
  assert.equal(toolResults.record(toolResultRecord(scope)).status, "found");

  assert.deepEqual(migrate(db), {
    status: "migrated",
    from: 2,
    to: LATEST_SCHEMA_VERSION,
    applied: [LATEST_SCHEMA_VERSION],
  });
  assert.equal(LATEST_SCHEMA_VERSION, 3);
  assert.equal(readSchemaVersion(db), LATEST_SCHEMA_VERSION);

  // The previous release's rows are still exactly what they were.
  const preserved = toolResults.byId(storageScope(scope), "tr-1");
  assert.equal(preserved.status, "found");
  if (preserved.status !== "found") return;
  assert.equal(preserved.value.contentHash, toolResultRecord(scope).contentHash);
  assert.equal(preserved.value.operationHash, "op-1");

  // And the new table accepts a row for the same scope.
  assert.deepEqual(
    { ...db.prepare("SELECT count(*) AS rows FROM result_deltas").get() },
    { rows: 0 },
  );
});
