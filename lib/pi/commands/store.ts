import { join } from "node:path";

import { openDatabase } from "../../storage/sqlite/database.ts";
import { readSchemaVersion } from "../../storage/sqlite/migrations.ts";
import { CONFIG_DIRECTORY } from "../config/load.ts";

/**
 * The one place `lib/pi` spells out where the local store lives: one directory under the agent
 * home, exactly the layout `lib/pi/recall/runtime.ts` opens. The commands only need to locate it
 * and read its schema; opening the session store stays with the runtime.
 */

export const RECALL_DIRECTORY = "recall";
const STORE_DATABASE_FILE = "recall.db";
const STORE_BLOB_DIRECTORY = "blobs";
export interface StorePaths {
  root: string;
  database: string;
  blobs: string;
}

export function recallStorePaths(agentDir: string): StorePaths {
  const root = join(agentDir, CONFIG_DIRECTORY, RECALL_DIRECTORY);
  return {
    root,
    database: join(root, STORE_DATABASE_FILE),
    blobs: join(root, STORE_BLOB_DIRECTORY),
  };
}

export interface StoreSchemaReport {
  /** Schema version recorded in the database header. */
  schemaVersion: number;
  /** Warning codes the store open observed; an empty list is a healthy store. */
  warnings: readonly string[];
}

/**
 * Reads the schema version and the pragma warnings of an existing store database, using the same
 * open the store itself uses. A database that cannot be opened reports nothing instead of a guess,
 * and the caller omits the line rather than claiming a state it did not observe.
 */
export function readStoreSchema(databasePath: string): StoreSchemaReport | undefined {
  const opened = openDatabase({ path: databasePath, busyTimeoutMs: 250 });
  if (opened.status !== "opened") {
    return undefined;
  }
  try {
    return {
      schemaVersion: readSchemaVersion(opened.db),
      warnings: opened.warnings.map((warning) => warning.code),
    };
  } catch {
    return undefined;
  } finally {
    try {
      opened.db.close();
    } catch {
      // The connection is already unusable; the report is optional either way.
    }
  }
}
