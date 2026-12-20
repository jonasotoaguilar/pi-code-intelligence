import { createHash, randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import {
  link,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { dirname, isAbsolute, join, resolve } from "node:path";

/**
 * Central managed CodeGraph index store for worktrees (S2).
 *
 * One managed directory exists per workspace identity key
 * `sha256(repoIdentity\0canonicalWorktreeRoot\0sourcePath)`, guarded by a
 * per-key lock, described by identity metadata, and linked into the worktree as
 * `<root>/.codegraph -> <managedDir>` with an atomic symlink replacement.
 *
 * Existing local `.codegraph` directories stay local and untouched. Foreign
 * symlinks and metadata belonging to another workspace are refused instead of
 * replaced or shared. GC only removes aged, unlocked managed directories whose
 * worktree/git dir is gone and whose metadata still matches this store.
 */

export const CODEGRAPH_STORE_ENV = "PI_CODE_INTELLIGENCE_CODEGRAPH_STORE";
export const CODEGRAPH_METADATA_FILE = "metadata.json";
export const CODEGRAPH_METADATA_SCHEMA_VERSION = 1;
export const DEFAULT_CODEGRAPH_ORPHAN_AGE_MS = 24 * 60 * 60_000;
const DEFAULT_LOCK_TIMEOUT_MS = 5_000;
const DEFAULT_LOCK_STALE_MS = 5 * 60_000;
const DEFAULT_LOCK_POLL_MS = 50;
const DEFAULT_GC_MAX_ENTRIES = 1_000;

export interface CodegraphStoreIdentity {
  readonly id?: string;
  readonly root: string;
  readonly gitCommonDir?: string;
  readonly gitDir?: string;
  /** Explicit repository identity; defaults to `gitCommonDir`, then `id`, then the directory. */
  readonly repoIdentity?: string;
  /** Source path hashed into the key; defaults to the canonical worktree root. */
  readonly sourcePath?: string;
}

export interface CodegraphStoreOptions {
  readonly storeRoot?: string;
  readonly env?: NodeJS.ProcessEnv;
}

export interface CodegraphStorePaths {
  readonly storeRoot: string;
  readonly projectsRoot: string;
  readonly locksRoot: string;
  readonly key: string;
  readonly managedDir: string;
  readonly metadataPath: string;
  readonly lockPath: string;
}

export interface CodegraphStoreMetadata {
  readonly schemaVersion: typeof CODEGRAPH_METADATA_SCHEMA_VERSION;
  readonly managed: true;
  readonly key: string;
  readonly storeRoot: string;
  readonly worktreeRoot: string;
  readonly gitCommonDir?: string;
  readonly gitDir?: string;
  readonly repoIdentity: string;
  readonly sourcePath: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CodegraphLockOwner {
  readonly token: string;
  readonly pid: number;
  readonly acquiredAt: string;
}

export interface AcquireCodegraphLockOptions extends CodegraphStoreOptions {
  readonly timeoutMs?: number;
  readonly staleMs?: number;
  readonly pollMs?: number;
  readonly now?: () => number;
}

export type CodegraphLockResult =
  | {
      readonly status: "acquired";
      readonly lockPath: string;
      readonly token: string;
      release(): Promise<void>;
    }
  | { readonly status: "busy"; readonly lockPath: string; readonly owner?: CodegraphLockOwner };

export type CodegraphIndexBinding =
  | {
      readonly status: "managed";
      readonly paths: CodegraphStorePaths;
      readonly linkPath: string;
      readonly indexPath: string;
      readonly created: boolean;
      readonly metadata: CodegraphStoreMetadata;
    }
  | {
      readonly status: "local";
      readonly paths: CodegraphStorePaths;
      readonly linkPath: string;
      readonly indexPath: string;
    }
  | {
      readonly status: "refused";
      readonly paths: CodegraphStorePaths;
      readonly reason:
        | "foreign-symlink"
        | "metadata-mismatch"
        | "unexpected-entry"
        | "identity-mismatch"
        | "store-redirected";
      readonly detail: string;
    }
  | {
      readonly status: "unavailable";
      readonly paths: CodegraphStorePaths;
      readonly reason: string;
      readonly detail: string;
    };

export type WithManagedCodegraphResult<T> =
  | {
      readonly status: "ok";
      readonly value: T;
      readonly binding: Extract<CodegraphIndexBinding, { status: "managed" | "local" }>;
    }
  | { readonly status: "locked"; readonly detail: string; readonly owner?: CodegraphLockOwner }
  | { readonly status: "refused"; readonly reason: string; readonly detail: string }
  | { readonly status: "unavailable"; readonly reason: string; readonly detail: string };

export interface GarbageCollectCodegraphIndexesOptions extends CodegraphStoreOptions {
  readonly dryRun?: boolean;
  readonly minAgeMs?: number;
  readonly now?: () => number;
  readonly maxEntries?: number;
  readonly lockTimeoutMs?: number;
}

export interface GarbageCollectCodegraphReport {
  readonly scanned: number;
  readonly dryRun: boolean;
  readonly removed: readonly string[];
  readonly candidates: readonly string[];
  readonly skipped: readonly { readonly path: string; readonly reason: string }[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function platformPath(path: string): string {
  return process.platform === "win32" ? path.toLowerCase() : path;
}

export function canonicalizeCodegraphPathSync(path: string): string {
  const absolute = resolve(path);
  let canonical = absolute;
  try {
    canonical = realpathSync.native(absolute);
  } catch {
    try {
      canonical = realpathSync(absolute);
    } catch {
      canonical = absolute;
    }
  }
  return platformPath(canonical);
}

export async function canonicalizeCodegraphPath(path: string): Promise<string> {
  const absolute = resolve(path);
  let canonical = absolute;
  try {
    canonical = await realpath(absolute);
  } catch {
    canonical = absolute;
  }
  return platformPath(canonical);
}

export function defaultCodegraphStoreRoot(env: NodeJS.ProcessEnv = process.env): string {
  const override = env[CODEGRAPH_STORE_ENV]?.trim();
  if (override !== undefined && override.length > 0) {
    return resolve(override);
  }
  const xdg = env["XDG_CACHE_HOME"]?.trim();
  const cacheHome = xdg !== undefined && xdg.length > 0 ? resolve(xdg) : join(homedir(), ".cache");
  return join(cacheHome, "pi-code-intelligence", "codegraph-index");
}

function derivedRepoIdentity(
  identity: CodegraphStoreIdentity,
  root: string,
  gitCommonDir: string | undefined,
): string {
  if (identity.repoIdentity !== undefined && identity.repoIdentity.length > 0) {
    return identity.repoIdentity;
  }
  if (gitCommonDir !== undefined) {
    return gitCommonDir;
  }
  if (identity.id !== undefined && identity.id.length > 0) {
    return identity.id;
  }
  return `directory:${root}`;
}

export function codegraphStoreKey(identity: CodegraphStoreIdentity): string {
  const root = canonicalizeCodegraphPathSync(identity.root);
  const sourcePath = canonicalizeCodegraphPathSync(identity.sourcePath ?? root);
  const gitCommonDir =
    identity.gitCommonDir === undefined ? undefined : canonicalizeCodegraphPathSync(identity.gitCommonDir);
  const repoIdentity = derivedRepoIdentity(identity, root, gitCommonDir);
  return createHash("sha256").update(`${repoIdentity}\u0000${root}\u0000${sourcePath}`).digest("hex");
}

export function codegraphStorePaths(
  identity: CodegraphStoreIdentity,
  options: CodegraphStoreOptions = {},
): CodegraphStorePaths {
  const storeRoot = resolve(options.storeRoot ?? defaultCodegraphStoreRoot(options.env ?? process.env));
  const key = codegraphStoreKey(identity);
  const projectsRoot = join(storeRoot, "projects");
  const locksRoot = join(storeRoot, "locks");
  const managedDir = join(projectsRoot, key);
  return {
    storeRoot,
    projectsRoot,
    locksRoot,
    key,
    managedDir,
    metadataPath: join(managedDir, CODEGRAPH_METADATA_FILE),
    lockPath: join(locksRoot, `${key}.lock`),
  };
}

function isMetadata(value: unknown): value is CodegraphStoreMetadata {
  if (!isRecord(value)) return false;
  const required = ["key", "storeRoot", "worktreeRoot", "repoIdentity", "sourcePath", "createdAt", "updatedAt"];
  if (value["schemaVersion"] !== CODEGRAPH_METADATA_SCHEMA_VERSION || value["managed"] !== true) return false;
  if (required.some((field) => typeof value[field] !== "string" || (value[field] as string).length === 0)) {
    return false;
  }
  for (const optional of ["gitCommonDir", "gitDir"]) {
    const field = value[optional];
    if (field !== undefined && (typeof field !== "string" || field.length === 0)) return false;
  }
  return true;
}

type PathEntryState =
  | { readonly status: "present"; readonly info: Awaited<ReturnType<typeof lstat>> }
  | { readonly status: "absent" }
  | { readonly status: "unknown"; readonly detail: string };

async function pathEntryState(path: string): Promise<PathEntryState> {
  try {
    return { status: "present", info: await lstat(path) };
  } catch (error) {
    if (isNodeError(error) && (error.code === "ENOENT" || error.code === "ENOTDIR")) {
      return { status: "absent" };
    }
    return { status: "unknown", detail: errorDetail(error) };
  }
}

async function validateStoreComponents(
  paths: CodegraphStorePaths,
  options: { readonly locks?: boolean } = {},
): Promise<{ readonly status: "ok" } | { readonly status: "refused"; readonly reason: string; readonly detail: string }> {
  const storeState = await pathEntryState(paths.storeRoot);
  if (storeState.status === "unknown") {
    return { status: "refused", reason: "unavailable", detail: storeState.detail };
  }
  if (
    storeState.status === "present" &&
    (storeState.info.isSymbolicLink() || !storeState.info.isDirectory())
  ) {
    return {
      status: "refused",
      reason: "store-redirected",
      detail: `refusing store root ${paths.storeRoot}: it must be a real directory, not a symlink or file`,
    };
  }
  const projectsState = await pathEntryState(paths.projectsRoot);
  if (projectsState.status === "unknown") {
    return { status: "refused", reason: "unavailable", detail: projectsState.detail };
  }
  if (
    projectsState.status === "present" &&
    (projectsState.info.isSymbolicLink() || !projectsState.info.isDirectory())
  ) {
    return {
      status: "refused",
      reason: "store-redirected",
      detail: `refusing projects root ${paths.projectsRoot}: it must be a real directory, not a symlink or file`,
    };
  }
  if (options.locks === true) {
    const locksState = await pathEntryState(paths.locksRoot);
    if (locksState.status === "unknown") {
      return { status: "refused", reason: "unavailable", detail: locksState.detail };
    }
    if (
      locksState.status === "present" &&
      (locksState.info.isSymbolicLink() || !locksState.info.isDirectory())
    ) {
      return {
        status: "refused",
        reason: "store-redirected",
        detail: `refusing locks root ${paths.locksRoot}: it must be a real directory, not a symlink or file`,
      };
    }
  }
  return { status: "ok" };
}

async function readSafeMetadata(managedDir: string): Promise<CodegraphStoreMetadata | undefined> {
  const dirState = await pathEntryState(managedDir);
  if (
    dirState.status !== "present" ||
    dirState.info.isSymbolicLink() ||
    !dirState.info.isDirectory()
  ) {
    return undefined;
  }
  const metadataPath = join(managedDir, CODEGRAPH_METADATA_FILE);
  const fileState = await pathEntryState(metadataPath);
  if (
    fileState.status !== "present" ||
    fileState.info.isSymbolicLink() ||
    !fileState.info.isFile()
  ) {
    return undefined;
  }
  try {
    const raw = await readFile(metadataPath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    return isMetadata(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export async function readCodegraphIndexMetadata(
  managedDir: string,
): Promise<CodegraphStoreMetadata | undefined> {
  return await readSafeMetadata(managedDir);
}

export async function writeCodegraphIndexMetadata(
  managedDir: string,
  metadata: CodegraphStoreMetadata,
): Promise<void> {
  const dirState = await pathEntryState(managedDir);
  if (dirState.status === "present") {
    if (dirState.info.isSymbolicLink() || !dirState.info.isDirectory()) {
      throw new Error(`refusing to write metadata through a redirected managed directory: ${managedDir}`);
    }
  } else if (dirState.status === "absent") {
    await mkdir(managedDir, { recursive: true });
  } else {
    throw new Error(`cannot inspect managed directory ${managedDir}: ${dirState.detail}`);
  }
  const path = join(managedDir, CODEGRAPH_METADATA_FILE);
  const fileState = await pathEntryState(path);
  if (
    fileState.status === "present" &&
    (fileState.info.isSymbolicLink() || !fileState.info.isFile())
  ) {
    throw new Error(`refusing to replace a non-regular metadata entry: ${path}`);
  }
  if (fileState.status === "unknown") {
    throw new Error(`cannot inspect metadata path ${path}: ${fileState.detail}`);
  }
  const temp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, `${JSON.stringify(metadata, null, 2)}\n`, { mode: 0o600 });
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

function metadataMatches(
  metadata: CodegraphStoreMetadata,
  expected: CodegraphStoreMetadata,
  paths: CodegraphStorePaths,
): boolean {
  if (
    metadata.schemaVersion !== CODEGRAPH_METADATA_SCHEMA_VERSION ||
    metadata.managed !== true ||
    metadata.key !== paths.key ||
    metadata.key !== expected.key ||
    metadata.storeRoot !== expected.storeRoot ||
    metadata.worktreeRoot !== expected.worktreeRoot ||
    metadata.gitCommonDir !== expected.gitCommonDir ||
    metadata.gitDir !== expected.gitDir ||
    metadata.repoIdentity !== expected.repoIdentity ||
    metadata.sourcePath !== expected.sourcePath
  ) {
    return false;
  }
  const recomputed = codegraphStoreKey({
    root: metadata.worktreeRoot,
    ...(metadata.gitCommonDir === undefined ? {} : { gitCommonDir: metadata.gitCommonDir }),
    repoIdentity: metadata.repoIdentity,
    sourcePath: metadata.sourcePath,
  });
  return recomputed === metadata.key;
}

async function expectedMetadata(
  identity: CodegraphStoreIdentity,
  paths: CodegraphStorePaths,
): Promise<CodegraphStoreMetadata> {
  const worktreeRoot = await canonicalizeCodegraphPath(identity.root);
  const sourcePath =
    identity.sourcePath === undefined ? worktreeRoot : await canonicalizeCodegraphPath(identity.sourcePath);
  const gitCommonDir =
    identity.gitCommonDir === undefined ? undefined : await canonicalizeCodegraphPath(identity.gitCommonDir);
  const gitDir = identity.gitDir === undefined ? undefined : await canonicalizeCodegraphPath(identity.gitDir);
  const repoIdentity = derivedRepoIdentity(
    identity,
    worktreeRoot,
    gitCommonDir,
  );
  const now = new Date().toISOString();
  return {
    schemaVersion: CODEGRAPH_METADATA_SCHEMA_VERSION,
    managed: true,
    key: paths.key,
    storeRoot: await canonicalizeCodegraphPath(paths.storeRoot),
    worktreeRoot,
    ...(gitCommonDir === undefined ? {} : { gitCommonDir }),
    ...(gitDir === undefined ? {} : { gitDir }),
    repoIdentity,
    sourcePath,
    createdAt: now,
    updatedAt: now,
  };
}

function lockOwnerPath(lockPath: string): string {
  return join(lockPath, "owner.json");
}

function parseLockOwner(raw: string): CodegraphLockOwner | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      !isRecord(parsed) ||
      typeof parsed["token"] !== "string" ||
      parsed["token"].length === 0 ||
      typeof parsed["pid"] !== "number" ||
      !Number.isInteger(parsed["pid"]) ||
      parsed["pid"] <= 0 ||
      typeof parsed["acquiredAt"] !== "string" ||
      parsed["acquiredAt"].length === 0
    ) {
      return undefined;
    }
    return { token: parsed["token"], pid: parsed["pid"], acquiredAt: parsed["acquiredAt"] };
  } catch {
    return undefined;
  }
}

async function readLockOwner(lockPath: string): Promise<CodegraphLockOwner | undefined> {
  try {
    return parseLockOwner(await readFile(lockOwnerPath(lockPath), "utf8"));
  } catch {
    return undefined;
  }
}

function processAlive(pid: number): "live" | "dead" | "unknown" {
  try {
    process.kill(pid, 0);
    return "live";
  } catch (error) {
    if (!isNodeError(error)) return "unknown";
    if (error.code === "ESRCH") return "dead";
    if (error.code === "EPERM") return "live";
    return "unknown";
  }
}

interface LockInspection {
  readonly held: boolean;
  readonly stale: boolean;
  readonly owner?: CodegraphLockOwner;
  readonly signature?: string;
}

async function inspectLock(lockPath: string, staleMs: number, now: number): Promise<LockInspection> {
  let info;
  try {
    info = await lstat(lockPath);
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return { held: false, stale: false };
    return { held: true, stale: false };
  }
  const ageMs = Math.max(0, now - info.mtimeMs);
  const owner = info.isDirectory() ? await readLockOwner(lockPath) : undefined;
  const signature = `${String(info.dev)}:${String(info.ino)}:${owner?.token ?? "none"}`;
  if (owner === undefined) {
    return { held: true, stale: ageMs > staleMs, signature };
  }
  const liveness = processAlive(owner.pid);
  if (liveness === "live") return { held: true, stale: false, owner, signature };
  if (liveness === "dead") return { held: true, stale: true, owner, signature };
  return { held: true, stale: ageMs > staleMs, owner, signature };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

function isSqliteBusy(error: unknown): boolean {
  if (isRecord(error)) {
    const raw = error["errcode"];
    if (typeof raw === "number" && ((raw & 0xff) === 5 || (raw & 0xff) === 6)) return true;
  }
  const message = error instanceof Error ? error.message : String(error);
  return /database is locked|database table is locked|sqlite_busy|sqlite_locked/i.test(message);
}

function openLockTransaction(dbPath: string): DatabaseSync {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("PRAGMA busy_timeout = 0");
    db.exec("BEGIN IMMEDIATE");
    return db;
  } catch (error) {
    try {
      db.close();
    } catch {
      // Closing an unopened/failed connection is best effort.
    }
    throw error;
  }
}

function closeLockTransaction(db: DatabaseSync, commit: boolean): void {
  try {
    db.exec(commit ? "COMMIT" : "ROLLBACK");
  } catch {
    // A failed rollback still closes the connection and releases OS locks.
  } finally {
    db.close();
  }
}

async function createOwnedLock(
  lockPath: string,
  now: number,
): Promise<Extract<CodegraphLockResult, { status: "acquired" }>> {
  const token = randomUUID();
  const owner: CodegraphLockOwner = {
    token,
    pid: process.pid,
    acquiredAt: new Date(now).toISOString(),
  };
  await mkdir(lockPath);
  try {
    await writeFile(lockOwnerPath(lockPath), `${JSON.stringify(owner)}\n`, { flag: "wx", mode: 0o600 });
  } catch (error) {
    await rm(lockPath, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
  return {
    status: "acquired",
    lockPath,
    token,
    async release(): Promise<void> {
      try {
        const current = await readLockOwner(lockPath);
        if (current?.token !== token) return;
        await rm(lockPath, { recursive: true, force: true });
      } catch {
        // A lock already reclaimed or unreadable is not safe to remove blindly.
      }
    },
  };
}

async function acquireCodegraphLock(
  lockPath: string,
  options: AcquireCodegraphLockOptions = {},
): Promise<CodegraphLockResult> {
  const timeoutMs = Math.max(0, options.timeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS);
  const staleMs = Math.max(0, options.staleMs ?? DEFAULT_LOCK_STALE_MS);
  const pollMs = Math.max(1, options.pollMs ?? DEFAULT_LOCK_POLL_MS);
  const now = options.now ?? (() => Date.now());
  const deadline = now() + timeoutMs;
  const dbPath = `${lockPath}.sqlite`;

  await mkdir(dirname(lockPath), { recursive: true });

  for (;;) {
    let db: DatabaseSync;
    try {
      db = openLockTransaction(dbPath);
    } catch (error) {
      if (!isSqliteBusy(error)) throw error;
      if (now() >= deadline) {
        const owner = await readLockOwner(lockPath);
        return { status: "busy", lockPath, ...(owner === undefined ? {} : { owner }) };
      }
      await delay(Math.min(pollMs, Math.max(1, deadline - now())));
      continue;
    }

    let commit = false;
    let outcome: CodegraphLockResult | undefined;
    let retry = false;
    try {
      const inspection = await inspectLock(lockPath, staleMs, now());
      if (!inspection.held) {
        try {
          outcome = await createOwnedLock(lockPath, now());
          commit = true;
        } catch (error) {
          if (isNodeError(error) && error.code === "EEXIST") {
            retry = true;
          } else {
            throw error;
          }
        }
      } else if (inspection.stale) {
        const tombstone = `${lockPath}.stale-${process.pid}-${randomUUID()}`;
        let moved = false;
        try {
          await rename(lockPath, tombstone);
          moved = true;
        } catch (error) {
          if (isNodeError(error) && error.code === "ENOENT") {
            retry = true;
          } else {
            throw error;
          }
        }
        if (moved) {
          const movedInspection = await inspectLock(tombstone, staleMs, now());
          if (
            movedInspection.stale &&
            inspection.signature !== undefined &&
            movedInspection.signature === inspection.signature
          ) {
            await rm(tombstone, { recursive: true, force: true });
            try {
              outcome = await createOwnedLock(lockPath, now());
              commit = true;
            } catch (error) {
              if (isNodeError(error) && error.code === "EEXIST") {
                retry = true;
              } else {
                throw error;
              }
            }
          } else {
            try {
              await rename(tombstone, lockPath);
            } catch {
              // A non-protocol writer occupies lockPath; keep the moved lock untouched.
            }
            outcome = {
              status: "busy",
              lockPath,
              ...(movedInspection.owner === undefined ? {} : { owner: movedInspection.owner }),
            };
          }
        }
      } else {
        outcome = {
          status: "busy",
          lockPath,
          ...(inspection.owner === undefined ? {} : { owner: inspection.owner }),
        };
      }
    } catch (error) {
      closeLockTransaction(db, false);
      throw error;
    }
    closeLockTransaction(db, commit && outcome?.status === "acquired");

    if (outcome?.status === "acquired") return outcome;
    if (now() >= deadline) {
      if (outcome !== undefined) return outcome;
      const owner = await readLockOwner(lockPath);
      return { status: "busy", lockPath, ...(owner === undefined ? {} : { owner }) };
    }
    if (retry) {
      await delay(Math.min(pollMs, Math.max(1, deadline - now())));
      continue;
    }
    await delay(Math.min(pollMs, Math.max(1, deadline - now())));
  }
}

export async function acquireCodegraphIndexLock(
  identity: CodegraphStoreIdentity,
  options: AcquireCodegraphLockOptions = {},
): Promise<CodegraphLockResult> {
  const paths = codegraphStorePaths(identity, options);
  const layout = await validateStoreComponents(paths, { locks: true });
  if (layout.status === "refused") {
    throw new Error(layout.detail);
  }
  return await acquireCodegraphLock(paths.lockPath, options);
}

export type CodegraphIndexInspection =
  | { readonly status: "absent"; readonly paths: CodegraphStorePaths; readonly linkPath: string }
  | {
      readonly status: "local";
      readonly paths: CodegraphStorePaths;
      readonly linkPath: string;
      readonly indexPath: string;
    }
  | {
      readonly status: "managed";
      readonly paths: CodegraphStorePaths;
      readonly linkPath: string;
      readonly indexPath: string;
      readonly metadata: CodegraphStoreMetadata;
    }
  | {
      readonly status: "refused";
      readonly paths: CodegraphStorePaths;
      readonly linkPath: string;
      readonly reason: string;
      readonly detail: string;
    }
  | {
      readonly status: "unavailable";
      readonly paths: CodegraphStorePaths;
      readonly linkPath: string;
      readonly reason: string;
      readonly detail: string;
    };

function layoutRefusal(
  paths: CodegraphStorePaths,
  layout: { readonly status: "refused"; readonly reason: string; readonly detail: string },
): CodegraphIndexBinding {
  if (layout.reason === "unavailable") {
    return { status: "unavailable", paths, reason: layout.reason, detail: layout.detail };
  }
  return {
    status: "refused",
    paths,
    reason: layout.reason === "store-redirected" ? "store-redirected" : "metadata-mismatch",
    detail: layout.detail,
  };
}

function layoutInspectionRefusal(
  paths: CodegraphStorePaths,
  linkPath: string,
  layout: { readonly status: "refused"; readonly reason: string; readonly detail: string },
): Extract<CodegraphIndexInspection, { status: "refused" | "unavailable" }> {
  if (layout.reason === "unavailable") {
    return { status: "unavailable", paths, linkPath, reason: layout.reason, detail: layout.detail };
  }
  return { status: "refused", paths, linkPath, reason: layout.reason, detail: layout.detail };
}

async function inspectExistingLink(
  paths: CodegraphStorePaths,
  expected: CodegraphStoreMetadata,
  linkPath: string,
): Promise<CodegraphIndexBinding> {
  const layout = await validateStoreComponents(paths);
  if (layout.status === "refused") return layoutRefusal(paths, layout);
  const rawTarget = await readlink(linkPath);
  const absoluteTarget = isAbsolute(rawTarget) ? rawTarget : resolve(dirname(linkPath), rawTarget);
  const expectedTarget = await canonicalizeCodegraphPath(paths.managedDir);
  const canonicalTarget = await canonicalizeCodegraphPath(absoluteTarget);
  if (canonicalTarget !== expectedTarget) {
    return {
      status: "refused",
      paths,
      reason: "foreign-symlink",
      detail: `refusing to replace an unmanaged .codegraph symlink at ${linkPath} pointing to ${rawTarget}; expected managed index ${paths.managedDir}`,
    };
  }
  const managedState = await pathEntryState(paths.managedDir);
  if (managedState.status === "unknown") {
    return { status: "unavailable", paths, reason: "inspect", detail: managedState.detail };
  }
  if (managedState.status === "absent") {
    return {
      status: "refused",
      paths,
      reason: "metadata-mismatch",
      detail: `refusing to reuse the managed .codegraph target ${paths.managedDir}: the managed directory is absent`,
    };
  }
  if (managedState.info.isSymbolicLink() || !managedState.info.isDirectory()) {
    return {
      status: "refused",
      paths,
      reason: "store-redirected",
      detail: `refusing to reuse ${paths.managedDir}: the managed index path is not a real directory`,
    };
  }
  const metadata = await readCodegraphIndexMetadata(paths.managedDir);
  if (metadata === undefined || !metadataMatches(metadata, expected, paths)) {
    return {
      status: "refused",
      paths,
      reason: "metadata-mismatch",
      detail: `refusing to reuse the managed .codegraph target ${paths.managedDir}: its metadata is missing or belongs to a different workspace identity`,
    };
  }
  return {
    status: "managed",
    paths,
    linkPath,
    indexPath: paths.managedDir,
    created: false,
    metadata,
  };
}

export async function inspectCodegraphIndexBinding(
  identity: CodegraphStoreIdentity,
  options: CodegraphStoreOptions = {},
): Promise<CodegraphIndexInspection> {
  const paths = codegraphStorePaths(identity, options);
  let expected: CodegraphStoreMetadata;
  try {
    expected = await expectedMetadata(identity, paths);
  } catch (error) {
    return { status: "unavailable", paths, linkPath: join(canonicalizeCodegraphPathSync(identity.root), ".codegraph"), reason: "identity", detail: errorDetail(error) };
  }
  const linkPath = join(expected.worktreeRoot, ".codegraph");
  let info;
  try {
    info = await lstat(linkPath);
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return { status: "absent", paths, linkPath };
    }
    return { status: "unavailable", paths, linkPath, reason: "inspect", detail: errorDetail(error) };
  }
  if (info.isSymbolicLink()) {
    const layout = await validateStoreComponents(paths);
    if (layout.status === "refused") return layoutInspectionRefusal(paths, linkPath, layout);
    const inspected = await inspectExistingLink(paths, expected, linkPath);
    if (inspected.status === "managed") {
      return {
        status: "managed",
        paths,
        linkPath,
        indexPath: inspected.indexPath,
        metadata: inspected.metadata,
      };
    }
    if (inspected.status === "local") {
      return { status: "local", paths, linkPath, indexPath: inspected.indexPath };
    }
    if (inspected.status === "refused") {
      return { status: "refused", paths, linkPath, reason: inspected.reason, detail: inspected.detail };
    }
    return { status: "unavailable", paths, linkPath, reason: inspected.reason, detail: inspected.detail };
  }
  if (info.isDirectory()) {
    return { status: "local", paths, linkPath, indexPath: linkPath };
  }
  return {
    status: "refused",
    paths,
    linkPath,
    reason: "unexpected-entry",
    detail: `expected .codegraph at ${linkPath} to be a directory or managed symlink`,
  };
}

async function ensureManagedDirectory(
  paths: CodegraphStorePaths,
  expected: CodegraphStoreMetadata,
): Promise<
  | { status: "ok"; created: boolean; metadata: CodegraphStoreMetadata }
  | { status: "refused"; reason: "metadata-mismatch" | "store-redirected"; detail: string }
> {
  let exists = true;
  try {
    const info = await lstat(paths.managedDir);
    if (info.isSymbolicLink()) {
      return {
        status: "refused",
        reason: "store-redirected",
        detail: `refusing managed index path ${paths.managedDir}: it is a symlink`,
      };
    }
    if (!info.isDirectory()) {
      return {
        status: "refused",
        reason: "metadata-mismatch",
        detail: `managed index path ${paths.managedDir} exists but is not a directory`,
      };
    }
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      exists = false;
    } else {
      throw error;
    }
  }

  if (exists) {
    const existing = await readCodegraphIndexMetadata(paths.managedDir);
    if (existing !== undefined) {
      if (!metadataMatches(existing, expected, paths)) {
        return {
          status: "refused",
          reason: "metadata-mismatch",
          detail: `managed index directory ${paths.managedDir} has metadata for a different workspace identity`,
        };
      }
      return { status: "ok", created: false, metadata: existing };
    }
    const entries = await readdir(paths.managedDir).catch(() => ["?"]);
    if (entries.length > 0) {
      return {
        status: "refused",
        reason: "metadata-mismatch",
        detail: `managed index directory ${paths.managedDir} exists without valid metadata; refusing to adopt it`,
      };
    }
    await writeCodegraphIndexMetadata(paths.managedDir, expected);
    return { status: "ok", created: true, metadata: expected };
  }

  await mkdir(paths.managedDir, { recursive: true });
  await writeCodegraphIndexMetadata(paths.managedDir, expected);
  return { status: "ok", created: true, metadata: expected };
}

export async function bindManagedCodegraphIndex(
  identity: CodegraphStoreIdentity,
  options: CodegraphStoreOptions = {},
): Promise<CodegraphIndexBinding> {
  const paths = codegraphStorePaths(identity, options);
  let expected: CodegraphStoreMetadata;
  try {
    expected = await expectedMetadata(identity, paths);
  } catch (error) {
    return { status: "unavailable", paths, reason: "identity", detail: errorDetail(error) };
  }
  const linkPath = join(expected.worktreeRoot, ".codegraph");

  try {
    const inspected = await inspectCodegraphIndexBinding(identity, options);
    if (inspected.status === "local") {
      return { status: "local", paths, linkPath, indexPath: inspected.indexPath };
    }
    if (inspected.status === "managed") {
      return {
        status: "managed",
        paths,
        linkPath,
        indexPath: inspected.indexPath,
        created: false,
        metadata: inspected.metadata,
      };
    }
    if (inspected.status === "refused") {
      return {
        status: "refused",
        paths,
        reason:
          inspected.reason === "foreign-symlink" ||
          inspected.reason === "metadata-mismatch" ||
          inspected.reason === "unexpected-entry" ||
          inspected.reason === "store-redirected"
            ? inspected.reason
            : "metadata-mismatch",
        detail: inspected.detail,
      };
    }
    if (inspected.status === "unavailable") {
      return { status: "unavailable", paths, reason: inspected.reason, detail: inspected.detail };
    }

    const layout = await validateStoreComponents(paths);
    if (layout.status === "refused") return layoutRefusal(paths, layout);
    const directory = await ensureManagedDirectory(paths, expected);
    if (directory.status === "refused") {
      return { status: "refused", paths, reason: directory.reason, detail: directory.detail };
    }

    const temporary = `${linkPath}.pi-code-intelligence-${process.pid}-${randomUUID()}.tmp`;
    try {
      await symlink(paths.managedDir, temporary, "dir");
      try {
        await link(temporary, linkPath);
      } catch (error) {
        if (isNodeError(error) && (error.code === "EEXIST" || error.code === "ENOTEMPTY")) {
          const existing = await lstat(linkPath);
          if (existing.isSymbolicLink()) {
            return await inspectExistingLink(paths, expected, linkPath);
          }
          if (existing.isDirectory()) {
            return { status: "local", paths, linkPath, indexPath: linkPath };
          }
          return {
            status: "refused",
            paths,
            reason: "unexpected-entry",
            detail: `expected .codegraph at ${linkPath} to be a directory or managed symlink`,
          };
        }
        return { status: "unavailable", paths, reason: "symlink", detail: errorDetail(error) };
      } finally {
        await rm(temporary, { force: true }).catch(() => undefined);
      }
    } catch (error) {
      return { status: "unavailable", paths, reason: "symlink", detail: errorDetail(error) };
    }

    return {
      status: "managed",
      paths,
      linkPath,
      indexPath: paths.managedDir,
      created: directory.created,
      metadata: directory.metadata,
    };
  } catch (error) {
    return { status: "unavailable", paths, reason: "filesystem", detail: errorDetail(error) };
  }
}

export interface WithManagedCodegraphOptions extends CodegraphStoreOptions {
  readonly lockTimeoutMs?: number;
  readonly staleMs?: number;
  readonly pollMs?: number;
  readonly now?: () => number;
}

export async function withManagedCodegraphIndex<T>(
  identity: CodegraphStoreIdentity,
  options: WithManagedCodegraphOptions,
  body: (binding: Extract<CodegraphIndexBinding, { status: "managed" | "local" }>) => Promise<T>,
): Promise<WithManagedCodegraphResult<T>> {
  const paths = codegraphStorePaths(identity, options);
  let lock: CodegraphLockResult;
  try {
    lock = await acquireCodegraphIndexLock(identity, {
      ...options,
      timeoutMs: options.lockTimeoutMs ?? 0,
      ...(options.staleMs === undefined ? {} : { staleMs: options.staleMs }),
      ...(options.pollMs === undefined ? {} : { pollMs: options.pollMs }),
      ...(options.now === undefined ? {} : { now: options.now }),
    });
  } catch (error) {
    return { status: "unavailable", reason: "lock", detail: errorDetail(error) };
  }
  if (lock.status !== "acquired") {
    return {
      status: "locked",
      detail: `the codegraph index lock for ${paths.key} is held by another owner`,
      ...(lock.owner === undefined ? {} : { owner: lock.owner }),
    };
  }

  try {
    const binding = await bindManagedCodegraphIndex(identity, options);
    if (binding.status === "refused") {
      return { status: "refused", reason: binding.reason, detail: binding.detail };
    }
    if (binding.status === "unavailable") {
      return { status: "unavailable", reason: binding.reason, detail: binding.detail };
    }
    const value = await body(binding);
    if (binding.status === "managed") {
      const updated: CodegraphStoreMetadata = {
        ...binding.metadata,
        updatedAt: new Date((options.now ?? (() => Date.now()))()).toISOString(),
      };
      try {
        await writeCodegraphIndexMetadata(paths.managedDir, updated);
      } catch {
        // A metadata refresh failure does not invalidate an index the body already built.
      }
    }
    return { status: "ok", value, binding };
  } finally {
    await lock.release();
  }
}

type GcState = "stale" | "active" | "unknown";

async function gcWorktreeState(
  metadata: CodegraphStoreMetadata,
  managedDir: string,
): Promise<{ readonly state: GcState; readonly reason: string }> {
  const rootState = await pathEntryState(metadata.worktreeRoot);
  if (rootState.status === "absent") return { state: "stale", reason: "worktree-absent" };
  if (rootState.status === "unknown") return { state: "unknown", reason: "inaccessible-worktree" };

  const linkPath = join(metadata.worktreeRoot, ".codegraph");
  const linkState = await pathEntryState(linkPath);
  if (linkState.status === "unknown") return { state: "unknown", reason: "inaccessible-link" };
  if (linkState.status === "present" && linkState.info.isSymbolicLink()) {
    const target = await canonicalizeCodegraphPath(linkPath);
    const managedTarget = await canonicalizeCodegraphPath(managedDir);
    if (target === managedTarget) {
      return { state: "active", reason: "still-referenced" };
    }
  }

  if (metadata.gitDir !== undefined) {
    const gitState = await pathEntryState(metadata.gitDir);
    if (gitState.status === "absent") return { state: "stale", reason: "git-dir-absent" };
    if (gitState.status === "unknown") return { state: "unknown", reason: "inaccessible-git-dir" };
    return { state: "active", reason: "active" };
  }
  return { state: "active", reason: "active" };
}

/**
 * A managed dir whose official daemon is still alive holds live artifacts
 * (daemon.pid/socket/db-wal through the symlink). GC must never remove it
 * out from under the running daemon, whatever the metadata age says.
 */
async function managedDaemonLive(managedDir: string): Promise<boolean> {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(managedDir, "daemon.pid"), "utf8"));
    if (!isRecord(parsed) || typeof parsed["pid"] !== "number") return false;
    return processAlive(parsed["pid"]) === "live";
  } catch {
    return false;
  }
}

function lockCurrentlyFree(lockPath: string, now: number): Promise<boolean> {
  return inspectLock(lockPath, DEFAULT_LOCK_STALE_MS, now).then((inspection) => !inspection.held || inspection.stale);
}

/**
 * Bounded GC for managed indexes whose worktree (or linked git dir) is gone.
 *
 * Only directories under `<storeRoot>/projects/<key>` with valid metadata
 * whose key, store root, worktree root, repo identity and source path match
 * this store are candidates. A locked, active, recent, unmanaged or
 * metadata-mismatched directory is never removed. Nothing outside the managed
 * projects directory is touched (`dryRun` reports without deleting).
 */
export async function garbageCollectCodegraphIndexes(
  options: GarbageCollectCodegraphIndexesOptions = {},
): Promise<GarbageCollectCodegraphReport> {
  const storeRoot = resolve(options.storeRoot ?? defaultCodegraphStoreRoot(options.env ?? process.env));
  const projectsRoot = join(storeRoot, "projects");
  const locksRoot = join(storeRoot, "locks");
  const now = options.now ?? (() => Date.now());
  const minAgeMs = options.minAgeMs ?? DEFAULT_CODEGRAPH_ORPHAN_AGE_MS;
  const maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_GC_MAX_ENTRIES);
  const dryRun = options.dryRun === true;
  const removed: string[] = [];
  const candidates: string[] = [];
  const skipped: { path: string; reason: string }[] = [];

  const storeState = await pathEntryState(storeRoot);
  if (
    storeState.status === "unknown" ||
    (storeState.status === "present" &&
      (storeState.info.isSymbolicLink() || !storeState.info.isDirectory()))
  ) {
    return { scanned: 0, dryRun, removed, candidates, skipped };
  }
  const projectsState = await pathEntryState(projectsRoot);
  if (
    projectsState.status !== "present" ||
    projectsState.info.isSymbolicLink() ||
    !projectsState.info.isDirectory()
  ) {
    return { scanned: 0, dryRun, removed, candidates, skipped };
  }
  const locksState = await pathEntryState(locksRoot);
  if (
    locksState.status === "unknown" ||
    (locksState.status === "present" &&
      (locksState.info.isSymbolicLink() || !locksState.info.isDirectory()))
  ) {
    return { scanned: 0, dryRun, removed, candidates, skipped };
  }

  let entries;
  try {
    entries = await readdir(projectsRoot, { withFileTypes: true });
  } catch {
    return { scanned: 0, dryRun, removed, candidates, skipped };
  }
  entries.sort((left, right) => left.name.localeCompare(right.name));
  const bounded = entries.slice(0, maxEntries);
  let scanned = 0;
  const canonicalStoreRoot = await canonicalizeCodegraphPath(storeRoot);

  for (const entry of bounded) {
    if (!entry.isDirectory()) continue;
    scanned += 1;
    const managedDir = join(projectsRoot, entry.name);
    const skip = (reason: string): void => {
      skipped.push({ path: managedDir, reason });
    };
    const dirState = await pathEntryState(managedDir);
    if (
      dirState.status !== "present" ||
      dirState.info.isSymbolicLink() ||
      !dirState.info.isDirectory()
    ) {
      skip("unmanaged");
      continue;
    }
    const metadata = await readCodegraphIndexMetadata(managedDir);
    if (metadata === undefined) {
      skip("unmanaged");
      continue;
    }
    let metadataStoreRoot: string;
    try {
      metadataStoreRoot = await canonicalizeCodegraphPath(metadata.storeRoot);
    } catch {
      skip("store-mismatch");
      continue;
    }
    if (metadataStoreRoot !== canonicalStoreRoot) {
      skip("store-mismatch");
      continue;
    }
    if (metadata["key"] !== entry.name) {
      skip("key-mismatch");
      continue;
    }
    let recomputed: string;
    try {
      recomputed = codegraphStoreKey({
        root: metadata.worktreeRoot,
        ...(metadata.gitCommonDir === undefined ? {} : { gitCommonDir: metadata.gitCommonDir }),
        repoIdentity: metadata.repoIdentity,
        sourcePath: metadata.sourcePath,
      });
    } catch {
      skip("metadata-invalid");
      continue;
    }
    if (recomputed !== metadata["key"]) {
      skip("metadata-invalid");
      continue;
    }
    const updatedMs = Date.parse(metadata.updatedAt);
    if (!Number.isFinite(updatedMs) || now() - updatedMs < minAgeMs) {
      skip("too-recent");
      continue;
    }

    const state = await gcWorktreeState(metadata, managedDir);
    if (state.state === "unknown") {
      skip(state.reason);
      continue;
    }
    if (state.state !== "stale") {
      skip(state.reason);
      continue;
    }

    const lockPath = join(locksRoot, `${metadata["key"]}.lock`);
    if (!(await lockCurrentlyFree(lockPath, now()))) {
      skip("locked");
      continue;
    }

    if (dryRun) {
      candidates.push(managedDir);
      continue;
    }

    let lock: CodegraphLockResult;
    try {
      lock = await acquireCodegraphLock(lockPath, {
        timeoutMs: options.lockTimeoutMs ?? 0,
        now,
      });
    } catch {
      skip("locked");
      continue;
    }
    if (lock.status !== "acquired") {
      skip("locked");
      continue;
    }
    try {
      const currentDirState = await pathEntryState(managedDir);
      if (
        currentDirState.status !== "present" ||
        currentDirState.info.isSymbolicLink() ||
        !currentDirState.info.isDirectory()
      ) {
        skip("metadata-changed");
        continue;
      }
      const current = await readCodegraphIndexMetadata(managedDir);
      if (
        current === undefined ||
        current["key"] !== metadata["key"] ||
        current.storeRoot !== metadata.storeRoot ||
        current.worktreeRoot !== metadata.worktreeRoot ||
        current.repoIdentity !== metadata.repoIdentity ||
        current.sourcePath !== metadata.sourcePath ||
        current.gitCommonDir !== metadata.gitCommonDir ||
        current.gitDir !== metadata.gitDir
      ) {
        skip("metadata-changed");
        continue;
      }
      const currentState = await gcWorktreeState(current, managedDir);
      if (currentState.state === "unknown") {
        skip(currentState.reason);
        continue;
      }
      if (currentState.state !== "stale") {
        skip(currentState.reason);
        continue;
      }
      if (await managedDaemonLive(managedDir)) {
        skip("daemon-live");
        continue;
      }
      await rm(managedDir, { recursive: true, force: true });
      removed.push(managedDir);
    } finally {
      await lock.release();
    }
  }

  return { scanned, dryRun, removed, candidates, skipped };
}
