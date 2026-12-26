/**
 * S57 lifecycle matrix (highest-risk rows) against the production
 * modules with real temporary workspaces / Git worktrees:
 *
 *  1. Two sessions on one checkout and two sessions on different
 *     worktrees of one repository do not share evidence or scope
 *     (recall session directories are keyed by workspace identity +
 *     session id, and a blob written under one scope is invisible —
 *     `not-found`, never served — under the other).
 *  2. Authorization change mid-session: after a broad scope has served
 *     content, a restricted scope (read roots no longer covering the
 *     checkout) is denied at both the CIE manager and the structural
 *     provider — nothing outside the new scope is served.
 *  3. Repeated searches over unchanged code reuse the index without
 *     rescanning (snapshot-loader invocation count does not grow), and
 *     a later external edit is still detected and served.
 *  4. Context reuse after a code change: previously delivered evidence
 *     (held CIE snapshot + read snapshot hash) is invalidated when the
 *     file changes; the next refresh serves the new bytes.
 *
 * Production code is NOT changed by this file.
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";

import type { AuthorizedScope, RequestContext, WorkspaceIdentity } from "../../contracts/workspace.ts";
import { createCieIndexManager } from "../../lib/code-intelligence/indexer.ts";
import { loadWorkspaceSnapshot, type LoadWorkspaceSnapshotOptions } from "../../lib/code-intelligence/snapshot.ts";
import type { SyntaxAstBackend } from "../../lib/code-intelligence/syntax.ts";
import { createReadSnapshots } from "../../lib/context/read-snapshots.ts";
import { createSessionBlobStore } from "../../lib/context/recall/session-store.ts";
import { createCodeIntelligenceProvider } from "../../lib/providers/code-intelligence.ts";
import { createCommandRunner } from "../../lib/providers/exec.ts";
import { sha256Hex } from "../../lib/storage/hash.ts";
import { resolveWorkspaceIdentity } from "../../lib/workspace/identity.ts";
import { addWorktree, commandAvailable, createGitRepo, removePath, type GitFixture } from "./providers/support.ts";

const NO_GRAMMAR_BACKEND: SyntaxAstBackend = {
  parse() { throw new Error("no grammar in lifecycle tests"); },
  pattern() { throw new Error("no grammar in lifecycle tests"); },
  async ensureLanguage() { return false; },
};

const roots: string[] = [];
after(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

function write(root: string, relative: string, content: string): string {
  const target = join(root, relative);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
  return target;
}

function workspaceFor(root: string, extra: Partial<WorkspaceIdentity> = {}): WorkspaceIdentity {
  return { id: extra.id ?? "ws-lifecycle", root, ...extra };
}

function scopeFor(readRoots: readonly string[]): AuthorizedScope {
  return { readRoots: [...readRoots], allowedTools: ["read"], policyVersion: "lifecycle-policy-1" };
}

function contextFor(root: string, readRoots: readonly string[]): RequestContext {
  return {
    workspace: workspaceFor(root),
    sessionId: "session-lifecycle",
    branchId: "branch-lifecycle",
    callId: "call-lifecycle",
    role: "worker",
    modelProfile: "universal",
    authorizedScope: scopeFor(readRoots),
    deadlineMs: 15_000,
    signal: new AbortController().signal,
  };
}

async function managerFixture() {
  const root = tempRoot("pi-lifecycle-ws-");
  const storeRoot = tempRoot("pi-lifecycle-store-");
  write(root, "package.json", JSON.stringify({ name: "lifecycle", type: "module" }) + "\n");
  write(root, "src/a.ts", "export function alpha(): string { return \"alpha-v1\"; }\n");
  write(root, "src/b.ts", "export const beta = 1;\n");
  const manager = createCieIndexManager({
    storePath: join(storeRoot, "cie.db"),
    backend: NO_GRAMMAR_BACKEND,
    debounceMs: 10,
  });
  return { root, storeRoot, manager };
}

describe("lifecycle matrix (S57)", () => {
  test("two sessions on one checkout do not share evidence", () => {
    const root = tempRoot("pi-lifecycle-recall-");
    const store = createSessionBlobStore({ root, maxStoreBytes: 64 * 1024 * 1024 });
    const ws = "ws-same-checkout";
    const bytes = new TextEncoder().encode("evidence for session one only\n");
    const hash = sha256Hex(bytes);
    const one = { workspaceId: ws, sessionId: "session-one" };
    const two = { workspaceId: ws, sessionId: "session-two" };

    assert.equal(store.open(one).status, "opened");
    assert.equal(store.open(two).status, "opened");
    assert.notEqual(store.directory(one), store.directory(two));
    assert.equal(store.put(one, { contentHash: hash, bytes }).status, "stored");

    assert.equal(store.get(one, hash).status, "found");
    assert.equal(store.get(two, hash).status, "not-found",
      "session two was served session one's evidence on the same checkout");
  });

  test("two sessions on different worktrees of one repository do not share evidence or scope", async (t) => {
    if (!(await commandAvailable("git"))) {
      t.skip("git binary unavailable; worktree isolation scenario skipped");
      return;
    }
    const repo: GitFixture = await createGitRepo("pi-lifecycle-repo-");
    let wtAlpha = "";
    let wtBeta = "";
    try {
      wtAlpha = await addWorktree(repo, "lifecycle-alpha");
      wtBeta = await addWorktree(repo, "lifecycle-beta");
      write(wtAlpha, "src/shared.ts", "export const worktree = \"alpha\";\n");
      write(wtBeta, "src/shared.ts", "export const worktree = \"beta\";\n");

      const runner = createCommandRunner();
      const resolve = async (cwd: string) => {
        const outcome = await resolveWorkspaceIdentity({ cwd, runner });
        assert.equal(outcome.status, "resolved", JSON.stringify(outcome));
        assert.ok(outcome.status === "resolved");
        return outcome.workspace;
      };
      const alphaIdentity = await resolve(wtAlpha);
      const betaIdentity = await resolve(wtBeta);
      assert.equal(alphaIdentity.gitCommonDir, betaIdentity.gitCommonDir, "same repository common dir");
      assert.notEqual(alphaIdentity.id, betaIdentity.id, "worktrees must keep distinct workspace identities");

      // Same session id on both worktrees: scope is workspaceId+sessionId,
      // so the worktree-qualified workspace id must keep them apart.
      const storeRoot = tempRoot("pi-lifecycle-wt-store-");
      const store = createSessionBlobStore({ root: storeRoot, maxStoreBytes: 64 * 1024 * 1024 });
      const sessionId = "session-shared-across-worktrees";
      const alphaScope = { workspaceId: alphaIdentity.id, sessionId };
      const betaScope = { workspaceId: betaIdentity.id, sessionId };
      assert.notEqual(store.directory(alphaScope), store.directory(betaScope));

      const bytes = new TextEncoder().encode(readFileSync(join(wtAlpha, "src/shared.ts"), "utf8"));
      const hash = sha256Hex(bytes);
      assert.equal(store.open(alphaScope).status, "opened");
      assert.equal(store.open(betaScope).status, "opened");
      assert.equal(store.put(alphaScope, { contentHash: hash, bytes }).status, "stored");
      assert.equal(store.get(alphaScope, hash).status, "found");
      assert.equal(store.get(betaScope, hash).status, "not-found",
        "beta worktree session was served alpha worktree evidence");

      // And the CIE manager likewise keys the two worktrees apart even
      // though they share one Git common dir.
      const managerRoot = tempRoot("pi-lifecycle-wt-cie-");
      const manager = createCieIndexManager({
        storePath: join(managerRoot, "cie.db"), backend: NO_GRAMMAR_BACKEND, debounceMs: 10,
      });
      try {
        const hAlpha = await manager.openWorkspace({
          root: wtAlpha, workspace: alphaIdentity, authorizedScope: scopeFor([wtAlpha]),
        });
        const hBeta = await manager.openWorkspace({
          root: wtBeta, workspace: betaIdentity, authorizedScope: scopeFor([wtBeta]),
        });
        assert.equal(hAlpha.status, "ready");
        assert.equal(hBeta.status, "ready");
        assert.ok(hAlpha.status === "ready" && hBeta.status === "ready");
        assert.notEqual(hAlpha.workspace.workspaceKey, hBeta.workspace.workspaceKey);
        const rAlpha = await manager.refreshWorkspace(hAlpha.workspace);
        const rBeta = await manager.refreshWorkspace(hBeta.workspace);
        assert.equal(rAlpha.status, "refreshed");
        assert.equal(rBeta.status, "refreshed");
        assert.ok(rAlpha.status === "refreshed" && rBeta.status === "refreshed");
        const entry = (r: typeof rAlpha, p: string) => r.snapshot.entries.find((e) => e.path === p);
        assert.equal(entry(rAlpha, "src/shared.ts")?.contentHash, sha256Hex(bytes),
          "alpha snapshot must hash alpha's bytes");
        assert.equal(entry(rBeta, "src/shared.ts")?.contentHash,
          sha256Hex(new TextEncoder().encode(readFileSync(join(wtBeta, "src/shared.ts"), "utf8"))),
          "beta snapshot must hash beta's bytes, not alpha's");
      } finally {
        await manager.close();
      }
    } finally {
      if (wtAlpha !== "") removePath(wtAlpha);
      if (wtBeta !== "") removePath(wtBeta);
      repo.cleanup();
    }
  });

  test("authorization restricted mid-session: manager and provider no longer serve out-of-scope content", async () => {
    const f = await managerFixture();
    const other = tempRoot("pi-lifecycle-other-");
    try {
      const broad = await f.manager.openWorkspace({
        root: f.root, workspace: workspaceFor(f.root), authorizedScope: scopeFor([f.root]),
      });
      assert.equal(broad.status, "ready");
      assert.ok(broad.status === "ready");
      const served = await f.manager.refreshWorkspace(broad.workspace);
      assert.equal(served.status, "refreshed");
      assert.ok(served.status === "refreshed");
      assert.ok(served.snapshot.entries.some((e) => e.path === "src/a.ts"), "broad scope serves src/a.ts");

      // Mid-session revocation: the checkout root is no longer a read root.
      const restricted = await f.manager.openWorkspace({
        root: f.root, workspace: workspaceFor(f.root), authorizedScope: scopeFor([other]),
      });
      assert.equal(restricted.status, "ready");
      assert.ok(restricted.status === "ready");
      assert.notEqual(restricted.workspace.workspaceKey, broad.workspace.workspaceKey,
        "restricted scope must not reuse the broad workspace state");
      assert.equal(f.manager.heldWorkspaceSnapshot(restricted.workspace), null,
        "restricted scope inherited the broad scope's held snapshot");
      const denied = await f.manager.refreshWorkspace(restricted.workspace);
      assert.equal(denied.status, "denied", `restricted refresh was served: ${JSON.stringify(denied)}`);
      assert.ok(denied.status === "denied" && denied.reason === "outside-scope");

      // The provider boundary agrees: a search under the revoked scope is
      // denied, it does not fall back to the previously served index.
      const provider = createCodeIntelligenceProvider({ indexManager: f.manager });
      try {
        const broadCtx = contextFor(f.root, [f.root]);
        const okSearch = await provider.search(broadCtx, { term: "alpha" });
        assert.ok(okSearch.status !== "denied",
          `broad provider search unexpectedly blocked: ${JSON.stringify(okSearch)}`);
        const revokedCtx = contextFor(f.root, [other]);
        const revokedSearch = await provider.search(revokedCtx, { term: "alpha" });
        assert.equal(revokedSearch.status, "denied",
          `revoked provider search served content: ${JSON.stringify(revokedSearch)}`);
        assert.ok(revokedSearch.status === "denied" && revokedSearch.reason === "outside-scope");
      } finally {
        await provider.close();
      }

      // Revocation does not poison the still-authorized broad scope.
      const again = await f.manager.refreshWorkspace(broad.workspace);
      assert.equal(again.status, "refreshed");
      assert.ok(again.status === "refreshed");
      assert.ok(again.snapshot.entries.some((e) => e.path === "src/a.ts"));
    } finally {
      await f.manager.close();
    }
  });

  test("repeated searches over unchanged code do not rescan; an external edit is still detected", async () => {
    const f = await managerFixture();
    try {
      let loads = 0;
      const countingLoader = async (options: LoadWorkspaceSnapshotOptions) => {
        loads += 1;
        return loadWorkspaceSnapshot(options);
      };
      const provider = createCodeIntelligenceProvider({ snapshotLoader: countingLoader });
      try {
        const ctx = contextFor(f.root, [f.root]);
        for (let i = 0; i < 20; i++) {
          const result = await provider.search(ctx, { term: "alpha" });
          assert.ok(result.status !== "denied" && result.status !== "backend-failure",
            `search ${i} unexpectedly blocked: ${JSON.stringify(result)}`);
        }
        const loadsAfterWarm = loads;
        assert.ok(loadsAfterWarm >= 1, "provider never loaded a snapshot");
        assert.equal(loads, loadsAfterWarm, "unreachable");
        // 20 further searches over unchanged code must not rescan.
        for (let i = 0; i < 20; i++) {
          await provider.search(ctx, { term: "alpha" });
        }
        assert.equal(loads, loadsAfterWarm,
          `repeated searches rescanned the workspace (loads grew ${loadsAfterWarm} -> ${loads})`);

        // External edit: a brand-new symbol must become findable (the
        // cache may not serve a stale snapshot forever).
        write(f.root, "src/c.ts", "export function gammaUnique(): string { return \"gamma\"; }\n");
        const afterEdit = await provider.search(ctx, { term: "gammaUnique" });
        assert.ok(afterEdit.status !== "denied",
          `post-edit search blocked: ${JSON.stringify(afterEdit)}`);
        const text = JSON.stringify(afterEdit);
        assert.ok(text.includes("gammaUnique"),
          `external edit was not detected; search did not serve the new symbol:\n${text.slice(0, 800)}`);
        assert.ok(loads > loadsAfterWarm,
          "provider served the new symbol without ever rescanning (impossible unless the edit leaked in some other way)");
      } finally {
        await provider.close();
      }
    } finally {
      await f.manager.close();
    }
  });

  test("context reuse after a code change: delivered evidence is invalidated", async () => {
    const f = await managerFixture();
    try {
      const handle = await f.manager.openWorkspace({
        root: f.root, workspace: workspaceFor(f.root), authorizedScope: scopeFor([f.root]),
      });
      assert.equal(handle.status, "ready");
      assert.ok(handle.status === "ready");

      const refreshed = await f.manager.refreshWorkspace(handle.workspace);
      assert.equal(refreshed.status, "refreshed");
      assert.ok(refreshed.status === "refreshed");
      const deliveredEntry = refreshed.snapshot.entries.find((e) => e.path === "src/a.ts");
      assert.ok(deliveredEntry !== undefined);
      assert.ok(f.manager.heldWorkspaceSnapshot(handle.workspace) !== null,
        "setup: held snapshot should be reusable before any change");

      // Session read-snapshot evidence for the delivered bytes.
      const readSnapshots = createReadSnapshots();
      const deliveredBytes = new TextEncoder().encode(readFileSync(join(f.root, "src/a.ts"), "utf8"));
      readSnapshots.record(join(f.root, "src/a.ts"), deliveredBytes);

      // External change to the delivered file.
      const newSource = "export function alpha(): string { return \"alpha-v2\"; }\n";
      write(f.root, "src/a.ts", newSource);

      // 1. Read-snapshot evidence no longer matches the file.
      assert.equal(readSnapshots.isStale(join(f.root, "src/a.ts"), new TextEncoder().encode(newSource)), true,
        "read snapshot still claims the pre-edit bytes are current");
      assert.notEqual(readSnapshots.lookup(join(f.root, "src/a.ts")), sha256Hex(new TextEncoder().encode(newSource)),
        "read snapshot silently adopted the new bytes without a re-read");

      // 2. The manager flags the held snapshot stale and stops serving it.
      const observed = await f.manager.getWorkspaceSnapshot(handle.workspace);
      assert.equal(observed.status, "stale", `change not observed as stale: ${JSON.stringify(observed)}`);
      assert.ok(observed.status === "stale" && observed.staleReasons.some((r) => r.includes("src/a.ts")));
      assert.equal(f.manager.heldWorkspaceSnapshot(handle.workspace), null,
        "held snapshot still reusable after the delivered file changed");

      // 3. The next refresh serves exactly the new hash, once.
      const next = await f.manager.refreshWorkspace(handle.workspace);
      assert.equal(next.status, "refreshed");
      assert.ok(next.status === "refreshed");
      assert.equal(next.snapshot.entries.find((e) => e.path === "src/a.ts")?.contentHash,
        sha256Hex(new TextEncoder().encode(newSource)));
      assert.equal(next.stats.modified, 1);
    } finally {
      await f.manager.close();
    }
  });
});

