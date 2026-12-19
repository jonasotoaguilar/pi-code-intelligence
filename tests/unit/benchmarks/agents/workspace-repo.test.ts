import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { CACHE_ROOT_ENV } from "../../../../benchmarks/repos/cache.ts";
import { materializeWorkspace } from "../../../../benchmarks/agents/workspace.ts";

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
