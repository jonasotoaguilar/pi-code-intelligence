import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import type { ResultDelta } from "../../../contracts/comparison.ts";
import type {
  ResultDeltaRecord,
  ResultDeltaRepository,
  SessionRepository,
  StorageScope,
  TelemetryRepository,
  ToolResultRecord,
  ToolResultRepository,
  WorkspaceLeaseRepository,
  WorkspaceRepository,
} from "../../../contracts/ports.ts";
import { openDatabase } from "../../../lib/storage/sqlite/database.ts";
import { migrate } from "../../../lib/storage/sqlite/migrations.ts";
import { createResultDeltaRepository } from "../../../lib/storage/repositories/deltas.ts";
import { createLeaseRepository } from "../../../lib/storage/repositories/leases.ts";
import { createSessionRepository } from "../../../lib/storage/repositories/sessions.ts";
import { createTelemetryRepository } from "../../../lib/storage/repositories/telemetry.ts";
import { createToolResultRepository } from "../../../lib/storage/repositories/tool-results.ts";
import { createWorkspaceRepository } from "../../../lib/storage/repositories/workspaces.ts";

export interface TempRoot {
  dir: string;
  databasePath: string;
  blobRoot: string;
}

/** A throwaway store root under the OS temp directory; every test removes its own. */
export function makeTempRoot(): TempRoot {
  const dir = mkdtempSync(join(tmpdir(), "pi-code-intelligence-storage-"));
  return { dir, databasePath: join(dir, "storage.db"), blobRoot: join(dir, "blobs") };
}

export function removeTempRoot(root: TempRoot): void {
  rmSync(root.dir, { recursive: true, force: true });
}

export function openTestDatabase(root: TempRoot): DatabaseSync {
  const opened = openDatabase({ path: root.databasePath, busyTimeoutMs: 250 });
  if (opened.status !== "opened") {
    throw new Error(`test database did not open: ${opened.reason} ${opened.detail ?? ""}`);
  }
  const migrated = migrate(opened.db);
  if (migrated.status !== "migrated") {
    throw new Error(`test database did not migrate: ${migrated.status}`);
  }
  return opened.db;
}

export interface TestStores {
  db: DatabaseSync;
  workspaces: WorkspaceRepository;
  sessions: SessionRepository;
  toolResults: ToolResultRepository;
  deltas: ResultDeltaRepository;
  telemetry: TelemetryRepository;
  leases: WorkspaceLeaseRepository;
}

export function openTestStores(root: TempRoot): TestStores {
  const db = openTestDatabase(root);
  return {
    db,
    workspaces: createWorkspaceRepository(db),
    sessions: createSessionRepository(db),
    toolResults: createToolResultRepository(db),
    deltas: createResultDeltaRepository(db),
    telemetry: createTelemetryRepository(db),
    leases: createLeaseRepository(db),
  };
}

export interface TestScope {
  workspaceId: string;
  sessionId: string;
  branchId: string;
}

export interface TestScopeIds {
  workspaceId?: string;
  sessionId?: string;
  branchId?: string;
}

export type ScopeRegistrar = Pick<TestStores, "workspaces" | "sessions">;

/** Registers a workspace and session, returning the scope those ids form. */
export function registerTestScope(stores: ScopeRegistrar, ids: TestScopeIds = {}): TestScope {
  const scope: TestScope = {
    workspaceId: ids.workspaceId ?? "ws-1",
    sessionId: ids.sessionId ?? "s-1",
    branchId: ids.branchId ?? "main",
  };
  if (stores.workspaces.byId(scope.workspaceId).status !== "found") {
    const registered = stores.workspaces.register({
      id: scope.workspaceId,
      root: `/repo/${scope.workspaceId}`,
      gitCommonDir: `/repo/${scope.workspaceId}/.git`,
    });
    if (registered.status !== "found") {
      throw new Error(`test workspace did not register: ${registered.status}`);
    }
  }
  const session = stores.sessions.record({
    ...scope,
    role: "worker",
    modelProfile: "universal",
    startedAt: new Date(0).toISOString(),
  });
  if (session.status !== "found") {
    throw new Error(`test session did not record: ${session.status}`);
  }
  return scope;
}

export function storageScope(scope: TestScope): StorageScope {
  return { workspaceId: scope.workspaceId, sessionId: scope.sessionId };
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function textBytes(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

export function toolResultRecord(
  scope: TestScope,
  overrides: Partial<ToolResultRecord> = {},
): ToolResultRecord {
  return {
    id: "tr-1",
    scope: storageScope(scope),
    branchId: scope.branchId,
    callId: "call-1",
    toolName: "bash",
    operationHash: "op-1",
    execution: { executed: true, status: "success", exitCode: 0, durationMs: 12 },
    captureLevel: "host-received",
    completeness: "complete",
    contentHash: sha256Hex(textBytes("captured output")),
    receivedAt: new Date(0).toISOString(),
    ...overrides,
  };
}

/** A delta row with the shape the comparator produces for a changed operation. */
export function resultDeltaRecord(
  scope: TestScope,
  overrides: Partial<ResultDeltaRecord> = {},
): ResultDeltaRecord {
  return {
    id: "rd-1",
    scope: storageScope(scope),
    branchId: scope.branchId,
    operationHash: "0".repeat(64),
    snapshotId: "tr-1",
    delta: {
      state: "changed",
      changes: ["items-added"],
      total: 8,
      added: 2,
      removed: 0,
      modified: 0,
      unchanged: 6,
      outsideWindow: 2,
      completeness: "complete",
    },
    createdAt: new Date(0).toISOString(),
    ...overrides,
  };
}

export function deltaInput(
  scope: TestScope,
  delta: Partial<ResultDelta>,
): ResultDeltaRecord {
  const base = resultDeltaRecord(scope);
  return { ...base, delta: { ...base.delta, ...delta } };
}
