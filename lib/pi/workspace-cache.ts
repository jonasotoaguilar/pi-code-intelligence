import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import type { WorkspaceResolution } from "../workspace/identity.ts";

/**
 * The per-session cache of workspace resolutions (A03, F07).
 *
 * A rejected promise is evicted as soon as it settles rejected, and an unresolved (negative)
 * result is not retained either, so a transient failure never becomes permanent for a cwd.
 * Successful resolutions keep single-flight while in flight, but their mutable Git metadata
 * (`head`, `branch`) is revalidated against a fingerprint of HEAD, its ref, packed-refs, the
 * index and the `.git` entry on every call: the stable checkout identity (`id`, `root`,
 * `gitDir`, `gitCommonDir`) stays cached, while a HEAD/refs/index/worktree change drops the
 * entry and re-resolves. Nothing is re-indexed here, no process starts and nothing is
 * scheduled, so an idle session does no work.
 */

export interface WorkspaceResolutionCacheDeps {
  /** Resolves one cwd; the only way a resolution enters the cache. */
  resolve(cwd: string): Promise<WorkspaceResolution>;
  /** Read once per call: `true` drops every cached resolution before the lookup. */
  invalidated?(): boolean;
  /** Optional extra freshness fingerprint per cwd; when it changes, the entry is dropped. */
  fingerprint?(cwd: string): string | Promise<string>;
}

export interface WorkspaceResolutionCache {
  resolve(cwd: string): Promise<WorkspaceResolution>;
  /** Drops every cached resolution, the way a new session starts with none. */
  invalidate(): void;
}

interface CacheEntry {
  promise: Promise<WorkspaceResolution>;
  settled: boolean;
  value: WorkspaceResolution | undefined;
  fingerprint: string | undefined;
}

function statToken(path: string): string {
  try {
    const stats = statSync(path);
    return `${stats.mtimeMs}:${stats.size}:${stats.ino}`;
  } catch {
    return "-";
  }
}

function readToken(path: string): string {
  try {
    return readFileSync(path, "utf8").slice(0, 4096).trim();
  } catch {
    return "";
  }
}

/**
 * Fingerprint of the mutable Git metadata behind one resolved workspace. Cheap local reads
 * only: HEAD and its ref target are content (they are tiny), packed-refs and the index are
 * stat tokens (they can be large), and the root `.git` entry covers worktree pointer changes.
 */
function gitFingerprint(workspace: Extract<WorkspaceResolution, { status: "resolved" }>["workspace"]): string {
  const parts = [workspace.id, workspace.root, workspace.gitDir ?? "", workspace.gitCommonDir ?? ""];
  const dotGit = join(workspace.root, ".git");
  parts.push(`dotgit:${readToken(dotGit)}:${statToken(dotGit)}`);
  const gitDir = workspace.gitDir;
  const commonDir = workspace.gitCommonDir ?? gitDir;
  if (gitDir !== undefined || commonDir !== undefined) {
    const head = gitDir === undefined ? "" : readToken(join(gitDir, "HEAD"));
    parts.push(`HEAD:${head}`);
    const symbolic = /^ref:\s*(\S+)$/.exec(head);
    if (symbolic?.[1] !== undefined) {
      const ref = symbolic[1];
      if (commonDir !== undefined) parts.push(`ref:${readToken(join(commonDir, ref))}`);
      if (gitDir !== undefined && gitDir !== commonDir) parts.push(`ref:${readToken(join(gitDir, ref))}`);
    }
    if (commonDir !== undefined) parts.push(`packed-refs:${statToken(join(commonDir, "packed-refs"))}`);
    if (gitDir !== undefined) {
      parts.push(`index:${statToken(join(gitDir, "index"))}`);
      parts.push(`packed-refs:${statToken(join(gitDir, "packed-refs"))}`);
    }
  }
  return parts.join("\u0000");
}

export function createWorkspaceResolutionCache(deps: WorkspaceResolutionCacheDeps): WorkspaceResolutionCache {
  const cached = new Map<string, CacheEntry>();
  const invalidate = (): void => {
    cached.clear();
  };

  async function fingerprintOf(cwd: string, value: WorkspaceResolution): Promise<string | undefined> {
    if (value.status !== "resolved") return undefined;
    let fingerprint = gitFingerprint(value.workspace);
    if (deps.fingerprint !== undefined) {
      try {
        fingerprint += `\u0000ext:${await deps.fingerprint(cwd)}`;
      } catch {
        // An unreliable fingerprint must not pin stale metadata: report no fingerprint,
        // which the caller treats as always-stale.
        return undefined;
      }
    }
    return fingerprint;
  }

  function start(cwd: string): CacheEntry {
    const entry: CacheEntry = {
      settled: false,
      value: undefined,
      fingerprint: undefined,
      promise: undefined as unknown as Promise<WorkspaceResolution>,
    };
    entry.promise = deps.resolve(cwd).then(
      async (value) => {
        if (value.status !== "resolved") {
          entry.settled = true;
          entry.value = value;
          // Negative results are not retained; the next call resolves again.
          if (cached.get(cwd) === entry) cached.delete(cwd);
          return value;
        }
        // Publish settled state only after the fingerprint is stored, so a caller arriving
        // while this handler runs still joins the same in-flight promise.
        entry.fingerprint = await fingerprintOf(cwd, value);
        entry.value = value;
        entry.settled = true;
        return value;
      },
      (error: unknown) => {
        entry.settled = true;
        // Evict the rejection so a transient failure is never cached forever.
        if (cached.get(cwd) === entry) cached.delete(cwd);
        throw error;
      },
    );
    cached.set(cwd, entry);
    return entry;
  }

  return {
    invalidate,
    async resolve(cwd: string): Promise<WorkspaceResolution> {
      if (deps.invalidated?.() === true) {
        invalidate();
      }
      const existing = cached.get(cwd);
      if (existing === undefined) {
        return start(cwd).promise;
      }
      if (!existing.settled || existing.value === undefined) {
        // Single-flight: concurrent callers share the in-flight resolution.
        return existing.promise;
      }
      // Settled and resolved: reuse only while the mutable metadata is unchanged.
      const current = await fingerprintOf(cwd, existing.value);
      if (current !== undefined && current === existing.fingerprint) {
        return existing.value;
      }
      if (cached.get(cwd) === existing) cached.delete(cwd);
      // Another caller may already have started a fresh entry while we awaited.
      const replacement = cached.get(cwd);
      return replacement === undefined ? start(cwd).promise : replacement.promise;
    },
  };
}
