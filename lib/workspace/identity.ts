import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { readFile } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";

import type { CommandRunner } from "../../contracts/ports.ts";
import type { WorkspaceIdentity } from "../../contracts/workspace.ts";

/**
 * Canonical workspace identity (W01).
 *
 * The id is a hash of the canonical checkout root plus the Git common
 * directory, which keeps two linked worktrees distinct even when their content
 * is identical. Branch and HEAD are metadata read from the files Git points at;
 * they never change the id.
 */

export const DEFAULT_GIT_TIMEOUT_MS = 5_000;
export const WORKSPACE_ID_HEX_LENGTH = 64;

/**
 * `GIT_OPTIONAL_LOCKS=0` keeps `rev-parse` from refreshing the index, and no
 * prompt or network path is reachable from it.
 */
const GIT_ENV: Readonly<Record<string, string>> = {
  GIT_OPTIONAL_LOCKS: "0",
  GIT_TERMINAL_PROMPT: "0",
  GIT_ATTR_NOSYSTEM: "1",
};

const GIT_REV_PARSE_ARGS: readonly string[] = [
  "rev-parse",
  "--show-toplevel",
  "--git-common-dir",
  "--git-dir",
];

export type WorkspaceUnresolvedReason = "cwd-unresolvable" | "timeout" | "cancelled" | "spawn-failure";

export type WorkspaceResolution =
  | { readonly status: "resolved"; readonly workspace: WorkspaceIdentity }
  | {
      readonly status: "unresolved";
      readonly reason: WorkspaceUnresolvedReason;
      readonly detail: string;
    };

export interface ResolveWorkspaceOptions {
  /** The directory the call runs in; it is canonicalized before use. */
  cwd: string;
  runner: CommandRunner;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/** Stable identity of a checkout: the root and the shared common directory. */
export function workspaceIdFor(root: string, gitCommonDir?: string): string {
  return createHash("sha256").update(`${root}\u0000${gitCommonDir ?? ""}`).digest("hex");
}

/** Resolves the real path, falling back to the absolute path when the tail does not exist yet. */
async function realpathOrResolved(path: string): Promise<string> {
  const absolute = resolve(path);
  try {
    return await realpath(absolute);
  } catch {
    return absolute;
  }
}

async function readText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return undefined;
  }
}

const COMMIT_ID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

/**
 * Branch and HEAD are metadata for provenance only. A detached HEAD is a commit
 * id in the HEAD file; an attached one is a symbolic ref whose value may still
 * live in `packed-refs`, in which case no head hash is reported.
 */
async function readHeadMetadata(gitDir: string, gitCommonDir: string): Promise<Partial<WorkspaceIdentity>> {
  const head = await readText(resolve(gitDir, "HEAD"));
  const content = head?.trim() ?? "";
  if (content === "") {
    return {};
  }
  if (COMMIT_ID.test(content)) {
    return { head: content };
  }
  const symbolic = /^ref:\s*(\S+)$/.exec(content);
  if (symbolic === null) {
    return {};
  }
  const ref = symbolic[1];
  if (ref === undefined) {
    return {};
  }
  const metadata: Partial<WorkspaceIdentity> = {};
  const branch = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : undefined;
  if (branch !== undefined) {
    metadata.branch = branch;
  }
  for (const candidate of [resolve(gitCommonDir, ref), resolve(gitDir, ref)]) {
    const value = (await readText(candidate))?.trim() ?? "";
    if (COMMIT_ID.test(value)) {
      metadata.head = value;
      break;
    }
  }
  return metadata;
}

/**
 * Resolves the identity of the checkout a cwd belongs to. A directory that Git
 * does not recognise, or one whose `git` binary is absent, is still a valid
 * workspace: it resolves to its canonical directory with no Git metadata.
 */
export async function resolveWorkspaceIdentity(options: ResolveWorkspaceOptions): Promise<WorkspaceResolution> {
  let canonicalCwd: string;
  try {
    canonicalCwd = await realpath(options.cwd);
  } catch (error) {
    return { status: "unresolved", reason: "cwd-unresolvable", detail: `cannot resolve ${options.cwd}: ${String(error)}` };
  }

  const result = await options.runner.run("git", {
    args: GIT_REV_PARSE_ARGS,
    cwd: canonicalCwd,
    timeoutMs: options.timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS,
    env: GIT_ENV,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });

  if (result.cancelled) {
    return { status: "unresolved", reason: "cancelled", detail: "git rev-parse was cancelled" };
  }
  if (result.timedOut) {
    return { status: "unresolved", reason: "timeout", detail: "git rev-parse exceeded its bound" };
  }
  if (result.spawnErrorCode !== undefined && result.spawnErrorCode !== "ENOENT") {
    return { status: "unresolved", reason: "spawn-failure", detail: `git could not be started: ${result.spawnErrorCode}` };
  }

  if (result.exitCode !== 0 || result.spawnErrorCode !== undefined) {
    const plain: WorkspaceIdentity = { id: workspaceIdFor(canonicalCwd), root: canonicalCwd };
    return { status: "resolved", workspace: plain };
  }

  const lines = result.stdout.replaceAll("\r\n", "\n").split("\n");
  const [rootLine, commonLine, gitDirLine] = lines;
  if (rootLine === undefined || commonLine === undefined || gitDirLine === undefined) {
    return { status: "resolved", workspace: { id: workspaceIdFor(canonicalCwd), root: canonicalCwd } };
  }

  const root = await realpathOrResolved(isAbsolute(rootLine) ? rootLine : resolve(canonicalCwd, rootLine));
  const gitCommonDir = await realpathOrResolved(resolve(canonicalCwd, commonLine));
  const gitDir = await realpathOrResolved(resolve(canonicalCwd, gitDirLine));

  const workspace: WorkspaceIdentity = {
    id: workspaceIdFor(root, gitCommonDir),
    root,
    gitCommonDir,
    gitDir,
    ...(await readHeadMetadata(gitDir, gitCommonDir)),
  };
  return { status: "resolved", workspace };
}
