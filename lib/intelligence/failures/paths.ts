import { isAbsolute, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * How a captured failure is placed in the current workspace (E04 requirement 3).
 *
 * A capture prints paths in whatever spelling the runner used: workspace-relative (Vitest, Jest),
 * a `file://` URL (a `node:test` stack frame) or an absolute path from the machine that ran it. The
 * placement below is the whole rule between "the capture printed this" and "this package may read
 * it": only a path that resolves inside the workspace becomes a workspace-relative one, and
 * everything else is reported instead of being guessed into a different file.
 */

/** The path a capture printed, with a `file://` scheme resolved. Anything else stays byte-exact. */
export function plainPath(capturedPath: string): string {
  if (!capturedPath.startsWith("file://")) {
    return capturedPath;
  }
  try {
    return fileURLToPath(capturedPath);
  } catch {
    return capturedPath.slice("file://".length);
  }
}

/** The same file spelled two ways: equal, or one is the tail of the other at a path boundary. */
export function sameFile(left: string, right: string): boolean {
  const a = stripDotSlash(plainPath(left));
  const b = stripDotSlash(plainPath(right));
  if (a === b) {
    return true;
  }
  return a.endsWith(`/${b}`) || b.endsWith(`/${a}`);
}

function stripDotSlash(value: string): string {
  return value.startsWith("./") ? value.slice(2) : value;
}

export type CapturedPathPlacement =
  | { readonly status: "relative"; readonly relativePath: string }
  | { readonly status: "outside"; readonly detail: string };

/**
 * The workspace-relative spelling of a captured path, or why this workspace cannot read it. A
 * relative capture path is taken as workspace-relative (that is how the runners print it) and is
 * refused when it climbs out; an absolute one is resolved against the workspace root.
 */
export function workspaceRelative(capturedPath: string, root: string): CapturedPathPlacement {
  const plain = plainPath(capturedPath);
  if (plain.trim() === "") {
    return { status: "outside", detail: "the capture printed no path for this failure" };
  }

  if (isAbsolute(plain)) {
    const inside = relative(root, plain);
    if (inside === "" || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
      return { status: "outside", detail: `${plain} is outside the workspace ${root}` };
    }
    return { status: "relative", relativePath: inside.split(sep).join("/") };
  }

  const normalized = stripDotSlash(plain.split("\\").join("/"));
  if (normalized === "" || normalized.split("/").includes("..")) {
    return {
      status: "outside",
      detail: `${plain} is not a path this workspace can read relative to its root`,
    };
  }
  return { status: "relative", relativePath: normalized };
}
