import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

/**
 * Where a cloned benchmark repository lives between runs.
 *
 * It is deliberately **outside** the repository: a clone is large, mutates as git works, and is not
 * part of the package. The benchmarks reference `{url, commit}` and this module materializes it, so a
 * run is reproducible from the pinned commit and costs a network fetch only the first time.
 */
export const CACHE_ROOT_ENV = "PI_BENCH_REPO_CACHE";

export function defaultCacheRoot(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const override = env[CACHE_ROOT_ENV];
  if (override !== undefined && override.length > 0) {
    return resolve(override);
  }
  const base = env["XDG_CACHE_HOME"];
  const root = base !== undefined && base.length > 0 ? base : join(homedir(), ".cache");
  return join(root, "pi-code-intelligence", "bench-repos");
}

/** A stable, filesystem-safe name for a remote, so one remote maps to one directory. */
export function repositorySlug(url: string): string {
  const trimmed = url.replace(/\.git$/, "").replace(/\/+$/, "");
  return trimmed
    .replace(/^[a-z+]+:\/\//i, "")
    .replace(/[:@]/g, "-")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase();
}

export interface RepositorySpec {
  /** A git URL, or an absolute local path (`file:///...` is also accepted). */
  readonly url: string;
  /** The full or abbreviated commit the tasks were written against. Pinned, never a branch. */
  readonly commit: string;
}

export interface MaterializedRepository {
  readonly path: string;
  /** The commit the working tree is detached at, as git reports it. */
  readonly commit: string;
  /** True when the clone already existed at the right commit: no network was used. */
  readonly reused: boolean;
}

export class RepositoryCacheError extends Error {}

function git(cwd: string | undefined, args: readonly string[]): string {
  return execFileSync("git", [...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    // A clone of a public repository is reproducible from the pinned commit; nothing interactive.
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
}

function hasCommit(cwd: string, commit: string): boolean {
  try {
    git(cwd, ["cat-file", "-e", `${commit}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

function requireInsideCache(root: string, path: string): void {
  const resolvedRoot = resolve(root);
  const resolvedPath = resolve(path);
  if (resolvedPath !== resolvedRoot && !resolvedPath.startsWith(`${resolvedRoot}/`)) {
    throw new RepositoryCacheError(`refusing to write outside the cache root: ${resolvedPath}`);
  }
}

/**
 * Clone (or reuse) `spec.url` at exactly `spec.commit` and return where it lives.
 *
 * The second and later calls never touch the network when the commit is already present, which is
 * what makes a re-run cheap. A missing commit is a hard error rather than a silent fall back to
 * `HEAD`: a task written against `abc123` measured at another commit is a different task.
 */
export function ensureRepository(
  spec: RepositorySpec,
  options: { readonly cacheRoot?: string } = {},
): MaterializedRepository {
  if (spec.commit.length < 7) {
    throw new RepositoryCacheError(`a pinned commit is required, got "${spec.commit}"`);
  }
  const root = options.cacheRoot ?? defaultCacheRoot();
  mkdirSync(root, { recursive: true });
  const path = join(root, repositorySlug(spec.url));
  requireInsideCache(root, path);

  if (existsSync(join(path, ".git"))) {
    if (hasCommit(path, spec.commit)) {
      git(path, ["checkout", "--quiet", "--detach", spec.commit]);
      return { path, commit: git(path, ["rev-parse", "HEAD"]).trim(), reused: true };
    }
    try {
      git(path, ["fetch", "--quiet", "--tags", "origin"]);
    } catch (error) {
      throw new RepositoryCacheError(
        `cannot fetch ${spec.url} for commit ${spec.commit}: ${(error as Error).message}`,
      );
    }
    if (!hasCommit(path, spec.commit)) {
      throw new RepositoryCacheError(
        `commit ${spec.commit} does not exist in ${spec.url}; a task must name a commit the remote has`,
      );
    }
    git(path, ["checkout", "--quiet", "--detach", spec.commit]);
    return { path, commit: git(path, ["rev-parse", "HEAD"]).trim(), reused: true };
  }

  try {
    git(undefined, ["clone", "--quiet", "--no-checkout", spec.url, path]);
  } catch (error) {
    throw new RepositoryCacheError(`cannot clone ${spec.url}: ${(error as Error).message}`);
  }
  if (!hasCommit(path, spec.commit)) {
    throw new RepositoryCacheError(
      `commit ${spec.commit} does not exist in ${spec.url}; a task must name a commit the remote has`,
    );
  }
  git(path, ["checkout", "--quiet", "--detach", spec.commit]);
  return { path, commit: git(path, ["rev-parse", "HEAD"]).trim(), reused: false };
}

/**
 * Install a clone's runtime dependencies once, into the cache.
 *
 * An implementation task can only be verified through the repository's own module, and `require`
 * resolves from `node_modules`. Installing in the cache means every cell copies an already-installed
 * tree instead of reaching the network: a per-cell install would add minutes of network to each arm and
 * make the comparison about the registry rather than about the code.
 */
export function installDependencies(path: string, options: { readonly timeoutMs?: number } = {}): void {
  if (existsSync(join(path, "node_modules"))) {
    return;
  }
  const result = spawnSync("npm", ["install", "--omit=dev", "--no-audit", "--no-fund"], {
    cwd: path,
    encoding: "utf8",
    timeout: options.timeoutMs ?? 300_000,
    env: { ...process.env, DO_NOT_TRACK: "1" },
  });
  if (result.status !== 0) {
    throw new RepositoryCacheError(
      `npm install failed in ${path}: ${(result.stderr ?? "").trim().split("\n").slice(-3).join(" ")}`,
    );
  }
}
