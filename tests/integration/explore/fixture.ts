/**
 * Disposable fixtures for the real-host `explore` suite.
 *
 * Every fixture lives under the OS temp directory, contains its own git repository, its own
 * `.codegraph` index and removes itself. The guard below refuses any other path, so a real
 * checkout's `.codegraph` directory (several belong to the user's other projects) is never read,
 * indexed or mutated.
 */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

export const SKIP_PI = "the installed `pi` binary cannot run (pi --version failed)";
export const SKIP_GIT = "git is not installed on PATH";
export const SKIP_RG = "ripgrep is not installed on PATH";
export const SKIP_CODEGRAPH =
  "codegraph CLI not found on PATH: install it (npm i -g @colbymchenry/codegraph) to run the explore host cases";

export interface FixtureFile {
  readonly relativePath: string;
  readonly content: string;
}

/** The refresh flow the flow question is asked about: implementation, caller, interface, test. */
export const FLOW_FILES: readonly FixtureFile[] = [
  {
    relativePath: "src/session.ts",
    content: [
      "export interface SessionState {",
      "  id: string;",
      "  expiresAt: number;",
      "}",
      "",
      "export function validateSession(state: SessionState): boolean {",
      "  return state.expiresAt > Date.now();",
      "}",
      "",
      "export function refreshSession(state: SessionState): SessionState {",
      "  return { ...state, expiresAt: Date.now() + 60_000 };",
      "}",
      "",
    ].join("\n"),
  },
  {
    relativePath: "src/middleware.ts",
    content: [
      'import { refreshSession, type SessionState } from "./session.ts";',
      "",
      "export function requireSession(state: SessionState): SessionState {",
      "  return refreshSession(state);",
      "}",
      "",
    ].join("\n"),
  },
  {
    relativePath: "tests/session.test.ts",
    content: [
      'import { refreshSession } from "../src/session.ts";',
      "",
      "export function testRefresh(): void {",
      '  refreshSession({ id: "a", expiresAt: 0 });',
      "}",
      "",
    ].join("\n"),
  },
  {
    relativePath: "src/config.ts",
    content: ['export const ROUTING_CONFIG = "x-service/1.2";', ""].join("\n"),
  },
  {
    // A configuration literal is not a symbol: no structural query can find it, so only the
    // text path produces this evidence.
    relativePath: "config/routing.json",
    content: ['{', '  "protocol": "svc-frame/9.4",', '  "retries": 3', '}', ""].join("\n"),
  },
];

export function assertTempPath(path: string): void {
  const root = resolve(tmpdir());
  const candidate = resolve(path);
  assert.ok(
    candidate === root || candidate.startsWith(`${root}/`),
    `refusing to touch a path outside the OS temp directory: ${candidate}`,
  );
}

export interface CommandOutcome {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly durationMs: number;
}

export async function run(command: string, args: readonly string[], cwd: string): Promise<CommandOutcome> {
  assertTempPath(cwd);
  return await new Promise<CommandOutcome>((resolvePromise) => {
    const started = Date.now();
    execFile(
      command,
      [...args],
      { cwd, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, env: process.env, timeout: 120_000 },
      (error, stdout, stderr) => {
        const code = error === null ? 0 : typeof error.code === "number" ? error.code : null;
        resolvePromise({ code, stdout, stderr, durationMs: Date.now() - started });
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

export interface Fixture {
  readonly root: string;
  path(relativePath: string): string;
  read(relativePath: string): string;
  write(relativePath: string, content: string): void;
  /** Runs `codegraph init` in this checkout; the only automatic write in the suite. */
  index(): Promise<void>;
  cleanup(): void;
}

function makeFixtureRoot(prefix: string): Fixture {
  const root = mkdtempSync(join(tmpdir(), prefix));
  return {
    root,
    path(relativePath: string): string {
      return join(root, relativePath);
    },
    read(relativePath: string): string {
      return readFileSync(join(root, relativePath), "utf8");
    },
    write(relativePath: string, content: string): void {
      const target = join(root, relativePath);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
    },
    async index(): Promise<void> {
      const initialised = await run("codegraph", ["init", "-y", root], root);
      assert.equal(
        initialised.code,
        0,
        `codegraph init failed in ${root}: ${initialised.stdout}${initialised.stderr}`,
      );
      const status = await run("codegraph", ["status", "--json", root], root);
      assert.equal(status.code, 0, `codegraph status failed in ${root}: ${status.stderr}`);
      assert.equal(JSON.parse(status.stdout).initialized, true, "the fixture index was not created");
    },
    cleanup(): void {
      assertTempPath(root);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

/** A git checkout with the flow files committed, so the identity has a real root and common dir. */
export async function createGitFixture(prefix = "pi-explore-host-"): Promise<Fixture & { commitAll(message: string): Promise<void> }> {
  const fixture = makeFixtureRoot(prefix);
  for (const file of FLOW_FILES) {
    fixture.write(file.relativePath, file.content);
  }
  fixture.write("package.json", JSON.stringify({ name: "explore-fixture", type: "module" }, null, 2));
  const git = async (args: readonly string[]): Promise<void> => {
    const outcome = await run("git", args, fixture.root);
    assert.equal(outcome.code, 0, `git ${args.join(" ")} failed: ${outcome.stderr}`);
  };
  await git(["init", "-q"]);
  await git(["add", "-A"]);
  await git([
    "-c",
    "user.email=fixture@example.test",
    "-c",
    "user.name=Fixture",
    "commit",
    "-q",
    "-m",
    "initial",
  ]);
  return {
    ...fixture,
    async commitAll(message: string): Promise<void> {
      await git(["add", "-A"]);
      await git(["-c", "user.email=fixture@example.test", "-c", "user.name=Fixture", "commit", "-q", "-m", message]);
    },
  };
}

/** Adds a linked worktree nested inside the main checkout (under `.worktrees/`). */
export async function addNestedFixtureWorktree(repository: Fixture, name: string): Promise<Fixture> {
  const parent = join(repository.root, ".worktrees");
  assertTempPath(parent);
  mkdirSync(parent, { recursive: true });
  const path = join(parent, name);
  assertTempPath(path);
  const outcome = await run("git", ["worktree", "add", "-q", "-b", `nested-${name}`, path], repository.root);
  assert.equal(outcome.code, 0, `git worktree add failed: ${outcome.stderr}`);
  return makeFixtureRootFrom(path);
}

/** Adds a second checkout of the same repository next to it. */
export async function addFixtureWorktree(repository: Fixture, name: string): Promise<Fixture> {
  const path = `${repository.root}-${name}`;
  assertTempPath(path);
  const outcome = await run("git", ["worktree", "add", "-q", "-b", name, path], repository.root);
  assert.equal(outcome.code, 0, `git worktree add failed: ${outcome.stderr}`);
  const fixture = makeFixtureRootFrom(path);
  return fixture;
}

function makeFixtureRootFrom(root: string): Fixture {
  assertTempPath(root);
  return {
    root,
    path: (relativePath: string) => join(root, relativePath),
    read: (relativePath: string) => readFileSync(join(root, relativePath), "utf8"),
    write(relativePath: string, content: string): void {
      const target = join(root, relativePath);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
    },
    async index(): Promise<void> {
      const initialised = await run("codegraph", ["init", "-y", root], root);
      assert.equal(initialised.code, 0, `codegraph init failed in ${root}: ${initialised.stderr}`);
    },
    cleanup(): void {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

/**
 * `PATH` without the directory that holds a binary. Returns the filtered value and what it
 * removed, so a test can prove the backend really is absent while `rg` and `git` still resolve.
 */
export function pathWithout(binary: string): { path: string; removed: readonly string[] } {
  const entries = (process.env["PATH"] ?? "").split(":").filter((entry) => entry.length > 0);
  const removed: string[] = [];
  const kept: string[] = [];
  for (const entry of entries) {
    if (existsSync(join(entry, binary))) {
      removed.push(entry);
    } else {
      kept.push(entry);
    }
  }
  return { path: kept.join(":"), removed };
}

/** Waits briefly for a killed child to disappear, then returns whatever is left. */
export async function noProcessesWithin(marker: string, timeoutMs: number): Promise<string[]> {
  const deadline = Date.now() + timeoutMs;
  let left = await processesMatching(marker);
  while (left.length > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    left = await processesMatching(marker);
  }
  return left;
}

/** Command lines of processes still running for this fixture root. */
export async function processesMatching(marker: string): Promise<string[]> {
  const outcome = await new Promise<string>((resolvePromise) => {
    execFile("ps", ["-eo", "pid,command"], { encoding: "utf8" }, (_error, stdout) => resolvePromise(stdout));
  });
  return outcome
    .split("\n")
    .filter((line) => line.includes(marker) && !line.includes("node --test") && !line.includes("codegraph status --json ."));
}
