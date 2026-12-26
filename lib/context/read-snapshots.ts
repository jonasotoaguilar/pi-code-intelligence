/**
 * Session-scoped registry of raw-byte hashes for files this session read in full (T1, S1–S4).
 *
 * The hash is internal only: never a tool parameter, never emitted in output, details or
 * structured content. Its sole job is the stale-edit guard — when an `edit` is about to mutate
 * a file that has a snapshot and the file's current raw bytes hash differently, the edit is
 * refused before writing. No snapshot means fail-open native behaviour.
 *
 * Pure in-memory logic modelled on `delivered-functions.ts`: no clock, no I/O, no raw bytes
 * retained (only the sha256 hex of exactly the bytes the host streamed). Bounded to
 * {@link READ_SNAPSHOT_MAX_ENTRIES} entries FIFO (re-recording moves an entry to newest) and
 * {@link READ_SNAPSHOT_MAX_BYTES} raw bytes per entry; over-cap recordings are skipped and
 * forget any prior snapshot for that path. The composition creates one instance per session
 * and calls `clearAll()` on session start / compaction / shutdown.
 *
 * Keys are lexical absolute paths normalized the way the host's edit resolver normalizes
 * (`@` prefix, `~`, unicode spaces, `.`/`..` collapsed by `resolve`); no realpath requirement,
 * so every caller (read, edit, rewrite, mutation observer) resolves the same spelling to the
 * same key with the same helper.
 */

import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { isAbsolute, join, resolve as nodeResolve } from "node:path";

/** Maximum snapshots retained; the oldest is evicted FIFO beyond this. */
export const READ_SNAPSHOT_MAX_ENTRIES = 256;

/** Raw bytes one snapshot may cover; larger files are skipped (and forgotten). */
export const READ_SNAPSHOT_MAX_BYTES = 2 * 1024 * 1024;

/** sha256 hex of exactly these raw bytes. Internal only — never emitted to a model. */
export function hashRawBytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** The host `resolveToCwd` spellings, replicated: unicode spaces, `@` prefix, `~`. */
const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;

/**
 * The lexical absolute path for `filePath` against `cwd` (default `process.cwd()`), mirroring
 * the edit resolver: unicode spaces become plain spaces, a leading `@` is dropped, `~` and
 * `~/…` expand to the home directory, and the result is `node:path` resolved (no symlinks).
 */
export function resolveSnapshotPath(filePath: string, cwd?: string): string {
  let normalized = filePath.replace(UNICODE_SPACES, " ");
  if (normalized.startsWith("@")) normalized = normalized.slice(1);
  if (normalized === "~") return homedir();
  if (normalized.startsWith("~/") || normalized.startsWith("~\\")) {
    return join(homedir(), normalized.slice(2));
  }
  return isAbsolute(normalized) ? nodeResolve(normalized) : nodeResolve(cwd ?? process.cwd(), normalized);
}

/** The one stale-edit refusal text; it names the path as the caller wrote it and carries no digest. */
export function readSnapshotStaleMessage(path: string): string {
  return `edit: file changed on disk since it was read in ${path}; nothing was changed.`;
}

/** The session registry `read` writes and `edit`/`rewrite`/mutation refresh consult. */
export interface ReadSnapshots {
  /**
   * Records the raw-byte hash of `bytes` for the file at `path` (resolved against `cwd` when
   * relative). Re-recording moves the entry to newest. Over-cap bytes are skipped and forget
   * any prior snapshot for that path.
   */
  record(path: string, bytes: Uint8Array, cwd?: string, generation?: number): void;
  /** The recorded internal hash for a file, or `undefined` when none is held. */
  lookup(path: string, cwd?: string): string | undefined;
  /** Drops one file's snapshot. */
  forget(path: string, cwd?: string): void;
  /** True when a snapshot exists for the file and `bytes` do not hash to it. */
  isStale(path: string, bytes: Uint8Array, cwd?: string): boolean;
  /** Drops every snapshot; the session-start / compaction / shutdown hook. */
  clearAll(): void;
  /** F15: current context generation; advanced by `clearAll()`/`advanceGeneration()`. */
  generation(): number;
  /** F15: voids in-flight writes that captured an earlier generation. */
  advanceGeneration(): number;
}

export function createReadSnapshots(): ReadSnapshots {
  const byPath = new Map<string, string>();
  let generation = 0;

  const keyOf = (path: string, cwd?: string): string => resolveSnapshotPath(path, cwd);

  return {
    record(path, bytes, cwd, gen) {
      if (gen !== undefined && gen !== generation) return; // late write from a previous generation (F15)
      const key = keyOf(path, cwd);
      if (bytes.byteLength > READ_SNAPSHOT_MAX_BYTES) {
        byPath.delete(key);
        return;
      }
      // Re-insert so a refreshed entry is newest for FIFO eviction.
      byPath.delete(key);
      byPath.set(key, hashRawBytes(bytes));
      while (byPath.size > READ_SNAPSHOT_MAX_ENTRIES) {
        const oldest = byPath.keys().next().value;
        if (oldest === undefined) break;
        byPath.delete(oldest);
      }
    },

    lookup(path, cwd) {
      return byPath.get(keyOf(path, cwd));
    },

    forget(path, cwd) {
      byPath.delete(keyOf(path, cwd));
    },

    isStale(path, bytes, cwd) {
      const recorded = byPath.get(keyOf(path, cwd));
      return recorded !== undefined && recorded !== hashRawBytes(bytes);
    },

    clearAll() {
      byPath.clear();
      generation += 1; // compact/tree/session-change voids late writes (F15)
    },

    generation() {
      return generation;
    },

    advanceGeneration() {
      generation += 1;
      return generation;
    },
  };
}
