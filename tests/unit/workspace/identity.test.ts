/**
 * Canonical workspace identity (W01).
 *
 * The identity is a checkout, not a branch: derived from the canonical root and
 * the Git common directory, resolved with one controlled `git rev-parse` call
 * per workspace. Everything else (branch, HEAD) is metadata read from the files
 * Git points at, and never changes the id.
 */

import assert from "node:assert/strict";
import { readFileSync, realpathSync, symlinkSync } from "node:fs";
import { test } from "node:test";

import { commandResult, gitRevParseStdout, makeTempTree, scriptedRunner } from "./support.ts";
import {
  resolveWorkspaceIdentity,
  workspaceIdFor,
  type WorkspaceResolution,
} from "../../../lib/workspace/identity.ts";

function resolved(outcome: WorkspaceResolution) {
  assert.equal(outcome.status, "resolved", JSON.stringify(outcome));
  assert.ok(outcome.status === "resolved");
  return outcome.workspace;
}

function gitRunner(stdout: string, extra: Parameters<typeof commandResult>[0] = {}) {
  return scriptedRunner(() => commandResult({ stdout, ...extra }));
}

test("resolves a Git checkout to its canonical root, common dir and git dir", async () => {
  const tree = makeTempTree();
  try {
    const runner = gitRunner(gitRevParseStdout(tree.root));
    const workspace = resolved(await resolveWorkspaceIdentity({ cwd: tree.root, runner }));

    assert.equal(workspace.root, realpathSync(tree.root));
    assert.equal(workspace.gitCommonDir, `${realpathSync(tree.root)}/.git`);
    assert.equal(workspace.gitDir, `${realpathSync(tree.root)}/.git`);
    assert.equal(workspace.id, workspaceIdFor(workspace.root, workspace.gitCommonDir));
    assert.match(workspace.id, /^[0-9a-f]{64}$/);
  } finally {
    tree.cleanup();
  }
});

test("asks git with an explicit argument array, cwd and no shell", async () => {
  const tree = makeTempTree();
  try {
    const runner = gitRunner(gitRevParseStdout(tree.root));
    await resolveWorkspaceIdentity({ cwd: tree.root, runner });

    assert.equal(runner.calls.length, 1);
    const call = runner.calls[0];
    assert.ok(call !== undefined);
    assert.equal(call.command, "git");
    assert.deepEqual(call.request.args, ["rev-parse", "--show-toplevel", "--git-common-dir", "--git-dir"]);
    assert.equal(call.request.cwd, realpathSync(tree.root));
    assert.equal(call.request.timeoutMs, 5_000);
    assert.equal(call.request.env?.["GIT_OPTIONAL_LOCKS"], "0");
    assert.equal(call.request.env?.["GIT_TERMINAL_PROMPT"], "0");
  } finally {
    tree.cleanup();
  }
});

test("resolves a non-Git directory to its canonical root with no git metadata", async () => {
  const tree = makeTempTree();
  try {
    const runner = scriptedRunner(() => commandResult({ exitCode: 128, stderr: "fatal: not a git repository" }));
    const workspace = resolved(await resolveWorkspaceIdentity({ cwd: tree.root, runner }));

    assert.equal(workspace.root, realpathSync(tree.root));
    assert.equal(workspace.gitCommonDir, undefined);
    assert.equal(workspace.gitDir, undefined);
    assert.equal(workspace.head, undefined);
    assert.equal(workspace.branch, undefined);
    assert.equal(workspace.id, workspaceIdFor(workspace.root));
    assert.notEqual(workspace.id, workspaceIdFor(workspace.root, joinCommon(tree.root)));
  } finally {
    tree.cleanup();
  }
});

function joinCommon(root: string): string {
  return `${root}/.git`;
}

test("treats an absent git binary as a plain directory instead of failing", async () => {
  const tree = makeTempTree();
  try {
    const runner = scriptedRunner(() => commandResult({ exitCode: null, spawnErrorCode: "ENOENT" }));
    const workspace = resolved(await resolveWorkspaceIdentity({ cwd: tree.root, runner }));
    assert.equal(workspace.root, realpathSync(tree.root));
    assert.equal(workspace.gitCommonDir, undefined);
  } finally {
    tree.cleanup();
  }
});

test("two linked worktrees share a common dir but keep distinct identities", async () => {
  const treeA = makeTempTree();
  const treeB = makeTempTree();
  try {
    const common = `${treeA.root}/.git`;
    const runner = scriptedRunner((_command, request) =>
      commandResult({
        stdout: gitRevParseStdout(
          request.cwd,
          common,
          `${common}/worktrees/${request.cwd === treeA.root ? "a" : "b"}`,
        ),
      }),
    );
    const first = resolved(await resolveWorkspaceIdentity({ cwd: treeA.root, runner }));
    const second = resolved(await resolveWorkspaceIdentity({ cwd: treeB.root, runner }));

    assert.equal(first.gitCommonDir, second.gitCommonDir);
    assert.notEqual(first.id, second.id);
    assert.notEqual(first.root, second.root);
  } finally {
    treeA.cleanup();
    treeB.cleanup();
  }
});

test("reads branch and HEAD as metadata that never changes the id", async () => {
  const tree = makeTempTree();
  try {
    const head = "1".repeat(40);
    tree.write(".git/HEAD", "ref: refs/heads/feature/x\n");
    tree.write(`.git/refs/heads/feature/x`, `${head}\n`);

    const runner = gitRunner(gitRevParseStdout(tree.root));
    const workspace = resolved(await resolveWorkspaceIdentity({ cwd: tree.root, runner }));

    assert.equal(workspace.branch, "feature/x");
    assert.equal(workspace.head, head);
    assert.equal(workspace.id, workspaceIdFor(realpathSync(tree.root), realpathSync(`${tree.root}/.git`)));

    tree.write(".git/HEAD", `${"2".repeat(40)}\n`);
    const onOtherBranch = resolved(await resolveWorkspaceIdentity({ cwd: tree.root, runner }));
    assert.equal(onOtherBranch.id, workspace.id);
    assert.equal(onOtherBranch.head, "2".repeat(40));
    assert.equal(onOtherBranch.branch, undefined);
  } finally {
    tree.cleanup();
  }
});

test("handles a detached HEAD without inventing a branch", async () => {
  const tree = makeTempTree();
  try {
    const detached = "abc123".padEnd(40, "0");
    tree.write(".git/HEAD", `${detached}\n`);
    const runner = gitRunner(gitRevParseStdout(tree.root));
    const workspace = resolved(await resolveWorkspaceIdentity({ cwd: tree.root, runner }));

    assert.equal(workspace.head, detached);
    assert.equal(workspace.branch, undefined);
    assert.equal(workspace.root, realpathSync(tree.root));
  } finally {
    tree.cleanup();
  }
});

test("a symlinked cwd resolves to the real checkout, not the link", async () => {
  const tree = makeTempTree();
  const linkParent = makeTempTree();
  try {
    const linkPath = `${linkParent.root}/link`;
    symlinkSync(tree.root, linkPath);
    const runner = gitRunner(gitRevParseStdout(tree.root));

    const throughLink = resolved(await resolveWorkspaceIdentity({ cwd: linkPath, runner }));
    const direct = resolved(await resolveWorkspaceIdentity({ cwd: tree.root, runner }));

    assert.equal(throughLink.root, direct.root);
    assert.equal(throughLink.id, direct.id);
    assert.equal(runner.calls[0]?.request.cwd, realpathSync(tree.root));
  } finally {
    tree.cleanup();
    linkParent.cleanup();
  }
});

test("a timed-out or cancelled git call is reported, never guessed", async () => {
  const tree = makeTempTree();
  try {
    const timedOut = scriptedRunner(() => commandResult({ exitCode: null, timedOut: true }));
    const timeout = await resolveWorkspaceIdentity({ cwd: tree.root, runner: timedOut });
    assert.equal(timeout.status, "unresolved");
    assert.ok(timeout.status === "unresolved");
    assert.equal(timeout.reason, "timeout");

    const aborted = scriptedRunner(() => commandResult({ exitCode: null, cancelled: true }));
    const cancelled = await resolveWorkspaceIdentity({ cwd: tree.root, runner: aborted });
    assert.ok(cancelled.status === "unresolved");
    assert.equal(cancelled.reason, "cancelled");
  } finally {
    tree.cleanup();
  }
});

test("an unresolvable cwd is reported and no process cwd is ever changed", async () => {
  const tree = makeTempTree();
  try {
    const runner = gitRunner(gitRevParseStdout(tree.root));
    const before = process.cwd();
    const missing = await resolveWorkspaceIdentity({ cwd: `${tree.root}/does-not-exist`, runner });
    assert.ok(missing.status === "unresolved");
    assert.equal(missing.reason, "cwd-unresolvable");
    assert.equal(runner.calls.length, 0);
    assert.equal(process.cwd(), before);

    resolved(await resolveWorkspaceIdentity({ cwd: tree.root, runner }));
    assert.equal(process.cwd(), before);
    assert.ok(readFileSync(new URL("./identity.test.ts", import.meta.url), "utf8").length > 0);
  } finally {
    tree.cleanup();
  }
});
