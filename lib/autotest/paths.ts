import { lstatSync, readlinkSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";

/**
 * Workspace path confinement for the auto-test store.
 *
 * Inputs are canonicalized and must stay inside the canonical workspace root.
 * `..` traversal, foreign absolute roots, NUL bytes and symlink escapes are
 * rejected. The returned relative path is POSIX-normalized for stable identity.
 */

export type PathConfinementReason = "invalid-path" | "foreign-root" | "escapes-workspace" | "symlink-escape";

export type PathConfinementResult =
  | { readonly status: "accepted"; readonly relativePath: string; readonly absolutePath: string }
  | { readonly status: "rejected"; readonly reason: PathConfinementReason; readonly detail: string };

const MAX_SYMLINK_HOPS = 40;

function realpathWithMissingTailSync(target: string, hops = 0): string | undefined {
  const missing: string[] = [];
  let current = target;
  for (;;) {
    try {
      return resolve(realpathSync(current), ...missing);
    } catch {
      let info: ReturnType<typeof lstatSync> | undefined;
      try {
        info = lstatSync(current);
      } catch {
        info = undefined;
      }
      if (info?.isSymbolicLink() === true) {
        if (hops >= MAX_SYMLINK_HOPS) return undefined;
        let destination: string;
        try {
          destination = readlinkSync(current);
        } catch {
          return undefined;
        }
        return realpathWithMissingTailSync(resolve(dirname(current), destination, ...missing), hops + 1);
      }
      const parent = dirname(current);
      if (parent === current) {
        return resolve(target);
      }
      missing.unshift(basename(current));
      current = parent;
    }
  }
}

function isInside(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export function canonicalWorkspaceRoot(root: string): string | undefined {
  if (typeof root !== "string" || root.length === 0 || root.includes("\u0000") || !isAbsolute(root)) {
    return undefined;
  }
  return realpathWithMissingTailSync(resolve(root));
}

export function confineWorkspacePath(workspaceRoot: string, candidate: string): PathConfinementResult {
  const canonicalRoot = canonicalWorkspaceRoot(workspaceRoot);
  if (canonicalRoot === undefined) {
    return { status: "rejected", reason: "invalid-path", detail: "workspace root is not a valid absolute path" };
  }
  if (typeof candidate !== "string" || candidate.length === 0 || candidate.includes("\u0000")) {
    return { status: "rejected", reason: "invalid-path", detail: "path must be a non-empty string without NUL bytes" };
  }

  const requestedAbsolute = isAbsolute(candidate) ? resolve(candidate) : resolve(canonicalRoot, candidate);
  if (!isInside(canonicalRoot, requestedAbsolute)) {
    return {
      status: "rejected",
      reason: isAbsolute(candidate) ? "foreign-root" : "escapes-workspace",
      detail: `${candidate} is outside the workspace root`,
    };
  }

  const canonicalTarget = realpathWithMissingTailSync(requestedAbsolute);
  if (canonicalTarget === undefined) {
    return { status: "rejected", reason: "invalid-path", detail: `${candidate} cannot be resolved` };
  }
  if (!isInside(canonicalRoot, canonicalTarget)) {
    return { status: "rejected", reason: "symlink-escape", detail: `${candidate} resolves outside the workspace` };
  }

  const rel = relative(canonicalRoot, requestedAbsolute);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) {
    return { status: "rejected", reason: "invalid-path", detail: `${candidate} is not a file inside the workspace` };
  }
  return {
    status: "accepted",
    relativePath: rel.split(sep).join("/"),
    absolutePath: requestedAbsolute,
  };
}
