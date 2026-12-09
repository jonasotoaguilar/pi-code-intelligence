import { lstat, readlink, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";

import type { DenialReason } from "../../contracts/evidence.ts";
import type { AuthorizedScope, WorkspaceIdentity } from "../../contracts/workspace.ts";

/**
 * Read authorization (S9): fail closed.
 *
 * Only canonical paths inside a declared read root are readable. Tool
 * permissions and edit allowlists are not read grants, they are not parameters
 * here on purpose, and an absent or empty scope denies instead of defaulting to
 * the workspace root.
 */

export interface ReadablePath {
  readonly status: "allowed";
  readonly requestedPath: string;
  readonly absolutePath: string;
  readonly realPath: string;
  readonly relativePath: string;
  readonly readRoot: string;
}

export type ReadablePathResult =
  | ReadablePath
  | { readonly status: "denied"; readonly reason: DenialReason; readonly detail: string };

function isInside(parent: string, target: string): boolean {
  const candidate = relative(parent, target);
  return candidate === "" || (!candidate.startsWith("..") && !isAbsolute(candidate));
}

function hasParentSegment(requestedPath: string): boolean {
  return requestedPath.split(/[\\/]+/).includes("..");
}

const MAX_SYMLINK_HOPS = 40;

/**
 * Resolves the real path of an existing path, or of its nearest existing
 * ancestor plus the missing tail. A path that does not exist is not an escape:
 * the reader reports it as missing afterwards. A dangling symlink is followed
 * by hand so that a target outside the read roots is still judged by where it
 * points, not by the link's own location; a link loop is unresolvable.
 */
async function realpathWithMissingTail(target: string, hops = 0): Promise<string | undefined> {
  const missing: string[] = [];
  let current = target;
  for (;;) {
    try {
      return resolve(await realpath(current), ...missing);
    } catch {
      const info = await lstat(current).catch(() => undefined);
      if (info?.isSymbolicLink()) {
        if (hops >= MAX_SYMLINK_HOPS) return undefined;
        const destination = await readlink(current).catch(() => undefined);
        if (destination === undefined) return undefined;
        return realpathWithMissingTail(resolve(dirname(current), destination, ...missing), hops + 1);
      }
      const parent = dirname(current);
      if (parent === current) {
        return target;
      }
      missing.unshift(basename(current));
      current = parent;
    }
  }
}

export async function resolveReadablePath(
  scope: AuthorizedScope | undefined,
  workspace: WorkspaceIdentity | undefined,
  requestedPath: string,
): Promise<ReadablePathResult> {
  if (scope === undefined || scope.readRoots.length === 0 || workspace === undefined) {
    return { status: "denied", reason: "unknown-scope", detail: "no authorized read roots for this call" };
  }

  const absolutePath = isAbsolute(requestedPath) ? resolve(requestedPath) : resolve(workspace.root, requestedPath);
  const realPath = await realpathWithMissingTail(absolutePath);
  if (realPath === undefined) {
    return { status: "denied", reason: "symlink-escape", detail: `${requestedPath} cannot be resolved (symlink loop or unreadable link)` };
  }

  const roots: Array<{ declared: string; real: string }> = [];
  for (const declared of scope.readRoots) {
    const real = await realpathWithMissingTail(declared);
    if (real !== undefined) roots.push({ declared: resolve(declared), real });
  }

  for (const root of roots) {
    if (isInside(root.real, realPath)) {
      return {
        status: "allowed",
        requestedPath,
        absolutePath,
        realPath,
        relativePath: relative(root.real, realPath),
        readRoot: root.real,
      };
    }
  }

  if (roots.some((root) => isInside(root.real, absolutePath))) {
    return {
      status: "denied",
      reason: "symlink-escape",
      detail: `${requestedPath} resolves outside every read root: ${realPath}`,
    };
  }
  if (hasParentSegment(requestedPath)) {
    return { status: "denied", reason: "path-escape", detail: `${requestedPath} escapes the workspace with '..'` };
  }
  return { status: "denied", reason: "outside-scope", detail: `${requestedPath} is outside every authorized read root` };
}
