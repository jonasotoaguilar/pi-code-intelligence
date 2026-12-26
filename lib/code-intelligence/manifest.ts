import { lstat, open, realpath, stat } from "node:fs/promises";
import { isAbsolute, resolve, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { isSha256Hex, sha256Hex } from "../storage/hash.ts";
import { openDatabase } from "../storage/sqlite/database.ts";

/**
 * Code Intelligence Engine (CIE) content-addressed manifest store (T3, S4/S5).
 *
 * SQLite (`node:sqlite`, WAL) holding two kinds of derived, rebuildable data:
 * parsed facts keyed by blob content hash + parser/version, shared across every
 * worktree manifest in this store; and per-workspace manifests mapping
 * workspace-relative paths to blob hashes. Source text is never duplicated
 * here. Facts are only garbage-collected by an explicit prune call.
 *
 * This module is deliberately not wired into any provider, config or default.
 */

export const MANIFEST_SCHEMA_VERSION = 1;
export const DEFAULT_MAX_FRESHNESS_BYTES = 16 * 1024 * 1024;
export const DEFAULT_MAX_PAYLOAD_BYTES = 8 * 1024 * 1024;

const MAX_WORKSPACE_KEY_LENGTH = 1024;
const MAX_RELATIVE_PATH_LENGTH = 4096;
const MAX_KEY_PART_LENGTH = 256;
const DEFAULT_KIND = "facts";

export interface BlobFact {
  readonly contentHash: string;
  readonly parser: string;
  readonly parserVersion: string;
  readonly kind: string;
  readonly payload: unknown;
  readonly createdAt: string;
}

export interface ManifestEntryInput {
  readonly path: string;
  readonly contentHash: string;
  readonly sizeBytes?: number;
  readonly mtimeMs?: number;
}

export interface ManifestEntry {
  readonly path: string;
  readonly contentHash: string;
  readonly sizeBytes: number | null;
  readonly mtimeMs: number | null;
}

export interface WorktreeManifest {
  readonly workspaceKey: string;
  readonly revision: number;
  readonly entries: readonly ManifestEntry[];
}

export interface ManifestStoreOptions {
  /** Database file for this store (parent directory is created). */
  readonly path: string;
  readonly busyTimeoutMs?: number;
  readonly maxPayloadBytes?: number;
}

export type OpenManifestStoreResult =
  | { readonly status: "opened"; readonly store: ManifestStore }
  | { readonly status: "unavailable"; readonly reason: string; readonly detail?: string };

export type FreshnessResult =
  | { readonly status: "fresh"; readonly contentHash: string; readonly sizeBytes: number }
  | { readonly status: "changed"; readonly contentHash: string; readonly sizeBytes: number }
  | { readonly status: "missing" }
  | { readonly status: "denied"; readonly reason: "invalid-path" | "invalid-hash" | "outside-root" | "symlink-escape" | "not-regular-file" }
  | { readonly status: "too-large"; readonly maxBytes: number }
  | { readonly status: "unavailable"; readonly reason: string };

export interface VerifyFreshnessOptions {
  /** Worktree root; the file must resolve (through realpath) to inside it. */
  readonly root: string;
  readonly relativePath: string;
  readonly expectedHash: string;
  readonly maxBytes?: number;
}

interface FactKey {
  readonly contentHash: string;
  readonly parser: string;
  readonly parserVersion: string;
  readonly kind?: string;
}

type FactResult =
  | { readonly status: "stored"; readonly fact: BlobFact }
  | { readonly status: "invalid"; readonly reason: string };

type FactLookup =
  | { readonly status: "found"; readonly fact: BlobFact }
  | { readonly status: "not-found" }
  | { readonly status: "invalid"; readonly reason: string };

type MutationResult =
  | { readonly status: "stored"; readonly revision: number }
  | { readonly status: "conflict"; readonly reason: string; readonly revision: number }
  | { readonly status: "invalid"; readonly reason: string };

/** Default grace period for pruning unreferenced facts (F10): facts younger than this may be unpublished by another process. */
export const DEFAULT_FACT_PRUNE_GRACE_MS = 60_000;

type ManifestRead =
  | { readonly status: "found"; readonly manifest: WorktreeManifest }
  | { readonly status: "not-found" }
  | { readonly status: "invalid"; readonly reason: string };

type ManifestRevisionRead =
  | { readonly status: "found"; readonly revision: number }
  | { readonly status: "not-found" }
  | { readonly status: "invalid"; readonly reason: string };

export interface ManifestStore {
  close(): void;
  putFact(input: FactKey & { readonly payload: unknown }): FactResult;
  /**
   * Batched `putFact` (T19/S50): persists every valid input in ONE
   * transaction, returning one result per input in order. Invalid inputs
   * (bad key, unserializable or oversize payload) are reported per item and
   * never abort the batch. Same upsert semantics as `putFact`.
   */
  putFactsBatch(inputs: readonly (FactKey & { readonly payload: unknown })[]): readonly FactResult[];
  getFact(key: FactKey): FactLookup;
  listFacts(filter?: { readonly contentHash?: string }): readonly BlobFact[];
  deleteFact(key: FactKey): { readonly status: "deleted"; readonly deleted: number } | { readonly status: "invalid"; readonly reason: string };
  pruneUnreferencedFacts(options?: { readonly graceMs?: number }): { readonly status: "pruned"; readonly deleted: number };
  countFacts(): number;
  countManifests(): number;
  upsertFile(workspaceKey: string, entry: ManifestEntryInput): MutationResult;
  removeFile(
    workspaceKey: string,
    path: string,
  ): { readonly status: "removed"; readonly removed: boolean; readonly revision: number } | { readonly status: "not-found" } | { readonly status: "invalid"; readonly reason: string };
  replaceManifest(workspaceKey: string, entries: readonly ManifestEntryInput[], options?: { readonly expectedRevision?: number }): MutationResult;
  replaceManifestFromBytes(
    workspaceKey: string,
    files: ReadonlyMap<string, Uint8Array> | readonly { readonly path: string; readonly bytes: Uint8Array }[],
  ): MutationResult;
  readManifest(workspaceKey: string): ManifestRead;
  /** Revision only: same found/not-found/invalid conventions as `readManifest`, without enumerating entries. */
  readManifestRevision(workspaceKey: string): ManifestRevisionRead;
  listFilesByHash(
    contentHash: string,
  ): { readonly status: "found"; readonly files: readonly { readonly workspaceKey: string; readonly path: string; readonly sizeBytes: number | null; readonly mtimeMs: number | null }[] } | { readonly status: "invalid"; readonly reason: string };
}

/** Workspace-relative POSIX path: no absolute, drive, backslash, empty/dot/dotdot segments or controls. */
export function validateWorkspaceRelativePath(path: string): boolean {
  if (path.length === 0 || path.length > MAX_RELATIVE_PATH_LENGTH) return false;
  if (isAbsolute(path) || path.startsWith("/") || path.startsWith("\\")) return false;
  if (/^[a-zA-Z]:/.test(path)) return false;
  for (const ch of path) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f || ch === "\\") return false;
  }
  if (path.endsWith("/")) return false;
  return path.split("/").every((seg) => seg !== "" && seg !== "." && seg !== "..");
}

function isValidKeyPart(v: string): boolean {
  if (v.length === 0 || v.length > MAX_KEY_PART_LENGTH) return false;
  for (const ch of v) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

function isValidWorkspaceKey(v: string): boolean {
  return typeof v === "string" && v.length > 0 && v.length <= MAX_WORKSPACE_KEY_LENGTH && isValidKeyPart(v);
}

function isValidNonNegativeNumber(v: number | undefined): boolean {
  return v === undefined || (Number.isFinite(v) && v >= 0);
}

function validateFactKey(key: { contentHash: string; parser: string; parserVersion: string; kind?: string }): { reason: string } | undefined {
  if (!isSha256Hex(key.contentHash)) return { reason: "invalid-content-hash" };
  if (!isValidKeyPart(key.parser)) return { reason: "invalid-parser" };
  if (!isValidKeyPart(key.parserVersion)) return { reason: "invalid-parser-version" };
  if (key.kind !== undefined && !isValidKeyPart(key.kind)) return { reason: "invalid-kind" };
  return undefined;
}

function validateEntries(entries: readonly ManifestEntryInput[]): { reason: string } | undefined {
  const seen = new Set<string>();
  for (const e of entries) {
    if (!validateWorkspaceRelativePath(e.path)) return { reason: "invalid-path" };
    if (!isSha256Hex(e.contentHash)) return { reason: "invalid-content-hash" };
    if (!isValidNonNegativeNumber(e.sizeBytes) || !isValidNonNegativeNumber(e.mtimeMs)) return { reason: "invalid-entry-metadata" };
    if (seen.has(e.path)) return { reason: "duplicate-path" };
    seen.add(e.path);
  }
  return undefined;
}

const SCHEMA_SQL = `
CREATE TABLE blob_facts (
  content_hash TEXT NOT NULL,
  parser TEXT NOT NULL,
  parser_version TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'facts',
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (content_hash, parser, parser_version, kind)
);
CREATE TABLE manifests (
  workspace_key TEXT PRIMARY KEY,
  revision INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
CREATE TABLE manifest_entries (
  workspace_key TEXT NOT NULL REFERENCES manifests(workspace_key) ON DELETE CASCADE,
  path TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  size_bytes INTEGER,
  mtime_ms REAL,
  PRIMARY KEY (workspace_key, path)
);
CREATE INDEX manifest_entries_by_hash ON manifest_entries(content_hash);
`;

function readUserVersion(db: DatabaseSync): number {
  const row = db.prepare("PRAGMA user_version").get();
  const v = row === undefined ? undefined : Object.values(row)[0];
  return typeof v === "number" ? v : 0;
}

function hasSchema(db: DatabaseSync): boolean {
  const names = new Set<string>();
  for (const row of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Record<string, unknown>[]) {
    if (typeof row.name === "string") names.add(row.name);
  }
  return ["blob_facts", "manifests", "manifest_entries"].every((n) => names.has(n));
}

export function openManifestStore(options: ManifestStoreOptions): OpenManifestStoreResult {
  const opened = openDatabase({ path: options.path, busyTimeoutMs: options.busyTimeoutMs ?? 5_000 });
  if (opened.status !== "opened") {
    return { status: "unavailable", reason: opened.reason, ...(opened.detail !== undefined ? { detail: opened.detail } : {}) };
  }
  const db = opened.db;
  const refuse = (reason: string, detail?: string): OpenManifestStoreResult => {
    try { db.close(); } catch { /* already unusable */ }
    return { status: "unavailable", reason, ...(detail !== undefined ? { detail } : {}) };
  };

  try {
    const version = readUserVersion(db);
    if (version > MANIFEST_SCHEMA_VERSION) {
      return refuse("unsupported-schema-version", `schema version ${version} is newer than supported ${MANIFEST_SCHEMA_VERSION}; refusing to downgrade`);
    }
    if (version === MANIFEST_SCHEMA_VERSION) {
      if (!hasSchema(db)) return refuse("invalid-schema", "user_version claims CIE schema but CIE tables are missing");
    } else {
      // Fresh (0) or partially-initialised. Any pre-existing CIE table at version 0 is invalid.
      const anyTable = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('blob_facts','manifests','manifest_entries')").all() as unknown[]).length > 0;
      if (anyTable) return refuse("invalid-schema", "CIE tables exist without a schema version");
      db.exec("BEGIN IMMEDIATE");
      try {
        // Revalidate inside the write lock: a concurrent initializer may
        // have created the schema while we waited for the lock (F09c).
        const inside = readUserVersion(db);
        if (inside === MANIFEST_SCHEMA_VERSION && hasSchema(db)) {
          db.exec("COMMIT");
        } else if (inside > MANIFEST_SCHEMA_VERSION) {
          db.exec("ROLLBACK");
          return refuse("unsupported-schema-version", `schema version ${inside} is newer than supported ${MANIFEST_SCHEMA_VERSION}; refusing to downgrade`);
        } else {
          db.exec(SCHEMA_SQL);
          db.exec(`PRAGMA user_version = ${MANIFEST_SCHEMA_VERSION}`);
          db.exec("COMMIT");
        }
      } catch (e) {
        try { db.exec("ROLLBACK"); } catch { /* ignore */ }
        throw e;
      }
    }
  } catch (error) {
    return refuse("invalid-schema", error instanceof Error ? error.message : String(error));
  }

  return { status: "opened", store: createStore(db, options.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES) };
}

/** Pure scan helper: entries (path → content hash/size) from in-memory bytes. No filesystem, no shell. */
export function manifestEntriesFromBytes(
  files: ReadonlyMap<string, Uint8Array> | readonly { readonly path: string; readonly bytes: Uint8Array }[],
): { readonly status: "ok"; readonly entries: readonly ManifestEntryInput[] } | { readonly status: "invalid"; readonly reason: string } {
  const list: readonly { readonly path: string; readonly bytes: Uint8Array }[] =
    files instanceof Map
      ? [...(files as ReadonlyMap<string, Uint8Array>).entries()].map(([path, bytes]) => ({ path, bytes }))
      : (files as readonly { readonly path: string; readonly bytes: Uint8Array }[]);
  const entries: ManifestEntryInput[] = list.map(({ path, bytes }) => ({ path, contentHash: sha256Hex(bytes), sizeBytes: bytes.byteLength }));
  const bad = validateEntries(entries);
  if (bad) return { status: "invalid", reason: bad.reason };
  return { status: "ok", entries };
}

/**
 * Verifies freshness against current bytes — never trusts mtime alone.
 * Rejects invalid paths/hashes, resolves the real path and refuses symlink
 * escapes outside `root`, requires a regular file, and applies an explicit
 * size cap before hashing.
 */
export async function verifyFreshness(options: VerifyFreshnessOptions): Promise<FreshnessResult> {
  if (!validateWorkspaceRelativePath(options.relativePath)) return { status: "denied", reason: "invalid-path" };
  if (!isSha256Hex(options.expectedHash)) return { status: "denied", reason: "invalid-hash" };
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_FRESHNESS_BYTES;

  let rootReal: string;
  try {
    rootReal = await realpath(resolve(options.root));
  } catch {
    return { status: "unavailable", reason: "root-unresolvable" };
  }

  const target = resolve(rootReal, ...options.relativePath.split("/"));
  let lst;
  try {
    lst = await lstat(target);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { status: "missing" };
    return { status: "unavailable", reason: "stat-failed" };
  }

  let fileReal: string;
  try {
    fileReal = await realpath(target);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { status: "missing" };
    return { status: "unavailable", reason: "stat-failed" };
  }
  const inside = fileReal === rootReal || fileReal.startsWith(rootReal + sep);
  if (!inside) {
    return { status: "denied", reason: lst.isSymbolicLink() ? "symlink-escape" : "outside-root" };
  }

  let st;
  try {
    st = await stat(fileReal);
  } catch {
    return { status: "missing" };
  }
  if (!st.isFile()) return { status: "denied", reason: "not-regular-file" };
  if (st.size > maxBytes) return { status: "too-large", maxBytes };

  let bytes: Buffer;
  try {
    const handle = await open(fileReal, "r");
    try {
      // Read at most maxBytes+1 so a growing file cannot blow the bound.
      const buf = Buffer.alloc(maxBytes + 1);
      const { bytesRead } = await handle.read(buf, 0, maxBytes + 1, 0);
      if (bytesRead > maxBytes) return { status: "too-large", maxBytes };
      bytes = buf.subarray(0, bytesRead);
      // Size changed between stat and read: distrust and report changed size via hash of what we saw.
    } finally {
      await handle.close();
    }
  } catch {
    return { status: "unavailable", reason: "read-failed" };
  }

  const contentHash = sha256Hex(bytes);
  return contentHash === options.expectedHash
    ? { status: "fresh", contentHash, sizeBytes: bytes.byteLength }
    : { status: "changed", contentHash, sizeBytes: bytes.byteLength };
}

function createStore(db: DatabaseSync, maxPayloadBytes: number): ManifestStore {
  let closed = false;
  const assertOpen = () => {
    if (closed) throw new Error("CIE manifest store is closed");
  };
  const now = () => new Date().toISOString();

  const withTx = <T,>(fn: () => T): T => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const r = fn();
      db.exec("COMMIT");
      return r;
    } catch (e) {
      try { db.exec("ROLLBACK"); } catch { /* ignore */ }
      throw e;
    }
  };

  const ensureManifest = (workspaceKey: string): number => {
    const row = db.prepare("SELECT revision FROM manifests WHERE workspace_key = ?").get(workspaceKey) as Record<string, unknown> | undefined;
    if (row === undefined) {
      db.prepare("INSERT INTO manifests (workspace_key, revision, updated_at) VALUES (?, 0, ?)").run(workspaceKey, now());
      return 0;
    }
    return Number(row.revision);
  };
  const bump = (workspaceKey: string, _revision?: number): number => {
    // Atomic relative increment: never overwrite a revision another writer
    // (or trigger) published since any earlier read (F09b).
    db.prepare("UPDATE manifests SET revision = revision + 1, updated_at = ? WHERE workspace_key = ?").run(now(), workspaceKey);
    const row = db.prepare("SELECT revision FROM manifests WHERE workspace_key = ?").get(workspaceKey) as Record<string, unknown> | undefined;
    return row === undefined ? 0 : Number(row.revision);
  };

  const rowToFact = (row: Record<string, unknown>): BlobFact => ({
    contentHash: String(row.content_hash),
    parser: String(row.parser),
    parserVersion: String(row.parser_version),
    kind: String(row.kind),
    payload: JSON.parse(String(row.payload_json)) as unknown,
    createdAt: String(row.created_at),
  });

  const insertFact = db.prepare(
    `INSERT INTO blob_facts (content_hash, parser, parser_version, kind, payload_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(content_hash, parser, parser_version, kind) DO UPDATE SET payload_json = excluded.payload_json`,
  );

  type PreparedFact =
    | { readonly status: "prepared"; readonly kind: string; readonly json: string; readonly createdAt: string }
    | { readonly status: "invalid"; readonly reason: string };

  const prepareFact = (input: FactKey & { readonly payload: unknown }): PreparedFact => {
    const bad = validateFactKey(input);
    if (bad) return { status: "invalid", reason: bad.reason };
    let json: string | undefined;
    try { json = JSON.stringify(input.payload); } catch { return { status: "invalid", reason: "unserializable-payload" }; }
    if (json === undefined) return { status: "invalid", reason: "unserializable-payload" };
    if (new TextEncoder().encode(json).byteLength > maxPayloadBytes) return { status: "invalid", reason: "payload-too-large" };
    return { status: "prepared", kind: input.kind ?? DEFAULT_KIND, json, createdAt: now() };
  };

  const storedFact = (input: FactKey & { readonly payload: unknown }, kind: string, createdAt: string): BlobFact => {
    const existing = db.prepare("SELECT created_at FROM blob_facts WHERE content_hash = ? AND parser = ? AND parser_version = ? AND kind = ?")
      .get(input.contentHash, input.parser, input.parserVersion, kind) as Record<string, unknown> | undefined;
    return { contentHash: input.contentHash, parser: input.parser, parserVersion: input.parserVersion, kind, payload: input.payload, createdAt: existing ? String(existing.created_at) : createdAt };
  };

  const store: ManifestStore = {
    close() {
      if (closed) return;
      closed = true;
      db.close();
    },

    putFact(input) {
      assertOpen();
      const prepared = prepareFact(input);
      if (prepared.status !== "prepared") return prepared;
      const { kind, json, createdAt } = prepared;
      withTx(() => {
        insertFact.run(input.contentHash, input.parser, input.parserVersion, kind, json, createdAt);
      });
      return { status: "stored", fact: storedFact(input, kind, createdAt) };
    },

    putFactsBatch(inputs) {
      assertOpen();
      const results: FactResult[] = [];
      const rows: { index: number; kind: string; json: string; createdAt: string }[] = [];
      const createdAt = now();
      inputs.forEach((input, index) => {
        const prepared = prepareFact(input);
        if (prepared.status !== "prepared") {
          results[index] = prepared;
        } else {
          rows.push({ index, kind: prepared.kind, json: prepared.json, createdAt });
          results[index] = { status: "stored", fact: { contentHash: input.contentHash, parser: input.parser, parserVersion: input.parserVersion, kind: prepared.kind, payload: input.payload, createdAt } };
        }
      });
      if (rows.length > 0) {
        withTx(() => {
          for (const row of rows) {
            const input = inputs[row.index]!;
            insertFact.run(input.contentHash, input.parser, input.parserVersion, row.kind, row.json, row.createdAt);
          }
        });
        // Match putFact: report the stored row's created_at (an upsert keeps
        // the original row's timestamp on conflict).
        for (const row of rows) {
          const input = inputs[row.index]!;
          results[row.index] = { status: "stored", fact: storedFact(input, row.kind, row.createdAt) };
        }
      }
      return results;
    },

    getFact(key) {
      assertOpen();
      const bad = validateFactKey(key);
      if (bad) return { status: "invalid", reason: bad.reason };
      const row = db.prepare("SELECT * FROM blob_facts WHERE content_hash = ? AND parser = ? AND parser_version = ? AND kind = ?")
        .get(key.contentHash, key.parser, key.parserVersion, key.kind ?? DEFAULT_KIND) as Record<string, unknown> | undefined;
      if (row === undefined) return { status: "not-found" };
      try {
        return { status: "found", fact: rowToFact(row) };
      } catch {
        // Corrupt payload_json (unparseable JSON): report invalid so callers
        // fall back to reparsing instead of throwing on a damaged store row.
        return { status: "invalid", reason: "corrupt-payload" };
      }
    },

    listFacts(filter) {
      assertOpen();
      const rows = (filter?.contentHash !== undefined
        ? db.prepare("SELECT * FROM blob_facts WHERE content_hash = ? ORDER BY content_hash, parser, parser_version, kind").all(filter.contentHash)
        : db.prepare("SELECT * FROM blob_facts ORDER BY content_hash, parser, parser_version, kind").all()) as Record<string, unknown>[];
      return rows.map(rowToFact);
    },

    deleteFact(key) {
      assertOpen();
      const bad = validateFactKey(key);
      if (bad) return { status: "invalid", reason: bad.reason };
      const r = db.prepare("DELETE FROM blob_facts WHERE content_hash = ? AND parser = ? AND parser_version = ? AND kind = ?")
        .run(key.contentHash, key.parser, key.parserVersion, key.kind ?? DEFAULT_KIND);
      return { status: "deleted", deleted: Number(r.changes) };
    },

    pruneUnreferencedFacts(options) {
      assertOpen();
      const graceMs = options?.graceMs ?? DEFAULT_FACT_PRUNE_GRACE_MS;
      const cutoff = new Date(Date.now() - Math.max(0, graceMs)).toISOString();
      let deleted = 0;
      withTx(() => {
        // Conservative GC (F10): never delete facts younger than the grace
        // period -- another process may have stored but not yet published them.
        const r = db.prepare(
          "DELETE FROM blob_facts WHERE content_hash NOT IN (SELECT DISTINCT content_hash FROM manifest_entries) AND created_at <= ?",
        ).run(cutoff);
        deleted = Number(r.changes);
      });
      return { status: "pruned", deleted };
    },

    countFacts() {
      assertOpen();
      const row = db.prepare("SELECT COUNT(*) AS n FROM blob_facts").get() as Record<string, unknown> | undefined;
      return row ? Number(row.n) : 0;
    },

    countManifests() {
      assertOpen();
      const row = db.prepare("SELECT COUNT(*) AS n FROM manifests").get() as Record<string, unknown> | undefined;
      return row ? Number(row.n) : 0;
    },

    upsertFile(workspaceKey, entry) {
      assertOpen();
      if (!isValidWorkspaceKey(workspaceKey)) return { status: "invalid", reason: "invalid-workspace-key" };
      const bad = validateEntries([entry]);
      if (bad) return { status: "invalid", reason: bad.reason };
      const revision = withTx(() => {
        const rev = bump(workspaceKey, ensureManifest(workspaceKey));
        db.prepare(
          `INSERT INTO manifest_entries (workspace_key, path, content_hash, size_bytes, mtime_ms) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(workspace_key, path) DO UPDATE SET content_hash = excluded.content_hash, size_bytes = excluded.size_bytes, mtime_ms = excluded.mtime_ms`,
        ).run(workspaceKey, entry.path, entry.contentHash, entry.sizeBytes ?? null, entry.mtimeMs ?? null);
        return rev;
      });
      return { status: "stored", revision };
    },

    removeFile(workspaceKey, path) {
      assertOpen();
      if (!isValidWorkspaceKey(workspaceKey)) return { status: "invalid", reason: "invalid-workspace-key" };
      if (!validateWorkspaceRelativePath(path)) return { status: "invalid", reason: "invalid-path" };
      return withTx(() => {
        // Read the revision inside the write transaction (F09b): reading it
        // before BEGIN IMMEDIATE let two writers publish the same revision.
        const existing = db.prepare("SELECT revision FROM manifests WHERE workspace_key = ?").get(workspaceKey) as Record<string, unknown> | undefined;
        if (existing === undefined) return { status: "not-found" } as const;
        const r = db.prepare("DELETE FROM manifest_entries WHERE workspace_key = ? AND path = ?").run(workspaceKey, path);
        const removed = Number(r.changes) > 0;
        const revision = removed ? bump(workspaceKey) : Number(existing.revision);
        return { status: "removed" as const, removed, revision };
      });
    },

    replaceManifest(workspaceKey, entries, options) {
      assertOpen();
      if (!isValidWorkspaceKey(workspaceKey)) return { status: "invalid", reason: "invalid-workspace-key" };
      const bad = validateEntries(entries);
      if (bad) return { status: "invalid", reason: bad.reason };
      const result = withTx((): MutationResult => {
        // No-op dedupe: an identical entry set (same path -> contentHash/sizeBytes)
        // keeps the stored revision and rewrites nothing, so a refresh of unchanged
        // files never churns other sessions' warm caches. Only real content/path/
        // size changes bump. (mtimeMs is deliberately not part of identity.)
        const existing = db.prepare("SELECT revision FROM manifests WHERE workspace_key = ?").get(workspaceKey) as Record<string, unknown> | undefined;
        const currentRevision = existing === undefined ? 0 : Number(existing.revision);
        // Optimistic concurrency (F09d): refuse to overwrite a manifest that
        // moved since the caller's base revision.
        if (options?.expectedRevision !== undefined && options.expectedRevision !== currentRevision) {
          return { status: "conflict", reason: "revision-conflict", revision: currentRevision };
        }
        const stored = db.prepare("SELECT path, content_hash, size_bytes FROM manifest_entries WHERE workspace_key = ?").all(workspaceKey) as Record<string, unknown>[];
        const byPath = new Map<string, { contentHash: string; sizeBytes: number | null }>();
        for (const r of stored) byPath.set(String(r.path), { contentHash: String(r.content_hash), sizeBytes: r.size_bytes === null || r.size_bytes === undefined ? null : Number(r.size_bytes) });
        const identical = existing !== undefined && byPath.size === entries.length && entries.every((e) => {
          const prev = byPath.get(e.path);
          return prev !== undefined && prev.contentHash === e.contentHash && prev.sizeBytes === (e.sizeBytes ?? null);
        });
        if (identical) return { status: "stored", revision: currentRevision };
        ensureManifest(workspaceKey);
        // Incremental update (F10): delete only removed paths, upsert only
        // new/changed rows; unchanged rows are left untouched.
        const newPaths = new Set(entries.map((e) => e.path));
        const del = db.prepare("DELETE FROM manifest_entries WHERE workspace_key = ? AND path = ?");
        for (const path of byPath.keys()) if (!newPaths.has(path)) del.run(workspaceKey, path);
        const ins = db.prepare(
          `INSERT INTO manifest_entries (workspace_key, path, content_hash, size_bytes, mtime_ms) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(workspace_key, path) DO UPDATE SET content_hash = excluded.content_hash, size_bytes = excluded.size_bytes, mtime_ms = excluded.mtime_ms`,
        );
        for (const e of entries) {
          const prev = byPath.get(e.path);
          if (prev !== undefined && prev.contentHash === e.contentHash && prev.sizeBytes === (e.sizeBytes ?? null)) continue;
          ins.run(workspaceKey, e.path, e.contentHash, e.sizeBytes ?? null, e.mtimeMs ?? null);
        }
        const rev = bump(workspaceKey);
        return { status: "stored", revision: rev };
      });
      return result;
    },

    replaceManifestFromBytes(workspaceKey, files) {
      const built = manifestEntriesFromBytes(files);
      if (built.status === "invalid") return { status: "invalid", reason: built.reason };
      return store.replaceManifest(workspaceKey, built.entries);
    },

    readManifest(workspaceKey) {
      assertOpen();
      if (!isValidWorkspaceKey(workspaceKey)) return { status: "invalid", reason: "invalid-workspace-key" };
      // Consistent snapshot (F09a): revision + entries in one read transaction,
      // so a concurrent publish cannot pair one revision with another's rows.
      db.exec("BEGIN DEFERRED");
      try {
        const row = db.prepare("SELECT revision FROM manifests WHERE workspace_key = ?").get(workspaceKey) as Record<string, unknown> | undefined;
        if (row === undefined) { db.exec("COMMIT"); return { status: "not-found" } as const; }
        const rows = db.prepare("SELECT path, content_hash, size_bytes, mtime_ms FROM manifest_entries WHERE workspace_key = ? ORDER BY path").all(workspaceKey) as Record<string, unknown>[];
        const result: ManifestRead = {
          status: "found",
          manifest: {
            workspaceKey,
            revision: Number(row.revision),
            entries: rows.map((r) => ({
              path: String(r.path),
              contentHash: String(r.content_hash),
              sizeBytes: r.size_bytes === null || r.size_bytes === undefined ? null : Number(r.size_bytes),
              mtimeMs: r.mtime_ms === null || r.mtime_ms === undefined ? null : Number(r.mtime_ms),
            })),
          },
        };
        db.exec("COMMIT");
        return result;
      } catch (e) {
        try { db.exec("ROLLBACK"); } catch { /* ignore */ }
        throw e;
      }
    },

    readManifestRevision(workspaceKey) {
      assertOpen();
      if (!isValidWorkspaceKey(workspaceKey)) return { status: "invalid", reason: "invalid-workspace-key" };
      const row = db.prepare("SELECT revision FROM manifests WHERE workspace_key = ?").get(workspaceKey) as Record<string, unknown> | undefined;
      if (row === undefined) return { status: "not-found" };
      return { status: "found", revision: Number(row.revision) };
    },

    listFilesByHash(contentHash) {
      assertOpen();
      if (!isSha256Hex(contentHash)) return { status: "invalid", reason: "invalid-content-hash" };
      const rows = db.prepare("SELECT workspace_key, path, size_bytes, mtime_ms FROM manifest_entries WHERE content_hash = ? ORDER BY workspace_key, path").all(contentHash) as Record<string, unknown>[];
      return {
        status: "found",
        files: rows.map((r) => ({
          workspaceKey: String(r.workspace_key),
          path: String(r.path),
          sizeBytes: r.size_bytes === null || r.size_bytes === undefined ? null : Number(r.size_bytes),
          mtimeMs: r.mtime_ms === null || r.mtime_ms === undefined ? null : Number(r.mtime_ms),
        })),
      };
    },
  };
  return store;
}
