/**
 * T16 (S41 F01, S48 F08): CIE provider reuse across compositions and watcher
 * invalidation coverage/races.
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, test } from "node:test";

import { resolveConfig } from "../../contracts/config.ts";
import { structuralProviders } from "../../lib/pi/index.ts";
import {
  createCieIndexManager,
  type CieIndexManager,
  type CieWorkspaceHandle,
} from "../../lib/code-intelligence/indexer.ts";
import type { SyntaxAstBackend } from "../../lib/code-intelligence/syntax.ts";
import { loadDefaultAstGrepBackend } from "../../lib/pi/tools/rewrite-ast.ts";
import { contextFor, makeTempTree } from "./workspace/support.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function openOk(manager: CieIndexManager, input: Parameters<CieIndexManager["openWorkspace"]>[0]): Promise<CieWorkspaceHandle> {
  const opened = await manager.openWorkspace(input);
  assert.equal(opened.status, "ready", opened.status === "ready" ? "" : JSON.stringify(opened));
  assert.ok(opened.status === "ready");
  return opened.workspace;
}

describe("F01: session CIE provider is reused across compositions", () => {
  test("100 consecutive warm searches scan once; an external edit is still detected", async () => {
    const tree = makeTempTree("pi-cie-f01-");
    const storeTree = makeTempTree("pi-cie-f01-store-");
    const previous = process.env["PI_CIE_INDEX_STORE"];
    process.env["PI_CIE_INDEX_STORE"] = join(storeTree.root, "cie.db");
    type SeamState = Parameters<typeof structuralProviders>[0] & { cieIndexManager?: CieIndexManager };
    const state = {
      config: resolveConfig({ projectTrusted: true, global: { providers: { structural: "cie" } } }).config,
      cwd: tree.root,
    } as unknown as SeamState;
    tree.write("package.json", JSON.stringify({ name: "demo", type: "module" }));
    tree.write("src/a.ts", `export function alpha(): string { return "a"; }\n`);
    let provider: ReturnType<typeof structuralProviders>;
    try {
      provider = structuralProviders(state);
      assert.ok(provider);
      const manager = state.cieIndexManager;
      assert.ok(manager, "session manager created by first composition");
      let refreshCalls = 0;
      const original = manager.refreshWorkspace.bind(manager);
      (manager as unknown as Record<string, unknown>)["refreshWorkspace"] = async (...args: unknown[]) => {
        refreshCalls += 1;
        return original(...(args as [never, never?]));
      };
      const ctx = contextFor(tree.root);
      for (let i = 0; i < 100; i++) {
        const p = structuralProviders(state);
        assert.ok(p);
        const outcome = await p.search(ctx, { term: "alpha" });
        assert.ok(outcome.status === "ok" || outcome.status === "partial", `call ${i}: ${outcome.status}`);
      }
      assert.equal(refreshCalls, 1, `expected exactly 1 scan for 100 warm searches, got ${refreshCalls}`);

      // External edit, reported through the same hook the watcher uses.
      tree.write("src/a.ts", `export function alphaV2(): string { return "a2"; }\n`);
      const key = manager.status().workspaces[0]?.workspaceKey;
      assert.ok(key);
      assert.equal(manager.notePathChanged(key, "src/a.ts"), true);
      const edited = await structuralProviders(state)!.search(ctx, { term: "alphaV2" });
      assert.match(JSON.stringify(edited), /alphaV2/, "external edit must be detected on the next call");
      assert.ok(refreshCalls >= 2, `edit must trigger a rescan, refreshCalls=${refreshCalls}`);
      await provider.close();
    } finally {
      if (previous === undefined) delete process.env["PI_CIE_INDEX_STORE"];
      else process.env["PI_CIE_INDEX_STORE"] = previous;
      tree.cleanup();
      storeTree.cleanup();
    }
  });
});

describe("F08: watcher coverage and invalidation races", () => {
  test("a change noted during a scan is re-processed by that refresh, not dropped", async () => {
    const tree = makeTempTree("pi-cie-f08-gen-");
    const storeTree = makeTempTree("pi-cie-f08-gen-store-");
    const inner = (await loadDefaultAstGrepBackend()) as unknown as SyntaxAstBackend | null;
    assert.ok(inner, "optional @ast-grep/napi backend expected in this environment");
    let managerRef: CieIndexManager | undefined;
    let handleRef: CieWorkspaceHandle | undefined;
    let armed = true;
    const backend: SyntaxAstBackend = {
      parse(grammar, source) {
        if (armed && handleRef !== undefined && managerRef !== undefined) {
          armed = false;
          // Change lands after the snapshot load, during fact parsing.
          tree.write("src/a.ts", `export function alphaV2(): string { return "a2"; }\n`);
          managerRef.notePathChanged(handleRef, "src/a.ts");
        }
        return inner.parse(grammar, source);
      },
      pattern: (g, s) => inner.pattern(g, s),
      ...(inner.ensureLanguage !== undefined ? { ensureLanguage: (g: string) => inner.ensureLanguage!(g) } : {}),
    };
    const manager = createCieIndexManager({ storePath: join(storeTree.root, "cie.db"), backend, debounceMs: 50 });
    managerRef = manager;
    try {
      tree.write("package.json", JSON.stringify({ name: "demo", type: "module" }));
      tree.write("src/a.ts", `export function alpha(): string { return "a"; }\n`);
      const ws = await openOk(manager, { root: tree.root, workspaceKey: "wt-gen" });
      handleRef = ws;
      const refreshed = await manager.refreshWorkspace(ws);
      assert.equal(refreshed.status, "refreshed", JSON.stringify(refreshed));
      assert.ok(refreshed.status === "refreshed");
      assert.match(
        refreshed.snapshot.files.get("src/a.ts") ?? "",
        /alphaV2/,
        "change received during the scan must be re-processed before the refresh returns",
      );
      assert.equal(manager.status().workspaces[0]?.pending, false, "no pending change may be left dropped");
    } finally {
      await manager.close().catch(() => undefined);
      tree.cleanup();
      storeTree.cleanup();
    }
  });

  test("watcher sees dot-prefixed relevant files (includeHidden workspace)", async () => {
    const tree = makeTempTree("pi-cie-f08-dot-");
    const storeTree = makeTempTree("pi-cie-f08-dot-store-");
    const manager = createCieIndexManager({ storePath: join(storeTree.root, "cie.db"), watch: true, debounceMs: 10 });
    try {
      tree.write("package.json", JSON.stringify({ name: "demo", type: "module" }));
      tree.write(".hidden-dir/inner.ts", `export function hiddenAlpha(): string { return "1"; }\n`);
      const ws = await openOk(manager, { root: tree.root, workspaceKey: "wt-dot", includeHidden: true });
      const first = await manager.refreshWorkspace(ws);
      assert.equal(first.status, "refreshed");
      assert.ok(first.status === "refreshed" && first.snapshot.files.has(".hidden-dir/inner.ts"), "initial scan includes hidden file");

      tree.write(".hidden-dir/inner.ts", `export function hiddenAlphaV2(): string { return "2"; }\n`);
      let saw = false;
      for (let i = 0; i < 60 && !saw; i++) {
        await sleep(50);
        const got = await manager.getWorkspaceSnapshot(ws);
        if (got.status === "fresh" && /hiddenAlphaV2/.test(got.snapshot.files.get(".hidden-dir/inner.ts") ?? "")) saw = true;
      }
      assert.equal(saw, true, "watcher must deliver dot-prefixed paths so the edit is refreshed without manual notes");
    } finally {
      await manager.close().catch(() => undefined);
      tree.cleanup();
      storeTree.cleanup();
    }
  });
});
