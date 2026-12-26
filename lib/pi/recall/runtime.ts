import { mkdirSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";

import type { Config } from "../../../contracts/config.ts";
import type { CommandRunner, StorageScope } from "../../../contracts/ports.ts";
import { createRecallIdAllocator } from "../../context/recall/ids.ts";
import { createRecallService, type RecallService } from "../../context/recall/service.ts";
import {
  createSessionBlobStore,
  sessionDirectory,
  type SessionSweepReport,
} from "../../context/recall/session-store.ts";
import { openStorage, type OpenedStorage } from "../../storage/index.ts";
import { createCommandRunner } from "../../providers/exec.ts";
import { resolveWorkspaceIdentity, workspaceIdFor } from "../../workspace/identity.ts";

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

/** Heartbeat lease for the session directory: refreshed at a third of its lifetime while open. */
const SESSION_LEASE_TTL_MS = 15 * 60_000;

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
  /** Injected in tests so ids are deterministic and no process is started. */
  random?: () => Uint8Array;
  now?: () => Date;
  /** Process runner used to resolve the Git identity; defaults to the real one. */
  runner?: CommandRunner;
}

function canonicalRoot(cwd: string): string {
  try {
    return realpathSync(cwd);
  } catch {
    return cwd;
  }
}

/**
 * Workspace identity comes from `lib/workspace/identity.ts` so `explore` and `recall` agree on it:
 * the id hashes the canonical checkout root and the shared Git common directory. A cwd that
 * cannot be resolved falls back to its absolute path, which keeps the row stable without inventing
 * a checkout.
 */
async function resolveIdentity(
  cwd: string,
  runner: CommandRunner,
): Promise<{ id: string; root: string; gitCommonDir?: string; gitDir?: string; head?: string }> {
  try {
    const resolution = await resolveWorkspaceIdentity({ cwd, runner });
    if (resolution.status === "resolved") {
      return resolution.workspace;
    }
  } catch {
    // An identity failure must not make the recall store unavailable; the directory is enough.
  }
  const root = canonicalRoot(resolve(cwd));
  return { id: workspaceIdFor(root), root };
}

export async function openRecallRuntime(input: OpenRecallRuntimeInput): Promise<OpenRecallRuntimeResult> {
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

  const resolved = await resolveIdentity(input.cwd, input.runner ?? createCommandRunner());
  // A canonical root is owned by exactly one id. If Git availability changed since this root was
  // first stored, the stored id wins so the rows already written for it stay readable.
  const stored = storage.workspaces.byRoot(resolved.root);
  const identity = stored.status === "found" ? { ...resolved, id: stored.value.id } : resolved;
  const scope: RecallScope = {
    workspaceId: identity.id,
    sessionId: input.sessionId,
    branchId: input.branchId,
  };

  // Provenance rows are prerequisites: tool results reference both.
  const workspace = storage.workspaces.register({
    id: scope.workspaceId,
    root: identity.root,
    ...(identity.gitCommonDir === undefined ? {} : { gitCommonDir: identity.gitCommonDir }),
    ...(identity.gitDir === undefined ? {} : { gitDir: identity.gitDir }),
    ...(identity.head === undefined ? {} : { head: identity.head }),
  });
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
    leaseTtlMs: SESSION_LEASE_TTL_MS,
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

  // Refresh the heartbeat lease while this session stays open, so another instance's sweep
  // and purge always see this session as live. The first tick lands one interval after open;
  // until then the marker-age path protects the directory exactly as before.
  const heartbeatTimer = setInterval(() => {
    sessions.heartbeat(scope);
  }, SESSION_LEASE_TTL_MS / 3);
  heartbeatTimer.unref?.();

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
        clearInterval(heartbeatTimer);
        if (!retainRaw) {
          sessions.purge(scope);
        } else {
          // Retention keeps the bytes, but this instance's lease ends with the session.
          sessions.release(scope);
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
