import type { StorageFailure } from "../../../contracts/ports.ts";

/** SQLite extended result codes this store maps to a reportable outcome. */
const SQLITE_CONSTRAINT_PRIMARYKEY = 1555;
const SQLITE_CONSTRAINT_UNIQUE = 2067;
const SQLITE_CONSTRAINT_FOREIGNKEY = 787;
const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;

interface SqliteError {
  code?: unknown;
  errcode?: unknown;
  errstr?: unknown;
  message?: unknown;
}

export function messageOf(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

/**
 * Turns a driver error into a reported failure. Constraint and lock errors are
 * normal outcomes of concurrent or duplicated work, so they never escape.
 */
export function mapSqliteFailure(error: unknown): StorageFailure {
  const { code, errcode } = error as SqliteError;
  if (code === "ERR_SQLITE_ERROR") {
    if (errcode === SQLITE_CONSTRAINT_UNIQUE || errcode === SQLITE_CONSTRAINT_PRIMARYKEY) {
      return { status: "conflict", reason: "duplicate" };
    }
    if (errcode === SQLITE_CONSTRAINT_FOREIGNKEY) {
      return { status: "invalid", reason: "unknown-reference" };
    }
    if (errcode === SQLITE_BUSY || errcode === SQLITE_LOCKED) {
      return { status: "unavailable", reason: "database-busy" };
    }
  }
  return { status: "unavailable", reason: "sqlite-error" };
}
