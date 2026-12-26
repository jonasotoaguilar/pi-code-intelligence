import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  buildProjectDocIndex,
  getBm25StatsBuildCount,
  searchProjectDocIndex,
} from "../../lib/intelligence/context/project-index.ts";

const SHARED = "# Shared Widgets Guide\n\nquixotize the underloader before assembling widgets.\n";

describe("BM25 precomputed stats (S54)", () => {
  test("(a) repeated query returns identical results and stats are built once", () => {
    const idx = buildProjectDocIndex([
      { path: "docs/guide.md", text: SHARED },
      { path: "docs/other.md", text: "# Cooking\n\nBoil pasta slowly.\n" },
    ]);
    assert.equal(getBm25StatsBuildCount(idx), 1);
    const first = searchProjectDocIndex(idx, "quixotize widgets");
    for (let i = 0; i < 5; i += 1) {
      assert.deepEqual(searchProjectDocIndex(idx, "quixotize widgets"), first);
    }
    assert.equal(getBm25StatsBuildCount(idx), 1);
  });

  test("(b) identical content at two paths is found by either path/heading", () => {
    const idx = buildProjectDocIndex([
      { path: "docs/alpha-handbook.md", text: SHARED },
      { path: "docs/beta-manual.md", text: SHARED },
    ]);
    // duplicate file is still recorded as duplicating the first
    assert.ok(idx.files.some((f) => f.path === "docs/beta-manual.md" && f.duplicateOf === "docs/alpha-handbook.md"));
    const byBetaPath = searchProjectDocIndex(idx, "beta manual");
    assert.ok(byBetaPath.some((h) => h.path === "docs/beta-manual.md"), "beta path query finds beta copy");
    const byBody = searchProjectDocIndex(idx, "quixotize");
    const paths = new Set(byBody.map((h) => h.path));
    assert.ok(paths.has("docs/alpha-handbook.md") && paths.has("docs/beta-manual.md"), "body query finds both copies");
  });

  test("(b2) identical paragraph under another heading is retrievable at that heading", () => {
    const idx = buildProjectDocIndex([
      { path: "docs/one.md", text: "# Alphaones\n\nboilerplate shared sentence here.\n" },
      { path: "docs/two.md", text: "# Betaones\n\nboilerplate shared sentence here.\n" },
    ]);
    const hits = searchProjectDocIndex(idx, "betaones boilerplate");
    assert.ok(hits.some((h) => h.path === "docs/two.md" && h.chunkKind === "paragraph"), "second heading's paragraph retrievable");
  });

  test("(c) repeated queries on a larger corpus are far cheaper than rebuilding per query", () => {
    const files = Array.from({ length: 200 }, (_, f) => ({
      path: `docs/file-${f}.md`,
      text: `# Topic${f} Guide\n\n${Array.from({ length: 12 }, (_, p) => `Paragraph ${p} about widget${f} and gadget${p} with common terms assembly testing.`).join("\n\n")}`,
    }));
    const idx = buildProjectDocIndex(files);
    assert.equal(getBm25StatsBuildCount(idx), 1);

    const queries = Array.from({ length: 50 }, (_, i) => `widget${i * 3} gadget${i % 12}`);

    // Prepared repeated queries.
    const qStart = performance.now();
    for (const q of queries) searchProjectDocIndex(idx, q);
    const queryTotalMs = performance.now() - qStart;

    // Baseline proxy for the old behaviour: rebuilding the whole index
    // (incl. stats) once per query, 10 queries to keep the test fast.
    const bStart = performance.now();
    for (let i = 0; i < 10; i += 1) buildProjectDocIndex(files);
    const rebuildTotalMs = performance.now() - bStart;

    const perQueryMs = queryTotalMs / queries.length;
    console.log(`[S54] prepared query p50-ish mean=${perQueryMs.toFixed(3)}ms total50=${queryTotalMs.toFixed(1)}ms rebuild10=${rebuildTotalMs.toFixed(1)}ms statsBuilds=${getBm25StatsBuildCount(idx)}`);
    assert.equal(getBm25StatsBuildCount(idx), 1);
    // Clear margin only: 50 prepared queries must beat 10 full rebuilds.
    assert.ok(queryTotalMs < rebuildTotalMs, `prepared ${queryTotalMs.toFixed(1)}ms !< rebuild10 ${rebuildTotalMs.toFixed(1)}ms`);
  });
});
