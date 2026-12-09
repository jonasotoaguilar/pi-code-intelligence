import { createHash } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, basename } from "node:path";
import { fileURLToPath } from "node:url";

import { assertTempPath, fixtureFileList, materializeFixture, run, type Materialized } from "../retrieval/fixture.ts";

/**
 * Disposable materialization of the non-code fixture, plus the mutations its checks need.
 *
 * Every measurement runs on a copy this module created under the OS temp directory: the committed
 * tree is read-only test data, and `assertTempPath` refuses any other path, so no real checkout is
 * indexed or edited. Each copy is removed by `cleanup()`, including a second worktree.
 */

const HERE = dirname(fileURLToPath(import.meta.url));

/** The committed non-code corpus. It is test data, not package code. */
const NON_CODE_FIXTURE_DIR = resolve(HERE, "..", "fixtures", "non-code-repo");

export function materializeNonCodeFixture(): Promise<Materialized> {
  return materializeFixture("pi-non-code-", NON_CODE_FIXTURE_DIR);
}

/** Stable hash of the committed corpus, so a report names the exact bytes it scored against. */
export function fixtureDigest(): string {
  const hash = createHash("sha256");
  for (const relativePath of fixtureFileList(NON_CODE_FIXTURE_DIR)) {
    hash.update(relativePath);
    hash.update("\u0000");
    hash.update(readFileSync(join(NON_CODE_FIXTURE_DIR, relativePath)));
    hash.update("\u0000");
  }
  return hash.digest("hex");
}

/** Every committed file, sorted; the gold test checks every gold path against this list. */
export function fixtureFiles(): string[] {
  return fixtureFileList(NON_CODE_FIXTURE_DIR);
}

/** Current bytes of one committed fixture file, split into lines. */
export function fixtureLines(relativePath: string): string[] {
  return readFileSync(join(NON_CODE_FIXTURE_DIR, relativePath), "utf8").split("\n");
}

/** Exact bytes of an inclusive line range of the committed fixture. */
export function fixtureRangeBytes(relativePath: string, startLine: number, endLine: number): string {
  return fixtureLines(relativePath).slice(startLine - 1, endLine).join("\n");
}

/** Indexes a copy with CodeGraph, returning what happened instead of throwing on a CLI problem. */
export async function indexCopy(root: string): Promise<{ readonly indexed: boolean; readonly note: string }> {
  assertTempPath(root);
  const initialised = await run("codegraph", ["init", "-y", root], root);
  if (initialised.code !== 0) {
    return {
      indexed: false,
      note: `codegraph init exit ${String(initialised.code)}: ${initialised.stderr.split("\n")[0] ?? ""}`,
    };
  }
  const status = await run("codegraph", ["status", "--json", root], root);
  if (status.code !== 0) {
    return {
      indexed: false,
      note: `codegraph status exit ${String(status.code)}: ${status.stderr.split("\n")[0] ?? ""}`,
    };
  }
  let initialized = false;
  try {
    initialized = (JSON.parse(status.stdout) as { initialized?: boolean }).initialized === true;
  } catch {
    return { indexed: false, note: "codegraph status returned invalid JSON" };
  }
  return { indexed: initialized, note: initialized ? "indexed" : "the copy reported no index" };
}

/** Writes one file inside a copy this module created. */
export function writeInCopy(root: string, relativePath: string, content: string): void {
  assertTempPath(root);
  writeFileSync(join(root, relativePath), content);
}

/** Deletes one file inside a copy this module created. */
export function deleteInCopy(root: string, relativePath: string): void {
  assertTempPath(root);
  rmSync(join(root, relativePath), { force: true });
}

/** Renames one file inside a copy this module created. */
export function renameInCopy(root: string, from: string, to: string): void {
  assertTempPath(root);
  renameSync(join(root, from), join(root, to));
}

/** Commits everything in a copy this module created. */
export async function commitInCopy(root: string, message: string): Promise<void> {
  assertTempPath(root);
  const committed = await run(
    "git",
    ["-c", "user.email=fixture@example.test", "-c", "user.name=Fixture", "commit", "-q", "-am", message],
    root,
  );
  if (committed.code !== 0) {
    throw new Error(`git commit failed in ${root}: ${committed.stderr}`);
  }
}

/**
 * Adds a second git worktree of the same repository beside the copy, so two checkouts hold
 * different content at the same workspace-relative path. The worktree is a temp path and is
 * removed by `removeCopyPath`.
 */
export async function addWorktree(copy: Materialized, branch: string): Promise<string> {
  assertTempPath(copy.root);
  const target = join(dirname(copy.root), `${basename(copy.root)}-${branch}`);
  const added = await run("git", ["worktree", "add", "-q", "-b", branch, target, "HEAD"], copy.root);
  if (added.code !== 0) {
    throw new Error(`git worktree add failed: ${added.stderr}`);
  }
  assertTempPath(target);
  return target;
}

/** Removes a temp path this module created. */
export function removeCopyPath(target: string): void {
  assertTempPath(target);
  rmSync(target, { recursive: true, force: true });
}
