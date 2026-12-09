import type { DatabaseSync } from "node:sqlite";

import type {
  StorageResult,
  WorkspaceIdentityRecord,
  WorkspaceRecord,
  WorkspaceRepository,
} from "../../../contracts/ports.ts";
import { mapSqliteFailure } from "../sqlite/failure.ts";
import { isNonEmptyString } from "./records.ts";
import { optionalText, text, type Row } from "../sqlite/rows.ts";

const COLUMNS = "id, root, git_common_dir, git_dir, head, created_at";

function mapWorkspace(row: Row): WorkspaceRecord {
  const record: WorkspaceRecord = {
    id: text(row, "id"),
    root: text(row, "root"),
    createdAt: text(row, "created_at"),
  };
  const gitCommonDir = optionalText(row, "git_common_dir");
  if (gitCommonDir !== undefined) {
    record.gitCommonDir = gitCommonDir;
  }
  const gitDir = optionalText(row, "git_dir");
  if (gitDir !== undefined) {
    record.gitDir = gitDir;
  }
  const head = optionalText(row, "head");
  if (head !== undefined) {
    record.head = head;
  }
  return record;
}

/** Workspace identity rows; the canonical root is unique across the store. */
export function createWorkspaceRepository(db: DatabaseSync): WorkspaceRepository {
  const upsert = db.prepare(`
    INSERT INTO workspaces (${COLUMNS})
    VALUES (:id, :root, :gitCommonDir, :gitDir, :head, :createdAt)
    ON CONFLICT (id) DO UPDATE SET
      root = excluded.root,
      git_common_dir = excluded.git_common_dir,
      git_dir = excluded.git_dir,
      head = excluded.head
  `);
  const selectById = db.prepare(`SELECT ${COLUMNS} FROM workspaces WHERE id = ?`);
  const selectByRoot = db.prepare(`SELECT ${COLUMNS} FROM workspaces WHERE root = ?`);

  const byId = (id: string): StorageResult<WorkspaceRecord> => {
    const row = selectById.get(id);
    return row === undefined ? { status: "not-found" } : { status: "found", value: mapWorkspace(row) };
  };

  return {
    register(identity: WorkspaceIdentityRecord): StorageResult<WorkspaceRecord> {
      if (!isNonEmptyString(identity.id) || !isNonEmptyString(identity.root)) {
        return { status: "invalid", reason: "missing-workspace-identity" };
      }
      try {
        upsert.run({
          id: identity.id,
          root: identity.root,
          gitCommonDir: identity.gitCommonDir ?? null,
          gitDir: identity.gitDir ?? null,
          head: identity.head ?? null,
          createdAt: new Date().toISOString(),
        });
      } catch (error) {
        return mapSqliteFailure(error);
      }
      return byId(identity.id);
    },
    byId,
    byRoot(root: string): StorageResult<WorkspaceRecord> {
      const row = selectByRoot.get(root);
      return row === undefined ? { status: "not-found" } : { status: "found", value: mapWorkspace(row) };
    },
  };
}
