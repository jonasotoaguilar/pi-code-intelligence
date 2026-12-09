import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";

import { DEFAULT_CONFIG, type Config } from "../../../../contracts/config.ts";
import type { CommandRequest, CommandResult } from "../../../../contracts/ports.ts";
import { openRecallRuntime } from "../../../../lib/pi/recall/runtime.ts";
import { workspaceIdFor } from "../../../../lib/workspace/identity.ts";
import { commandResult, scriptedRunner } from "../../workspace/support.ts";
import { sessionDirectory } from "../../../../lib/context/recall/session-store.ts";

const roots: string[] = [];

async function agentDir(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "pi-recall-runtime-"));
  roots.push(root);
  return root;
}

after(async () => {
  for (const root of roots) {
    await rm(root, { recursive: true, force: true });
  }
});

function config(overrides: Partial<Config["output"]> = {}): Config {
  return {
    ...structuredClone(DEFAULT_CONFIG),
    output: { ...DEFAULT_CONFIG.output, ...overrides },
  } as Config;
}

const fixedRandom = (seed: number) => () => Uint8Array.of(seed, seed + 1, seed + 2, seed + 3);

type Runner = (command: string, request: CommandRequest) => CommandResult | Promise<CommandResult>;

async function open(
  dir: string,
  options: {
    sessionId?: string;
    retainRaw?: boolean;
    random?: () => Uint8Array;
    cwd?: string;
    runner?: Runner;
  } = {},
) {
  return await openRecallRuntime({
    agentDir: dir,
    cwd: options.cwd ?? join(dir, "project"),
    sessionId: options.sessionId ?? "session-a",
    branchId: "branch-1",
    config: config(options.retainRaw === true ? { retainRaw: true } : {}),
    random: options.random ?? fixedRandom(3),
    ...(options.runner === undefined ? {} : { runner: scriptedRunner(options.runner) }),
  });
}

describe("openRecallRuntime", () => {
  test("opens a store under the agent directory and records workspace and session provenance", async () => {
    const dir = await agentDir();
    const opened = await open(dir);
    assert.equal(opened.status, "opened");
    if (opened.status !== "opened") return;

    const { runtime } = opened;
    assert.equal(runtime.paths.root, join(dir, "code-intelligence", "recall"));
    assert.equal((await stat(runtime.paths.database)).isFile(), true);
    assert.equal((await stat(sessionDirectory(runtime.paths.sessions, runtime.scope))).isDirectory(), true);

    const workspace = runtime.storage.workspaces.byRoot(join(dir, "project"));
    assert.equal(workspace.status, "found");
    if (workspace.status === "found") {
      assert.equal(workspace.value.id, runtime.scope.workspaceId);
    }
    const session = runtime.storage.sessions.get({
      workspaceId: runtime.scope.workspaceId,
      sessionId: runtime.scope.sessionId,
      branchId: runtime.scope.branchId,
    });
    assert.equal(session.status, "found");

    runtime.close();
  });

  test("captures and recalls through the opened runtime", async () => {
    const dir = await agentDir();
    const opened = await open(dir);
    assert.equal(opened.status, "opened");
    if (opened.status !== "opened") return;
    const { runtime } = opened;

    const captured = runtime.service.capture({
      branchId: "branch-1",
      callId: "call-1",
      toolName: "bash",
      command: "seq 1 3",
      outputText: "1\n2\n3\n",
      exitCode: 0,
      captureLevel: "host-received",
      completeness: "complete",
    });
    assert.equal(captured.status, "captured");

    const recalled = runtime.service.recall({ id: captured.id });
    assert.equal(recalled.status, "found");
    if (recalled.status !== "found") return;
    assert.equal(recalled.record.command, "seq 1 3");
    assert.deepEqual(recalled.lines, [
      { number: 1, text: "1" },
      { number: 2, text: "2" },
      { number: 3, text: "3" },
    ]);

    runtime.close();
  });

  test("a second runtime for the same session sees the retained raw bytes when retention is on", async () => {
    const dir = await agentDir();
    const first = await open(dir, { retainRaw: true, random: fixedRandom(11) });
    assert.equal(first.status, "opened");
    if (first.status !== "opened") return;
    const captured = first.runtime.service.capture({
      branchId: "branch-1",
      callId: "call-retained",
      toolName: "bash",
      command: "seq 1 2",
      outputText: "1\n2\n",
      exitCode: 0,
      captureLevel: "host-received",
      completeness: "complete",
    });
    assert.equal(captured.status, "captured");
    first.runtime.close();

    const second = await open(dir, { retainRaw: true });
    assert.equal(second.status, "opened");
    if (second.status !== "opened") return;
    const recalled = second.runtime.service.recall({ id: captured.id });
    assert.equal(recalled.status, "found");
    second.runtime.close();
  });

  test("with retention off, the bytes of a closed session are gone while the row reports expired", async () => {
    const dir = await agentDir();
    const first = await open(dir, { random: fixedRandom(21) });
    assert.equal(first.status, "opened");
    if (first.status !== "opened") return;
    const captured = first.runtime.service.capture({
      branchId: "branch-1",
      callId: "call-ephemeral",
      toolName: "bash",
      command: "seq 1 2",
      outputText: "1\n2\n",
      exitCode: 0,
      captureLevel: "host-received",
      completeness: "complete",
    });
    assert.equal(captured.status, "captured");
    first.runtime.close();
    assert.equal(await exists(sessionDirectory(first.runtime.paths.sessions, first.runtime.scope)), false);

    const second = await open(dir);
    assert.equal(second.status, "opened");
    if (second.status !== "opened") return;
    assert.equal(second.runtime.service.recall({ id: captured.id }).status, "expired");
    second.runtime.close();
  });

  test("the same recall id in another session is denied", async () => {
    const dir = await agentDir();
    const first = await open(dir, { sessionId: "session-a", random: fixedRandom(31) });
    const second = await open(dir, { sessionId: "session-b", random: fixedRandom(41) });
    assert.equal(first.status, "opened");
    assert.equal(second.status, "opened");
    if (first.status !== "opened" || second.status !== "opened") return;

    const captured = first.runtime.service.capture({
      branchId: "branch-1",
      callId: "call-cross",
      toolName: "bash",
      command: "echo hi",
      outputText: "hi\n",
      exitCode: 0,
      captureLevel: "host-received",
      completeness: "complete",
    });
    assert.equal(captured.status, "captured");

    assert.equal(second.runtime.service.recall({ id: captured.id }).status, "denied");
    first.runtime.close();
    second.runtime.close();
  });

  test("reports unavailable instead of throwing when the store cannot be created", async () => {
    const dir = await agentDir();
    // A file where the store directory must go.
    await writeFile(join(dir, "code-intelligence"), "not a directory", "utf8");

    const opened = await open(dir);

    assert.equal(opened.status, "unavailable");
    if (opened.status === "unavailable") {
      assert.match(opened.reason, /open|directory|failed/);
    }
  });

  test("sweeps a leftover session directory of a dead process on the next open", async () => {
    const dir = await agentDir();
    const stale = await open(dir, { sessionId: "session-crashed" });
    assert.equal(stale.status, "opened");
    if (stale.status !== "opened") return;
    const crashedDirectory = sessionDirectory(stale.runtime.paths.sessions, stale.runtime.scope);
    // Simulate a crash: no purge, and an old marker.
    const { utimes } = await import("node:fs/promises");
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    await utimes(join(crashedDirectory, "session.json"), old, old);
    stale.runtime.storage.close();

    const next = await open(dir, { sessionId: "session-fresh" });
    assert.equal(next.status, "opened");
    if (next.status !== "opened") return;

    assert.equal(next.runtime.report.sweep.deletedSessions, 1);
    assert.equal(await exists(crashedDirectory), false);
    next.runtime.close();
  });

  test("closing twice is harmless", async () => {
    const dir = await agentDir();
    const opened = await open(dir);
    assert.equal(opened.status, "opened");
    if (opened.status !== "opened") return;
    opened.runtime.close();
    opened.runtime.close();
  });
});

describe("workspace identity", () => {
  test("the workspace id is the canonical checkout identity, not an ad-hoc cwd hash", async () => {
    const dir = await agentDir();
    const project = join(dir, "project");
    await mkdir(project, { recursive: true });
    const commonDir = join(dir, "git-common");
    const opened = await open(dir, {
      cwd: project,
      runner: (command) =>
        command === "git"
          ? commandResult({ stdout: `${project}\n${commonDir}\n${join(dir, "git-dir")}\n` })
          : commandResult({ exitCode: 1 }),
    });
    assert.equal(opened.status, "opened");
    if (opened.status !== "opened") return;

    assert.equal(opened.runtime.scope.workspaceId, workspaceIdFor(project, commonDir));
    const record = opened.runtime.storage.workspaces.byId(opened.runtime.scope.workspaceId);
    assert.equal(record.status, "found");
    if (record.status === "found") {
      assert.equal(record.value.root, project);
      assert.equal(record.value.gitCommonDir, commonDir);
    }
    opened.runtime.close();
  });

  test("two linked worktrees are two workspaces even with identical content", async () => {
    const dir = await agentDir();
    const first = join(dir, "alpha");
    const second = join(dir, "beta");
    const commonDir = join(dir, "git-common");
    await mkdir(first, { recursive: true });
    await mkdir(second, { recursive: true });
    for (const path of [first, second]) {
      await writeFile(join(path, "session.ts"), "export const a = 1;\n", "utf8");
    }
    const runnerFor = (root: string): Runner => (command) =>
      command === "git"
        ? commandResult({ stdout: `${root}\n${commonDir}\n${join(dir, "git-dir")}\n` })
        : commandResult({ exitCode: 1 });

    const alpha = await open(dir, { cwd: first, sessionId: "session-alpha", runner: runnerFor(first) });
    const beta = await open(dir, { cwd: second, sessionId: "session-beta", runner: runnerFor(second) });
    assert.equal(alpha.status, "opened");
    assert.equal(beta.status, "opened");
    if (alpha.status !== "opened" || beta.status !== "opened") return;

    assert.equal(alpha.runtime.scope.workspaceId, workspaceIdFor(first, commonDir));
    assert.equal(beta.runtime.scope.workspaceId, workspaceIdFor(second, commonDir));
    assert.notEqual(alpha.runtime.scope.workspaceId, beta.runtime.scope.workspaceId);
    alpha.runtime.close();
    beta.runtime.close();
  });

  test("a root keeps the id it already owns when Git becomes available later", async () => {
    const dir = await agentDir();
    const project = join(dir, "project");
    await mkdir(project, { recursive: true });

    const first = await open(dir, {
      cwd: project,
      sessionId: "session-plain",
      runner: (command) => (command === "git" ? commandResult({ exitCode: 128 }) : commandResult({ exitCode: 1 })),
    });
    assert.equal(first.status, "opened");
    if (first.status !== "opened") return;
    const plainId = first.runtime.scope.workspaceId;
    assert.equal(plainId, workspaceIdFor(project));
    first.runtime.close();

    const commonDir = join(dir, "git-common");
    const second = await open(dir, {
      cwd: project,
      sessionId: "session-git",
      runner: (command) =>
        command === "git"
          ? commandResult({ stdout: `${project}\n${commonDir}\n${join(dir, "git-dir")}\n` })
          : commandResult({ exitCode: 1 }),
    });
    assert.equal(second.status, "opened");
    if (second.status !== "opened") return;
    assert.equal(second.runtime.scope.workspaceId, plainId, "the stored root keeps its identity");
    second.runtime.close();
  });

  test("outside a Git repository the identity is still the canonical directory", async () => {
    const dir = await agentDir();
    const project = join(dir, "project");
    await mkdir(project, { recursive: true });
    const opened = await open(dir, {
      cwd: project,
      runner: (command) => (command === "git" ? commandResult({ exitCode: 128, stderr: "not a git repository" }) : commandResult({ exitCode: 1 })),
    });
    assert.equal(opened.status, "opened");
    if (opened.status !== "opened") return;
    assert.equal(opened.runtime.scope.workspaceId, workspaceIdFor(project));
    opened.runtime.close();
  });
});

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}
