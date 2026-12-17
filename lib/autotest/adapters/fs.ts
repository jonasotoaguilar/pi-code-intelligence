import { accessSync, constants, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import type { EnvRecord, FingerprintInput, FingerprintRole } from "./types.ts";

/**
 * Filesystem helpers for adapter detection/enumeration. They read manifests and
 * source text only: no repository config/script is imported or executed, and no
 * sibling repository is modified.
 */

const EXCLUDED_DIRS = new Set([
  ".git",
  "node_modules",
  "target",
  "dist",
  "build",
  "coverage",
  ".next",
  ".nuxt",
  "vendor",
  ".venv",
  "venv",
  "__pycache__",
  ".mypy_cache",
  ".pytest_cache",
  ".turbo",
  ".cache",
]);

export interface WalkOptions {
  readonly maxFiles?: number;
  readonly maxDepth?: number;
  readonly excludedDirs?: ReadonlySet<string>;
}

export function posixPath(path: string): string {
  return path.replaceAll("\\", "/");
}

export function readWorkspaceText(root: string, relativePath: string): string | undefined {
  try {
    return readFileSync(join(root, relativePath), "utf8");
  } catch {
    return undefined;
  }
}

export function workspaceFileExists(root: string, relativePath: string): boolean {
  try {
    return statSync(join(root, relativePath)).isFile();
  } catch {
    return false;
  }
}

export function workspaceDirExists(root: string, relativePath: string): boolean {
  try {
    return statSync(join(root, relativePath)).isDirectory();
  } catch {
    return false;
  }
}

interface WalkCacheEntry {
  readonly files: readonly string[];
  readonly version: number;
  readonly directoryStamps: readonly (readonly [string, string])[];
}

const WALK_CACHE = new Map<string, WalkCacheEntry>();
const WALK_CACHE_LIMIT = 64;
let WALK_VERSION = 0;

export interface WorkspaceWalkSnapshot {
  readonly files: readonly string[];
  readonly version: number;
}

interface WalkReadSnapshot extends WorkspaceWalkSnapshot {
  readonly directoryStamps: readonly (readonly [string, string])[];
}

function directoryStamp(absolutePath: string): string | undefined {
  try {
    const stat = statSync(absolutePath, { bigint: true });
    return `${stat.mtimeNs}:${stat.ctimeNs}:${stat.ino}`;
  } catch {
    return undefined;
  }
}

function walkCacheKey(root: string, options: WalkOptions): string {
  const maxFiles = options.maxFiles ?? 5_000;
  const maxDepth = options.maxDepth ?? 10;
  const excluded = [...(options.excludedDirs ?? EXCLUDED_DIRS)].sort().join(",");
  return `${root}\u0000${String(maxFiles)}\u0000${String(maxDepth)}\u0000${excluded}`;
}

function readWalkSnapshot(root: string, options: WalkOptions): WalkReadSnapshot {
  const maxFiles = options.maxFiles ?? 5_000;
  const maxDepth = options.maxDepth ?? 10;
  const excluded = options.excludedDirs ?? EXCLUDED_DIRS;
  const files: string[] = [];
  const directoryStamps: Array<readonly [string, string]> = [];

  const visit = (relativeDir: string, depth: number): void => {
    if (depth > maxDepth || files.length >= maxFiles) return;
    const absoluteDir = relativeDir === "" ? root : join(root, relativeDir);
    const stamp = directoryStamp(absoluteDir);
    if (stamp !== undefined) directoryStamps.push([absoluteDir, stamp]);
    let entries;
    try {
      entries = readdirSync(absoluteDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      if (files.length >= maxFiles) return;
      if (entry.isSymbolicLink()) continue;
      const relative = relativeDir === "" ? entry.name : `${relativeDir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (excluded.has(entry.name)) continue;
        visit(relative, depth + 1);
      } else if (entry.isFile()) {
        files.push(posixPath(relative));
      }
    }
  };

  visit("", 0);
  files.sort((left, right) => left.localeCompare(right));
  return { files, version: 0, directoryStamps };
}

/**
 * Workspace walk with directory-mtime validation. The cached file list is reused only when
 * every visited directory still has the same mtime/ctime/inode stamp, so adding, removing or
 * renaming any entry invalidates it while editing an existing file does not force a re-walk.
 */
export function walkWorkspaceFilesWithVersion(root: string, options: WalkOptions = {}): WorkspaceWalkSnapshot {
  const key = walkCacheKey(root, options);
  const cached = WALK_CACHE.get(key);
  if (cached !== undefined) {
    let valid = true;
    for (const [dir, stamp] of cached.directoryStamps) {
      if (directoryStamp(dir) !== stamp) {
        valid = false;
        break;
      }
    }
    if (valid) {
      WALK_CACHE.delete(key);
      WALK_CACHE.set(key, cached);
      return { files: [...cached.files], version: cached.version };
    }
  }
  const next = readWalkSnapshot(root, options);
  let version = WALK_VERSION + 1;
  if (cached !== undefined && cached.files.length === next.files.length) {
    let same = true;
    for (let index = 0; index < cached.files.length; index += 1) {
      if (cached.files[index] !== next.files[index]) {
        same = false;
        break;
      }
    }
    if (same) version = cached.version;
  }
  if (version !== cached?.version) WALK_VERSION += 1;
  const entry: WalkCacheEntry = { files: next.files, version, directoryStamps: next.directoryStamps };
  WALK_CACHE.delete(key);
  WALK_CACHE.set(key, entry);
  if (WALK_CACHE.size > WALK_CACHE_LIMIT) {
    const oldest = WALK_CACHE.keys().next().value;
    if (oldest !== undefined) WALK_CACHE.delete(oldest);
  }
  return { files: [...entry.files], version: entry.version };
}

export function walkWorkspaceFiles(root: string, options: WalkOptions = {}): string[] {
  return [...walkWorkspaceFilesWithVersion(root, options).files];
}

function isExecutableFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Finds a runner binary on PATH or in project-local bin directories without executing it. */
export function findBinary(root: string, names: readonly string[], env: EnvRecord | undefined): string | undefined {
  const localDirs = [
    join(root, "node_modules", ".bin"),
    join(root, ".venv", "bin"),
    join(root, "venv", "bin"),
  ];
  for (const name of names) {
    for (const dir of localDirs) {
      const candidate = join(dir, name);
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  const pathValue = env === undefined ? (process.env["PATH"] ?? "") : (env["PATH"] ?? "");
  const pathDirs = pathValue.split(process.platform === "win32" ? ";" : ":").filter((entry) => entry.length > 0);
  for (const name of names) {
    for (const dir of pathDirs) {
      const candidate = join(dir, name);
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  return undefined;
}

export function existingInputs(
  root: string,
  specifications: readonly { readonly path: string; readonly role: FingerprintRole }[],
): FingerprintInput[] {
  const seen = new Set<string>();
  const inputs: FingerprintInput[] = [];
  for (const specification of specifications) {
    const path = posixPath(specification.path).replace(/^\.\//, "");
    if (seen.has(path)) continue;
    if (workspaceFileExists(root, path)) {
      seen.add(path);
      inputs.push({ path, role: specification.role });
    }
  }
  return inputs.sort((left, right) => left.path.localeCompare(right.path));
}

export function snapshotInputs(root: string, maxFiles = 500): FingerprintInput[] {
  const files = walkWorkspaceFiles(root, { maxFiles, maxDepth: 8 }).filter(
    (file) => file.includes("__snapshots__/") || file.endsWith(".snap"),
  );
  return files.map((path) => ({ path, role: "snapshot" as const }));
}

export function workspaceRelative(root: string | undefined, file: string): string {
  let normalized = posixPath(file);
  if (root !== undefined && normalized.startsWith("/")) {
    const rootNormalized = posixPath(root).replace(/\/+$/, "");
    if (normalized === rootNormalized) return ".";
    const prefix = `${rootNormalized}/`;
    if (normalized.startsWith(prefix)) normalized = normalized.slice(prefix.length);
  }
  normalized = normalized.replace(/^\.\//, "");
  return normalized;
}

