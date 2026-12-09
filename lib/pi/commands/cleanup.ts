import { statSync } from "node:fs";

import type { BlobSweepReport } from "../../../contracts/ports.ts";
import { openStorage } from "../../storage/index.ts";
import { recallStorePaths } from "./store.ts";

/**
 * Bounded cleanup of what this package owns: the existing blob sweep deletes expired unreferenced
 * blobs, blob files with no row, and the store's own stale temporary files. Foreign files are never
 * touched because the sweep only names paths under the store root that match its own patterns.
 *
 * Ownership is the store's own database. Without it the directories under the recall root cannot be
 * proven ours, so the command refuses and deletes nothing; a database this build cannot open (a
 * newer schema, a failed migration) is refused for the same reason.
 */

export interface CleanupOptions {
  /** Pi agent home; the store lives under `<agentDir>/code-intelligence/recall`. */
  agentDir: string;
  /** Store settings the open needs; they do not change what the sweep may delete. */
  retainRaw: boolean;
  retentionDays: number;
  maxStoreMiB: number;
  now?: () => Date;
}

export type CleanupRefusalReason =
  | "no-store-database"
  | "storage-unavailable"
  | "no-runtime"
  | "error";

export type CleanupReport =
  | ({ status: "cleaned" } & BlobSweepReport)
  | { status: "refused"; reason: CleanupRefusalReason; detail?: string };

function isOwnedDatabase(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export function cleanupRecallStore(options: CleanupOptions): CleanupReport {
  const paths = recallStorePaths(options.agentDir);
  if (!isOwnedDatabase(paths.database)) {
    return { status: "refused", reason: "no-store-database" };
  }

  const opened = openStorage({
    databasePath: paths.database,
    blobRoot: paths.blobs,
    retainRaw: options.retainRaw,
    retentionDays: options.retentionDays,
    maxStoreMiB: options.maxStoreMiB,
  });
  if (opened.status !== "opened") {
    return {
      status: "refused",
      reason: "storage-unavailable",
      detail: opened.detail ?? opened.reason,
    };
  }

  try {
    const swept = opened.storage.blobs.sweep((options.now ?? (() => new Date()))());
    return {
      status: "cleaned",
      deletedBlobs: swept.deletedBlobs,
      deletedOrphanFiles: swept.deletedOrphanFiles,
      deletedTempFiles: swept.deletedTempFiles,
    };
  } finally {
    opened.storage.close();
  }
}

/** Plain-text result: exactly what was deleted, or why nothing was. */
export function formatCleanupReport(report: CleanupReport): string {
  if (report.status === "cleaned") {
    return (
      "cleanup: deleted " +
      `expired blobs: ${report.deletedBlobs}, ` +
      `orphan files: ${report.deletedOrphanFiles}, ` +
      `stale temp files: ${report.deletedTempFiles}`
    );
  }
  switch (report.reason) {
    case "no-store-database":
      return "cleanup: refused (no store database at the recall store root; nothing was deleted)";
    case "storage-unavailable":
      return `cleanup: refused (store unavailable: ${report.detail ?? "unknown reason"}; nothing was deleted)`;
    case "no-runtime":
      return "cleanup: refused (no store runtime in this session; nothing was deleted)";
    case "error":
      return `cleanup: refused (error: ${report.detail ?? "unknown error"}; the sweep may be incomplete)`;
  }
}
