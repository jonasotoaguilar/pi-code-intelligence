import type { BlobStoreImplementation } from "./blobs/store.ts";
import { createBlobStore } from "./blobs/store.ts";
import { createLeaseRepository } from "./repositories/leases.ts";
import { createResultDeltaRepository } from "./repositories/deltas.ts";
import { createSessionRepository } from "./repositories/sessions.ts";
import { createTelemetryRepository } from "./repositories/telemetry.ts";
import { createToolResultRepository } from "./repositories/tool-results.ts";
import { createWorkspaceRepository } from "./repositories/workspaces.ts";
import { openDatabase } from "./sqlite/database.ts";
import { migrate, readSchemaVersion } from "./sqlite/migrations.ts";

import type { StorageOptions, StoragePort, StorageReport } from "../../contracts/ports.ts";

const DEFAULT_BUSY_TIMEOUT_MS = 2_000;

/** The storage port with the concrete blob store, whose two-phase write stays available. */
export interface OpenedStorage extends StoragePort {
  readonly blobs: BlobStoreImplementation;
}

export type OpenStorageResult =
  | { status: "opened"; storage: OpenedStorage; report: StorageReport }
  | { status: "unavailable"; reason: string; detail?: string };

/**
 * Composition root of the local store: one SQLite database plus one blob root.
 * A database written by a newer build, or a failed migration, is reported as
 * `unavailable` instead of being opened or downgraded.
 */
export function openStorage(options: StorageOptions): OpenStorageResult {
  const opened = openDatabase({
    path: options.databasePath,
    busyTimeoutMs: options.busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS,
  });
  if (opened.status !== "opened") {
    return opened;
  }
  const { db } = opened;

  const closeQuietly = (): void => {
    try {
      db.close();
    } catch {
      // The connection is unusable anyway; the reported reason is the useful part.
    }
  };

  const migrated = migrate(db);
  if (migrated.status === "failed") {
    closeQuietly();
    return {
      status: "unavailable",
      reason: "migration-failed",
      detail: `migration ${migrated.version}: ${migrated.detail}`,
    };
  }
  if (migrated.status === "refused") {
    closeQuietly();
    return {
      status: "unavailable",
      reason: "schema-version-newer",
      detail: `database schema ${migrated.schemaVersion} is newer than supported ${migrated.supported}`,
    };
  }

  const blobs = createBlobStore({
    db,
    root: options.blobRoot,
    retainRaw: options.retainRaw,
    retentionDays: options.retentionDays,
    maxStoreMiB: options.maxStoreMiB,
    maxBlobBytes: options.maxBlobBytes,
    staleTempMs: options.staleTempMs,
  });

  const storage: OpenedStorage = {
    workspaces: createWorkspaceRepository(db),
    sessions: createSessionRepository(db),
    toolResults: createToolResultRepository(db),
    deltas: createResultDeltaRepository(db),
    telemetry: createTelemetryRepository(db),
    leases: createLeaseRepository(db),
    blobs,
    close(): void {
      db.close();
    },
  };

  return {
    status: "opened",
    storage,
    report: {
      schemaVersion: readSchemaVersion(db),
      journalMode: opened.journalMode,
      warnings: opened.warnings,
    },
  };
}
