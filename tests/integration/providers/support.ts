/**
 * Disposable fixtures and process helpers for the workspace/provider integration
 * suites.
 *
 * Every fixture lives under the OS temp directory and removes itself; the guard
 * below refuses any other path, so a real checkout's `.codegraph` directory is
 * never read, indexed or mutated. External binaries are only run as short-lived
 * children with an explicit cwd.
 */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import type { WorkspaceIdentity } from "../../../contracts/workspace.ts";

export const SKIP_GIT = "git is not installed on PATH: install git to run the workspace identity tests";
export const SKIP_RG = "ripgrep is not installed on PATH: install rg to run the textual provider tests";
export const SKIP_CODEGRAPH =
  "codegraph CLI not found on PATH: install it (npm i -g @colbymchenry/codegraph) to run the structural provider tests";

export interface CommandOutcome {
  code: number | null;
  stdout: string;
  stderr: string;
}

export function assertTempPath(path: string): void {
  const root = resolve(tmpdir());
  const candidate = resolve(path);
  assert.ok(
    candidate === root || candidate.startsWith(`${root}/`),
    `refusing to run an external tool outside the OS temp directory: ${candidate}`,
  );
}

export interface TempDir {
  root: string;
  write(relativePath: string, content: string): string;
  path(relativePath: string): string;
  read(relativePath: string): string;
  cleanup(): void;
}

export function makeTempDir(prefix: string): TempDir {
  const root = mkdtempSync(join(tmpdir(), prefix));
  return {
    root,
    write(relativePath: string, content: string): string {
      const target = join(root, relativePath);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
      return target;
    },
    path(relativePath: string): string {
      return join(root, relativePath);
    },
    read(relativePath: string): string {
      return readFileSync(join(root, relativePath), "utf8");
    },
    cleanup(): void {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

/** A directory with no binaries in it, used to simulate an absent backend on PATH. */
export function makeEmptyPathDir(prefix = "pi-ci-empty-path-"): TempDir {
  return makeTempDir(prefix);
}

export function sha256Text(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function workspaceFor(root: string): WorkspaceIdentity {
  return { id: sha256Text(root), root };
}

/** Runs a command with an argument array, an explicit cwd and no shell; never throws. */
export async function run(command: string, args: readonly string[], cwd: string): Promise<CommandOutcome> {
  assertTempPath(cwd);
  return await new Promise<CommandOutcome>((resolvePromise) => {
    execFile(
      command,
      [...args],
      { cwd, encoding: "utf8", maxBuffer: 8 * 1024 * 1024, env: process.env },
      (error, stdout, stderr) => {
        const code = error === null ? 0 : typeof error.code === "number" ? error.code : null;
        resolvePromise({ code, stdout, stderr });
      },
    );
  });
}

export async function commandAvailable(command: string): Promise<boolean> {
  return await new Promise<boolean>((resolvePromise) => {
    execFile(command, ["--version"], { cwd: tmpdir(), encoding: "utf8" }, (error) =>
      resolvePromise(error === null),
    );
  });
}

export interface GitFixture extends TempDir {
  commit(message: string): Promise<void>;
}

export async function createGitRepo(prefix: string): Promise<GitFixture> {
  const dir = makeTempDir(prefix);
  const git = async (args: readonly string[]): Promise<CommandOutcome> => {
    const result = await run("git", args, dir.root);
    assert.equal(result.code, 0, `git ${args.join(" ")} failed: ${result.stderr}`);
    return result;
  };
  await git(["init", "-q"]);
  dir.write("README.md", "fixture\n");
  await git(["add", "."]);
  await git(["-c", "user.email=fixture@example.test", "-c", "user.name=Fixture", "commit", "-q", "-m", "initial"]);
  return {
    ...dir,
    async commit(message: string): Promise<void> {
      await git(["add", "-A"]);
      await git(["-c", "user.email=fixture@example.test", "-c", "user.name=Fixture", "commit", "-q", "-m", message]);
    },
  };
}

/** Adds a linked worktree next to the repository and returns its path. */
export async function addWorktree(repo: GitFixture, name: string): Promise<string> {
  const path = `${repo.root}-${name}`;
  const result = await run("git", ["worktree", "add", "-q", "-b", name, path], repo.root);
  assert.equal(result.code, 0, `git worktree add failed: ${result.stderr}`);
  assertTempPath(path);
  return path;
}

/** Removes a temporary directory tree this suite created. */
export function removePath(path: string): void {
  assertTempPath(path);
  rmSync(path, { recursive: true, force: true });
}

/** Process command lines that mention the marker, excluding the test runner itself. */
export async function processesMatching(marker: string): Promise<string[]> {
  const result = await new Promise<string>((resolvePromise) => {
    execFile("ps", ["-eo", "pid,command"], { encoding: "utf8" }, (_error, stdout) => resolvePromise(stdout));
  });
  return result
    .split("\n")
    .filter((line) => line.includes(marker) && !line.includes("node --test"));
}

/** Waits briefly for a killed child to disappear, then returns whatever is left. */
export async function noProcessesWithin(marker: string, timeoutMs: number): Promise<string[]> {
  const deadline = Date.now() + timeoutMs;
  let found = await processesMatching(marker);
  while (found.length > 0 && Date.now() < deadline) {
    await delay(50);
    found = await processesMatching(marker);
  }
  return found;
}
