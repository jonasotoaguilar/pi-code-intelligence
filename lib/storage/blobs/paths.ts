import { createHash } from "node:crypto";
import { join } from "node:path";

import type { StorageScope } from "../../../contracts/ports.ts";

export const BLOBS_DIRECTORY = "blobs";
export const TEMP_DIRECTORY = "tmp";
export const BLOB_FILE_SUFFIX = ".blob";

/** 64 hex characters: a store-owned directory or blob file name. */
export const STORE_NAME_PATTERN = /^[0-9a-f]{64}$/;
export const BLOB_FILE_PATTERN = /^([0-9a-f]{64})\.blob$/;

/**
 * Scope directory names are opaque hashes, so workspace and session ids never
 * become path segments and cannot escape the root.
 */
export function scopeDirectoryName(scope: StorageScope): string {
  return createHash("sha256").update(`${scope.workspaceId}\u0000${scope.sessionId}`).digest("hex");
}

export function blobsDirectory(root: string): string {
  return join(root, BLOBS_DIRECTORY);
}

export function scopeDirectory(root: string, scope: StorageScope): string {
  return join(root, BLOBS_DIRECTORY, scopeDirectoryName(scope));
}

export function blobFilePath(root: string, scope: StorageScope, contentHash: string): string {
  return join(scopeDirectory(root, scope), `${contentHash}${BLOB_FILE_SUFFIX}`);
}

export function tempDirectory(root: string): string {
  return join(root, TEMP_DIRECTORY);
}
