import type { WorkspaceResolution } from "../workspace/identity.ts";

/**
 * The per-session cache of workspace resolutions (A03).
 *
 * The identity of a checkout is stable, but the metadata read with it (`head`, `branch`) describes
 * the files as they were at resolution time, so an observed mutation makes the cached value a
 * stale view. The cache asks its invalidation port once per call and drops everything when a
 * mutation is pending: the next `explore` re-resolves, re-checks the index status and syncs only
 * when it must. Nothing is re-indexed here, no process starts and nothing is scheduled, so an idle
 * session does no work.
 */

export interface WorkspaceResolutionCacheDeps {
  /** Resolves one cwd; the only way a resolution enters the cache. */
  resolve(cwd: string): Promise<WorkspaceResolution>;
  /** Read once per call: `true` drops every cached resolution before the lookup. */
  invalidated?(): boolean;
}

export interface WorkspaceResolutionCache {
  resolve(cwd: string): Promise<WorkspaceResolution>;
  /** Drops every cached resolution, the way a new session starts with none. */
  invalidate(): void;
}

export function createWorkspaceResolutionCache(deps: WorkspaceResolutionCacheDeps): WorkspaceResolutionCache {
  const cached = new Map<string, Promise<WorkspaceResolution>>();
  const invalidate = (): void => {
    cached.clear();
  };
  return {
    invalidate,
    resolve(cwd: string): Promise<WorkspaceResolution> {
      if (deps.invalidated?.() === true) {
        invalidate();
      }
      const existing = cached.get(cwd);
      if (existing !== undefined) {
        return existing;
      }
      const pending = deps.resolve(cwd);
      cached.set(cwd, pending);
      return pending;
    },
  };
}
