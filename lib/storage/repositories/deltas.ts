import type { DatabaseSync } from "node:sqlite";

import {
  DELTA_CHANGE_KINDS,
  DELTA_STATES,
  DELTA_UNKNOWN_REASONS,
  type DeltaChangeKind,
  type DeltaState,
  type DeltaUnknownReason,
  type ResultDelta,
} from "../../../contracts/comparison.ts";
import type {
  Completeness,
  ResultDeltaRecord,
  ResultDeltaRepository,
  StorageResult,
  StorageScope,
} from "../../../contracts/ports.ts";
import { isSha256Hex } from "../hash.ts";
import { mapSqliteFailure } from "../sqlite/failure.ts";
import { integer, optionalInteger, optionalText, text, type Row } from "../sqlite/rows.ts";
import { isNonEmptyString, isTimestamp } from "./records.ts";

const COLUMNS = [
  "id",
  "workspace_id",
  "session_id",
  "branch_id",
  "operation_hash",
  "snapshot_id",
  "baseline_id",
  "state",
  "changes",
  "reason",
  "total",
  "added",
  "removed",
  "modified",
  "unchanged_count",
  "outside_window",
  "completeness",
  "created_at",
].join(", ");

const COMPLETENESS_VALUES: readonly Completeness[] = ["complete", "partial", "unknown"];
const STATES: readonly DeltaState[] = DELTA_STATES;
const REASONS: readonly DeltaUnknownReason[] = DELTA_UNKNOWN_REASONS;
const CHANGE_KINDS: readonly DeltaChangeKind[] = DELTA_CHANGE_KINDS;

function decodeChanges(value: string): DeltaChangeKind[] {
  const parsed: unknown = JSON.parse(value);
  if (!Array.isArray(parsed) || parsed.some((kind) => !CHANGE_KINDS.includes(kind as DeltaChangeKind))) {
    throw new TypeError(`stored delta changes are not a list of known change kinds: ${value.slice(0, 80)}`);
  }
  return parsed as DeltaChangeKind[];
}

function mapDelta(row: Row): ResultDeltaRecord {
  const state = text(row, "state") as DeltaState;
  const delta: ResultDelta = {
    state,
    changes: decodeChanges(text(row, "changes")),
    added: integer(row, "added"),
    removed: integer(row, "removed"),
    modified: integer(row, "modified"),
    unchanged: integer(row, "unchanged_count"),
    completeness: text(row, "completeness") as Completeness,
  };
  const reason = optionalText(row, "reason");
  if (reason !== undefined) {
    delta.reason = reason as DeltaUnknownReason;
  }
  const total = optionalInteger(row, "total");
  if (total !== undefined) {
    delta.total = total;
  }
  const outsideWindow = optionalInteger(row, "outside_window");
  if (outsideWindow !== undefined) {
    delta.outsideWindow = outsideWindow;
  }

  const record: ResultDeltaRecord = {
    id: text(row, "id"),
    scope: { workspaceId: text(row, "workspace_id"), sessionId: text(row, "session_id") },
    branchId: text(row, "branch_id"),
    operationHash: text(row, "operation_hash"),
    snapshotId: text(row, "snapshot_id"),
    delta,
    createdAt: text(row, "created_at"),
  };
  const baselineId = optionalText(row, "baseline_id");
  if (baselineId !== undefined) {
    record.baselineId = baselineId;
  }
  return record;
}

function invalidRecordReason(record: ResultDeltaRecord): string | undefined {
  if (
    !isNonEmptyString(record.id) ||
    !isNonEmptyString(record.branchId) ||
    !isNonEmptyString(record.snapshotId) ||
    record.baselineId !== undefined && !isNonEmptyString(record.baselineId)
  ) {
    return "missing-delta-identity";
  }
  if (!isSha256Hex(record.operationHash)) {
    return "invalid-operation-hash";
  }
  if (!isTimestamp(record.createdAt)) {
    return "invalid-timestamp";
  }

  const { delta } = record;
  if (!STATES.includes(delta.state)) {
    return "invalid-state";
  }
  if (!COMPLETENESS_VALUES.includes(delta.completeness)) {
    return "invalid-completeness";
  }
  const changes = delta.changes;
  if (new Set(changes).size !== changes.length) {
    return "duplicate-change-kind";
  }
  for (const kind of changes) {
    if (!CHANGE_KINDS.includes(kind)) {
      return "unknown-change-kind";
    }
  }
  // A delta states the same fact twice otherwise: the counters are the changes.
  if (delta.state === "unchanged" && changes.length > 0) {
    return "unchanged-with-changes";
  }
  if (delta.state === "changed" && changes.length === 0) {
    return "changed-without-changes";
  }
  if (delta.state === "unknown" && delta.reason === undefined) {
    return "unknown-without-reason";
  }
  if (delta.state !== "unknown" && delta.reason !== undefined) {
    return "reason-without-unknown";
  }
  if (delta.reason !== undefined && !REASONS.includes(delta.reason)) {
    return "unknown-reason";
  }
  for (const value of [delta.total, delta.added, delta.removed, delta.modified, delta.unchanged, delta.outsideWindow]) {
    if (value !== undefined && (!Number.isInteger(value) || value < 0)) {
      return "invalid-counts";
    }
  }
  return undefined;
}

/**
 * Semantic deltas, scoped like every other row: a row outside the caller's workspace and session
 * is never returned, and the session foreign key removes a session's deltas with it.
 */
export function createResultDeltaRepository(db: DatabaseSync): ResultDeltaRepository {
  const insert = db.prepare(`
    INSERT INTO result_deltas (${COLUMNS})
    VALUES (
      :id, :workspaceId, :sessionId, :branchId, :operationHash, :snapshotId, :baselineId,
      :state, :changes, :reason, :total, :added, :removed, :modified, :unchangedCount,
      :outsideWindow, :completeness, :createdAt
    )
  `);
  const selectById = db.prepare(`SELECT ${COLUMNS} FROM result_deltas WHERE id = ?`);
  const selectLatest = db.prepare(`
    SELECT ${COLUMNS} FROM result_deltas
    WHERE workspace_id = ? AND session_id = ? AND branch_id = ? AND operation_hash = ?
    ORDER BY seq DESC LIMIT 1
  `);

  const byId = (scope: StorageScope, id: string): StorageResult<ResultDeltaRecord> => {
    const row = selectById.get(id);
    if (row === undefined) {
      return { status: "not-found" };
    }
    const inScope =
      text(row, "workspace_id") === scope.workspaceId && text(row, "session_id") === scope.sessionId;
    return inScope ? { status: "found", value: mapDelta(row) } : { status: "denied", reason: "cross-scope" };
  };

  return {
    record(record: ResultDeltaRecord): StorageResult<ResultDeltaRecord> {
      const reason = invalidRecordReason(record);
      if (reason !== undefined) {
        return { status: "invalid", reason };
      }
      const { delta } = record;
      try {
        insert.run({
          id: record.id,
          workspaceId: record.scope.workspaceId,
          sessionId: record.scope.sessionId,
          branchId: record.branchId,
          operationHash: record.operationHash,
          snapshotId: record.snapshotId,
          baselineId: record.baselineId ?? null,
          state: delta.state,
          changes: JSON.stringify(delta.changes),
          reason: delta.reason ?? null,
          total: delta.total ?? null,
          added: delta.added,
          removed: delta.removed,
          modified: delta.modified,
          unchangedCount: delta.unchanged,
          outsideWindow: delta.outsideWindow ?? null,
          completeness: delta.completeness,
          createdAt: record.createdAt,
        });
      } catch (error) {
        return mapSqliteFailure(error);
      }
      return byId(record.scope, record.id);
    },
    byId,
    latest(scope: StorageScope, branchId: string, operationHash: string): StorageResult<ResultDeltaRecord> {
      const row = selectLatest.get(scope.workspaceId, scope.sessionId, branchId, operationHash);
      return row === undefined ? { status: "not-found" } : { status: "found", value: mapDelta(row) };
    },
  };
}
