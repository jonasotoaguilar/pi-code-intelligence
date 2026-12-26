/**
 * Manager-less CIE provider freshness (S35 safety gate / S41 / T16):
 * a cached snapshot may be served only while it can be shown to match
 * the workspace. Unchanged code must NOT trigger a full reload across
 * many searches; an added, modified, or deleted file must be detected.
 */
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { describe, test } from "node:test";

import { createCodeIntelligenceProvider } from "../../lib/providers/code-intelligence.ts";
import { loadWorkspaceSnapshot, type LoadWorkspaceSnapshotOptions } from "../../lib/code-intelligence/snapshot.ts";
import { contextFor, makeTempTree } from "./workspace/support.ts";

function fixture() {
  const tree = makeTempTree("pi-cie-freshness-");
  tree.write("package.json", JSON.stringify({ name: "freshness", type: "module" }) + "\n");
  tree.write("src/a.ts", "export function alphaFresh(): string { return \"alpha\"; }\n");
  tree.write("src/b.ts", "export const betaFresh = 1;\n");
  let loads = 0;
  const countingLoader = async (options: LoadWorkspaceSnapshotOptions) => {
    loads += 1;
    return loadWorkspaceSnapshot(options);
  };
  const provider = createCodeIntelligenceProvider({ snapshotLoader: countingLoader });
  return { tree, provider, loads: () => loads };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("manager-less provider freshness", () => {
  test("(a) unchanged workspace: loader invoked once across many searches", async () => {
    const { tree, provider, loads } = fixture();
    try {
      const ctx = contextFor(tree.root);
      for (let i = 0; i < 10; i++) {
        const result = await provider.search(ctx, { term: "alphaFresh" });
        assert.ok(JSON.stringify(result).includes("alphaFresh"), `search ${i}: ${JSON.stringify(result)}`);
      }
      assert.equal(loads(), 1, `expected exactly 1 load, got ${loads()}`);
    } finally {
      tree.cleanup();
      await provider.close();
    }
  });

  test("(b) added file is detected and new symbol found (no stale complete claim)", async () => {
    const { tree, provider, loads } = fixture();
    try {
      const ctx = contextFor(tree.root);
      const before = await provider.search(ctx, { term: "gammaUniqueFresh" });
      assert.ok(!JSON.stringify(before).includes("gammaUniqueFresh"));
      const afterWarm = loads();
      tree.write("src/c.ts", "export function gammaUniqueFresh(): string { return \"gamma\"; }\n");
      const after = await provider.search(ctx, { term: "gammaUniqueFresh" });
      assert.ok(JSON.stringify(after).includes("gammaUniqueFresh"),
        `added symbol not found: ${JSON.stringify(after).slice(0, 800)}`);
      assert.ok(loads() > afterWarm, "correct answer without reload implies stale cache leaked");
    } finally {
      tree.cleanup();
      await provider.close();
    }
  });

  test("(c) modified file is detected", async () => {
    const { tree, provider, loads } = fixture();
    try {
      const ctx = contextFor(tree.root);
      const before = await provider.search(ctx, { term: "alphaFresh" });
      assert.ok(JSON.stringify(before).includes("alphaFresh"));
      const afterWarm = loads();
      await sleep(10);
      tree.write("src/a.ts", "export function alphaRenamedFresh(): string { return \"alpha-v2-longer\"; }\n");
      const after = await provider.search(ctx, { term: "alphaRenamedFresh" });
      assert.ok(JSON.stringify(after).includes("alphaRenamedFresh"),
        `modified symbol not found: ${JSON.stringify(after).slice(0, 800)}`);
      assert.ok(loads() > afterWarm, "modified file served without reload");
      const gone = await provider.search(ctx, { term: "alphaFresh" });
      assert.ok(!JSON.stringify(gone).includes('"name":"alphaFresh"'),
        `old symbol still reported after modification: ${JSON.stringify(gone).slice(0, 800)}`);
    } finally {
      tree.cleanup();
      await provider.close();
    }
  });

  test("(d) deleted file is no longer reported", async () => {
    const { tree, provider, loads } = fixture();
    try {
      const ctx = contextFor(tree.root);
      const before = await provider.search(ctx, { term: "betaFresh" });
      assert.ok(JSON.stringify(before).includes("betaFresh"));
      const afterWarm = loads();
      rmSync(tree.path("src/b.ts"));
      const after = await provider.search(ctx, { term: "betaFresh" });
      assert.ok(!JSON.stringify(after).includes("betaFresh"),
        `deleted symbol still reported: ${JSON.stringify(after).slice(0, 800)}`);
      assert.ok(loads() > afterWarm, "deletion served without reload");
    } finally {
      tree.cleanup();
      await provider.close();
    }
  });
});
