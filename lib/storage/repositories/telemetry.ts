import type { DatabaseSync } from "node:sqlite";

import type {
  StorageResult,
  StorageScope,
  TelemetryEvent,
  TelemetryEventInput,
  TelemetryRepository,
} from "../../../contracts/ports.ts";
import { isSha256Hex } from "../hash.ts";
import { mapSqliteFailure } from "../sqlite/failure.ts";
import { integer, optionalText, text, type Row } from "../sqlite/rows.ts";
import { isNonEmptyString, isTimestamp } from "./records.ts";

const COLUMNS =
  "id, workspace_id, session_id, call_id, event, event_count, bytes, content_hash, duration_ms, recorded_at";

/** Stable dotted names only: telemetry never stores prompt, source or output text. */
const EVENT_NAME = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/;
const EVENT_NAME_MAX = 64;

function mapEvent(row: Row): TelemetryEvent {
  const event: TelemetryEvent = {
    id: integer(row, "id"),
    event: text(row, "event"),
    count: integer(row, "event_count"),
    recordedAt: text(row, "recorded_at"),
  };
  const workspaceId = optionalText(row, "workspace_id");
  const sessionId = optionalText(row, "session_id");
  if (workspaceId !== undefined && sessionId !== undefined) {
    event.scope = { workspaceId, sessionId };
  }
  const callId = optionalText(row, "call_id");
  if (callId !== undefined) {
    event.callId = callId;
  }
  const bytes = row["bytes"];
  if (typeof bytes === "number") {
    event.bytes = bytes;
  }
  const contentHash = optionalText(row, "content_hash");
  if (contentHash !== undefined) {
    event.contentHash = contentHash;
  }
  const durationMs = row["duration_ms"];
  if (typeof durationMs === "number") {
    event.durationMs = durationMs;
  }
  return event;
}

/** Local measurements: counts, byte sizes and hashes only. */
export function createTelemetryRepository(db: DatabaseSync): TelemetryRepository {
  const insert = db.prepare(`
    INSERT INTO telemetry_events (${COLUMNS})
    VALUES (
      :id, :workspaceId, :sessionId, :callId, :event, :eventCount,
      :bytes, :contentHash, :durationMs, :recordedAt
    )
  `);
  const selectById = db.prepare(`SELECT ${COLUMNS} FROM telemetry_events WHERE id = ?`);
  const sumAll = db.prepare(
    "SELECT COALESCE(SUM(event_count), 0) AS total FROM telemetry_events WHERE event = ?",
  );
  const sumScoped = db.prepare(
    `SELECT COALESCE(SUM(event_count), 0) AS total FROM telemetry_events
     WHERE workspace_id = ? AND session_id = ? AND event = ?`,
  );

  return {
    append(event: TelemetryEventInput): StorageResult<TelemetryEvent> {
      if (
        typeof event.event !== "string" ||
        event.event.length > EVENT_NAME_MAX ||
        !EVENT_NAME.test(event.event)
      ) {
        return { status: "invalid", reason: "invalid-event-name" };
      }
      if (!Number.isInteger(event.count) || event.count < 0) {
        return { status: "invalid", reason: "invalid-count" };
      }
      if (event.bytes !== undefined && (!Number.isInteger(event.bytes) || event.bytes < 0)) {
        return { status: "invalid", reason: "invalid-bytes" };
      }
      if (
        event.durationMs !== undefined &&
        (!Number.isInteger(event.durationMs) || event.durationMs < 0)
      ) {
        return { status: "invalid", reason: "invalid-duration" };
      }
      if (event.contentHash !== undefined && !isSha256Hex(event.contentHash)) {
        return { status: "invalid", reason: "invalid-content-hash" };
      }
      if (!isTimestamp(event.recordedAt)) {
        return { status: "invalid", reason: "invalid-timestamp" };
      }
      if (
        event.scope !== undefined &&
        (!isNonEmptyString(event.scope.workspaceId) || !isNonEmptyString(event.scope.sessionId))
      ) {
        return { status: "invalid", reason: "invalid-scope" };
      }

      let changes: { lastInsertRowid: number | bigint };
      try {
        changes = insert.run({
          id: null,
          workspaceId: event.scope?.workspaceId ?? null,
          sessionId: event.scope?.sessionId ?? null,
          callId: event.callId ?? null,
          event: event.event,
          eventCount: event.count,
          bytes: event.bytes ?? null,
          contentHash: event.contentHash ?? null,
          durationMs: event.durationMs ?? null,
          recordedAt: event.recordedAt,
        });
      } catch (error) {
        return mapSqliteFailure(error);
      }
      const row = selectById.get(Number(changes.lastInsertRowid));
      return row === undefined
        ? { status: "unavailable", reason: "row-not-readable" }
        : { status: "found", value: mapEvent(row) };
    },
    countByEvent(scope: StorageScope | undefined, event: string): number {
      const row =
        scope === undefined
          ? sumAll.get(event)
          : sumScoped.get(scope.workspaceId, scope.sessionId, event);
      return row === undefined ? 0 : integer(row, "total");
    },
  };
}
