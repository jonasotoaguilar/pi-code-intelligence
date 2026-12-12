import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  CACHE_ROOT_ENV,
  RepositoryCacheError,
  defaultCacheRoot,
  ensureRepository,
  repositorySlug,
} from "../../../../benchmarks/repos/cache.ts";

/**
 * Every case builds a real repository locally, so the suite never needs the network: a local path is
 * a valid git remote, and `ensureRepository` cannot tell it from a public URL.
 */
function scratch(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", [...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function commit(repo: string, file: string, content: string, message: string): string {
  writeFileSync(join(repo, file), content);
  git(repo, ["add", "--all"]);
  git(repo, ["-c", "user.email=b@example.com", "-c", "user.name=Bench", "commit", "--quiet", "-m", message]);
  return git(repo, ["rev-parse", "HEAD"]).trim();
}

function origin(): { path: string; first: string; second: string } {
  const path = scratch("pi-repo-origin-");
  git(path, ["init", "--quiet", "--initial-branch=main"]);
  const first = commit(path, "README.md", "one\n", "first");
  const second = commit(path, "README.md", "two\n", "second");
  return { path, first, second };
}

test("a remote and its pinned commit are materialized outside the repository", () => {
  const remote = origin();
  const cacheRoot = scratch("pi-repo-cache-");
  const result = ensureRepository({ url: remote.path, commit: remote.first.slice(0, 9) }, { cacheRoot });

  assert.match(result.path, new RegExp(`^${cacheRoot.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/`));
  assert.equal(result.reused, false, "the first call clones");
  assert.equal(readFileSync(join(result.path, "README.md"), "utf8"), "one\n", "the pinned commit is checked out");
  assert.equal(result.commit, remote.first, "the record carries the resolved commit");

  const again = ensureRepository({ url: remote.path, commit: remote.first }, { cacheRoot });
  assert.equal(again.reused, true, "the second call reuses the clone");
  assert.equal(again.path, result.path);
  assert.equal(readFileSync(join(again.path, "README.md"), "utf8"), "one\n");
});

test("a different pinned commit moves the same clone and keeps both reachable", () => {
  const remote = origin();
  const cacheRoot = scratch("pi-repo-cache-");
  const first = ensureRepository({ url: remote.path, commit: remote.first }, { cacheRoot });
  const second = ensureRepository({ url: remote.path, commit: remote.second }, { cacheRoot });

  assert.equal(second.path, first.path, "one remote, one directory");
  assert.equal(readFileSync(join(second.path, "README.md"), "utf8"), "two\n");
  const back = ensureRepository({ url: remote.path, commit: remote.first }, { cacheRoot });
  assert.equal(readFileSync(join(back.path, "README.md"), "utf8"), "one\n", "the earlier commit is still there");
});

test("a commit the remote does not have is an error, never a silent HEAD", () => {
  const remote = origin();
  const cacheRoot = scratch("pi-repo-cache-");
  assert.throws(
    () => ensureRepository({ url: remote.path, commit: "0123456789abcdef0123456789abcdef01234567" }, { cacheRoot }),
    (error: unknown) =>
      error instanceof RepositoryCacheError && /does not exist in/.test((error as Error).message),
    "an unknown commit must fail loudly",
  );
  assert.throws(() => ensureRepository({ url: remote.path, commit: "abc" }, { cacheRoot }), RepositoryCacheError);
});

test("an unreachable remote is reported with what git said", () => {
  const cacheRoot = scratch("pi-repo-cache-");
  const missing = join(scratch("pi-repo-gone-"), "nope");
  assert.throws(
    () => ensureRepository({ url: missing, commit: "0123456789abcdef" }, { cacheRoot }),
    (error: unknown) => error instanceof RepositoryCacheError && /cannot clone/.test((error as Error).message),
  );
});

test("the cache root is configurable and defaults outside the repository", () => {
  assert.equal(defaultCacheRoot({ [CACHE_ROOT_ENV]: "/tmp/some-cache" }), "/tmp/some-cache");
  const xdg = defaultCacheRoot({ XDG_CACHE_HOME: "/tmp/xdg" });
  assert.equal(xdg, "/tmp/xdg/pi-code-intelligence/bench-repos");
  const fallback = defaultCacheRoot({});
  assert.match(fallback, /\.cache\/pi-code-intelligence\/bench-repos$/);
  assert.equal(
    fallback.startsWith(process.cwd()),
    false,
    "a clone must never land inside the package it measures",
  );
});

test("the slug is stable and filesystem-safe for the remotes a task names", () => {
  assert.equal(repositorySlug("https://github.com/owner/repo.git"), "github.com-owner-repo");
  assert.equal(repositorySlug("https://github.com/owner/repo/"), "github.com-owner-repo");
  assert.equal(repositorySlug("git@github.com:owner/repo.git"), "git-github.com-owner-repo");
  assert.equal(repositorySlug("/srv/mirrors/owner/repo"), "srv-mirrors-owner-repo");
  assert.equal(repositorySlug("https://github.com/owner/repo.git"), repositorySlug("https://github.com/owner/repo"));
});
