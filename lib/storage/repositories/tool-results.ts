import type { DatabaseSync } from "node:sqlite";

import type {
  CaptureLevel,
  Completeness,
  ExecutionOutcome,
  ExecutionStatus,
  StorageResult,
  StorageScope,
  ToolResultRecord,
  ToolResultRepository,
} from "../../../contracts/ports.ts";
import { isSha256Hex } from "../hash.ts";
import { mapSqliteFailure } from "../sqlite/failure.ts";
import { flag, optionalInteger, optionalText, text, type Row } from "../sqlite/rows.ts";
import { isNonEmptyString, isTimestamp } from "./records.ts";

const COLUMNS = [
  "id",
  "workspace_id",
  "session_id",
  "branch_id",
  "call_id",
  "tool_name",
  "operation_hash",
  "executed",
  "execution_status",
  "exit_code",
  "exit_signal",
  "duration_ms",
  "capture_level",
  "completeness",
  "content_hash",
  "raw_blob_id",
  "normalized_blob_id",
  "rendered_blob_id",
  "received_at",
].join(", ");

const EXECUTION_STATUSES: readonly ExecutionStatus[] = [
  "success",
  "failure",
  "cancelled",
  "timeout",
  "unknown",
];
const CAPTURE_LEVELS: readonly CaptureLevel[] = ["raw", "host-received", "partial", "none"];
const COMPLETENESS_VALUES: readonly Completeness[] = ["complete", "partial", "unknown"];

function mapExecution(row: Row): ExecutionOutcome {
  const execution: ExecutionOutcome = {
    executed: flag(row, "executed"),
    status: text(row, "execution_status") as ExecutionStatus,
  };
  const exitCode = optionalInteger(row, "exit_code");
  if (exitCode !== undefined) {
    execution.exitCode = exitCode;
  }
  const signal = optionalText(row, "exit_signal");
  if (signal !== undefined) {
    execution.signal = signal;
  }
  const durationMs = optionalInteger(row, "duration_ms");
  if (durationMs !== undefined) {
    execution.durationMs = durationMs;
  }
  return execution;
}

function mapToolResult(row: Row): ToolResultRecord {
  const record: ToolResultRecord = {
    id: text(row, "id"),
    scope: { workspaceId: text(row, "workspace_id"), sessionId: text(row, "session_id") },
    branchId: text(row, "branch_id"),
    callId: text(row, "call_id"),
    toolName: text(row, "tool_name"),
    operationHash: text(row, "operation_hash"),
    execution: mapExecution(row),
    captureLevel: text(row, "capture_level") as CaptureLevel,
    completeness: text(row, "completeness") as Completeness,
    contentHash: text(row, "content_hash"),
    receivedAt: text(row, "received_at"),
  };
  const rawBlobId = optionalText(row, "raw_blob_id");
  if (rawBlobId !== undefined) {
    record.rawBlobId = rawBlobId;
  }
  const normalizedBlobId = optionalText(row, "normalized_blob_id");
  if (normalizedBlobId !== undefined) {
    record.normalizedBlobId = normalizedBlobId;
  }
  const renderedBlobId = optionalText(row, "rendered_blob_id");
  if (renderedBlobId !== undefined) {
    record.renderedBlobId = renderedBlobId;
  }
  return record;
}

function invalidRecordReason(result: ToolResultRecord): string | undefined {
  if (
    !isNonEmptyString(result.id) ||
    !isNonEmptyString(result.branchId) ||
    !isNonEmptyString(result.callId) ||
    !isNonEmptyString(result.toolName) ||
    !isNonEmptyString(result.operationHash)
  ) {
    return "missing-result-identity";
  }
  if (typeof result.execution.executed !== "boolean") {
    return "invalid-execution";
  }
  for (const value of [result.execution.exitCode, result.execution.durationMs]) {
    if (value !== undefined && (!Number.isInteger(value) || value < 0)) {
      return "invalid-execution";
    }
  }
  if (!EXECUTION_STATUSES.includes(result.execution.status)) {
    return "invalid-execution-status";
  }
  if (!CAPTURE_LEVELS.includes(result.captureLevel)) {
    return "invalid-capture-level";
  }
  if (!COMPLETENESS_VALUES.includes(result.completeness)) {
    return "invalid-completeness";
  }
  if (!isSha256Hex(result.contentHash)) {
    return "invalid-content-hash";
  }
  for (const blobId of [result.rawBlobId, result.normalizedBlobId, result.renderedBlobId]) {
    if (blobId !== undefined && !isSha256Hex(blobId)) {
      return "invalid-blob-id";
    }
  }
  if (!isTimestamp(result.receivedAt)) {
    return "invalid-timestamp";
  }
  return undefined;
}

/** Captured execution outcomes; a row outside the requested scope is denied, never returned. */
export function createToolResultRepository(db: DatabaseSync): ToolResultRepository {
  const insert = db.prepare(`
    INSERT INTO tool_results (${COLUMNS})
    VALUES (
      :id, :workspaceId, :sessionId, :branchId, :callId, :toolName, :operationHash,
      :executed, :executionStatus, :exitCode, :exitSignal, :durationMs,
      :captureLevel, :completeness, :contentHash,
      :rawBlobId, :normalizedBlobId, :renderedBlobId, :receivedAt
    )
  `);
  const selectById = db.prepare(`SELECT ${COLUMNS} FROM tool_results WHERE id = ?`);
  const selectCalls = db.prepare(
    `SELECT ${COLUMNS} FROM tool_results WHERE branch_id = ? AND call_id = ?`,
  );

  const inScope = (row: Row, scope: StorageScope): boolean =>
    text(row, "workspace_id") === scope.workspaceId && text(row, "session_id") === scope.sessionId;

  const byId = (scope: StorageScope, id: string): StorageResult<ToolResultRecord> => {
    const row = selectById.get(id);
    if (row === undefined) {
      return { status: "not-found" };
    }
    return inScope(row, scope)
      ? { status: "found", value: mapToolResult(row) }
      : { status: "denied", reason: "cross-scope" };
  };

  return {
    record(result: ToolResultRecord): StorageResult<ToolResultRecord> {
      const reason = invalidRecordReason(result);
      if (reason !== undefined) {
        return { status: "invalid", reason };
      }
      try {
        insert.run({
          id: result.id,
          workspaceId: result.scope.workspaceId,
          sessionId: result.scope.sessionId,
          branchId: result.branchId,
          callId: result.callId,
          toolName: result.toolName,
          operationHash: result.operationHash,
          executed: result.execution.executed ? 1 : 0,
          executionStatus: result.execution.status,
          exitCode: result.execution.exitCode ?? null,
          exitSignal: result.execution.signal ?? null,
          durationMs: result.execution.durationMs ?? null,
          captureLevel: result.captureLevel,
          completeness: result.completeness,
          contentHash: result.contentHash,
          rawBlobId: result.rawBlobId ?? null,
          normalizedBlobId: result.normalizedBlobId ?? null,
          renderedBlobId: result.renderedBlobId ?? null,
          receivedAt: result.receivedAt,
        });
      } catch (error) {
        return mapSqliteFailure(error);
      }
      return byId(result.scope, result.id);
    },
    byId,
    byCall(scope: StorageScope, branchId: string, callId: string): StorageResult<ToolResultRecord> {
      const rows = selectCalls.all(branchId, callId);
      const match = rows.find((row) => inScope(row, scope));
      if (match !== undefined) {
        return { status: "found", value: mapToolResult(match) };
      }
      return rows.length > 0
        ? { status: "denied", reason: "cross-scope" }
        : { status: "not-found" };
    },
  };
}
