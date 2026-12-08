import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createCommandRunner, inheritedEnv } from "../../lib/providers/exec.ts";
import { assertTempPath } from "../retrieval/fixture.ts";
import { HISTORY } from "./corpus/history.ts";

/**
 * Disposable materialization of the pilot fixture, including its scripted git history.
 *
 * Every run gets a fresh copy under the OS temp directory. The guard re-exported here refuses any
 * other path, so a real checkout (and its `.codegraph` directory) is never read, indexed or
 * mutated; only copies this module created are ever touched, and `cleanup()` removes the copy.
 */

export { assertTempPath };

const HERE = dirname(fileURLToPath(import.meta.url));

/** The committed fixture, as plain files. It is test data, not package code. */
export const FIXTURE_DIR = resolve(HERE, "fixtures", "agents-repo");

const GIT_TIMEOUT_MS = 60_000;
const runner = createCommandRunner();

interface GitOutcome {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

async function git(
  cwd: string,
  args: readonly string[],
  env: Readonly<Record<string, string>> = {},
): Promise<GitOutcome> {
  assertTempPath(cwd);
  const result = await runner.run("git", {
    args,
    cwd,
    timeoutMs: GIT_TIMEOUT_MS,
    env: { ...inheritedEnv(), LC_ALL: "C", ...env },
  });
  return {
    code: result.spawnErrorCode === undefined ? result.exitCode : null,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

async function gitOrThrow(
  cwd: string,
  args: readonly string[],
  env: Readonly<Record<string, string>> = {},
): Promise<string> {
  const outcome = await git(cwd, args, env);
  assert.equal(outcome.code, 0, `git ${args.join(" ")} failed in ${cwd}: ${outcome.stderr}`);
  return outcome.stdout;
}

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

/** Fixed identity and fixed dates keep every commit hash the same across runs. */
function commitDate(index: number): string {
  return new Date(Date.UTC(2026, 0, 1 + index, 12, 0, 0)).toISOString();
}

export interface MaterializedFixture {
  readonly root: string;
  /** HEAD of the scripted history; identical for every materialization. */
  readonly fixtureCommit: string;
  cleanup(): void;
}

export async function materializeFixture(): Promise<MaterializedFixture> {
  const root = mkdtempSync(join(tmpdir(), "pi-pilot-fixture-"));
  assertTempPath(root);
  copyTree(FIXTURE_DIR, root);
  await gitOrThrow(root, ["init", "-q"]);

  for (const [index, commit] of HISTORY.entries()) {
    for (const path of commit.absent ?? []) {
      rmSync(join(root, path), { force: true });
    }
    for (const [path, content] of Object.entries(commit.files)) {
      const target = join(root, path);
      mkdirSync(dirname(target), { recursive: true });
      const data = typeof content === "string" ? content : readFileSync(join(FIXTURE_DIR, content.fixture));
      writeFileSync(target, data);
    }
    await gitOrThrow(root, ["add", "-A"]);
    const date = commitDate(index);
    await gitOrThrow(
      root,
      [
        "-c",
        "user.name=Pilot Fixture",
        "-c",
        "user.email=fixture@example.test",
        "commit",
        "-q",
        "-m",
        commit.subject,
      ],
      { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    );
  }

  const fixtureCommit = (await gitOrThrow(root, ["rev-parse", "HEAD"])).trim();
  let cleaned = false;
  return {
    root,
    fixtureCommit,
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
