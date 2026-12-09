import { randomUUID } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
  type Dirent,
} from "node:fs";
import { join } from "node:path";

import type {
  BlobContent,
  BlobStore,
  BlobWriteInput,
  BlobWriteResult,
  StorageResult,
  StorageScope,
} from "../../../contracts/ports.ts";
import { isSha256Hex, sha256Hex } from "./hash.ts";
import type { RecallLabels } from "./service.ts";

/**
 * The session-ephemeral blob store (docs/adrs/0006-session-recall-store.md).
 *
 * Layout under one root: `<root>/<scope hash>/{session.json, labels.json, blobs/, tmp/}`. The
 * scope hash keeps workspace and session ids out of path names, so nothing here can address a
 * path outside the root. Only directories this store created (they carry a `session.json`
 * marker) are ever deleted, and only the current session is purged on shutdown.
 */

export const SESSION_MARKER = "session.json";
export const LABELS_FILE = "labels.json";
const BLOBS = "blobs";
const TEMP = "tmp";
const BLOB_SUFFIX = ".blob";
const SCOPE_DIRECTORY = /^[0-9a-f]{64}$/;
/** A command label is a label; anything longer is cut and marked instead of growing the file. */
const MAX_LABEL_CHARS = 8_192;
const STALE_TEMP_MS = 60_000;
const DEFAULT_STALE_SESSION_MS = 3_600_000;

export interface SessionStoreOptions {
  /** Directory that holds one subdirectory per session scope. */
  root: string;
  /** Total byte budget for stored blobs; a write that would exceed it is rejected. */
  maxStoreBytes: number;
  /** Age after which a session directory of a dead process may be swept; defaults to one hour. */
  staleSessionMs?: number;
}

export interface SessionSweepReport {
  deletedSessions: number;
  deletedBlobFiles: number;
  deletedTempFiles: number;
}

export interface SessionSweepOptions {
  /** The live session scope; its directory is swept of stale temporary files only. */
  keep?: StorageScope;
}

export interface SessionBlobStore extends Pick<BlobStore, "put" | "get" | "usageBytes">, RecallLabels {
  /** Creates this session's directory and marker and makes it the store's active session. */
  open(scope: StorageScope): { status: "opened"; directory: string } | { status: "unavailable"; reason: string };
  directory(scope: StorageScope): string;
  /** Deletes this session's directory and everything the store put in it. */
  purge(scope: StorageScope): { deletedDirectories: number };
  sweep(options?: SessionSweepOptions): SessionSweepReport;
}

function scopeDirectoryName(scope: StorageScope): string {
  return sha256Hex(new Uint8Array(Buffer.from(`${scope.workspaceId}\u0000${scope.sessionId}`, "utf8")));
}

/** The directory one scope owns; exported so diagnostics and tests never re-derive the name. */
export function sessionDirectory(root: string, scope: StorageScope): string {
  return join(root, scopeDirectoryName(scope));
}

function entries(path: string): Dirent[] {
  try {
    return readdirSync(path, { withFileTypes: true });
  } catch {
    return [];
  }
}

function removeQuietly(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // Already gone: nothing to clean up.
  }
}

function isFile(path: string): boolean {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
}

function ageMs(path: string): number | undefined {
  try {
    return Date.now() - statSync(path).mtimeMs;
  } catch {
    return undefined;
  }
}

/** A label longer than the cap is cut and marked, so a huge command cannot grow the file. */
function boundLabel(command: string): string {
  return command.length <= MAX_LABEL_CHARS ? command : `${command.slice(0, MAX_LABEL_CHARS)} … (truncated)`;
}

function readLabelFile(path: string): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return {};
    }
    const labels: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string") {
        labels[key] = value;
      }
    }
    return labels;
  } catch {
    return {};
  }
}

export function createSessionBlobStore(options: SessionStoreOptions): SessionBlobStore {
  const root = options.root;
  const maxStoreBytes = Math.max(0, options.maxStoreBytes);
  const staleSessionMs = options.staleSessionMs ?? DEFAULT_STALE_SESSION_MS;
  /** Scopes this store opened; labels and reads address only their own session directory. */
  const active = new Map<string, StorageScope>();

  const directory = (scope: StorageScope): string => sessionDirectory(root, scope);
  const blobsDirectory = (scope: StorageScope): string => join(directory(scope), BLOBS);
  const blobPath = (scope: StorageScope, contentHash: string): string =>
    join(blobsDirectory(scope), `${contentHash}${BLOB_SUFFIX}`);

  function open(scope: StorageScope): ReturnType<SessionBlobStore["open"]> {
    const target = directory(scope);
    const marker = join(target, SESSION_MARKER);
    try {
      mkdirSync(blobsDirectory(scope), { recursive: true, mode: 0o700 });
      mkdirSync(join(target, TEMP), { recursive: true, mode: 0o700 });
      if (!isFile(marker)) {
        writeFileSync(
          marker,
          JSON.stringify({
            workspaceId: scope.workspaceId,
            sessionId: scope.sessionId,
            openedAt: new Date().toISOString(),
          }),
          { encoding: "utf8", mode: 0o600 },
        );
      }
    } catch {
      return { status: "unavailable", reason: "session-directory-failed" };
    }
    active.set(scopeDirectoryName(scope), scope);
    return { status: "opened", directory: target };
  }

  function scopeDirectories(): string[] {
    return entries(root)
      .filter((entry) => entry.isDirectory() && SCOPE_DIRECTORY.test(entry.name))
      .map((entry) => entry.name);
  }

  function usageBytes(): number {
    let total = 0;
    for (const session of scopeDirectories()) {
      for (const file of entries(join(root, session, BLOBS))) {
        if (!file.isFile() || !file.name.endsWith(BLOB_SUFFIX)) continue;
        try {
          total += statSync(join(root, session, BLOBS, file.name)).size;
        } catch {
          continue;
        }
      }
    }
    return total;
  }

  function put(scope: StorageScope, input: BlobWriteInput): BlobWriteResult {
    if (!isSha256Hex(input.contentHash)) {
      return { status: "invalid", reason: "invalid-content-hash" };
    }
    if (sha256Hex(input.bytes) !== input.contentHash) {
      return { status: "invalid", reason: "content-hash-mismatch" };
    }
    if (usageBytes() + input.bytes.byteLength > maxStoreBytes) {
      return { status: "rejected", reason: "budget-exceeded" };
    }

    const temp = join(directory(scope), TEMP, `${randomUUID()}${BLOB_SUFFIX}`);
    try {
      mkdirSync(join(directory(scope), TEMP), { recursive: true, mode: 0o700 });
      writeFileSync(temp, input.bytes, { mode: 0o600 });
      if (sha256Hex(readFileSync(temp)) !== input.contentHash) {
        removeQuietly(temp);
        return { status: "invalid", reason: "content-hash-mismatch" };
      }
      mkdirSync(blobsDirectory(scope), { recursive: true, mode: 0o700 });
      renameSync(temp, blobPath(scope, input.contentHash));
    } catch {
      removeQuietly(temp);
      return { status: "unavailable", reason: "blob-write-failed" };
    }

    return {
      status: "stored",
      blob: {
        contentHash: input.contentHash,
        scope: { workspaceId: scope.workspaceId, sessionId: scope.sessionId },
        sizeBytes: input.bytes.byteLength,
        createdAt: new Date().toISOString(),
        // The session's own directory is the retention boundary; the field keeps the port shape.
        expiresAt: input.expiresAt ?? new Date(Date.now() + staleSessionMs).toISOString(),
      },
    };
  }

  function get(scope: StorageScope, contentHash: string): StorageResult<BlobContent> {
    if (!isSha256Hex(contentHash)) {
      return { status: "denied", reason: "invalid-blob-id" };
    }
    const path = blobPath(scope, contentHash);
    let stats;
    try {
      stats = lstatSync(path);
    } catch {
      return { status: "not-found" };
    }
    if (!stats.isFile()) {
      return { status: "unavailable", reason: "blob-not-regular-file" };
    }
    let bytes: Buffer;
    try {
      bytes = readFileSync(path);
    } catch {
      return { status: "unavailable", reason: "blob-read-failed" };
    }
    if (sha256Hex(bytes) !== contentHash) {
      return { status: "unavailable", reason: "blob-hash-mismatch" };
    }
    return { status: "found", value: { contentHash, bytes: new Uint8Array(bytes) } };
  }

  function purge(scope: StorageScope): { deletedDirectories: number } {
    const target = directory(scope);
    // The marker proves this store created the directory; without it, leave it alone.
    if (!isFile(join(target, SESSION_MARKER))) {
      return { deletedDirectories: 0 };
    }
    try {
      rmSync(target, { recursive: true, force: true });
    } catch {
      return { deletedDirectories: 0 };
    }
    active.delete(scopeDirectoryName(scope));
    return { deletedDirectories: 1 };
  }

  function sweepTempFiles(directoryPath: string): number {
    let deleted = 0;
    for (const entry of entries(directoryPath)) {
      if (!entry.isFile()) continue;
      const path = join(directoryPath, entry.name);
      const fileAge = ageMs(path);
      if (fileAge === undefined || fileAge < STALE_TEMP_MS) continue;
      removeQuietly(path);
      deleted += 1;
    }
    return deleted;
  }

  function sweep(sweepOptions: SessionSweepOptions = {}): SessionSweepReport {
    const report: SessionSweepReport = { deletedSessions: 0, deletedBlobFiles: 0, deletedTempFiles: 0 };
    const keepName = sweepOptions.keep === undefined ? undefined : scopeDirectoryName(sweepOptions.keep);

    for (const session of scopeDirectories()) {
      if (session === keepName) {
        report.deletedTempFiles += sweepTempFiles(join(root, session, TEMP));
        continue;
      }
      const markerAge = ageMs(join(root, session, SESSION_MARKER));
      // No marker means not provably ours; a fresh marker means another live process owns it.
      if (markerAge === undefined || markerAge < staleSessionMs) {
        continue;
      }
      const blobs = entries(join(root, session, BLOBS)).filter(
        (entry) => entry.isFile() && entry.name.endsWith(BLOB_SUFFIX),
      );
      try {
        rmSync(join(root, session), { recursive: true, force: true });
      } catch {
        continue;
      }
      report.deletedSessions += 1;
      report.deletedBlobFiles += blobs.length;
    }
    return report;
  }

  function activeLabelsPath(): string | undefined {
    const scope = [...active.values()][0];
    return scope === undefined ? undefined : join(directory(scope), LABELS_FILE);
  }

  return {
    open,
    directory,
    put,
    get,
    usageBytes,
    purge,
    sweep,
    read(id: string): string | undefined {
      const path = activeLabelsPath();
      return path === undefined ? undefined : readLabelFile(path)[id];
    },
    write(id: string, command: string): void {
      const scope = [...active.values()][0];
      const path = scope === undefined ? undefined : join(directory(scope), LABELS_FILE);
      if (scope === undefined || path === undefined) {
        return;
      }
      const labels = readLabelFile(path);
      labels[id] = boundLabel(command);
      try {
        const temp = join(directory(scope), TEMP, `${randomUUID()}.json`);
        writeFileSync(temp, JSON.stringify(labels), { encoding: "utf8", mode: 0o600 });
        renameSync(temp, path);
      } catch {
        // A missing label only costs the command text; the captured bytes stay readable.
      }
    },
  };
}
