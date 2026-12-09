import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createCommandRunner } from "../../lib/providers/exec.ts";

/**
 * Disposable materialization of the committed fixture repository.
 *
 * Every measurement runs on a fresh copy under the OS temp directory. The guard below refuses
 * any other path, so a real checkout's `.codegraph` directory (several belong to the user's
 * other projects) is never read, indexed or mutated: only copies this module created are ever
 * indexed, and `cleanup()` removes the copy the object owns.
 */

const HERE = dirname(fileURLToPath(import.meta.url));

/** The committed fixture, as plain files. It is test data, not package code. */
export const FIXTURE_DIR = resolve(HERE, "..", "fixtures", "retrieval-repo");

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

const runner = createCommandRunner();

/**
 * Runs one bounded child process inside a temp path; no shell, explicit cwd, closed stdin and an
 * explicit timeout. `LC_ALL=C` keeps tool output locale-independent.
 */
export async function run(
  command: string,
  args: readonly string[],
  cwd: string,
  env: Readonly<Record<string, string>> = { LC_ALL: "C" },
): Promise<CommandOutcome> {
  assertTempPath(cwd);
  const result = await runner.run(command, { args, cwd, timeoutMs: 120_000, env });
  return {
    code: result.spawnErrorCode === undefined ? result.exitCode : null,
    stdout: result.stdout,
    stderr: result.spawnErrorCode === undefined ? result.stderr : `${command}: ${result.spawnErrorCode}`,
    durationMs: Math.round(result.durationMs),
  };
}

/** Copies the committed fixture tree; every relative path is preserved exactly. */
function copyTree(source: string, target: string): void {
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = join(source, entry.name);
    const to = join(target, entry.name);
    if (entry.isDirectory()) {
      mkdirSync(to, { recursive: true });
      copyTree(from, to);
      continue;
    }
    if (entry.isFile()) {
      writeFileSync(to, readFileSync(from));
    }
  }
}

export interface Materialized {
  readonly root: string;
  /** Absolute path of one fixture file. */
  path(relativePath: string): string;
  read(relativePath: string): string;
  /** Indexes this copy with CodeGraph; only ever called on a path this module created. */
  index(): Promise<void>;
  /** Deletes this copy; safe to call twice. */
  cleanup(): void;
}

async function git(cwd: string, args: readonly string[]): Promise<void> {
  const outcome = await run("git", args, cwd);
  assert.equal(outcome.code, 0, `git ${args.join(" ")} failed in the fixture copy: ${outcome.stderr}`);
}

/**
 * Creates a fresh copy of a committed fixture, commits it as a repository and hands it back. The
 * copy starts without an index, so the first `explore` call is the cold stratum. `source` defaults
 * to the Stage A fixture; another benchmark passes its own committed tree.
 */
export async function materializeFixture(
  prefix = "pi-t8-fixture-",
  source = FIXTURE_DIR,
): Promise<Materialized> {
  const root = mkdtempSync(join(tmpdir(), prefix));
  assertTempPath(root);
  copyTree(source, root);
  await git(root, ["init", "-q"]);
  await git(root, ["add", "-A"]);
  await git(root, [
    "-c",
    "user.email=fixture@example.test",
    "-c",
    "user.name=Fixture",
    "commit",
    "-q",
    "-m",
    "fixture",
  ]);

  let cleaned = false;
  return {
    root,
    path: (relativePath: string) => join(root, relativePath),
    read: (relativePath: string) => readFileSync(join(root, relativePath), "utf8"),
    async index(): Promise<void> {
      const initialised = await run("codegraph", ["init", "-y", root], root);
      assert.equal(initialised.code, 0, `codegraph init failed in ${root}: ${initialised.stderr}`);
      const status = await run("codegraph", ["status", "--json", root], root);
      assert.equal(status.code, 0, `codegraph status failed in ${root}: ${status.stderr}`);
      assert.equal(
        (JSON.parse(status.stdout) as { initialized?: boolean }).initialized,
        true,
        "the fixture copy was not indexed",
      );
    },
    cleanup(): void {
      if (cleaned) {
        return;
      }
      cleaned = true;
      assertTempPath(root);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

/** Recursively lists a fixture's relative file paths, ignoring nothing. */
export function fixtureFileList(directory = FIXTURE_DIR): string[] {
  const files: string[] = [];
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const next = join(current, entry.name);
      if (entry.isDirectory()) {
        walk(next);
        continue;
      }
      if (entry.isFile()) {
        files.push(relative(directory, next).split("\\").join("/"));
      }
    }
  };
  walk(directory);
  return files.sort();
}

export function fixtureFileSize(relativePath: string): number {
  return statSync(join(FIXTURE_DIR, relativePath)).size;
}
