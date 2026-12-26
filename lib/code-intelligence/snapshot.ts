/**
 * CIE safe workspace snapshot loader (T6, S1/S7): loads a bounded, deterministic
 * in-memory snapshot of the JS/TS sources, the multi-language grammar sources
 * (`syntax-multilang.ts`: python/rust/go/java/c/cpp/csharp/ruby/lua/bash/json/yaml/php
 * plus vue/svelte/astro SFC, xml/properties/liquid/twig file-level grammars,
 * razor (C#/JS block-delegated), and the 18 real tree-sitter WASM grammars
 * arkts/swift/kotlin/dart/pascal/scala/luau/objc/r/solidity/nix/cfml/cfscript/
 * cfquery/cobol/vbnet/erlang/terraform — all loads stay scoped to this
 * snapshot's workspace root (WASM parse caches key on it too; see
 * `wasm-syntax.ts`), never shared across worktrees/branches),
 * and resolver config files under a real workspace root, for the CIE query layer
 * (`query.ts`) / resolver.
 *
 * Safety contract (fail closed, no shell, no source mutation):
 * - The root must exist, be a directory, and — when an authorized scope is
 *   supplied — be inside an authorized read root (via the existing
 *   `resolveReadablePath` guard in `lib/workspace/scope.ts`). With no scope,
 *   containment is judged against the root's own realpath.
 * - Symlinks are never followed: symlinked directories and files are skipped
 *   and recorded, so an escape through a link cannot leak outside content.
 * - Only regular files load. Default-skipped directories (`.git`,
 *   `node_modules`, build/cache output) and hidden directories
 *   are configurable (`excludeDirs` replaces the defaults when supplied,
 *   `includeHidden` opts hidden directories in).
 * - Included files are the CIE-supported syntax extensions
 *   (JS/TS/TSX/JSX families, see `syntaxGrammarForPath`, plus every extension
 *   `multilangGrammarForPath` maps) plus resolver config files (`package.json`,
 *   `tsconfig.json`, `jsconfig.json`, Luau `.luaurc`, R `DESCRIPTION`) at any
 *   depth outside skipped directories.
 *   Config files are included even when an `include` filter restricts sources,
 *   because the resolver needs them. `package.json`/`tsconfig.json`/`jsconfig.json`
 *   are also `.json` grammar files; `.luaurc`/`DESCRIPTION` carry the alias and
 *   package-identity facts their resolvers read. Each path loads exactly once as a single
 *   entry: config-ness only changes the `include`-filter bypass, never a second
 *   copy, second count, or second byte charge against the caps. Non-config
 *   JSON/YAML files load as ordinary language files subject to `include`.
 * - Binary (NUL / undecodable UTF-8), oversize, unreadable and unsupported
 *   files are recorded in `skipped`/`limits`/`unresolved`, never thrown.
 * - Bounds: per-file cap defaults to `SYNTAX_MAX_SOURCE_BYTES` (1 MiB),
 *   total files/bytes are capped, and cancellation (`signal`) / `deadlineMs`
 *   are checked between files. Hitting a cap truncates deterministically
 *   (directory entries are visited in sorted order) and says so.
 */

import { lstat, open, readdir, realpath, stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";

import type { DenialReason } from "../../contracts/evidence.ts";
import type { AuthorizedScope, WorkspaceIdentity } from "../../contracts/workspace.ts";
import { sha256Hex } from "../storage/hash.ts";
import { resolveReadablePath } from "../workspace/scope.ts";
import { SYNTAX_MAX_SOURCE_BYTES, syntaxGrammarForPath } from "./syntax.ts";
import { multilangGrammarForPath } from "./syntax-multilang.ts";

/** Default cap on included files per snapshot. */
export const SNAPSHOT_DEFAULT_MAX_FILES = 5_000;
/** Default cap on total included bytes per snapshot. */
export const SNAPSHOT_DEFAULT_MAX_BYTES = 64 * 1024 * 1024;
/** Default per-file cap; mirrors the syntax tier's refusal bound. */
export const SNAPSHOT_DEFAULT_MAX_FILE_BYTES = SYNTAX_MAX_SOURCE_BYTES;

/** Directory names skipped by default (replaced wholesale by `excludeDirs`). */
export const SNAPSHOT_DEFAULT_EXCLUDE_DIRS: readonly string[] = Object.freeze([
  ".git",
  "node_modules",
  ".cache",
  ".next",
  ".nuxt",
  ".turbo",
  "dist",
  "build",
  "coverage",
  "out",
  "target",
]);

const CONFIG_BASENAMES: ReadonlySet<string> = new Set(["package.json", "tsconfig.json", "jsconfig.json", ".luaurc", "DESCRIPTION"]);

export interface SnapshotEntry {
  /** Workspace-relative POSIX path, sorted deterministically. */
  readonly path: string;
  readonly content: string;
  readonly byteLength: number;
  /** SHA-256 hex of the file bytes as read. */
  readonly contentHash: string;
}

export type SnapshotSkipReason =
  | "unsupported-extension"
  | "binary"
  | "oversize"
  | "unreadable"
  | "symlink"
  | "excluded-dir"
  | "hidden-dir"
  | "excluded"
  | "not-included"
  | "not-a-regular-file"
  | "truncated";

export interface SnapshotSkip {
  readonly path: string;
  readonly reason: SnapshotSkipReason;
  readonly detail: string;
}

export interface SnapshotStats {
  readonly files: number;
  readonly bytes: number;
  readonly skipped: number;
  readonly directoriesVisited: number;
}

export interface WorkspaceSnapshot {
  /** Realpath of the loaded root. */
  readonly root: string;
  /** Included files, sorted by workspace-relative POSIX path. */
  readonly entries: readonly SnapshotEntry[];
  /** Path → content map in sorted order, ready for the resolver/query layer. */
  readonly files: ReadonlyMap<string, string>;
  /** SHA-256 over `path\0contentHash\n` lines (sorted); identifies snapshot content. */
  readonly revision: string;
  readonly loadedAt: string;
  readonly truncated: boolean;
  /** Observed languages/grammars of the included entries, sorted (e.g. `typescript`, `python`, `json`). */
  readonly languages: readonly string[];
  readonly limits: readonly string[];
  readonly unresolved: readonly string[];
  readonly skipped: readonly SnapshotSkip[];
  readonly stats: SnapshotStats;
}

export interface LoadWorkspaceSnapshotOptions {
  readonly root: string;
  /** When supplied, the root must be inside a read root (fail closed). */
  readonly authorizedScope?: AuthorizedScope;
  /** Workspace identity used with `authorizedScope` for path resolution. */
  readonly workspace?: WorkspaceIdentity;
  /** Simple path globs (`*` in-segment, `**` across, bare = file/dir prefix); absent = all supported files. */
  readonly include?: readonly string[];
  /** Simple path globs applied after `include`; matching directories are pruned. */
  readonly exclude?: readonly string[];
  /** Directory names to skip; REPLACES {@link SNAPSHOT_DEFAULT_EXCLUDE_DIRS} when supplied. */
  readonly excludeDirs?: readonly string[];
  /** Load hidden directories (dot-prefixed) too. Defaults to false. */
  readonly includeHidden?: boolean;
  readonly maxFiles?: number;
  readonly maxBytes?: number;
  readonly maxFileBytes?: number;
  readonly signal?: AbortSignal;
  /** Budget for this load in milliseconds from load start; absent = unbounded by deadline. */
  readonly deadlineMs?: number;
}

export type SnapshotLoadOutcome =
  | { readonly status: "loaded"; readonly snapshot: WorkspaceSnapshot }
  | { readonly status: "denied"; readonly reason: DenialReason; readonly detail: string }
  | { readonly status: "invalid-root"; readonly detail: string }
  | { readonly status: "cancelled" }
  | { readonly status: "timeout"; readonly deadlineMs: number };

export type SnapshotLoader = (options: LoadWorkspaceSnapshotOptions) => Promise<SnapshotLoadOutcome>;

/** Simple glob: `**` crosses segments, `*`/`?` stay inside one; bare patterns match a file or directory prefix. */
function compilePattern(pattern: string): RegExp | null {
  if (pattern.length === 0 || /[\u0000-\u001f\u007f\\]/.test(pattern)) return null;
  const trimmed = pattern === "." ? "" : pattern.endsWith("/") ? pattern.slice(0, -1) : pattern;
  if (trimmed.length === 0) return null;
  const escape = (ch: string): string => ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!trimmed.includes("*") && !trimmed.includes("?")) {
    return new RegExp(`^${escape(trimmed)}(?:/.*)?$`);
  }
  let source = "^";
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i] as string;
    if (ch === "*") {
      if (trimmed[i + 1] === "*") {
        source += ".*";
        i += 1;
      } else {
        source += "[^/]*";
      }
    } else if (ch === "?") {
      source += "[^/]";
    } else {
      source += escape(ch);
    }
  }
  return new RegExp(`${source}$`);
}

function compilePatterns(patterns: readonly string[] | undefined): readonly RegExp[] {
  if (patterns === undefined) return [];
  const out: RegExp[] = [];
  for (const pattern of patterns) {
    const regex = compilePattern(pattern);
    if (regex !== null) out.push(regex);
  }
  return out;
}

function matchesAny(patterns: readonly RegExp[], path: string): boolean {
  return patterns.some((re) => re.test(path));
}

function isErrno(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === code;
}

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Loads the bounded snapshot described in the module header. Ordinary states
 * (binary/oversize/unreadable files, denied scope, invalid root,
 * cancellation, deadline) are typed outcomes, never throws.
 */
export async function loadWorkspaceSnapshot(options: LoadWorkspaceSnapshotOptions): Promise<SnapshotLoadOutcome> {
  const signal = options.signal;
  const deadlineMs = options.deadlineMs;
  const startedAt = Date.now();
  const timedOut = (): boolean => deadlineMs !== undefined && (deadlineMs <= 0 || Date.now() - startedAt >= deadlineMs);
  const preflight = (): SnapshotLoadOutcome | null => {
    if (signal?.aborted === true) return { status: "cancelled" };
    if (timedOut()) return { status: "timeout", deadlineMs: deadlineMs as number };
    return null;
  };

  const early = preflight();
  if (early !== null) return early;

  if (typeof options.root !== "string" || options.root.trim().length === 0) {
    return { status: "invalid-root", detail: "snapshot root is empty" };
  }
  const rootAbsolute = isAbsolute(options.root) ? resolve(options.root) : resolve(options.workspace?.root ?? process.cwd(), options.root);

  let rootStat;
  try {
    rootStat = await lstat(rootAbsolute);
  } catch (error) {
    if (isErrno(error, "ENOENT") || isErrno(error, "ENOTDIR")) {
      return { status: "invalid-root", detail: `snapshot root does not exist: ${options.root}` };
    }
    return { status: "invalid-root", detail: `snapshot root is unreadable: ${errorDetail(error)}` };
  }
  // A symlinked root is judged by where it resolves; a non-directory root is invalid.
  let realRoot: string;
  try {
    realRoot = await realpath(rootAbsolute);
  } catch (error) {
    return { status: "invalid-root", detail: `snapshot root cannot be resolved: ${errorDetail(error)}` };
  }
  void rootStat;
  try {
    const info = await stat(realRoot);
    if (!info.isDirectory()) {
      return { status: "invalid-root", detail: `snapshot root is not a directory: ${options.root}` };
    }
  } catch (error) {
    return { status: "invalid-root", detail: `snapshot root is unreadable: ${errorDetail(error)}` };
  }

  if (options.authorizedScope !== undefined) {
    const scopeWorkspace: WorkspaceIdentity = options.workspace ?? { id: "cie-snapshot", root: realRoot };
    const guarded = await resolveReadablePath(options.authorizedScope, scopeWorkspace, rootAbsolute);
    if (guarded.status === "denied") {
      return { status: "denied", reason: guarded.reason, detail: guarded.detail };
    }
  }

  const maxFiles = options.maxFiles !== undefined && options.maxFiles >= 0 ? Math.floor(options.maxFiles) : SNAPSHOT_DEFAULT_MAX_FILES;
  const maxBytes = options.maxBytes !== undefined && options.maxBytes >= 0 ? Math.floor(options.maxBytes) : SNAPSHOT_DEFAULT_MAX_BYTES;
  const maxFileBytes =
    options.maxFileBytes !== undefined && options.maxFileBytes >= 0 ? Math.floor(options.maxFileBytes) : SNAPSHOT_DEFAULT_MAX_FILE_BYTES;
  const excludeDirNames = new Set(options.excludeDirs ?? SNAPSHOT_DEFAULT_EXCLUDE_DIRS);
  const includePatterns = compilePatterns(options.include);
  const excludePatterns = compilePatterns(options.exclude);
  const includeHidden = options.includeHidden ?? false;

  const entries: SnapshotEntry[] = [];
  const skipped: SnapshotSkip[] = [];
  const limits: string[] = [];
  const unresolved: string[] = [];
  let totalBytes = 0;
  let directoriesVisited = 0;
  let truncated = false;
  let stop = false;

  const recordSkip = (path: string, reason: SnapshotSkipReason, detail: string): void => {
    skipped.push({ path, reason, detail });
    if (reason === "binary" || reason === "oversize" || reason === "unreadable" || reason === "symlink") {
      unresolved.push(`${path}: ${reason}`);
      limits.push(`snapshot-skipped-${reason}:${path}`);
    }
  };

  const walk = async (dirAbs: string, prefix: string): Promise<void> => {
    if (stop) return;
    directoriesVisited += 1;
    let dirents;
    try {
      dirents = await readdir(dirAbs, { withFileTypes: true });
    } catch (error) {
      limits.push(`snapshot-unreadable-dir:${prefix === "" ? "." : prefix}: ${errorDetail(error)}`);
      unresolved.push(`${prefix === "" ? "." : prefix}: unreadable-dir`);
      return;
    }
    dirents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const dirent of dirents) {
      if (stop) return;
      const aborted = preflight();
      if (aborted !== null) {
        stop = true;
        return;
      }
      const rel = prefix === "" ? dirent.name : `${prefix}/${dirent.name}`;
      const abs = resolve(dirAbs, dirent.name);

      if (dirent.isSymbolicLink()) {
        recordSkip(rel, "symlink", "symlinks are never followed");
        continue;
      }
      if (dirent.isDirectory()) {
        if (excludeDirNames.has(dirent.name)) {
          recordSkip(rel, "excluded-dir", `directory "${dirent.name}" is excluded by default/policy`);
          continue;
        }
        if (!includeHidden && dirent.name.startsWith(".")) {
          recordSkip(rel, "hidden-dir", "hidden directories require includeHidden");
          continue;
        }
        if (matchesAny(excludePatterns, rel)) {
          recordSkip(rel, "excluded", "directory matches an exclude pattern");
          continue;
        }
        await walk(abs, rel);
        continue;
      }
      if (!dirent.isFile()) {
        recordSkip(rel, "not-a-regular-file", "only regular files are loaded");
        continue;
      }

      const basename = dirent.name;
      const isConfig = CONFIG_BASENAMES.has(basename);
      const supported = syntaxGrammarForPath(rel) !== null || multilangGrammarForPath(rel) !== null;
      if (!supported && !isConfig) {
        recordSkip(rel, "unsupported-extension", "only JS/TS-family and multi-language grammar sources plus resolver configs load");
        continue;
      }
      if (matchesAny(excludePatterns, rel)) {
        recordSkip(rel, "excluded", "file matches an exclude pattern");
        continue;
      }
      if (!isConfig && includePatterns.length > 0 && !matchesAny(includePatterns, rel)) {
        recordSkip(rel, "not-included", "file does not match the include patterns (resolver configs always load)");
        continue;
      }
      if (entries.length >= maxFiles) {
        truncated = true;
        stop = true;
        recordSkip(rel, "truncated", `snapshot file cap ${String(maxFiles)} reached`);
        return;
      }

      // Read through a descriptor with the caps enforced on the bytes actually
      // read, not on astat-then-readFile pair: a file that grows or is swapped
      // between stat and read cannot exceed maxFileBytes or the total budget.
      let handle;
      try {
        handle = await open(abs, "r");
      } catch (error) {
        recordSkip(rel, "unreadable", errorDetail(error));
        continue;
      }
      let bytes: Buffer | undefined;
      try {
        let opened;
        try {
          opened = await handle.stat();
        } catch (error) {
          recordSkip(rel, "unreadable", errorDetail(error));
          continue;
        }
        if (!opened.isFile()) {
          recordSkip(rel, "not-a-regular-file", "only regular files are loaded");
          continue;
        }
        const size = opened.size;
        if (size > maxFileBytes) {
          recordSkip(rel, "oversize", `${String(size)} bytes exceeds the per-file cap ${String(maxFileBytes)}`);
          continue;
        }
        if (totalBytes + size > maxBytes) {
          truncated = true;
          recordSkip(rel, "truncated", `snapshot byte cap ${String(maxBytes)} would be exceeded`);
          limits.push(`snapshot-truncated:max-bytes:${String(maxBytes)}`);
          continue;
        }
        const byteCap = Math.min(maxFileBytes, maxBytes - totalBytes);
        const chunks: Buffer[] = [];
        let readBytes = 0;
        let overCap = false;
        let failed = false;
        for (;;) {
          // Read one byte past the cap so growth past it is detected, never loaded.
          const want = Math.min(64 * 1024, byteCap + 1 - readBytes);
          if (want <= 0) { overCap = true; break; }
          const chunk = Buffer.alloc(want);
          let n: number;
          try {
            ({ bytesRead: n } = await handle.read(chunk, 0, want, null));
          } catch (error) {
            recordSkip(rel, "unreadable", errorDetail(error));
            failed = true;
            break;
          }
          if (n === 0) break;
          readBytes += n;
          if (readBytes > byteCap) { overCap = true; break; }
          chunks.push(chunk.subarray(0, n));
        }
        if (failed) {
          continue;
        }
        if (overCap) {
          if (readBytes > maxFileBytes) {
            recordSkip(rel, "oversize", `${String(readBytes)} bytes exceeds the per-file cap ${String(maxFileBytes)}`);
          } else {
            truncated = true;
            recordSkip(rel, "truncated", `snapshot byte cap ${String(maxBytes)} would be exceeded`);
            limits.push(`snapshot-truncated:max-bytes:${String(maxBytes)}`);
          }
          continue;
        }
        bytes = Buffer.concat(chunks);
      } finally {
        await handle.close().catch(() => undefined);
      }
      if (bytes === undefined) continue;
      if (bytes.includes(0)) {
        recordSkip(rel, "binary", "file contains NUL bytes");
        continue;
      }
      let content: string;
      try {
        content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        recordSkip(rel, "binary", "file is not decodable UTF-8 text");
        continue;
      }
      entries.push({ path: rel, content, byteLength: bytes.length, contentHash: sha256Hex(bytes) });
      totalBytes += bytes.length;
    }
  };

  await walk(realRoot, "");

  const mid = preflight();
  if (mid !== null) return mid;
  if (stop && truncated && entries.length >= maxFiles) {
    limits.push(`snapshot-truncated:max-files:${String(maxFiles)}`);
  }
  const unsupportedCount = skipped.filter((s) => s.reason === "unsupported-extension").length;
  if (unsupportedCount > 0) {
    limits.push(`snapshot-unsupported-files:${String(unsupportedCount)} (only JS/TS-family and multi-language grammar sources plus resolver configs load)`);
  }
  const excludedDirCount = skipped.filter((s) => s.reason === "excluded-dir").length;
  if (excludedDirCount > 0) {
    limits.push(`snapshot-excluded-dirs:${String(excludedDirCount)}`);
  }

  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  // Observed source languages; resolver config basenames load as resolver
  // inputs, not language sources, so they never contribute a language here.
  const languages = [...new Set(entries.flatMap((e) => {
    if (CONFIG_BASENAMES.has(e.path.slice(e.path.lastIndexOf("/") + 1))) return [];
    const jsGrammar = syntaxGrammarForPath(e.path);
    if (jsGrammar !== null) return [jsGrammar === "JavaScript" ? "javascript" : "typescript"];
    const multiGrammar = multilangGrammarForPath(e.path);
    return multiGrammar !== null ? [multiGrammar] : [];
  }))].sort();
  const files = new Map<string, string>(entries.map((e) => [e.path, e.content]));
  const revisionInput = entries.map((e) => `${e.path}\0${e.contentHash}\n`).join("");
  const revision = sha256Hex(new TextEncoder().encode(revisionInput));

  // A cancellation/deadline that lands exactly as the walk ends is still reported.
  const late = preflight();
  if (late !== null) return late;

  return {
    status: "loaded",
    snapshot: {
      root: realRoot,
      entries,
      files,
      revision,
      loadedAt: new Date().toISOString(),
      truncated,
      languages,
      limits: [...new Set(limits)],
      unresolved: [...new Set(unresolved)],
      skipped,
      stats: { files: entries.length, bytes: totalBytes, skipped: skipped.length, directoriesVisited },
    },
  };
}
