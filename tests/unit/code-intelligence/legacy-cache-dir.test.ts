/**
 * Legacy index/cache directories stay out without naming any retired tool.
 * A hidden directory holds index state: snapshot loading skips it, the CIE
 * store refuses to live inside it, and knowledge discovery ignores it.
 * Ordinary source directories still load.
 */

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";

import { createCieIndexManager, defaultCieIndexStorePath } from "../../../lib/code-intelligence/indexer.ts";
import { loadWorkspaceSnapshot } from "../../../lib/code-intelligence/snapshot.ts";
import { isIgnoredDirectory } from "../../../lib/providers/knowledge/policy.ts";
import { makeTempTree } from "../workspace/support.ts";

const roots: string[] = [];

after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe("legacy cache directories (generic hidden-dir rules)", () => {
  test("snapshot skips a hidden legacy index directory and still loads source", async () => {
    const tree = makeTempTree("pi-cie-legacy-cache-");
    try {
      tree.write("src/keep.ts", "export const keep = 1;\n");
      tree.write(".legacy-index/index.ts", "export const legacy = 1;\n");
      tree.write(".git/inside.ts", "export const g = 1;\n");
      tree.write("node_modules/pkg/index.js", "export const p = 1;\n");
      const outcome = await loadWorkspaceSnapshot({ root: tree.root });
      assert.equal(outcome.status, "loaded");
      if (outcome.status !== "loaded") return;
      assert.equal(outcome.snapshot.files.has("src/keep.ts"), true);
      assert.equal(outcome.snapshot.files.has(".legacy-index/index.ts"), false);
      assert.equal(outcome.snapshot.files.has(".git/inside.ts"), false);
      assert.equal(outcome.snapshot.files.has("node_modules/pkg/index.js"), false);
      const reasons = Object.fromEntries(outcome.snapshot.skipped.map((s) => [s.path, s.reason]));
      assert.equal(reasons[".legacy-index"], "hidden-dir");
      assert.equal(reasons["node_modules"], "excluded-dir");
    } finally {
      tree.cleanup();
    }
  });

  test("CIE store refuses a path inside a hidden legacy directory and creates nothing", async () => {
    const root = mkdtempSync(join(tmpdir(), "pi-cie-legacy-store-"));
    roots.push(root);
    const legacyDir = join(root, ".legacy-index");
    const manager = createCieIndexManager({ storePath: join(legacyDir, "cie.db") });
    try {
      const started = await manager.start();
      assert.equal(started.status, "unavailable");
      if (started.status === "unavailable") {
        assert.match(started.detail ?? started.reason, /hidden/i);
      }
      assert.equal(existsSync(legacyDir), false, "the legacy directory must never be created/touched");
    } finally {
      await manager.close();
    }
  });

  test("CIE starts under an explicit hidden XDG cache root", async () => {
    const tree = makeTempTree("pi-cie-hidden-xdg-");
    const storePath = defaultCieIndexStorePath({
      XDG_CACHE_HOME: join(tree.root, ".company-cache"),
    });
    const manager = createCieIndexManager({ storePath });
    try {
      assert.deepEqual(await manager.start(), { status: "ready" });
    } finally {
      await manager.close();
      tree.cleanup();
    }
  });

  test("CIE starts under fresh hidden XDG and explicit store roots", async () => {
    const tree = makeTempTree("pi-cie-hidden-explicit-");
    try {
      const xdgStore = defaultCieIndexStorePath({ XDG_CACHE_HOME: join(tree.root, ".xdg") });
      for (let open = 0; open < 2; open++) {
        const xdgManager = createCieIndexManager({ storePath: xdgStore });
        assert.deepEqual(await xdgManager.start(), { status: "ready" });
        await xdgManager.close();
      }
      const explicitStore = defaultCieIndexStorePath({
        PI_CIE_INDEX_STORE: join(tree.root, ".company-state", "pi-code-intelligence", "cie-index.db"),
      });
      for (let open = 0; open < 2; open++) {
        const explicitManager = createCieIndexManager({ storePath: explicitStore });
        assert.deepEqual(await explicitManager.start(), { status: "ready" });
        await explicitManager.close();
      }
    } finally {
      tree.cleanup();
    }
  });

  test("canonical CIE layout does not write into a retired index directory", async () => {
    const tree = makeTempTree("pi-cie-retired-index-");
    tree.write(".codegraph/keep.txt", "existing retired index\n");
    const storePath = defaultCieIndexStorePath({
      XDG_CACHE_HOME: join(tree.root, ".codegraph"),
    });
    const manager = createCieIndexManager({ storePath });
    try {
      assert.equal((await manager.start()).status, "unavailable");
      assert.equal(existsSync(join(tree.root, ".codegraph", "pi-code-intelligence")), false);
    } finally {
      await manager.close();
      tree.cleanup();
    }
  });

  test("knowledge policy ignores hidden directories generically", () => {
    assert.equal(isIgnoredDirectory(".legacy-index"), true);
    assert.equal(isIgnoredDirectory(".cache"), true);
    assert.equal(isIgnoredDirectory(".git"), true);
    assert.equal(isIgnoredDirectory("src"), false);
    assert.equal(isIgnoredDirectory("docs"), false);
  });
});
