/**
 * F06 / S46: CIE manager workspace-key scope isolation.
 *
 * The manager must never serve a request whose authorization (read roots,
 * policy version) or snapshot-shaping options (exclusions, indexing limits)
 * differ from the ones its state was built with, while identical scopes
 * still reuse one state.
 */

import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, test } from "node:test";

import {
  createCieIndexManager,
  type CieIndexManager,
  type CieWorkspaceHandle,
} from "../../lib/code-intelligence/indexer.ts";
import type { AuthorizedScope } from "../../contracts/workspace.ts";
import type { SyntaxAstBackend } from "../../lib/code-intelligence/syntax.ts";
import { makeTempTree, scopeFor, workspaceFor, type TempTree } from "./workspace/support.ts";

const NO_GRAMMAR_BACKEND: SyntaxAstBackend = {
  parse() {
    throw new Error("no grammar in scope-isolation tests");
  },
  pattern() {
    throw new Error("no grammar in scope-isolation tests");
  },
  async ensureLanguage() {
    return false;
  },
};

interface Fixture {
  readonly tree: TempTree;
  readonly other: TempTree;
  readonly storeTree: TempTree;
  readonly manager: CieIndexManager;
}

function fixture(): Fixture {
  const tree = makeTempTree("pi-cie-scope-");
  const other = makeTempTree("pi-cie-scope-other-");
  const storeTree = makeTempTree("pi-cie-scope-store-");
  tree.write("package.json", JSON.stringify({ name: "demo", type: "module" }));
  tree.write("src/a.ts", `export function alpha(): string { return "a"; }\n`);
  tree.write("src/secret.ts", `export const secret = 1;\n`);
  const manager = createCieIndexManager({
    storePath: join(storeTree.root, "cie.db"),
    backend: NO_GRAMMAR_BACKEND,
    debounceMs: 10,
  });
  return { tree, other, storeTree, manager };
}

async function cleanup(f: Fixture): Promise<void> {
  await f.manager.close().catch(() => undefined);
  f.tree.cleanup();
  f.other.cleanup();
  f.storeTree.cleanup();
}

async function openOk(
  manager: CieIndexManager,
  input: Parameters<CieIndexManager["openWorkspace"]>[0],
): Promise<CieWorkspaceHandle> {
  const opened = await manager.openWorkspace(input);
  assert.equal(opened.status, "ready", opened.status === "ready" ? "" : JSON.stringify(opened));
  assert.ok(opened.status === "ready");
  return opened.workspace;
}

function pathsOf(refresh: Awaited<ReturnType<CieIndexManager["refreshWorkspace"]>>): readonly string[] {
  assert.equal(refresh.status, "refreshed", JSON.stringify(refresh.status === "refreshed" ? "" : refresh));
  assert.ok(refresh.status === "refreshed");
  return refresh.snapshot.entries.map((e) => e.path);
}

describe("CIE scope isolation (F06/S46)", () => {
  test("broad then restricted scope: restricted request must not reuse the broad state", async () => {
    const f = fixture();
    try {
      const broad = await openOk(f.manager, {
        root: f.tree.root,
        workspace: workspaceFor(f.tree.root),
        authorizedScope: scopeFor([f.tree.root]),
      });
      assert.deepEqual(pathsOf(await f.manager.refreshWorkspace(broad)), [
        "package.json",
        "src/a.ts",
        "src/secret.ts",
      ]);

      // Restricted: this tree root is outside every read root. The second
      // request must be denied, not served the broad snapshot.
      const restricted = await openOk(f.manager, {
        root: f.tree.root,
        workspace: workspaceFor(f.tree.root),
        authorizedScope: scopeFor([f.other.root]),
      });
      assert.notEqual(restricted.workspaceKey, broad.workspaceKey, "different authorization must not share a workspace key");
      const denied = await f.manager.refreshWorkspace(restricted);
      assert.equal(denied.status, "denied", JSON.stringify(denied));
      assert.ok(denied.status === "denied" && denied.reason === "outside-scope");

      // The broad state is untouched and still serves its own files.
      assert.deepEqual(pathsOf(await f.manager.refreshWorkspace(broad)), [
        "package.json",
        "src/a.ts",
        "src/secret.ts",
      ]);
    } finally {
      await cleanup(f);
    }
  });

  test("restricted then broad scope: broad request must not reuse the restricted (denied) state", async () => {
    const f = fixture();
    try {
      const restricted = await openOk(f.manager, {
        root: f.tree.root,
        workspace: workspaceFor(f.tree.root),
        authorizedScope: scopeFor([f.other.root]),
      });
      const denied = await f.manager.refreshWorkspace(restricted);
      assert.equal(denied.status, "denied", JSON.stringify(denied));

      const broad = await openOk(f.manager, {
        root: f.tree.root,
        workspace: workspaceFor(f.tree.root),
        authorizedScope: scopeFor([f.tree.root]),
      });
      assert.notEqual(broad.workspaceKey, restricted.workspaceKey);
      assert.deepEqual(pathsOf(await f.manager.refreshWorkspace(broad)), [
        "package.json",
        "src/a.ts",
        "src/secret.ts",
      ]);
    } finally {
      await cleanup(f);
    }
  });

  test("policy version change alone opens a distinct state", async () => {
    const f = fixture();
    try {
      const v1: AuthorizedScope = { ...scopeFor([f.tree.root]), policyVersion: "policy-v1" };
      const v2: AuthorizedScope = { ...scopeFor([f.tree.root]), policyVersion: "policy-v2" };
      const h1 = await openOk(f.manager, { root: f.tree.root, workspace: workspaceFor(f.tree.root), authorizedScope: v1 });
      const h2 = await openOk(f.manager, { root: f.tree.root, workspace: workspaceFor(f.tree.root), authorizedScope: v2 });
      assert.notEqual(h2.workspaceKey, h1.workspaceKey, "policy-version change must not reuse the previous state");
      assert.equal(f.manager.status().workspaces.length, 2);
      pathsOf(await f.manager.refreshWorkspace(h1));
      pathsOf(await f.manager.refreshWorkspace(h2));
    } finally {
      await cleanup(f);
    }
  });

  test("different exclusions open distinct states and shape each snapshot", async () => {
    const f = fixture();
    try {
      const scope = scopeFor([f.tree.root]);
      const full = await openOk(f.manager, { root: f.tree.root, workspace: workspaceFor(f.tree.root), authorizedScope: scope });
      const excluded = await openOk(f.manager, {
        root: f.tree.root,
        workspace: workspaceFor(f.tree.root),
        authorizedScope: scope,
        exclude: ["src/secret.ts"],
      });
      assert.notEqual(excluded.workspaceKey, full.workspaceKey);
      assert.deepEqual(pathsOf(await f.manager.refreshWorkspace(full)), [
        "package.json",
        "src/a.ts",
        "src/secret.ts",
      ]);
      assert.deepEqual(pathsOf(await f.manager.refreshWorkspace(excluded)), ["package.json", "src/a.ts"]);
    } finally {
      await cleanup(f);
    }
  });

  test("different indexing limits open distinct states and shape each snapshot", async () => {
    const f = fixture();
    try {
      const scope = scopeFor([f.tree.root]);
      const full = await openOk(f.manager, { root: f.tree.root, workspace: workspaceFor(f.tree.root), authorizedScope: scope });
      const capped = await openOk(f.manager, {
        root: f.tree.root,
        workspace: workspaceFor(f.tree.root),
        authorizedScope: scope,
        maxFiles: 1,
      });
      assert.notEqual(capped.workspaceKey, full.workspaceKey);
      assert.equal(pathsOf(await f.manager.refreshWorkspace(full)).length, 3);
      const cappedPaths = pathsOf(await f.manager.refreshWorkspace(capped));
      assert.equal(cappedPaths.length, 1, `capped snapshot must hold one file, got ${JSON.stringify(cappedPaths)}`);
    } finally {
      await cleanup(f);
    }
  });

  test("two worktrees sharing one Git common dir do not share state", async () => {
    const f = fixture();
    const wt2 = makeTempTree("pi-cie-scope-wt2-");
    try {
      wt2.write("package.json", JSON.stringify({ name: "demo2", type: "module" }));
      wt2.write("src/a.ts", `export function alpha2(): string { return "a2"; }\n`);
      const commonDir = join(f.tree.root, ".git");
      const scope1 = scopeFor([f.tree.root]);
      const scope2 = scopeFor([wt2.root]);
      const h1 = await openOk(f.manager, {
        root: f.tree.root,
        workspace: workspaceFor(f.tree.root, { gitCommonDir: commonDir }),
        authorizedScope: scope1,
      });
      const h2 = await openOk(f.manager, {
        root: wt2.root,
        workspace: workspaceFor(wt2.root, { gitCommonDir: commonDir }),
        authorizedScope: scope2,
      });
      assert.notEqual(h2.workspaceKey, h1.workspaceKey, "worktrees sharing a common dir must keep distinct keys");
      assert.deepEqual(pathsOf(await f.manager.refreshWorkspace(h1)), [
        "package.json",
        "src/a.ts",
        "src/secret.ts",
      ]);
      assert.deepEqual(pathsOf(await f.manager.refreshWorkspace(h2)), ["package.json", "src/a.ts"]);
    } finally {
      wt2.cleanup();
      await cleanup(f);
    }
  });

  test("identical scopes still reuse one state (cache reuse preserved)", async () => {
    const f = fixture();
    try {
      const h1 = await openOk(f.manager, {
        root: f.tree.root,
        workspace: workspaceFor(f.tree.root),
        authorizedScope: scopeFor([f.tree.root, f.other.root]),
        exclude: ["src/secret.ts"],
      });
      pathsOf(await f.manager.refreshWorkspace(h1));

      // Same roots in a different order and same exclusions: one state.
      const h2 = await openOk(f.manager, {
        root: f.tree.root,
        workspace: workspaceFor(f.tree.root),
        authorizedScope: scopeFor([f.other.root, f.tree.root]),
        exclude: ["src/secret.ts"],
      });
      assert.equal(h2.workspaceKey, h1.workspaceKey);
      assert.equal(f.manager.status().workspaces.length, 1);
      assert.deepEqual(pathsOf(await f.manager.refreshWorkspace(h2)), ["package.json", "src/a.ts"]);
    } finally {
      await cleanup(f);
    }
  });
});
