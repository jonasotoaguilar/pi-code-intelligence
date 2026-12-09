import type { DatabaseSync } from "node:sqlite";

import type { SessionKey, SessionRecord, SessionRepository, StorageResult } from "../../../contracts/ports.ts";
import { mapSqliteFailure } from "../sqlite/failure.ts";
import { optionalText, text, type Row } from "../sqlite/rows.ts";
import { isNonEmptyString, isTimestamp } from "./records.ts";

const COLUMNS = "workspace_id, session_id, branch_id, role, model_profile, started_at";

function mapSession(row: Row): SessionRecord {
  const record: SessionRecord = {
    workspaceId: text(row, "workspace_id"),
    sessionId: text(row, "session_id"),
    branchId: text(row, "branch_id"),
    startedAt: text(row, "started_at"),
  };
  const role = optionalText(row, "role");
  if (role !== undefined) {
    record.role = role;
  }
  const modelProfile = optionalText(row, "model_profile");
  if (modelProfile !== undefined) {
    record.modelProfile = modelProfile;
  }
  return record;
}

/** Session and branch provenance inside one workspace. */
export function createSessionRepository(db: DatabaseSync): SessionRepository {
  const insert = db.prepare(`
    INSERT INTO sessions (${COLUMNS})
    VALUES (:workspaceId, :sessionId, :branchId, :role, :modelProfile, :startedAt)
  `);
  const select = db.prepare(
    `SELECT ${COLUMNS} FROM sessions WHERE workspace_id = ? AND session_id = ? AND branch_id = ?`,
  );

  const get = (key: SessionKey): StorageResult<SessionRecord> => {
    const row = select.get(key.workspaceId, key.sessionId, key.branchId);
    return row === undefined ? { status: "not-found" } : { status: "found", value: mapSession(row) };
  };

  return {
    record(session: SessionRecord): StorageResult<SessionRecord> {
      if (
        !isNonEmptyString(session.workspaceId) ||
        !isNonEmptyString(session.sessionId) ||
        !isNonEmptyString(session.branchId)
      ) {
        return { status: "invalid", reason: "missing-session-identity" };
      }
      if (!isTimestamp(session.startedAt)) {
        return { status: "invalid", reason: "invalid-timestamp" };
      }
      try {
        insert.run({
          workspaceId: session.workspaceId,
          sessionId: session.sessionId,
          branchId: session.branchId,
          role: session.role ?? null,
          modelProfile: session.modelProfile ?? null,
          startedAt: session.startedAt,
        });
      } catch (error) {
        return mapSqliteFailure(error);
      }
      return get(session);
    },
    get,
  };
}
