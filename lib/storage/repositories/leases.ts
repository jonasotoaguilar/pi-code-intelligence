import type { DatabaseSync } from "node:sqlite";

import type {
  LeaseAcquireRequest,
  LeaseOwner,
  LeaseRenewRequest,
  LeaseRequest,
  LeaseSweepReport,
  StorageResult,
  StorageScope,
  WorkspaceLease,
  WorkspaceLeaseRepository,
} from "../../../contracts/ports.ts";
import { mapSqliteFailure } from "../sqlite/failure.ts";
import { text, type Row } from "../sqlite/rows.ts";
import { canonicalTimestamp, isNonEmptyString } from "./records.ts";

const COLUMNS = "workspace_id, session_id, process_id, acquired_at, expires_at";

function mapLease(row: Row): WorkspaceLease {
  return {
    workspaceId: text(row, "workspace_id"),
    owner: { sessionId: text(row, "session_id"), processId: text(row, "process_id") },
    acquiredAt: text(row, "acquired_at"),
    expiresAt: text(row, "expires_at"),
  };
}

function sameOwner(row: Row, owner: LeaseOwner): boolean {
  return text(row, "session_id") === owner.sessionId && text(row, "process_id") === owner.processId;
}

/** The scope both authorizes and bounds every read and write of a lease row. */
function scopeFailure(scope: StorageScope, request: LeaseRequest): StorageResult<WorkspaceLease> | undefined {
  if (!isNonEmptyString(request.workspaceId) || !isNonEmptyString(request.owner.sessionId)) {
    return { status: "invalid", reason: "missing-lease-identity" };
  }
  if (!isNonEmptyString(request.owner.processId)) {
    return { status: "invalid", reason: "missing-lease-identity" };
  }
  if (scope.workspaceId !== request.workspaceId) {
    return { status: "denied", reason: "workspace-outside-scope" };
  }
  if (scope.sessionId !== request.owner.sessionId) {
    return { status: "denied", reason: "session-outside-scope" };
  }
  return undefined;
}

function windowOf(now: string, ttlMs: number): { now: string; expiresAt: string } | undefined {
  if (!Number.isInteger(ttlMs) || ttlMs < 1) {
    return undefined;
  }
  const acquiredAt = canonicalTimestamp(now);
  if (acquiredAt === undefined) {
    return undefined;
  }
  return { now: acquiredAt, expiresAt: new Date(Date.parse(acquiredAt) + ttlMs).toISOString() };
}

/**
 * One lease per workspace, keyed by the canonical checkout.
 *
 * Acquisition is a single atomic upsert, so of two processes racing for an expired
 * workspace exactly one writes the row and the other reports `conflict`. A live lease
 * owned by someone else is never overwritten, and every statement is owner-scoped, so a
 * late `release` cannot delete a lease a newer owner already took over.
 */
export function createLeaseRepository(db: DatabaseSync): WorkspaceLeaseRepository {
  const upsert = db.prepare(`
    INSERT INTO leases (${COLUMNS})
    VALUES (:workspaceId, :sessionId, :processId, :acquiredAt, :expiresAt)
    ON CONFLICT (workspace_id) DO UPDATE SET
      session_id = excluded.session_id,
      process_id = excluded.process_id,
      acquired_at = CASE
        WHEN leases.session_id = excluded.session_id AND leases.process_id = excluded.process_id
        THEN leases.acquired_at
        ELSE excluded.acquired_at
      END,
      expires_at = CASE
        WHEN leases.session_id = excluded.session_id AND leases.process_id = excluded.process_id
        THEN MAX(leases.expires_at, excluded.expires_at)
        ELSE excluded.expires_at
      END
    WHERE (
        leases.session_id = excluded.session_id AND leases.process_id = excluded.process_id
      )
      OR leases.expires_at <= excluded.acquired_at
    RETURNING ${COLUMNS}
  `);
  const selectByWorkspace = db.prepare(`SELECT ${COLUMNS} FROM leases WHERE workspace_id = ?`);
  const renewLive = db.prepare(`
    UPDATE leases
    SET expires_at = MAX(expires_at, :expiresAt)
    WHERE workspace_id = :workspaceId
      AND session_id = :sessionId
      AND process_id = :processId
      AND expires_at > :now
    RETURNING ${COLUMNS}
  `);
  const deleteOwned = db.prepare(`
    DELETE FROM leases
    WHERE workspace_id = ? AND session_id = ? AND process_id = ?
    RETURNING ${COLUMNS}
  `);
  const deleteExpired = db.prepare("DELETE FROM leases WHERE expires_at <= ?");

  const byWorkspace = (scope: StorageScope, workspaceId: string): StorageResult<WorkspaceLease> => {
    if (!isNonEmptyString(workspaceId)) {
      return { status: "invalid", reason: "missing-lease-identity" };
    }
    if (scope.workspaceId !== workspaceId) {
      return { status: "denied", reason: "workspace-outside-scope" };
    }
    const row = selectByWorkspace.get(workspaceId);
    return row === undefined ? { status: "not-found" } : { status: "found", value: mapLease(row) };
  };

  return {
    acquire(scope: StorageScope, request: LeaseAcquireRequest): StorageResult<WorkspaceLease> {
      const refused = scopeFailure(scope, request);
      if (refused !== undefined) {
        return refused;
      }
      const window = windowOf(request.now ?? new Date().toISOString(), request.ttlMs);
      if (window === undefined) {
        return { status: "invalid", reason: "invalid-lease-window" };
      }
      let row: Row | undefined;
      try {
        row = upsert.get({
          workspaceId: request.workspaceId,
          sessionId: request.owner.sessionId,
          processId: request.owner.processId,
          acquiredAt: window.now,
          expiresAt: window.expiresAt,
        }) as Row | undefined;
      } catch (error) {
        return mapSqliteFailure(error);
      }
      return row === undefined
        ? { status: "conflict", reason: "live-lease-held" }
        : { status: "found", value: mapLease(row) };
    },

    renew(scope: StorageScope, request: LeaseRenewRequest): StorageResult<WorkspaceLease> {
      const refused = scopeFailure(scope, request);
      if (refused !== undefined) {
        return refused;
      }
      const window = windowOf(request.now ?? new Date().toISOString(), request.ttlMs);
      if (window === undefined) {
        return { status: "invalid", reason: "invalid-lease-window" };
      }
      let row: Row | undefined;
      try {
        row = renewLive.get({
          workspaceId: request.workspaceId,
          sessionId: request.owner.sessionId,
          processId: request.owner.processId,
          expiresAt: window.expiresAt,
          now: window.now,
        }) as Row | undefined;
      } catch (error) {
        return mapSqliteFailure(error);
      }
      if (row !== undefined) {
        return { status: "found", value: mapLease(row) };
      }
      const current = selectByWorkspace.get(request.workspaceId);
      if (current === undefined) {
        return { status: "expired" };
      }
      // A lapsed lease of this owner is not resurrected silently: acquiring again is the
      // honest path, because another process may already have decided to proceed.
      return sameOwner(current, request.owner)
        ? { status: "expired" }
        : { status: "conflict", reason: "live-lease-held" };
    },

    release(scope: StorageScope, request: LeaseRequest): StorageResult<WorkspaceLease> {
      const refused = scopeFailure(scope, request);
      if (refused !== undefined) {
        return refused;
      }
      let row: Row | undefined;
      try {
        row = deleteOwned.get(request.workspaceId, request.owner.sessionId, request.owner.processId) as Row | undefined;
      } catch (error) {
        return mapSqliteFailure(error);
      }
      return row === undefined ? { status: "expired" } : { status: "found", value: mapLease(row) };
    },

    byWorkspace,

    sweep(now?: string): StorageResult<LeaseSweepReport> {
      const sweptAt = canonicalTimestamp(now ?? new Date().toISOString());
      if (sweptAt === undefined) {
        return { status: "invalid", reason: "invalid-timestamp" };
      }
      try {
        const result = deleteExpired.run(sweptAt);
        return { status: "found", value: { deletedLeases: Number(result.changes) } };
      } catch (error) {
        return mapSqliteFailure(error);
      }
    },
  };
}
