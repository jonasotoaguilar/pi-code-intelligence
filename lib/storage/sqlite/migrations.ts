import type { DatabaseSync } from "node:sqlite";

import { messageOf } from "./failure.ts";

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

/**
 * The gate schema: only what recall of captured results, retention configuration
 * and local telemetry need. Tables for later phases are added by later migrations.
 */
const GATE_SCHEMA = `
CREATE TABLE workspaces (
  id TEXT NOT NULL PRIMARY KEY,
  root TEXT NOT NULL,
  git_common_dir TEXT,
  git_dir TEXT,
  head TEXT,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX workspaces_canonical_root ON workspaces (root);

CREATE TABLE sessions (
  workspace_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  role TEXT,
  model_profile TEXT,
  started_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, session_id, branch_id),
  FOREIGN KEY (workspace_id) REFERENCES workspaces (id) ON DELETE CASCADE
);

CREATE TABLE tool_results (
  id TEXT NOT NULL PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  call_id TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  operation_hash TEXT NOT NULL,
  executed INTEGER NOT NULL CHECK (executed IN (0, 1)),
  execution_status TEXT NOT NULL
    CHECK (execution_status IN ('success', 'failure', 'cancelled', 'timeout', 'unknown')),
  exit_code INTEGER,
  exit_signal TEXT,
  duration_ms INTEGER,
  capture_level TEXT NOT NULL
    CHECK (capture_level IN ('raw', 'host-received', 'partial', 'none')),
  completeness TEXT NOT NULL CHECK (completeness IN ('complete', 'partial', 'unknown')),
  content_hash TEXT NOT NULL,
  raw_blob_id TEXT,
  normalized_blob_id TEXT,
  rendered_blob_id TEXT,
  received_at TEXT NOT NULL,
  UNIQUE (workspace_id, session_id, branch_id, call_id),
  FOREIGN KEY (workspace_id, session_id, branch_id)
    REFERENCES sessions (workspace_id, session_id, branch_id) ON DELETE CASCADE
);
CREATE INDEX tool_results_scope_time
  ON tool_results (workspace_id, session_id, branch_id, received_at);
CREATE INDEX tool_results_operation
  ON tool_results (workspace_id, session_id, branch_id, operation_hash, received_at);

CREATE TABLE blobs (
  content_hash TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, session_id, content_hash),
  FOREIGN KEY (workspace_id) REFERENCES workspaces (id) ON DELETE CASCADE
);
CREATE INDEX blobs_expiry ON blobs (expires_at);

CREATE TABLE telemetry_events (
  id INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT,
  session_id TEXT,
  call_id TEXT,
  event TEXT NOT NULL,
  event_count INTEGER NOT NULL CHECK (event_count >= 0),
  bytes INTEGER,
  content_hash TEXT,
  duration_ms INTEGER,
  recorded_at TEXT NOT NULL
);
CREATE INDEX telemetry_events_time ON telemetry_events (recorded_at);
CREATE INDEX telemetry_events_event
  ON telemetry_events (workspace_id, session_id, event, recorded_at);
`;

/**
 * Workspace leases (W02): one row per workspace is the whole mutual exclusion, so two
 * live owners are impossible and a stale row is taken over only at or after `expires_at`.
 * Expired rows grant nothing, which is why a crashed owner cannot block its workspace.
 */
const WORKSPACE_LEASES = `
CREATE TABLE leases (
  workspace_id TEXT NOT NULL PRIMARY KEY,
  session_id TEXT NOT NULL,
  process_id TEXT NOT NULL,
  acquired_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  FOREIGN KEY (workspace_id) REFERENCES workspaces (id) ON DELETE CASCADE
);
CREATE INDEX leases_expiry ON leases (expires_at);
`;

/**
 * Semantic deltas (O04): one row per comparison of two captures of the same operation, scoped to
 * workspace, session and branch like every other row and cascading with its session. `seq` is the
 * insertion order, so "the newest delta for this operation" stays deterministic when two
 * comparisons share a timestamp; the operation index makes that a single-row lookup.
 */
const RESULT_DELTAS = `
CREATE TABLE result_deltas (
  seq INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  workspace_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  operation_hash TEXT NOT NULL,
  snapshot_id TEXT NOT NULL,
  baseline_id TEXT,
  state TEXT NOT NULL CHECK (state IN ('unchanged', 'changed', 'unknown')),
  changes TEXT NOT NULL,
  reason TEXT,
  total INTEGER CHECK (total IS NULL OR total >= 0),
  added INTEGER NOT NULL CHECK (added >= 0),
  removed INTEGER NOT NULL CHECK (removed >= 0),
  modified INTEGER NOT NULL CHECK (modified >= 0),
  unchanged_count INTEGER NOT NULL CHECK (unchanged_count >= 0),
  outside_window INTEGER CHECK (outside_window IS NULL OR outside_window >= 0),
  completeness TEXT NOT NULL CHECK (completeness IN ('complete', 'partial', 'unknown')),
  created_at TEXT NOT NULL,
  FOREIGN KEY (workspace_id, session_id, branch_id)
    REFERENCES sessions (workspace_id, session_id, branch_id) ON DELETE CASCADE
);
CREATE INDEX result_deltas_operation
  ON result_deltas (workspace_id, session_id, branch_id, operation_hash, seq);
`;

export const MIGRATIONS: readonly Migration[] = Object.freeze([
  { version: 1, name: "gate-storage", sql: GATE_SCHEMA },
  { version: 2, name: "workspace-leases", sql: WORKSPACE_LEASES },
  { version: 3, name: "result-deltas", sql: RESULT_DELTAS },
]);

export const LATEST_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1]?.version ?? 0;

export type MigrationResult =
  | { status: "migrated"; from: number; to: number; applied: readonly number[] }
  | { status: "refused"; reason: "schema-newer-than-code"; schemaVersion: number; supported: number }
  | { status: "failed"; version: number; detail: string };

/** The version recorded in the database header, which SQLite keeps transactional. */
export function readSchemaVersion(db: DatabaseSync): number {
  const row = db.prepare("PRAGMA user_version").get();
  const value = row === undefined ? undefined : Object.values(row)[0];
  return typeof value === "number" ? value : 0;
}

function invalidList(migrations: readonly Migration[]): MigrationResult | undefined {
  for (const [index, migration] of migrations.entries()) {
    if (!Number.isInteger(migration.version) || migration.version < 1) {
      return { status: "failed", version: migration.version, detail: "migration versions must be positive integers" };
    }
    const previous = migrations[index - 1];
    if (previous !== undefined && previous.version >= migration.version) {
      return {
        status: "failed",
        version: migration.version,
        detail: `migrations must be ordered by increasing version (${previous.version} then ${migration.version})`,
      };
    }
  }
  return undefined;
}

/**
 * Applies every migration newer than the recorded version, each inside its own
 * transaction, so a failure leaves the previous version and schema in place.
 * A database written by a newer build is refused instead of being downgraded.
 */
export function migrate(db: DatabaseSync, migrations: readonly Migration[] = MIGRATIONS): MigrationResult {
  const from = readSchemaVersion(db);
  const ordered = [...migrations].sort((left, right) => left.version - right.version);
  const latest = ordered[ordered.length - 1]?.version ?? 0;

  const invalid = invalidList(ordered);
  if (invalid !== undefined) {
    return invalid;
  }
  if (from > latest) {
    return { status: "refused", reason: "schema-newer-than-code", schemaVersion: from, supported: latest };
  }

  const applied: number[] = [];
  for (const migration of ordered) {
    if (migration.version <= from) {
      continue;
    }
    let began = false;
    try {
      db.exec("BEGIN IMMEDIATE");
      began = true;
      // Revalidate inside the write lock (F09c): a concurrent initializer
      // may have applied this migration while we waited for the lock.
      if (readSchemaVersion(db) >= migration.version) {
        db.exec("COMMIT");
        began = false;
        continue;
      }
      db.exec(migration.sql);
      db.exec(`PRAGMA user_version = ${migration.version}`);
      db.exec("COMMIT");
    } catch (error) {
      if (began) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // A transaction SQLite already rolled back needs no second rollback.
        }
      }
      return { status: "failed", version: migration.version, detail: messageOf(error) };
    }
    applied.push(migration.version);
  }

  return { status: "migrated", from, to: readSchemaVersion(db), applied };
}
