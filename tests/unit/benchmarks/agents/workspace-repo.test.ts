import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { CACHE_ROOT_ENV } from "../../../../benchmarks/repos/cache.ts";
import { cleanupWorktree, materializeWorkspace } from "../../../../benchmarks/agents/workspace.ts";

/**
 * A task may name a pinned remote instead of a shipped fixture. These cases build their own
 * repository, so nothing here needs the network, and they assert the two things that matter: the
 * cell gets the pinned commit, and the shared cache survives the cell untouched.
 */
function localOrigin(): { path: string; commit: string } {
  const path = mkdtempSync(join(tmpdir(), "pi-ws-repo-"));
  const git = (args: string[]): string =>
    execFileSync("git", args, { cwd: path, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  git(["init", "--quiet", "--initial-branch=main"]);
  writeFileSync(join(path, "app.js"), "module.exports = 1;\n");
  mkdirSync(join(path, "packages", "example", ".codegraph"), { recursive: true });
  writeFileSync(join(path, "packages", "example", ".codegraph", "settings.json"), "{}\n");
  git(["add", "--all"]);
  git(["-c", "user.email=b@example.com", "-c", "user.name=Bench", "commit", "--quiet", "-m", "first"]);
  return { path, commit: git(["rev-parse", "HEAD"]).trim() };
}

function withCache<T>(root: string, run: () => Promise<T>): Promise<T> {
  const previous = process.env[CACHE_ROOT_ENV];
  process.env[CACHE_ROOT_ENV] = root;
  return run().finally(() => {
    if (previous === undefined) {
      delete process.env[CACHE_ROOT_ENV];
    } else {
      process.env[CACHE_ROOT_ENV] = previous;
    }
  });
}

test("a repository-backed task materializes at its pinned commit", async () => {
  const origin = localOrigin();
  const cacheRoot = mkdtempSync(join(tmpdir(), "pi-ws-cache-"));
  await withCache(cacheRoot, async () => {
    const workspace = await materializeWorkspace({ repo: { url: origin.path, commit: origin.commit } });
    try {
      assert.equal(readFileSync(join(workspace.root, "app.js"), "utf8"), "module.exports = 1;\n");
      assert.equal(workspace.fixtureCommit, origin.commit, "the record carries the pinned commit");
      assert.equal(existsSync(join(workspace.root, ".git")), true, "tasks about history still have it");
      assert.equal(
        existsSync(join(workspace.root, "packages", "example", ".codegraph", "settings.json")),
        true,
        "a tracked nested .codegraph stays part of the cell tree",
      );
    } finally {
      workspace.cleanup();
    }
  });
});

/** Two-commit origin: `parent` is the pinned commit, `change` is the later commit a cell must not reach. */
function localOriginWithChange(): { path: string; parent: string; change: string } {
  const path = mkdtempSync(join(tmpdir(), "pi-ws-repo-change-"));
  const git = (args: string[]): string =>
    execFileSync("git", args, { cwd: path, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  git(["init", "--quiet", "--initial-branch=main"]);
  writeFileSync(join(path, "app.txt"), "before\n");
  git(["add", "--all"]);
  git(["-c", "user.email=b@example.com", "-c", "user.name=Bench", "commit", "--quiet", "-m", "parent"]);
  const parent = git(["rev-parse", "HEAD"]).trim();
  writeFileSync(join(path, "app.txt"), "after\n");
  writeFileSync(join(path, "solution.txt"), "the answer\n");
  git(["add", "--all"]);
  git(["-c", "user.email=b@example.com", "-c", "user.name=Bench", "commit", "--quiet", "-m", "change"]);
  const change = git(["rev-parse", "HEAD"]).trim();
  return { path, parent, change };
}

test("a materialised cell cannot reach commits after its pinned parent (S16)", async () => {
  const origin = localOriginWithChange();
  const cacheRoot = mkdtempSync(join(tmpdir(), "pi-ws-cache-"));
  await withCache(cacheRoot, async () => {
    const cell = await materializeWorkspace({ repo: { url: origin.path, commit: origin.parent } });
    try {
      const gitIn = (args: string[]): { code: number; out: string } => {
        try {
          return { code: 0, out: execFileSync("git", args, { cwd: cell.root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) };
        } catch (error) {
          const e = error as { status?: number; stdout?: string };
          return { code: e.status ?? 1, out: String(e.stdout ?? "") };
        }
      };
      assert.equal(cell.fixtureCommit, origin.parent, "HEAD is still the pinned parent commit");
      assert.equal(readFileSync(join(cell.root, "app.txt"), "utf8"), "before\n", "the tree is the parent tree");
      assert.equal(existsSync(join(cell.root, "solution.txt")), false, "files added by the later commit are absent");
      const show = gitIn(["show", `${origin.change}:app.txt`]);
      assert.notEqual(show.code, 0, "git show of the change commit fails: the object is not in the cell");
      const catFile = gitIn(["cat-file", "-e", `${origin.change}^{commit}`]);
      assert.notEqual(catFile.code, 0, "the change commit object itself is unreachable");
      const log = gitIn(["log", "--format=%H"]);
      assert.equal(log.code, 0);
      assert.ok(log.out.split("\n").includes(origin.parent), "history up to the parent is preserved");
      assert.ok(!log.out.includes(origin.change), "git log does not list the change commit");
      const status = execFileSync("git", ["status", "--porcelain"], { cwd: cell.root, encoding: "utf8" });
      assert.equal(status, "", "the isolated cell still starts with a clean git status");
    } finally {
      cell.cleanup();
    }
  });
});

test("the cell writes to its copy and the shared cache stays clean", async () => {
  const origin = localOrigin();
  const cacheRoot = mkdtempSync(join(tmpdir(), "pi-ws-cache-"));
  await withCache(cacheRoot, async () => {
    const spec = { repo: { url: origin.path, commit: origin.commit } };
    const first = await materializeWorkspace(spec);
    writeFileSync(join(first.root, "scratch.txt"), "cell only\n");
    first.cleanup();

    const second = await materializeWorkspace(spec);
    try {
      assert.equal(
        existsSync(join(second.root, "scratch.txt")),
        false,
        "a cell's writes must not reach the cache or the next cell",
      );
    } finally {
      second.cleanup();
    }
  });
});

test("cleanup retries ENOTEMPTY on a deep build tree and removes it", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-ws-cleanup-"));
  let deep = root;
  for (let i = 0; i < 12; i += 1) deep = join(deep, `level-${String(i)}`);
  mkdirSync(join(deep, "target", "debug", "deps"), { recursive: true });
  writeFileSync(join(deep, "target", "debug", "deps", "artifact.o"), "obj");
  let attempts = 0;
  const removed = cleanupWorktree(root, {
    retryDelayMs: 1,
    removeSync: (path) => {
      attempts += 1;
      if (attempts === 1) {
        const error = new Error("ENOTEMPTY: directory not empty, rmdir target/debug/deps") as NodeJS.ErrnoException;
        error.code = "ENOTEMPTY";
        throw error;
      }
      rmSync(path, { recursive: true, force: true });
    },
  });
  assert.equal(removed, true, "the retry removes the tree");
  assert.equal(attempts, 2, "one ENOTEMPTY was retried once");
  assert.equal(existsSync(root), false, "the worktree is gone");
});

test("cleanup that keeps failing logs and returns instead of throwing", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-ws-cleanup-"));
  const messages: string[] = [];
  const removed = cleanupWorktree(root, {
    retries: 2,
    retryDelayMs: 1,
    log: (message) => messages.push(message),
    removeSync: () => {
      const error = new Error("ENOTEMPTY: directory not empty, rmdir deps") as NodeJS.ErrnoException;
      error.code = "ENOTEMPTY";
      throw error;
    },
  });
  assert.equal(removed, false, "persistent failure is reported, not thrown");
  assert.equal(messages.length, 1, "the failure is logged once");
  assert.match(messages[0] ?? "", /ENOTEMPTY/);
  rmSync(root, { recursive: true, force: true });
});

test("a task that names both a fixture and a repository is refused", async () => {
  await assert.rejects(
    () => materializeWorkspace({ fixture: "non-code", repo: { url: "/nowhere", commit: "0123456" } }),
    /names both a fixture/,
    "a cell copies exactly one source",
  );
});

test("a stale .codegraph directory in the cache is not copied into the cell", async () => {
  const origin = localOrigin();
  const cacheRoot = mkdtempSync(join(tmpdir(), "pi-ws-cache-"));
  await withCache(cacheRoot, async () => {
    const spec = { repo: { url: origin.path, commit: origin.commit } };
    const warm = await materializeWorkspace(spec);
    warm.cleanup();
    const cached = join(cacheRoot, readdirSync(cacheRoot)[0] ?? "");
    mkdirSync(join(cached, ".codegraph"), { recursive: true });
    writeFileSync(join(cached, ".codegraph", "codegraph.db"), "stale-index");
    const cell = await materializeWorkspace(spec);
    try {
      assert.equal(existsSync(join(cell.root, ".codegraph")), false, "a cell starts like a fresh clone");
      assert.equal(existsSync(join(cached, ".codegraph", "codegraph.db")), true, "and never deletes the cache");
    } finally {
      cell.cleanup();
    }
  });
});

test("a cell preserves committed nested .codegraph files with a clean git status", async () => {
  const origin = localOrigin();
  const tracked = "packages/example/.codegraph/settings.json";
  const cacheRoot = mkdtempSync(join(tmpdir(), "pi-ws-cache-"));
  await withCache(cacheRoot, async () => {
    const cell = await materializeWorkspace({ repo: { url: origin.path, commit: origin.commit } });
    try {
      assert.equal(readFileSync(join(cell.root, tracked), "utf8"), "{}\n");
      const status = execFileSync("git", ["status", "--porcelain"], { cwd: cell.root, encoding: "utf8" }).trim();
      assert.equal(status, "", "a fresh cell starts with no tracked modification or deletion");
    } finally {
      cell.cleanup();
    }
  });
});
