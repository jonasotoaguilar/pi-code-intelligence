import type { DatabaseSync } from "node:sqlite";

import type { StorageResult, StorageScope, BlobRef } from "../../../contracts/ports.ts";
import { mapSqliteFailure } from "../sqlite/failure.ts";
import { integer, text, type Row } from "../sqlite/rows.ts";

const COLUMNS = "content_hash, workspace_id, session_id, size_bytes, created_at, expires_at";

function mapBlob(row: Row): BlobRef {
  return {
    contentHash: text(row, "content_hash"),
    scope: { workspaceId: text(row, "workspace_id"), sessionId: text(row, "session_id") },
    sizeBytes: integer(row, "size_bytes"),
    createdAt: text(row, "created_at"),
    expiresAt: text(row, "expires_at"),
  };
}

/**
 * The blob metadata table. Filesystem placement is the blob store's concern; this
 * repository only records what the store owns, so sweeping can stay scoped.
 */
export interface BlobRepository {
  insert(blob: BlobRef): StorageResult<BlobRef>;
  byScopeAndHash(scope: StorageScope, contentHash: string): BlobRef | undefined;
  /** Every scope holding this content; a caller picks the row that matches its scope. */
  byHash(contentHash: string): readonly BlobRef[];
  all(): readonly BlobRef[];
  usageBytes(): number;
  /** Whether a captured tool result in the same scope still points at this content. */
  isReferenced(scope: StorageScope, contentHash: string): boolean;
  remove(scope: StorageScope, contentHash: string): void;
}

export function createBlobRepository(db: DatabaseSync): BlobRepository {
  const insertStatement = db.prepare(`
    INSERT INTO blobs (${COLUMNS})
    VALUES (:contentHash, :workspaceId, :sessionId, :sizeBytes, :createdAt, :expiresAt)
  `);
  const selectScoped = db.prepare(
    `SELECT ${COLUMNS} FROM blobs WHERE workspace_id = ? AND session_id = ? AND content_hash = ?`,
  );
  const selectByHash = db.prepare(`SELECT ${COLUMNS} FROM blobs WHERE content_hash = ?`);
  const selectAll = db.prepare(`SELECT ${COLUMNS} FROM blobs`);
  const selectUsage = db.prepare("SELECT COALESCE(SUM(size_bytes), 0) AS total FROM blobs");
  const selectReferenced = db.prepare(`
    SELECT count(*) AS total FROM tool_results
    WHERE workspace_id = ? AND session_id = ?
      AND (raw_blob_id = ? OR normalized_blob_id = ? OR rendered_blob_id = ?)
  `);
  const deleteStatement = db.prepare(
    "DELETE FROM blobs WHERE workspace_id = ? AND session_id = ? AND content_hash = ?",
  );

  return {
    insert(blob: BlobRef): StorageResult<BlobRef> {
      try {
        insertStatement.run({
          contentHash: blob.contentHash,
          workspaceId: blob.scope.workspaceId,
          sessionId: blob.scope.sessionId,
          sizeBytes: blob.sizeBytes,
          createdAt: blob.createdAt,
          expiresAt: blob.expiresAt,
        });
      } catch (error) {
        return mapSqliteFailure(error);
      }
      return { status: "found", value: blob };
    },
    byScopeAndHash(scope: StorageScope, contentHash: string): BlobRef | undefined {
      const row = selectScoped.get(scope.workspaceId, scope.sessionId, contentHash);
      return row === undefined ? undefined : mapBlob(row);
    },
    byHash(contentHash: string): readonly BlobRef[] {
      return selectByHash.all(contentHash).map(mapBlob);
    },
    all(): readonly BlobRef[] {
      return selectAll.all().map(mapBlob);
    },
    usageBytes(): number {
      const row = selectUsage.get();
      return row === undefined ? 0 : integer(row, "total");
    },
    isReferenced(scope: StorageScope, contentHash: string): boolean {
      const row = selectReferenced.get(
        scope.workspaceId,
        scope.sessionId,
        contentHash,
        contentHash,
        contentHash,
      );
      return row !== undefined && integer(row, "total") > 0;
    },
    remove(scope: StorageScope, contentHash: string): void {
      deleteStatement.run(scope.workspaceId, scope.sessionId, contentHash);
    },
  };
}
