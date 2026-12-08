import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { StorageWarning } from "../../../contracts/ports.ts";
import { messageOf } from "./failure.ts";

export interface OpenDatabaseOptions {
  /** Database file path, or `":memory:"` for a transient store. */
  path: string;
  busyTimeoutMs: number;
}

export type OpenDatabaseResult =
  | {
      status: "opened";
      db: DatabaseSync;
      /** Journal mode SQLite actually granted; `"wal"` unless the filesystem refused it. */
      journalMode: string;
      warnings: readonly StorageWarning[];
    }
  | { status: "unavailable"; reason: string; detail?: string };

function readPragma(db: DatabaseSync, statement: string): string | number | undefined {
  const row = db.prepare(`PRAGMA ${statement}`).get();
  if (row === undefined) {
    return undefined;
  }
  const value = Object.values(row)[0];
  return typeof value === "string" || typeof value === "number" ? value : undefined;
}

/**
 * Opens the store database with the pragmas the data contract requires: WAL where
 * the filesystem allows it, a bounded busy timeout and enforced foreign keys.
 * An unavailable WAL is reported, not fatal: SQLite's rollback journal still works.
 */
export function openDatabase(options: OpenDatabaseOptions): OpenDatabaseResult {
  const inMemory = options.path === ":memory:";
  const busyTimeoutMs = Math.max(0, Math.trunc(options.busyTimeoutMs));

  let db: DatabaseSync;
  try {
    if (!inMemory) {
      mkdirSync(dirname(options.path), { recursive: true });
    }
    db = new DatabaseSync(options.path, {
      enableForeignKeyConstraints: true,
      timeout: busyTimeoutMs,
    });
  } catch (error) {
    return { status: "unavailable", reason: "database-open-failed", detail: messageOf(error) };
  }

  try {
    db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs}`);
    db.exec("PRAGMA foreign_keys = ON");

    const warnings: StorageWarning[] = [];
    let journalMode = String(readPragma(db, "journal_mode") ?? "unknown");
    if (journalMode !== "wal") {
      try {
        journalMode = String(readPragma(db, "journal_mode = WAL") ?? journalMode);
      } catch {
        // Read-only or unsupported filesystem: keep the journal mode SQLite chose.
      }
    }
    if (journalMode !== "wal") {
      warnings.push({
        code: "wal-unavailable",
        detail: `journal_mode is "${journalMode}"; continuing without write-ahead logging`,
      });
    }

    if (readPragma(db, "foreign_keys") !== 1) {
      warnings.push({
        code: "foreign-keys-unavailable",
        detail: "foreign key enforcement is off; scoped references are checked in code only",
      });
    }

    return { status: "opened", db, journalMode, warnings };
  } catch (error) {
    try {
      db.close();
    } catch {
      // The connection is already unusable; reporting the open failure is enough.
    }
    return { status: "unavailable", reason: "database-configuration-failed", detail: messageOf(error) };
  }
}
