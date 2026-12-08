import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";

import type { Config } from "../../../contracts/config.ts";
import type { StorageScope } from "../../../contracts/ports.ts";
import { createRecallIdAllocator } from "../../context/recall/ids.ts";
import { sha256Hex } from "../../context/recall/hash.ts";
import { createRecallService, type RecallService } from "../../context/recall/service.ts";
import {
  createSessionBlobStore,
  sessionDirectory,
  type SessionSweepReport,
} from "../../context/recall/session-store.ts";
import { openStorage, type OpenedStorage } from "../../storage/index.ts";

/**
 * Composition of the session recall runtime: one SQLite database for captured result rows, one
 * blob home for the bytes, and the session directory that owns ephemeral retention.
 *
 * Retention ([ADR-0006](../../../docs/adrs/0006-session-recall-store.md) §Decision): with
 * `output.retainRaw` off, bytes live only in the session directory and are purged on shutdown;
 * with it on, the same bytes go to the durable store for `output.retentionDays`, so a resumed
 * session can still read them. Scope checks stay in the service either way.
 */

export const DEFAULT_RETENTION_DAYS = 7;

export interface RecallRuntimePaths {
  root: string;
  database: string;
  /** Durable blob root; empty of content while `retainRaw` is off. */
  blobs: string;
  sessions: string;
}

export interface RecallScope extends StorageScope {
  branchId: string;
}

export interface RecallRuntimeReport {
  retainRaw: boolean;
  usageBytes: number;
  sweep: SessionSweepReport;
  durableSweepDeleted: number;
}

export interface RecallRuntime {
  readonly scope: RecallScope;
  readonly service: RecallService;
  readonly storage: OpenedStorage;
  readonly paths: RecallRuntimePaths;
  readonly report: RecallRuntimeReport;
  /** Purges this session's bytes (unless retention keeps them) and closes the database. */
  close(): void;
}

export type OpenRecallRuntimeResult =
  | { status: "opened"; runtime: RecallRuntime }
  | { status: "unavailable"; reason: string; detail?: string };

export interface OpenRecallRuntimeInput {
  /** The Pi agent home; the store lives under `<agentDir>/code-intelligence/recall`. */
  agentDir: string;
  /** Workspace root for this session; two worktrees are two workspaces. */
  cwd: string;
  sessionId: string;
  branchId: string;
  config: Config;
  /** Injected in tests so ids are deterministic. */
  random?: () => Uint8Array;
  now?: () => Date;
}

/** Workspace id from the canonical checkout root: the same path is always one workspace. */
export function workspaceIdFor(cwd: string): string {
  let root = cwd;
  try {
    root = realpathSync(cwd);
  } catch {
    // An unresolvable cwd is still a stable string; the store's unique root check stays in SQLite.
  }
  return `ws-${sha256Hex(new Uint8Array(Buffer.from(root, "utf8"))).slice(0, 32)}`;
}

function canonicalRoot(cwd: string): string {
  try {
    return realpathSync(cwd);
  } catch {
    return cwd;
  }
}

export function openRecallRuntime(input: OpenRecallRuntimeInput): OpenRecallRuntimeResult {
  const root = join(input.agentDir, "code-intelligence", "recall");
  const paths: RecallRuntimePaths = {
    root,
    database: join(root, "recall.db"),
    blobs: join(root, "blobs"),
    sessions: join(root, "sessions"),
  };

  try {
    mkdirSync(paths.sessions, { recursive: true, mode: 0o700 });
  } catch {
    return { status: "unavailable", reason: "recall-store-directory-failed", detail: paths.sessions };
  }

  const retainRaw = input.config.output.retainRaw;
  const opened = openStorage({
    databasePath: paths.database,
    blobRoot: paths.blobs,
    retainRaw,
    retentionDays: input.config.output.retentionDays,
    maxStoreMiB: input.config.output.maxStoreMiB,
  });
  if (opened.status !== "opened") {
    return { status: "unavailable", reason: opened.reason, ...(opened.detail === undefined ? {} : { detail: opened.detail }) };
  }
  const storage = opened.storage;

  const scope: RecallScope = {
    workspaceId: workspaceIdFor(input.cwd),
    sessionId: input.sessionId,
    branchId: input.branchId,
  };

  // Provenance rows are prerequisites: tool results reference both.
  const workspace = storage.workspaces.register({ id: scope.workspaceId, root: canonicalRoot(input.cwd) });
  if (workspace.status !== "found") {
    storage.close();
    return { status: "unavailable", reason: "workspace-registration-failed", detail: workspace.status };
  }
  const session = storage.sessions.get(scope);
  if (session.status !== "found") {
    const recorded = storage.sessions.record({
      ...scope,
      startedAt: (input.now ?? (() => new Date()))().toISOString(),
    });
    if (recorded.status !== "found") {
      storage.close();
      return { status: "unavailable", reason: "session-registration-failed", detail: recorded.status };
    }
  }

  const sessions = createSessionBlobStore({
    root: paths.sessions,
    maxStoreBytes: input.config.output.maxStoreMiB * 1024 * 1024,
  });
  const openedSession = sessions.open(scope);
  if (openedSession.status !== "opened") {
    storage.close();
    return { status: "unavailable", reason: openedSession.reason };
  }

  // Sweep before serving: only this store's expired session directories and stale temp files.
  const sweep = sessions.sweep({ keep: scope });
  const durable = retainRaw ? storage.blobs.sweep() : undefined;

  const service = createRecallService({
    scope: { workspaceId: scope.workspaceId, sessionId: scope.sessionId },
    storage: {
      record: (record) => storage.toolResults.record(record),
      byId: (storageScope, id) => storage.toolResults.byId(storageScope, id),
      byCall: (storageScope, branchId, callId) => storage.toolResults.byCall(storageScope, branchId, callId),
    },
    blobs: retainRaw ? storage.blobs : sessions,
    labels: sessions,
    ids: createRecallIdAllocator(input.random === undefined ? {} : { random: input.random }),
    now: input.now,
  });

  let closed = false;
  return {
    status: "opened",
    runtime: {
      scope,
      service,
      storage,
      paths,
      report: {
        retainRaw,
        usageBytes: retainRaw ? storage.blobs.usageBytes() : sessions.usageBytes(),
        sweep,
        durableSweepDeleted: durable?.deletedBlobs ?? 0,
      },
      close(): void {
        if (closed) {
          return;
        }
        closed = true;
        if (!retainRaw) {
          sessions.purge(scope);
        }
        storage.close();
      },
    },
  };
}

/** The session directory this runtime owns; exported for diagnostics. */
export function runtimeSessionDirectory(runtime: RecallRuntime): string {
  return sessionDirectory(runtime.paths.sessions, runtime.scope);
}
