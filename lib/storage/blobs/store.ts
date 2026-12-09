import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  lstatSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
  type Dirent,
} from "node:fs";
import { dirname, join, posix } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import type {
  BlobContent,
  BlobRef,
  BlobStore,
  BlobSweepReport,
  BlobWriteInput,
  BlobWriteResult,
  StorageFailure,
  StorageResult,
  StorageScope,
} from "../../../contracts/ports.ts";
import { isSha256Hex, sha256Hex } from "../hash.ts";
import { createBlobRepository, type BlobRepository } from "../repositories/blobs.ts";
import {
  BLOB_FILE_PATTERN,
  BLOB_FILE_SUFFIX,
  STORE_NAME_PATTERN,
  blobFilePath,
  blobsDirectory,
  scopeDirectoryName,
  tempDirectory,
} from "./paths.ts";

const DEFAULT_MAX_BLOB_BYTES = 8 * 1024 * 1024;
const DEFAULT_STALE_TEMP_MS = 60_000;
const MILLIS_PER_DAY = 86_400_000;

export interface BlobStoreOptions {
  db: DatabaseSync;
  /** Root directory this store owns; nothing outside it is ever touched. */
  root: string;
  retainRaw: boolean;
  retentionDays: number;
  maxStoreMiB: number;
  maxBlobBytes?: number;
  staleTempMs?: number;
}

/** A verified temporary file that has not been renamed into place yet. */
export interface StagedBlob {
  contentHash: string;
  sizeBytes: number;
  tempPath: string;
}

export type BlobStageResult =
  | { status: "staged"; staged: StagedBlob }
  | { status: "disabled"; reason: "raw-retention-disabled" }
  | { status: "rejected"; reason: "too-large" }
  | StorageFailure;

/**
 * The port plus the two halves of the atomic write. `stage` writes and verifies a
 * temporary file; `commit` renames it into place and records it. A crash between
 * the two leaves no visible blob, only a temporary file that `sweep` removes.
 */
export interface BlobStoreImplementation extends BlobStore {
  stage(input: BlobWriteInput): BlobStageResult;
  commit(scope: StorageScope, staged: StagedBlob, expiresAt?: string): BlobWriteResult;
}

function toRef(blob: BlobRef): BlobRef {
  return {
    contentHash: blob.contentHash,
    scope: { workspaceId: blob.scope.workspaceId, sessionId: blob.scope.sessionId },
    sizeBytes: blob.sizeBytes,
    createdAt: blob.createdAt,
    expiresAt: blob.expiresAt,
  };
}

function removeQuietly(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // A file that is already gone needs no cleanup.
  }
}

function directoryEntries(path: string): Dirent[] {
  try {
    return readdirSync(path, { withFileTypes: true });
  } catch {
    return [];
  }
}

/**
 * Immutable, content-addressed blobs with scoped access, verified hashes, bounded
 * size and retention. Bytes are only read from a regular file inside the root.
 */
export function createBlobStore(options: BlobStoreOptions): BlobStoreImplementation {
  const repository: BlobRepository = createBlobRepository(options.db);
  const root = options.root;
  const maxBlobBytes = options.maxBlobBytes ?? DEFAULT_MAX_BLOB_BYTES;
  const staleTempMs = options.staleTempMs ?? DEFAULT_STALE_TEMP_MS;
  const maxStoreBytes = Math.max(0, options.maxStoreMiB) * 1024 * 1024;

  function defaultExpiresAt(): string {
    return new Date(Date.now() + options.retentionDays * MILLIS_PER_DAY).toISOString();
  }

  function resolveExpiresAt(requested: string | undefined): string | StorageFailure {
    if (requested === undefined) {
      return defaultExpiresAt();
    }
    const parsed = Date.parse(requested);
    if (Number.isNaN(parsed)) {
      return { status: "invalid", reason: "invalid-expires-at" };
    }
    return new Date(parsed).toISOString();
  }

  function stage(input: BlobWriteInput): BlobStageResult {
    if (!options.retainRaw) {
      return { status: "disabled", reason: "raw-retention-disabled" };
    }
    if (!isSha256Hex(input.contentHash)) {
      return { status: "invalid", reason: "invalid-content-hash" };
    }
    const sizeBytes = input.bytes.byteLength;
    if (sizeBytes > maxBlobBytes) {
      return { status: "rejected", reason: "too-large" };
    }
    if (sha256Hex(input.bytes) !== input.contentHash) {
      return { status: "invalid", reason: "content-hash-mismatch" };
    }

    const directory = tempDirectory(root);
    let tempPath: string;
    try {
      mkdirSync(directory, { recursive: true });
      tempPath = join(directory, `${randomUUID()}${BLOB_FILE_SUFFIX}`);
      writeFileSync(tempPath, input.bytes, { mode: 0o600 });
      // Verify what reached the disk, not only what we intended to write.
      if (sha256Hex(readFileSync(tempPath)) !== input.contentHash) {
        removeQuietly(tempPath);
        return { status: "invalid", reason: "content-hash-mismatch" };
      }
    } catch {
      return { status: "unavailable", reason: "blob-write-failed" };
    }
    return { status: "staged", staged: { contentHash: input.contentHash, sizeBytes, tempPath } };
  }

  function commit(
    scope: StorageScope,
    staged: StagedBlob,
    requestedExpiresAt?: string,
  ): BlobWriteResult {
    if (!options.retainRaw) {
      removeQuietly(staged.tempPath);
      return { status: "disabled", reason: "raw-retention-disabled" };
    }
    // `commit` is public: only a file this store staged is ever renamed into place.
    if (dirname(staged.tempPath) !== tempDirectory(root) || !isSha256Hex(staged.contentHash)) {
      return { status: "denied", reason: "staged-path-outside-store" };
    }
    const expiresAt = resolveExpiresAt(requestedExpiresAt);
    if (typeof expiresAt !== "string") {
      removeQuietly(staged.tempPath);
      return expiresAt;
    }

    const existing = repository.byScopeAndHash(scope, staged.contentHash);
    if (existing !== undefined) {
      removeQuietly(staged.tempPath);
      return { status: "stored", blob: toRef(existing) };
    }

    if (repository.usageBytes() + staged.sizeBytes > maxStoreBytes) {
      removeQuietly(staged.tempPath);
      return { status: "rejected", reason: "budget-exceeded" };
    }

    const now = new Date().toISOString();
    const path = blobFilePath(root, scope, staged.contentHash);
    try {
      mkdirSync(dirname(path), { recursive: true });
      renameSync(staged.tempPath, path);
    } catch {
      removeQuietly(staged.tempPath);
      return { status: "unavailable", reason: "blob-commit-failed" };
    }

    const blob: BlobRef = {
      contentHash: staged.contentHash,
      scope: { workspaceId: scope.workspaceId, sessionId: scope.sessionId },
      sizeBytes: staged.sizeBytes,
      createdAt: now,
      expiresAt,
    };
    const inserted = repository.insert(blob);
    if (inserted.status !== "found") {
      // The file is now an orphan; a later sweep removes it.
      return inserted;
    }
    return { status: "stored", blob: toRef(blob) };
  }

  function put(scope: StorageScope, input: BlobWriteInput): BlobWriteResult {
    const staged = stage(input);
    if (staged.status !== "staged") {
      return staged;
    }
    return commit(scope, staged.staged, input.expiresAt);
  }

  function get(scope: StorageScope, contentHash: string): StorageResult<BlobContent> {
    if (!isSha256Hex(contentHash)) {
      return { status: "denied", reason: "invalid-blob-id" };
    }
    const rows = repository.byHash(contentHash);
    if (rows.length === 0) {
      return { status: "not-found" };
    }
    const row = rows.find(
      (candidate) =>
        candidate.scope.workspaceId === scope.workspaceId &&
        candidate.scope.sessionId === scope.sessionId,
    );
    if (row === undefined) {
      return { status: "denied", reason: "cross-scope" };
    }
    const expiresAt = Date.parse(row.expiresAt);
    if (!Number.isNaN(expiresAt) && expiresAt <= Date.now()) {
      return { status: "expired" };
    }

    const path = blobFilePath(root, scope, contentHash);
    let stats;
    try {
      stats = lstatSync(path);
    } catch {
      return { status: "unavailable", reason: "blob-file-missing" };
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

  function sweepExpired(report: BlobSweepReport, owned: Set<string>, now: Date): void {
    for (const blob of repository.all()) {
      owned.add(posix.join(scopeDirectoryName(blob.scope), `${blob.contentHash}${BLOB_FILE_SUFFIX}`));
      const expiresAt = Date.parse(blob.expiresAt);
      if (Number.isNaN(expiresAt) || expiresAt > now.getTime()) {
        continue;
      }
      if (repository.isReferenced(blob.scope, blob.contentHash)) {
        continue;
      }
      removeQuietly(blobFilePath(root, blob.scope, blob.contentHash));
      repository.remove(blob.scope, blob.contentHash);
      owned.delete(posix.join(scopeDirectoryName(blob.scope), `${blob.contentHash}${BLOB_FILE_SUFFIX}`));
      report.deletedBlobs += 1;
    }
  }

  /**
   * Files this store named but has no row for are orphans from an interrupted
   * commit. A file younger than the grace period may belong to a write that is
   * still in flight, so it is left alone this round.
   */
  function sweepOrphans(report: BlobSweepReport, owned: ReadonlySet<string>, now: Date): void {
    for (const scopeEntry of directoryEntries(blobsDirectory(root))) {
      // Only real directories this store names after a scope: symlinks are skipped.
      if (!scopeEntry.isDirectory() || !STORE_NAME_PATTERN.test(scopeEntry.name)) {
        continue;
      }
      const directory = join(blobsDirectory(root), scopeEntry.name);
      for (const fileEntry of directoryEntries(directory)) {
        if (!fileEntry.isFile() || !BLOB_FILE_PATTERN.test(fileEntry.name)) {
          continue;
        }
        if (owned.has(posix.join(scopeEntry.name, fileEntry.name))) {
          continue;
        }
        const path = join(directory, fileEntry.name);
        let stats;
        try {
          stats = statSync(path);
        } catch {
          continue;
        }
        if (now.getTime() - stats.mtimeMs < staleTempMs) {
          continue;
        }
        removeQuietly(path);
        report.deletedOrphanFiles += 1;
      }
    }
  }

  function sweepStaleTemp(report: BlobSweepReport, now: Date): void {
    const directory = tempDirectory(root);
    for (const entry of directoryEntries(directory)) {
      if (!entry.isFile()) {
        continue;
      }
      const path = join(directory, entry.name);
      let stats;
      try {
        stats = statSync(path);
      } catch {
        continue;
      }
      if (now.getTime() - stats.mtimeMs < staleTempMs) {
        continue;
      }
      removeQuietly(path);
      report.deletedTempFiles += 1;
    }
  }

  return {
    stage,
    commit,
    put,
    get,
    usageBytes(): number {
      return repository.usageBytes();
    },
    sweep(now: Date = new Date()): BlobSweepReport {
      const report: BlobSweepReport = { deletedBlobs: 0, deletedOrphanFiles: 0, deletedTempFiles: 0 };
      const owned = new Set<string>();
      sweepExpired(report, owned, now);
      sweepOrphans(report, owned, now);
      sweepStaleTemp(report, now);
      return report;
    },
  };
}
