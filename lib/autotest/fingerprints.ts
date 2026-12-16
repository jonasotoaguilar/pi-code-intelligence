import { readFileSync, statSync } from "node:fs";

import { isSha256Hex, sha256Hex } from "../storage/hash.ts";

/**
 * Pure, content-addressed fingerprints for the auto-test store.
 *
 * Every digest is a lowercase SHA-256 hex string. File sets are canonicalized
 * (POSIX paths, sorted, deduplicated) so the same input set produces the same
 * digest regardless of enumeration order or platform separators.
 */

export interface FileDigestEntry {
  readonly path: string;
  readonly contentHash: string;
}

export function digestContent(content: string | Uint8Array): string {
  return sha256Hex(typeof content === "string" ? new TextEncoder().encode(content) : content);
}

interface HashStampEntry {
  readonly stamp: string;
  readonly hash: string;
}

const HASH_STAMP_CACHE = new Map<string, HashStampEntry>();
const HASH_STAMP_LIMIT = 4_096;

function fileStamp(filePath: string): string | undefined {
  try {
    const stat = statSync(filePath, { bigint: true });
    return `${stat.mtimeNs}:${stat.ctimeNs}:${stat.size}:${stat.ino}`;
  } catch {
    return undefined;
  }
}

/** Clears the in-memory mtime+size hash cache (tests and diagnostics). */
export function clearFileHashCache(): void {
  HASH_STAMP_CACHE.clear();
}

/**
 * Reads a file's bytes and returns their SHA-256 digest. An unchanged
 * mtime+size+inode stamp skips re-reading and re-hashing the file.
 */
export function digestFile(filePath: string): string {
  const before = fileStamp(filePath);
  if (before !== undefined) {
    const cached = HASH_STAMP_CACHE.get(filePath);
    if (cached !== undefined && cached.stamp === before) return cached.hash;
  }
  const hash = sha256Hex(readFileSync(filePath));
  if (before !== undefined) {
    const after = fileStamp(filePath);
    if (after === before) {
      if (HASH_STAMP_CACHE.size >= HASH_STAMP_LIMIT) {
        const oldest = HASH_STAMP_CACHE.keys().next().value;
        if (oldest !== undefined) HASH_STAMP_CACHE.delete(oldest);
      }
      HASH_STAMP_CACHE.set(filePath, { stamp: before, hash });
    }
  }
  return hash;
}

function normalizeEntryPath(rawPath: string): string {
  if (typeof rawPath !== "string" || rawPath.length === 0 || rawPath.includes("\u0000")) {
    throw new Error("fingerprint path must be a non-empty string without NUL bytes");
  }
  let path = rawPath.replaceAll("\\", "/");
  while (path.startsWith("./")) path = path.slice(2);
  if (path.length === 0 || path.startsWith("/") || path.split("/").includes("..")) {
    throw new Error(`fingerprint path must be workspace-relative: ${rawPath}`);
  }
  return path;
}

/** Canonical digest of a set of workspace files and their content hashes. */
export function digestFileSet(files: readonly FileDigestEntry[]): string {
  const canonical = new Map<string, string>();
  for (const entry of files) {
    const path = normalizeEntryPath(entry.path);
    if (!isSha256Hex(entry.contentHash)) {
      throw new Error(`fingerprint hash for ${path} is not a SHA-256 hex digest`);
    }
    const existing = canonical.get(path);
    if (existing !== undefined && existing !== entry.contentHash) {
      throw new Error(`duplicate fingerprint path with conflicting hashes: ${path}`);
    }
    canonical.set(path, entry.contentHash);
  }
  const ordered = [...canonical.entries()].sort(([left], [right]) => left.localeCompare(right));
  return digestContent(JSON.stringify(ordered));
}

/** Config/lockfile/manifest fingerprint is the file-set digest. */
export function computeConfigFingerprint(files: readonly FileDigestEntry[]): string {
  return digestFileSet(files);
}

/** Environment variables that can change test behaviour and are fingerprinted by default. */
export const DEFAULT_ENV_KEYS = [
  "CI",
  "NODE_ENV",
  "TZ",
  "LANG",
  "LC_ALL",
  "VITEST_SEED",
  "PYTHONHASHSEED",
  "RUST_TEST_THREADS",
  "GOMAXPROCS",
] as const;

export interface EnvFingerprintInput {
  readonly platform: string;
  readonly arch: string;
  readonly nodeVersion: string;
  readonly toolchainVersion?: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly envKeys?: readonly string[];
  readonly seed?: string | number;
  readonly randomization?: boolean | string;
}

export interface CaptureEnvFingerprintOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly envKeys?: readonly string[];
  readonly toolchainVersion?: string;
  readonly seed?: string | number;
  readonly randomization?: boolean | string;
  readonly platform?: string;
  readonly arch?: string;
  readonly nodeVersion?: string;
}

function normalizeEnv(env: Readonly<Record<string, string | undefined>>, keys: readonly string[]): Array<[string, string]> {
  const orderedKeys = [...new Set(keys)].sort((left, right) => left.localeCompare(right));
  const entries: Array<[string, string]> = [];
  for (const key of orderedKeys) {
    const value = env[key];
    if (value !== undefined) entries.push([key, String(value)]);
  }
  return entries;
}

/**
 * Fingerprint of the runtime environment: OS/arch, Node/toolchain version, the
 * relevant environment keys, and test seed/randomization settings.
 */
export function computeEnvFingerprint(input: EnvFingerprintInput): string {
  const keys = input.envKeys ?? DEFAULT_ENV_KEYS;
  const payload = {
    platform: String(input.platform),
    arch: String(input.arch),
    nodeVersion: String(input.nodeVersion),
    toolchainVersion: input.toolchainVersion ?? null,
    env: normalizeEnv(input.env, keys),
    seed: input.seed === undefined ? null : String(input.seed),
    randomization:
      input.randomization === undefined
        ? null
        : typeof input.randomization === "boolean"
          ? input.randomization
          : String(input.randomization),
  };
  return digestContent(JSON.stringify(payload));
}

export function captureEnvFingerprint(options: CaptureEnvFingerprintOptions = {}): string {
  return computeEnvFingerprint({
    platform: options.platform ?? process.platform,
    arch: options.arch ?? process.arch,
    nodeVersion: options.nodeVersion ?? process.versions.node,
    ...(options.toolchainVersion === undefined ? {} : { toolchainVersion: options.toolchainVersion }),
    env: options.env ?? process.env,
    ...(options.envKeys === undefined ? {} : { envKeys: options.envKeys }),
    ...(options.seed === undefined ? {} : { seed: options.seed }),
    ...(options.randomization === undefined ? {} : { randomization: options.randomization }),
  });
}

export interface RunnerFingerprintInput {
  readonly runner: string;
  readonly adapterVersion: string;
  readonly command: string;
  readonly filter?: string | null;
}

/** Fingerprint of the runner, adapter version, exact command and filter. */
export function computeRunnerFingerprint(input: RunnerFingerprintInput): string {
  return digestContent(
    JSON.stringify({
      runner: String(input.runner),
      adapterVersion: String(input.adapterVersion),
      command: String(input.command),
      filter: input.filter ?? null,
    }),
  );
}
