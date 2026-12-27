import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import Value from "typebox/value";

import { createCommandRunner, inheritedEnv } from "../../lib/providers/exec.ts";
import { StatusPayloadSchema } from "../../lib/providers/codegraph-payloads.ts";
import {
  checkCodegraphVersion,
  MIN_CODEGRAPH_VERSION,
  TESTED_CODEGRAPH_VERSION,
} from "../../lib/providers/codegraph-version.ts";
import { canonicalizeCodegraphPathSync } from "../../lib/workspace/codegraph-store.ts";
import { assertTempPath } from "../retrieval/fixture.ts";
import { materializeNonCodeFixture } from "./corpus/non-code/workspace.ts";
import { materializeAutotestFixture } from "./corpus/autotest/workspace.ts";
import { materializeAutotestTddFixture } from "./corpus/autotest-tdd/workspace.ts";
import { materializeHardFixture } from "./corpus/hard/workspace.ts";
import { materializeHeadroomFixture } from "./corpus/headroom/workspace.ts";
import { materializeToolingFixture } from "./corpus/tooling/workspace.ts";
import { ensureRepository, installDependencies } from "../repos/cache.ts";
import { HISTORY } from "./corpus/history.ts";
import type { AgentTask, IndexPreparation, RepositorySource } from "./types.ts";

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
/** Committed corpus assets, such as the patches that plant a defect. */
const CORPUS_DIR = resolve(HERE, "corpus");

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

function copyTree(source: string, target: string, skipRoot?: ReadonlySet<string>): void {
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    if (skipRoot?.has(entry.name) === true) {
      continue;
    }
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

export interface CleanupWorktreeOptions {
  readonly retries?: number;
  readonly retryDelayMs?: number;
  readonly removeSync?: (path: string) => void;
  readonly sleepSync?: (ms: number) => void;
  readonly log?: (message: string) => void;
}

const RETRYABLE_CLEANUP_CODES = new Set(["ENOTEMPTY", "EBUSY"]);
const sleepBuffer = new Int32Array(new SharedArrayBuffer(4));

/**
 * Remove a temp worktree without ever killing a finished run: retry transient
 * ENOTEMPTY/EBUSY (build artefacts still being written under e.g. `target/debug/deps`)
 * with backoff, then log and continue — an uncleaned temp dir is litter, not a failure.
 */
export function cleanupWorktree(root: string, options: CleanupWorktreeOptions = {}): boolean {
  const retries = options.retries ?? 3;
  const baseDelayMs = options.retryDelayMs ?? 100;
  const removeSync = options.removeSync ?? ((path: string): void => rmSync(path, { recursive: true, force: true }));
  const sleepSync =
    options.sleepSync ?? ((ms: number): void => { Atomics.wait(sleepBuffer, 0, 0, ms); });
  const log = options.log ?? ((message: string): void => { console.error(message); });
  for (let attempt = 0; ; attempt += 1) {
    try {
      removeSync(root);
      return !existsSync(root);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== undefined && RETRYABLE_CLEANUP_CODES.has(code) && attempt < retries) {
        sleepSync(baseDelayMs * 2 ** attempt);
        continue;
      }
      log(`workspace cleanup: could not remove ${root} (${code ?? String(error)}); continuing with it left behind`);
      return false;
    }
  }
}

export interface MaterializedFixture {
  readonly root: string;
  /** HEAD of the scripted history; identical for every materialization. */
  readonly fixtureCommit: string;
  cleanup(): void;
}

/**
 * Make a copied repository's history end at its pinned commit (S16).
 *
 * The cached clone carries every ref and object the remote ever published, including commits made
 * after the pinned parent — a cell could read the solution with `git show <later-commit>`. The
 * cell keeps its detached HEAD at the pinned commit and every ancestor of it, but loses the
 * remote, every branch/tag/other ref, all reflogs, and every object unreachable from HEAD, so no
 * later commit (in particular the change a task is graded against) exists inside the cell.
 */
async function isolateHistoryAtPinnedCommit(root: string): Promise<void> {
  const remotes = (await gitOrThrow(root, ["remote"])).trim().split("\n").filter(Boolean);
  for (const remote of remotes) {
    await gitOrThrow(root, ["remote", "remove", remote]);
  }
  const refs = (await gitOrThrow(root, ["for-each-ref", "--format=%(refname)"])).trim().split("\n").filter(Boolean);
  for (const ref of refs) {
    await gitOrThrow(root, ["update-ref", "-d", ref]);
  }
  await gitOrThrow(root, ["reflog", "expire", "--expire=now", "--expire-unreachable=now", "--all"]);
  await gitOrThrow(root, ["gc", "--prune=now", "--quiet"]);
}

/**
 * A cloned repository as a cell workspace.
 *
 * The cache is copied, never handed to a cell: a cell mutates its tree (edits, commits, even a
 * `git clean`), and the cache must survive that unchanged for the next cell. `.git` comes along,
 * because several tasks ask about history — but only up to the pinned commit: see
 * {@link isolateHistoryAtPinnedCommit} (S16, no solution reachable from later commits).
 */
export async function materializeRepository(repo: RepositorySource): Promise<MaterializedFixture> {
  const cached = ensureRepository(repo);
  if (repo.install === true) {
    installDependencies(cached.path);
  }
  const root = mkdtempSync(join(tmpdir(), "pi-pilot-repo-"));
  assertTempPath(root);
  // A cached clone can carry an untracked root `.codegraph` directory from an earlier tool run; a
  // real fresh clone does not, so never seed a cell with another path's (possibly stale) index.
  // Only the repository-root directory is skipped: a tracked nested `.codegraph` belongs to the tree.
  copyTree(cached.path, root, new Set([".codegraph"]));
  await isolateHistoryAtPinnedCommit(root);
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
      cleanupWorktree(root);
    },
  };
}

/**
 * The workspace a task asks for. A task names at most one source; naming two would measure a tree
 * that matches neither its prompt nor its gold.
 */
/**
 * Apply a task's planted defect to a materialized worktree. It is a normal `git apply` of a committed
 * patch, so the defect is real code: the probe can assert where it is, and the agent sees a repository
 * that looks ordinary.
 */
export async function plantDefect(root: string, patch: string): Promise<void> {
  // Existing tasks name a bare file under `corpus/patches`; a corpus that owns its patches can
  // name a corpus-relative path instead (arm autotest uses `autotest/patches/...`).
  const file = patch.includes("/") ? join(CORPUS_DIR, patch) : join(CORPUS_DIR, "patches", patch);
  if (!existsSync(file)) {
    throw new Error(`planted patch not found: ${patch}`);
  }
  await gitOrThrow(root, ["apply", "--verbose", file]);
}

export async function materializeWorkspace(
  task: Pick<AgentTask, "fixture" | "repo"> | undefined,
): Promise<MaterializedFixture> {
  if (task?.repo !== undefined && task.fixture !== undefined) {
    throw new Error(
      `task names both a fixture (${task.fixture}) and a repository (${task.repo.url}); a cell copies one source`,
    );
  }
  if (task?.repo !== undefined) {
    return await materializeRepository(task.repo);
  }
  if (task?.fixture === "non-code") {
    return await materializeNonCodeFixture();
  }
  if (task?.fixture === "autotest") {
    return await materializeAutotestFixture();
  }
  if (task?.fixture === "autotest-tdd") {
    return await materializeAutotestTddFixture();
  }
  if (task?.fixture === "headroom") {
    return await materializeHeadroomFixture();
  }
  if (task?.fixture === "hard") {
    return await materializeHardFixture();
  }
  if (task?.fixture === "tooling") {
    return await materializeToolingFixture();
  }
  return await materializeFixture();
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
      cleanupWorktree(root);
    },
  };
}

/** The CodeGraph CLI the preparation runs; resolved from `PATH`. */
const CODEGRAPH_CLI = "codegraph";

/** The one invocation form an init needs: non-interactive, on the current directory. */
const CODEGRAPH_INIT_ARGS = ["init", "-y", "."] as const;

/** The directory the CLI creates inside an indexed project. */
const CODEGRAPH_DIRECTORY = ".codegraph";

/** Hard bound for one index preparation; a cold index of the fixture takes about a second. */
const INDEX_PREP_TIMEOUT_MS = 120_000;

const INDEX_PREP_HOME_PREFIX = "pi-pilot-codegraph-home-";
const INDEX_PREP_MAX_OUTPUT_BYTES = 64 * 1024;
const MAX_REPORTED_REASON_CHARS = 2_000;

export interface IndexPreparationOptions {
  /** Test seam; the runner uses {@link INDEX_PREP_TIMEOUT_MS}. */
  readonly timeoutMs?: number;
}

function reason(result: { readonly stderr: string; readonly stdout: string }): string {
  const detail = result.stderr.trim().length > 0 ? result.stderr.trim() : result.stdout.trim();
  return detail.slice(0, MAX_REPORTED_REASON_CHARS);
}

/**
 * Builds the CodeGraph index an arm's tools answer from, inside a fresh cell worktree.
 *
 * Before any mutation, `status --json` verifies both the exact worktree root and the running
 * CLI version: an ancestor index is never reused, and an old, unparseable or missing running
 * version fails with the found/required/upgrade guidance instead of initializing. `init -y`
 * then runs with the worktree as cwd, an argument array (never a shell string), a hard timeout,
 * stdin closed and the telemetry opt-out, so an init cannot prompt, hang or write anything home.
 * `HOME` and `TMPDIR` point at a fresh directory inside the OS temp directory that is removed
 * afterwards, so the CLI never reads or writes the user's real home.
 *
 * The worktree must be a copy this module created: `assertTempPath` refuses any other path, so the
 * committed fixture and every other project's `.codegraph` directory are never indexed. Failure is
 * reported as a {@link IndexPreparation.failure} with the measured cost, because a cell that cannot
 * be indexed is an error cell and a runner must not lose the time it spent.
 */
export async function prepareCodegraphIndex(
  worktree: string,
  options: IndexPreparationOptions = {},
): Promise<IndexPreparation> {
  assertTempPath(worktree);
  const home = mkdtempSync(join(tmpdir(), INDEX_PREP_HOME_PREFIX));
  assertTempPath(home);
  const timeoutMs = options.timeoutMs ?? INDEX_PREP_TIMEOUT_MS;
  let ms = 0;
  let cliVersion: string | undefined;
  let builtWithVersion: string | undefined;
  let reindexRecommended: boolean | undefined;
  const diagnostics = () => ({
    minimumVersion: MIN_CODEGRAPH_VERSION,
    testedVersion: TESTED_CODEGRAPH_VERSION,
    ...(cliVersion === undefined ? {} : { cliVersion }),
    ...(builtWithVersion === undefined ? {} : { builtWithVersion }),
    ...(reindexRecommended === undefined ? {} : { reindexRecommended }),
  });
  const failure = (message: string): IndexPreparation => ({ ms, failure: message, ...diagnostics() });

  try {
    const env = {
      ...inheritedEnv(),
      HOME: home,
      TMPDIR: home,
      DO_NOT_TRACK: "1",
      NO_COLOR: "1",
      LC_ALL: "C",
    };
    const runner = createCommandRunner({ baseEnv: env });
    type Step =
      | { readonly ok: true; readonly result: Awaited<ReturnType<typeof runner.run>> }
      | { readonly ok: false; readonly failure: string };
    const run = async (args: readonly string[], verb: string): Promise<Step> => {
      const result = await runner.run(CODEGRAPH_CLI, {
        args,
        cwd: worktree,
        timeoutMs,
        maxOutputBytes: INDEX_PREP_MAX_OUTPUT_BYTES,
      });
      ms += Math.max(0, Math.round(result.durationMs));
      if (result.spawnErrorCode === "ENOENT") {
        return { ok: false, failure: `\`${CODEGRAPH_CLI}\` is not installed or not on PATH` };
      }
      if (result.spawnErrorCode !== undefined) {
        return {
          ok: false,
          failure: `\`${CODEGRAPH_CLI}\` could not be started (${result.spawnErrorCode})`,
        };
      }
      if (result.timedOut) {
        return {
          ok: false,
          failure: `\`${CODEGRAPH_CLI} ${verb}\` did not finish within ${String(timeoutMs)} ms and was stopped`,
        };
      }
      if (result.exitCode !== 0) {
        const detail = reason(result);
        return {
          ok: false,
          failure: `\`${CODEGRAPH_CLI} ${verb}\` exited with ${String(result.exitCode)}${detail.length === 0 ? "" : `: ${detail}`}`,
        };
      }
      return { ok: true, result };
    };

    const statusArgs = ["status", "--json", worktree] as const;
    const before = await run(statusArgs, "status --json");
    if (!before.ok) {
      return failure(before.failure);
    }
    let rawStatus: unknown;
    try {
      rawStatus = JSON.parse(before.result.stdout);
    } catch (error) {
      return failure(`\`${CODEGRAPH_CLI} status --json\` returned invalid JSON: ${String(error)}`);
    }
    if (!Value.Check(StatusPayloadSchema, rawStatus)) {
      return failure(`\`${CODEGRAPH_CLI} status --json\` returned an invalid status payload`);
    }
    const status = rawStatus;
    const expectedRoot = canonicalizeCodegraphPathSync(worktree);
    const claimedRoot = status.projectPath;
    if (claimedRoot === undefined) {
      return failure(
        `\`${CODEGRAPH_CLI} status --json\` omitted projectPath for ${expectedRoot}; refusing to reuse an ancestor index`,
      );
    }
    if (canonicalizeCodegraphPathSync(claimedRoot) !== expectedRoot) {
      return failure(
        `\`${CODEGRAPH_CLI} status --json\` resolved ${claimedRoot} instead of exact worktree root ${expectedRoot}; refusing to reuse an ancestor or foreign index`,
      );
    }
    if (status.index?.builtWithVersion !== undefined) {
      builtWithVersion = status.index.builtWithVersion;
    }
    if (status.index?.reindexRecommended !== undefined) {
      reindexRecommended = status.index.reindexRecommended;
    }
    const versionCheck = checkCodegraphVersion(status.version);
    if (versionCheck.status === "supported" || versionCheck.status === "too-old") {
      cliVersion = versionCheck.version;
    } else if (versionCheck.status === "invalid") {
      cliVersion = versionCheck.found;
    }
    if (versionCheck.status !== "supported") {
      return failure(versionCheck.detail);
    }
    cliVersion = versionCheck.version;

    const init = await run([...CODEGRAPH_INIT_ARGS], "init");
    if (!init.ok) {
      return failure(init.failure);
    }
    if (!existsSync(join(worktree, CODEGRAPH_DIRECTORY))) {
      return failure(
        `\`${CODEGRAPH_CLI} init\` reported success but created no ${CODEGRAPH_DIRECTORY} directory in ${worktree}`,
      );
    }

    // Observe index diagnostics after init when the CLI can report them. Unreadable best-effort
    // status leaves the created index and prior diagnostics intact, but an explicit unsupported
    // running version is authoritative and must not be reported as success.
    const after = await run(statusArgs, "status --json");
    if (after.ok) {
      try {
        const parsedAfter: unknown = JSON.parse(after.result.stdout);
        if (Value.Check(StatusPayloadSchema, parsedAfter)) {
          const afterStatus = parsedAfter;
          if (afterStatus.index?.builtWithVersion !== undefined) {
            builtWithVersion = afterStatus.index.builtWithVersion;
          }
          if (afterStatus.index?.reindexRecommended !== undefined) {
            reindexRecommended = afterStatus.index.reindexRecommended;
          }
          if (afterStatus.version !== undefined) {
            const afterCheck = checkCodegraphVersion(afterStatus.version);
            if (afterCheck.status === "supported" || afterCheck.status === "too-old") {
              cliVersion = afterCheck.version;
            } else if (afterCheck.status === "invalid") {
              cliVersion = afterCheck.found;
            }
            if (afterCheck.status !== "supported") {
              return failure(afterCheck.detail);
            }
            cliVersion = afterCheck.version;
          }
        }
      } catch {
        // Diagnostics stay absent when the post-init status is unreadable.
      }
    }
    return { ms, ...diagnostics() };
  } finally {
    cleanupWorktree(home);
  }
}
