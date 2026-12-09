/**
 * Workspace identity integration (W01): real Git repositories, linked worktrees
 * with the same relative path and different content, detached HEAD, non-Git
 * directories and an absent git binary.
 */

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";

import { createCommandRunner } from "../../../lib/providers/exec.ts";
import { resolveWorkspaceIdentity } from "../../../lib/workspace/identity.ts";
import {
  addWorktree,
  commandAvailable,
  createGitRepo,
  makeEmptyPathDir,
  makeTempDir,
  noProcessesWithin,
  removePath,
  run,
  SKIP_GIT,
  type GitFixture,
  type TempDir,
} from "../providers/support.ts";

const available = await commandAvailable("git");
const skip = available ? false : SKIP_GIT;
const runner = createCommandRunner();

let repo: GitFixture | undefined;
let firstWorktree: string | undefined;
let secondWorktree: string | undefined;
let linkParent: TempDir | undefined;

before(async () => {
  if (!available) {
    return;
  }
  repo = await createGitRepo("pi-ci-identity-");
  firstWorktree = await addWorktree(repo, "alpha");
  secondWorktree = await addWorktree(repo, "beta");
});

after(() => {
  repo?.cleanup();
  if (firstWorktree !== undefined) {
    removePath(firstWorktree);
  }
  if (secondWorktree !== undefined) {
    removePath(secondWorktree);
  }
  linkParent?.cleanup();
});

function fixtureRepo(): GitFixture {
  assert.ok(repo !== undefined, "the git fixture was not created");
  return repo;
}

async function resolve(cwd: string) {
  const outcome = await resolveWorkspaceIdentity({ cwd, runner });
  assert.equal(outcome.status, "resolved", JSON.stringify(outcome));
  assert.ok(outcome.status === "resolved");
  return outcome.workspace;
}

test("the same identity resolves from the root and from a nested directory", { skip }, async () => {
  const fixture = fixtureRepo();
  fixture.write("src/nested/a.ts", "export const a = 1;\n");

  const root = await resolve(fixture.root);
  const nested = await resolve(fixture.path("src/nested"));
  assert.deepEqual(nested, root);
  assert.equal(root.root, realpathSync(fixture.root));
  assert.equal(root.branch, "master");
  assert.match(root.gitCommonDir ?? "", /\.git$/);
  assert.ok((root.head ?? "").length >= 40);
});

test("a symlinked path into the checkout resolves to the same identity", { skip }, async () => {
  const fixture = fixtureRepo();
  linkParent = makeTempDir("pi-ci-identity-link-");
  const link = linkParent.path("repo-link");
  symlinkSync(fixture.root, link);

  const throughLink = await resolve(link);
  const direct = await resolve(fixture.root);
  assert.equal(throughLink.id, direct.id);
  assert.equal(throughLink.root, direct.root);
});

test("two linked worktrees with the same relative path and different content keep distinct identities", { skip }, async () => {
  assert.ok(firstWorktree !== undefined && secondWorktree !== undefined);
  const alpha = firstWorktree;
  const beta = secondWorktree;
  const shared = "src/format.ts";

  const alphaSource = `export function format(): string {\n  return "alpha";\n}\n`;
  const betaSource = `export function format(): string {\n  return "beta";\n}\n`;
  // The same relative path in both dirty worktrees, with different content.
  mkdirSync(dirname(join(alpha, shared)), { recursive: true });
  writeFileSync(join(alpha, shared), alphaSource);
  mkdirSync(dirname(join(beta, shared)), { recursive: true });
  writeFileSync(join(beta, shared), betaSource);

  const alphaIdentity = await resolve(alpha);
  const betaIdentity = await resolve(beta);
  const repoIdentity = await resolve(fixtureRepo().root);

  assert.equal(alphaIdentity.gitCommonDir, repoIdentity.gitCommonDir);
  assert.equal(betaIdentity.gitCommonDir, repoIdentity.gitCommonDir);
  assert.notEqual(alphaIdentity.id, repoIdentity.id);
  assert.notEqual(alphaIdentity.id, betaIdentity.id);
  assert.notEqual(alphaIdentity.root, betaIdentity.root);
  assert.equal(alphaIdentity.root, realpathSync(alpha));
  assert.equal(betaIdentity.root, realpathSync(beta));

  assert.match(readFileSync(join(alpha, shared), "utf8"), /alpha/);
  assert.match(readFileSync(join(beta, shared), "utf8"), /beta/);
});

test("a detached HEAD keeps a working identity and reports its commit", { skip }, async () => {
  assert.ok(firstWorktree !== undefined);
  const detached = await run("git", ["checkout", "-q", "--detach", "HEAD"], firstWorktree);
  assert.equal(detached.code, 0, detached.stderr);

  try {
    const identity = await resolve(firstWorktree);
    assert.equal(identity.branch, undefined);
    assert.ok((identity.head ?? "").length >= 40);
    const repoIdentity = await resolve(fixtureRepo().root);
    assert.equal(identity.head, repoIdentity.head);
    assert.notEqual(identity.id, repoIdentity.id);
  } finally {
    await run("git", ["checkout", "-q", "alpha"], firstWorktree);
  }
});

test("a non-Git directory resolves to its canonical root and a stable id", { skip }, async () => {
  const plain = makeTempDir("pi-ci-plain-");
  try {
    const identity = await resolve(plain.root);
    assert.equal(identity.root, realpathSync(plain.root));
    assert.equal(identity.gitCommonDir, undefined);
    assert.equal(identity.gitDir, undefined);
    assert.equal(identity.id, (await resolve(plain.root)).id);
  } finally {
    plain.cleanup();
  }
});

test("an empty PATH degrades to the directory identity instead of failing", { skip }, async () => {
  const plain = makeTempDir("pi-ci-no-git-");
  const emptyPath = makeEmptyPathDir();
  try {
    plain.write("src/a.ts", "export const a = 1;\n");
    const offlineRunner = createCommandRunner({ baseEnv: { PATH: emptyPath.root } });
    const outcome = await resolveWorkspaceIdentity({ cwd: plain.root, runner: offlineRunner });
    assert.equal(outcome.status, "resolved");
    assert.ok(outcome.status === "resolved");
    assert.equal(outcome.workspace.root, realpathSync(plain.root));
    assert.equal(outcome.workspace.gitCommonDir, undefined);
  } finally {
    plain.cleanup();
    emptyPath.cleanup();
  }
});

test("resolving never changes the process cwd and leaves no process behind", { skip }, async () => {
  const before = process.cwd();
  await resolve(fixtureRepo().path("src"));
  assert.equal(process.cwd(), before);

  const leftovers = await noProcessesWithin(fixtureRepo().root, 1_000);
  assert.deepEqual(leftovers, [], `identity resolution left processes behind: ${leftovers.join(" | ")}`);
});
