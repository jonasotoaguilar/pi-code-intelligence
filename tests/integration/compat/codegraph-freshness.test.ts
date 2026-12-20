/**
 * Real CodeGraph 1.6.7 freshness acceptance (T1 S1–S4): temp git repo +
 * linked worktree + unrelated repo, two keeper sessions (parent/child), edits
 * drained by the official per-root daemon watcher, and searches that see the
 * fresh symbol from both directions. Skipped only when the installed
 * `codegraph` is missing or not exactly the audited 1.6.7 — never faked.
 * No benchmark or model calls; cleanup closes only our own proxy children and
 * removes only the temp scratch this test created (the official daemons
 * idle-exit on their own; their pids are never signalled).
 */

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import type { RequestContext, WorkspaceIdentity } from "../../../contracts/workspace.ts";
import { createCodegraphProvider } from "../../../lib/providers/codegraph.ts";
import { CodegraphKeeperRegistry } from "../../../lib/providers/codegraph-keeper.ts";
import { createCommandRunner } from "../../../lib/providers/exec.ts";
import { CODEGRAPH_STORE_ENV } from "../../../lib/workspace/codegraph-store.ts";
import { resolveWorkspaceIdentity } from "../../../lib/workspace/identity.ts";

const versionProbe = spawnSync("codegraph", ["--version"], { encoding: "utf8" });
const installedVersion = versionProbe.status === 0 ? (versionProbe.stdout ?? "").trim() : undefined;
const probeErrorCode = (versionProbe.error as NodeJS.ErrnoException | undefined)?.code;
const skipReason =
  probeErrorCode === "ENOENT" || versionProbe.status !== 0
    ? `codegraph binary unavailable on this host (${String(probeErrorCode ?? versionProbe.status)})`
    : installedVersion !== "1.6.7"
      ? `installed codegraph is ${installedVersion ?? "unknown"}, not the audited 1.6.7`
      : undefined;

function git(cwd: string, args: readonly string[]): void {
  execFileSync("git", [...args], { cwd, stdio: "pipe" });
}

function ctxFor(workspace: WorkspaceIdentity, sessionId: string): RequestContext {
  return {
    workspace,
    sessionId,
    branchId: "main",
    callId: `call-${sessionId}-${String(Math.random())}`,
    role: "default",
    modelProfile: "universal",
    authorizedScope: { readRoots: [workspace.root], allowedTools: [], policyVersion: "freshness-test" },
    deadlineMs: 60_000,
    signal: new AbortController().signal,
  };
}

async function resolve(cwd: string): Promise<WorkspaceIdentity> {
  const resolution = await resolveWorkspaceIdentity({ cwd, runner: createCommandRunner() });
  assert.equal(resolution.status, "resolved");
  assert.ok(resolution.status === "resolved");
  return resolution.workspace;
}

async function pollDrained(
  provider: ReturnType<typeof createCodegraphProvider>,
  workspace: WorkspaceIdentity,
  sessionId: string,
  label: string,
): Promise<void> {
  const deadline = Date.now() + 20_000;
  let last = "";
  while (Date.now() < deadline) {
    const status = await provider.status(ctxFor(workspace, sessionId));
    assert.equal(status.status, "ok", `${label}: status failed`);
    assert.ok(status.status === "ok");
    last = JSON.stringify(status.value.pendingChanges);
    const pending = status.value.pendingChanges;
    if (status.value.initialized && pending.added + pending.modified + pending.removed === 0) return;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 300));
  }
  assert.fail(`${label}: pendingChanges never drained (last=${last})`);
}

test(
  "real codegraph 1.6.7: touched worktrees stay initialized and fresh across two sessions",
  { skip: skipReason, timeout: 180_000 },
  async () => {
    const scratch = mkdtempSync(join(tmpdir(), "pi-cg-freshness-"));
    const previousStore = process.env[CODEGRAPH_STORE_ENV];
    const previousTelemetry = process.env["CODEGRAPH_TELEMETRY"];
    process.env[CODEGRAPH_STORE_ENV] = join(scratch, "store");
    process.env["CODEGRAPH_TELEMETRY"] = "0";
    const parent = new CodegraphKeeperRegistry();
    const child = new CodegraphKeeperRegistry();
    try {
      const main = join(scratch, "main");
      const linked = join(scratch, "linked");
      const unrelated = join(scratch, "unrelated");
      for (const dir of [main, unrelated]) {
        execFileSync("git", ["init", "-q", dir], { stdio: "pipe" });
        git(dir, ["config", "user.email", "t@example.com"]);
        git(dir, ["config", "user.name", "freshness-test"]);
      }
      writeFileSync(join(main, "a.ts"), "export function mainSeed(): number { return 1; }\n");
      git(main, ["add", "-A"]);
      git(main, ["commit", "-qm", "main seed"]);
      git(main, ["worktree", "add", "-q", linked, "-b", "freshness-linked"]);
      writeFileSync(join(unrelated, "u.ts"), "export function unrelatedSeed(): number { return 2; }\n");
      git(unrelated, ["add", "-A"]);
      git(unrelated, ["commit", "-qm", "unrelated seed"]);

      const mainWs = await resolve(main);
      const linkedWs = await resolve(linked);
      const unrelatedWs = await resolve(unrelated);

      const parentLinked = createCodegraphProvider({
        allowLazyIndex: true,
        keeper: parent,
        keeperSessionWorkspace: mainWs,
      });
      const openedLinked = await parentLinked.open(ctxFor(linkedWs, "parent"));
      assert.equal(openedLinked.status, "ready", JSON.stringify(openedLinked));
      assert.equal(existsSync(join(linked, ".codegraph")), true, "the linked worktree got its own initialized index");
      assert.equal(parent.isAttached(linkedWs.root), true, "parent keeper proxy attached to the linked daemon");

      const childLinked = createCodegraphProvider({
        allowLazyIndex: true,
        keeper: child,
        keeperSessionWorkspace: linkedWs,
      });
      const openedByChild = await childLinked.open(ctxFor(linkedWs, "child"));
      assert.equal(openedByChild.status, "ready");
      assert.equal(child.isAttached(linkedWs.root), true, "child session holds its own proxy on the same daemon");

      // Edit in the linked worktree; the shared watcher drains without any CLI sync.
      writeFileSync(
        join(linked, "b.ts"),
        "export function keeperFreshLinkedSymbol(): number { return 42; }\n",
      );
      await pollDrained(childLinked, linkedWs, "child", "linked drain");
      const foundLinked = await parentLinked.search(ctxFor(linkedWs, "parent"), { term: "keeperFreshLinkedSymbol" });
      assert.equal(foundLinked.status, "ok", JSON.stringify(foundLinked));
      assert.ok(foundLinked.status === "ok");
      assert.ok(foundLinked.value.items.some((item) => "name" in item && item.name === "keeperFreshLinkedSymbol"));

      // Reverse direction: initialize main through the parent, edit it, child reads it fresh.
      const openedMain = await parentLinked.open(ctxFor(mainWs, "parent"));
      assert.equal(openedMain.status, "ready", JSON.stringify(openedMain));
      writeFileSync(
        join(main, "c.ts"),
        "export function keeperFreshMainSymbol(): number { return 7; }\n",
      );
      await pollDrained(parentLinked, mainWs, "parent", "main drain");
      const childMain = createCodegraphProvider({
        allowLazyIndex: false,
        syncBeforeQuery: false,
        freshnessBackstop: true,
        keeper: child,
        keeperSessionWorkspace: linkedWs,
      });
      const foundMain = await childMain.search(ctxFor(mainWs, "child"), { term: "keeperFreshMainSymbol" });
      assert.equal(foundMain.status, "ok", JSON.stringify(foundMain));
      assert.ok(foundMain.status === "ok");
      assert.ok(foundMain.value.items.some((item) => "name" in item && item.name === "keeperFreshMainSymbol"));

      // Unrelated untrusted root: refused by the gate, no marker mutation, no keeper.
      const refused = await parent.touch({
        workspace: unrelatedWs,
        sessionWorkspace: mainWs,
        initialized: false,
      });
      assert.equal(refused.status, "refused");
      assert.equal(existsSync(join(unrelated, ".codegraph")), false, "unrelated root received no .codegraph");

      // Closing the child session leaves the parent querying the same daemon.
      await child.closeAll();
      assert.equal(child.isAttached(linkedWs.root), false);
      assert.equal(parent.isAttached(linkedWs.root), true, "parent proxy survives the child shutdown");
      const afterChildClose = await parentLinked.search(ctxFor(linkedWs, "parent"), { term: "keeperFreshLinkedSymbol" });
      assert.equal(afterChildClose.status, "ok", JSON.stringify(afterChildClose));
    } finally {
      await parent.closeAll().catch(() => undefined);
      await child.closeAll().catch(() => undefined);
      if (previousStore === undefined) delete process.env[CODEGRAPH_STORE_ENV];
      else process.env[CODEGRAPH_STORE_ENV] = previousStore;
      if (previousTelemetry === undefined) delete process.env["CODEGRAPH_TELEMETRY"];
      else process.env["CODEGRAPH_TELEMETRY"] = previousTelemetry;
      rmSync(scratch, { recursive: true, force: true });
    }
  },
);

test(
  "real codegraph 1.6.7: a search-only session on a fresh unindexed repo initializes safely, attaches, and tracks edits",
  { skip: skipReason, timeout: 180_000 },
  async () => {
    const scratch = mkdtempSync(join(tmpdir(), "pi-cg-freshness-search-"));
    const previousStore = process.env[CODEGRAPH_STORE_ENV];
    process.env[CODEGRAPH_STORE_ENV] = join(scratch, "store");
    process.env["CODEGRAPH_TELEMETRY"] = "0";
    const keeper = new CodegraphKeeperRegistry();
    try {
      const repo = join(scratch, "fresh");
      execFileSync("git", ["init", "-q", repo], { stdio: "pipe" });
      git(repo, ["config", "user.email", "t@example.com"]);
      git(repo, ["config", "user.name", "freshness-test"]);
      writeFileSync(join(repo, "seed.ts"), "export function freshSeedSymbol(): number { return 1; }\n");
      git(repo, ["add", "-A"]);
      git(repo, ["commit", "-qm", "seed"]);
      assert.equal(existsSync(join(repo, ".codegraph")), false, "starts genuinely unindexed");

      const ws = await resolve(repo);
      // Search-only session posture: no lazy explore, no sync-before-query; the
      // freshness backstop is the only maintenance the search arm may do.
      const searchOnly = createCodegraphProvider({
        allowLazyIndex: false,
        syncBeforeQuery: false,
        freshnessBackstop: true,
        keeper,
        keeperSessionWorkspace: ws,
      });
      const first = await searchOnly.search(ctxFor(ws, "search-only"), { term: "freshSeedSymbol" });
      assert.equal(first.status, "ok", JSON.stringify(first));
      assert.equal(existsSync(join(repo, ".codegraph")), true, "the safe session root was initialized by the search call");
      assert.equal(keeper.isAttached(ws.root), true, "keeper attached after init (init-before-keep)");

      writeFileSync(join(repo, "later.ts"), "export function freshLaterSymbol(): number { return 2; }\n");
      await pollDrained(searchOnly, ws, "search-only", "fresh repo drain");
      const later = await searchOnly.search(ctxFor(ws, "search-only"), { term: "freshLaterSymbol" });
      assert.equal(later.status, "ok", JSON.stringify(later));
      assert.ok(later.status === "ok");
      assert.ok(later.value.items.some((item) => "name" in item && item.name === "freshLaterSymbol"));
    } finally {
      await keeper.closeAll().catch(() => undefined);
      if (previousStore === undefined) delete process.env[CODEGRAPH_STORE_ENV];
      else process.env[CODEGRAPH_STORE_ENV] = previousStore;
      rmSync(scratch, { recursive: true, force: true });
    }
  },
);


test(
  "real codegraph 1.6.7: safety-refused home root is never synced — DB byte-identical, pending preserved, baseline partial",
  { skip: skipReason, timeout: 180_000 },
  async () => {
    const scratch = mkdtempSync(join(tmpdir(), "pi-cg-freshness-home-"));
    const previousStore = process.env[CODEGRAPH_STORE_ENV];
    process.env[CODEGRAPH_STORE_ENV] = join(scratch, "store");
    process.env["CODEGRAPH_TELEMETRY"] = "0";
    const keeper = new CodegraphKeeperRegistry();
    try {
      const repo = join(scratch, "home-repo");
      execFileSync("git", ["init", "-q", repo], { stdio: "pipe" });
      git(repo, ["config", "user.email", "t@example.com"]);
      git(repo, ["config", "user.name", "freshness-test"]);
      writeFileSync(join(repo, "seed.ts"), "export function homeSeedSymbol(): number { return 1; }\n");
      git(repo, ["add", "-A"]);
      git(repo, ["commit", "-qm", "seed"]);
      execFileSync("codegraph", ["init", "-y", repo], { cwd: repo, stdio: "pipe" });
      const ws = await resolve(repo);
      keeper.setSessionWorkspace(ws);

      // External edit after init: exactly one pending file, never synced by us.
      writeFileSync(join(repo, "later.ts"), "export function homeLaterSymbol(): number { return 2; }\n");
      const dbPath = join(repo, ".codegraph", "codegraph.db");
      const hash = (): string => createHash("sha256").update(readFileSync(dbPath)).digest("hex");
      const before = hash();

      const searchOnly = createCodegraphProvider({
        allowLazyIndex: false,
        syncBeforeQuery: false,
        freshnessBackstop: true,
        keeper,
        keeperSessionWorkspace: ws,
        // The repo root stands in as the process home for the gate: always refused.
        keeperHomeDir: repo,
      });
      const outcome = await searchOnly.search(ctxFor(ws, "home-search"), { term: "homeLaterSymbol" });
      assert.equal(outcome.status, "partial", JSON.stringify(outcome));
      assert.ok(outcome.status === "partial");
      assert.equal(outcome.value.items.some((item) => "name" in item && item.name === "homeLaterSymbol"), false, "the un-synced symbol is never presented as found");
      assert.ok(outcome.limits.some((l) => l.startsWith("keeper-refused:")), JSON.stringify(outcome.limits));
      assert.ok(outcome.limits.includes("index-dirty:1"), JSON.stringify(outcome.limits));
      assert.equal(hash(), before, "codegraph.db is byte-identical: no sync/index mutation ran");
      assert.equal(keeper.isAttached(ws.root), false, "no keeper attaches to a safety-refused root");

      const status = JSON.parse(
        execFileSync("codegraph", ["status", "--json", repo], { encoding: "utf8" }),
      ) as { pendingChanges: { added: number; modified: number; removed: number } };
      assert.deepEqual(status.pendingChanges, { added: 1, modified: 0, removed: 0 }, "pending work preserved exactly");
    } finally {
      await keeper.closeAll().catch(() => undefined);
      if (previousStore === undefined) delete process.env[CODEGRAPH_STORE_ENV];
      else process.env[CODEGRAPH_STORE_ENV] = previousStore;
      rmSync(scratch, { recursive: true, force: true });
    }
  },
);
