import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { DEFAULT_RRF_K, reciprocalRankFusion } from "../../../../lib/intelligence/ranking/rrf.ts";
import { classifyPath, dedupeCandidates, definesQueriedTerm, selectGroups } from "../../../../lib/intelligence/ranking/select.ts";
import type { Candidate } from "../../../../lib/intelligence/retrieval/candidates.ts";

/**
 * Ranking rules from TECHNICAL_SPEC §3: rank fusion instead of comparable-looking raw scores,
 * reserved primary slots, production before test, grouped evidence, overlapping-range dedup and a
 * stable deterministic order.
 */

function candidate(overrides: Partial<Candidate> & { id: string; relativePath: string }): Candidate {
  return {
    provider: "codegraph",
    operation: "query --json",
    kind: "symbol",
    startLine: 1,
    endLine: 5,
    symbol: "refreshSession",
    confidence: "verified",
    freshness: "current",
    contentHash: "0".repeat(64),
    rank: 0,
    depth: 0,
    ...overrides,
  };
}

describe("reciprocal rank fusion", () => {
  test("fuses with 1/(k+rank) using one-based ranks", () => {
    const fused = reciprocalRankFusion([
      { source: "codegraph", ids: ["a", "b"] },
      { source: "ripgrep", ids: ["b", "c"] },
    ]);
    assert.equal(DEFAULT_RRF_K, 60);
    assert.deepEqual(
      fused.map((entry) => entry.id),
      ["b", "a", "c"],
    );
    const scores = new Map(fused.map((entry) => [entry.id, entry.score]));
    assert.ok(Math.abs((scores.get("a") ?? 0) - 1 / 61) < 1e-12);
    assert.ok(Math.abs((scores.get("c") ?? 0) - 1 / 62) < 1e-12);
    assert.ok(Math.abs((scores.get("b") ?? 0) - (1 / 62 + 1 / 61)) < 1e-12);
  });

  test("records which provider ranked each id at which position", () => {
    const fused = reciprocalRankFusion([
      { source: "codegraph", ids: ["a", "b"] },
      { source: "ripgrep", ids: ["b"] },
    ]);
    const b = fused.find((entry) => entry.id === "b");
    assert.deepEqual(b?.sources, [
      { source: "codegraph", rank: 2 },
      { source: "ripgrep", rank: 1 },
    ]);
  });

  test("the constant is tunable and changes the balance", () => {
    const lists = [
      { source: "codegraph", ids: ["a"] },
      { source: "ripgrep", ids: ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k"] },
    ];
    const flat = reciprocalRankFusion(lists, 1);
    const wide = reciprocalRankFusion(lists, 1_000);
    assert.deepEqual(flat[0]?.id, "a");
    assert.deepEqual(wide[0]?.id, "a");
    const flatSecond = flat[1]?.id;
    const wideSecond = wide[1]?.id;
    assert.equal(flatSecond, "b");
    assert.equal(wideSecond, "b");
    assert.ok((flat[1]?.score ?? 0) > (wide[1]?.score ?? 0) / 2);
  });

  test("ties break by id so the order is stable across runs", () => {
    const lists = [
      { source: "codegraph", ids: ["b"] },
      { source: "ripgrep", ids: ["a"] },
    ];
    assert.deepEqual(
      reciprocalRankFusion(lists).map((entry) => entry.id),
      ["a", "b"],
    );
    assert.deepEqual(reciprocalRankFusion(lists), reciprocalRankFusion(lists));
  });

  test("an empty rank list contributes nothing", () => {
    assert.deepEqual(reciprocalRankFusion([{ source: "codegraph", ids: [] }]), []);
  });
});

describe("grouping, primary reservation and dedup", () => {
  const TERMS = ["refreshSession"];

  test("paths are classified by where they live", () => {
    assert.equal(classifyPath("tests/auth/session.test.ts"), "test");
    assert.equal(classifyPath("src/auth/session.spec.ts"), "test");
    assert.equal(classifyPath("src/auth/session.ts"), "production");
    assert.equal(classifyPath("contracts/tools.ts"), "contract");
    assert.equal(classifyPath("src/auth/types.ts"), "contract");
    assert.equal(classifyPath("config/settings.json"), "config");
  });

  test("a production definition of the matched symbol keeps a primary slot even when a test ranks first", () => {
    const testHit = candidate({ id: "test-hit", relativePath: "tests/session.test.ts", rank: 0 });
    const production = candidate({ id: "prod-hit", relativePath: "src/session.ts", rank: 1 });
    const selection = selectGroups([testHit, production], { terms: TERMS, primarySlots: 2 });

    const primary = selection.groups.find((group) => group.group === "primary");
    assert.deepEqual(
      primary?.items.map((item) => item.relativePath),
      ["src/session.ts"],
    );
    const tests = selection.groups.find((group) => group.group === "test");
    assert.deepEqual(
      tests?.items.map((item) => item.relativePath),
      ["tests/session.test.ts"],
    );
    assert.equal(tests?.label, "Test candidate");
  });

  test("test matches never take a primary slot", () => {
    const hits = [
      candidate({ id: "t1", relativePath: "tests/a.test.ts", rank: 0 }),
      candidate({ id: "t2", relativePath: "tests/b.test.ts", rank: 1 }),
      candidate({ id: "p1", relativePath: "src/a.ts", rank: 2 }),
    ];
    const selection = selectGroups(hits, { terms: TERMS, primarySlots: 3 });
    const primary = selection.groups.find((group) => group.group === "primary");
    assert.equal(primary?.items.length, 1);
    assert.equal(selection.groups.find((group) => group.group === "test")?.items.length, 2);
  });

  test("a primary slot is reserved only for a definition whose name matches the query", () => {
    const unrelated = candidate({ id: "other", relativePath: "src/other.ts", symbol: "unrelated", rank: 0 });
    const matching = candidate({ id: "match", relativePath: "src/session.ts", symbol: "refreshSession", rank: 1 });
    const selection = selectGroups([unrelated, matching], { terms: TERMS, primarySlots: 1 });
    assert.deepEqual(
      selection.groups.find((group) => group.group === "primary")?.items.map((item) => item.id),
      ["match"],
    );
    assert.ok(selection.groups.some((group) => group.group === "reference"));
  });

  test("a tests request places test candidates after primary definitions and ahead of other context", () => {
    const primary = candidate({ id: "primary", relativePath: "src/session.ts", rank: 0 });
    const tests = candidate({ id: "test", relativePath: "tests/session.test.ts", symbol: "refreshSession", rank: 1 });
    const caller = candidate({
      id: "caller",
      relativePath: "src/middleware.ts",
      kind: "relation",
      relation: "calls",
      direction: "callers",
      symbol: "requireSession",
      relatedSymbol: "refreshSession",
    });
    const dependency = candidate({
      id: "dependency",
      relativePath: "src/tokens.ts",
      kind: "relation",
      relation: "calls",
      direction: "callees",
      symbol: "issueToken",
      relatedSymbol: "refreshSession",
    });
    const hits = [caller, dependency, tests, primary];

    const ordinary = selectGroups(hits, { terms: TERMS });
    assert.deepEqual(ordinary.groups.map((group) => group.group), ["primary", "caller", "dependency", "test"]);
    const requested = selectGroups(hits, { terms: TERMS, testsFirst: true });
    assert.deepEqual(requested.groups.map((group) => group.group), ["primary", "test", "caller", "dependency"]);
    assert.deepEqual(
      requested.groups.find((group) => group.group === "test")?.items.map((item) => item.id),
      ["test"],
    );
    assert.deepEqual(
      requested.groups.find((group) => group.group === "primary")?.items.map((item) => item.id),
      ["primary"],
    );
  });

  test("priorityGroups lead after primary, deduped, ahead of the existing order", () => {
    const primary = candidate({ id: "primary", relativePath: "src/session.ts", rank: 0 });
    const tests = candidate({ id: "test", relativePath: "tests/session.test.ts", symbol: "refreshSession", rank: 1 });
    const caller = candidate({
      id: "caller",
      relativePath: "src/middleware.ts",
      kind: "relation",
      relation: "calls",
      direction: "callers",
      symbol: "requireSession",
      relatedSymbol: "refreshSession",
    });
    const dependency = candidate({
      id: "dependency",
      relativePath: "src/tokens.ts",
      kind: "relation",
      relation: "calls",
      direction: "callees",
      symbol: "issueToken",
      relatedSymbol: "refreshSession",
    });
    const hits = [dependency, caller, tests, primary];
    const prioritized = selectGroups(hits, { terms: TERMS, priorityGroups: ["caller", "test", "caller"] });
    assert.deepEqual(prioritized.groups.map((group) => group.group), ["primary", "caller", "test", "dependency"]);
    // Without a multi-intent request the shipped tests-first order is preserved.
    const shipped = selectGroups(hits, { terms: TERMS, testsFirst: true });
    assert.deepEqual(shipped.groups.map((group) => group.group), ["primary", "test", "caller", "dependency"]);
  });

  test("relations become caller and dependency groups with both ends named", () => {
    const caller = candidate({
      id: "caller",
      relativePath: "src/middleware.ts",
      kind: "relation",
      relation: "calls",
      direction: "callers",
      symbol: "requireSession",
      relatedSymbol: "refreshSession",
    });
    const callee = candidate({
      id: "callee",
      relativePath: "src/tokens.ts",
      kind: "relation",
      relation: "calls",
      direction: "callees",
      symbol: "issueToken",
      relatedSymbol: "refreshSession",
    });
    const selection = selectGroups([caller, callee], { terms: TERMS });
    assert.deepEqual(
      selection.groups.map((group) => group.group),
      ["caller", "dependency"],
    );
    assert.equal(selection.groups[0]?.label, "Caller");
    assert.equal(selection.groups[1]?.label, "Dependency");
  });

  test("contract files and interfaces are grouped as contracts", () => {
    const fromContracts = candidate({ id: "c1", relativePath: "contracts/tools.ts", symbol: "ExploreInput" });
    const types = candidate({ id: "c2", relativePath: "src/auth/types.ts", symbol: "SessionResult" });
    const selection = selectGroups([fromContracts, types], { terms: TERMS });
    assert.equal(selection.groups.find((group) => group.group === "contract")?.items.length, 2);
  });

  test("overlapping ranges in one file deduplicate and keep the better-ranked item", () => {
    const symbol = candidate({ id: "symbol", relativePath: "src/session.ts", startLine: 10, endLine: 12, rank: 0 });
    const importLine = candidate({
      id: "import",
      relativePath: "src/session.ts",
      startLine: 11,
      endLine: 11,
      kind: "text-match",
      rank: 1,
    });
    const distant = candidate({ id: "distant", relativePath: "src/session.ts", startLine: 40, endLine: 44, rank: 0 });

    const deduped = dedupeCandidates([symbol, importLine, distant]);
    assert.deepEqual(
      deduped.map((item) => item.id),
      ["symbol", "distant"],
    );
  });

  test("dedup keeps a non-overlapping range in the same file", () => {
    const first = candidate({ id: "a", relativePath: "src/session.ts", startLine: 1, endLine: 5 });
    const second = candidate({ id: "b", relativePath: "src/session.ts", startLine: 6, endLine: 9 });
    assert.deepEqual(
      dedupeCandidates([first, second]).map((item) => item.id),
      ["a", "b"],
    );
  });

  test("groups and items keep a stable deterministic order", () => {
    const items = [
      candidate({ id: "z", relativePath: "src/z.ts", rank: 1 }),
      candidate({ id: "a", relativePath: "src/a.ts", rank: 0 }),
      candidate({ id: "ref", relativePath: "src/ref.ts", kind: "text-match", rank: 2 }),
    ];
    const first = selectGroups(items, { terms: TERMS });
    const second = selectGroups(items, { terms: TERMS });
    assert.deepEqual(first, second);
    assert.deepEqual(
      first.groups.map((group) => group.group),
      ["primary", "reference"],
    );
    const primaries = first.groups[0]?.items.map((item) => item.id) ?? [];
    assert.deepEqual(primaries, ["a", "z"]);
  });

  test("expansion candidates never outrank initial evidence", () => {
    const initial = candidate({ id: "initial", relativePath: "src/session.ts", rank: 5 });
    const expanded = candidate({
      id: "expanded",
      relativePath: "src/middleware.ts",
      kind: "relation",
      relation: "calls",
      direction: "callers",
      symbol: "requireSession",
      relatedSymbol: "refreshSession",
      rank: 0,
      depth: 1,
    });
    const selection = selectGroups([initial, expanded], { terms: TERMS });
    assert.deepEqual(
      selection.groups.map((group) => group.group),
      ["primary", "caller"],
    );
  });

  test("a containing name never takes a primary slot when an exact match exists", () => {
    const containing = candidate({
      id: "containing",
      relativePath: "src/session/refresh-legacy.ts",
      symbol: "refreshSessionLegacy",
      rank: 0,
    });
    const exact = candidate({ id: "exact", relativePath: "src/session/refresh.ts", symbol: "refreshSession", rank: 1 });
    const selection = selectGroups([containing, exact], { terms: TERMS, primarySlots: 3 });

    const primary = selection.groups.find((group) => group.group === "primary");
    assert.deepEqual(primary?.items.map((item) => item.id), ["exact"]);
    assert.equal(primary?.label, "Primary implementation");
    assert.ok(
      selection.groups.some(
        (group) => group.group === "reference" && group.items.some((item) => item.id === "containing"),
      ),
      "the containing name stays visible as a related definition",
    );
  });

  test("an exact match wins the primary order even when fusion ranked the container first", () => {
    const containing = candidate({ id: "a-containing", relativePath: "src/a.ts", symbol: "refreshSessionHelper", rank: 0 });
    const exact = candidate({ id: "z-exact", relativePath: "src/z.ts", symbol: "refreshSession", rank: 1 });
    const selection = selectGroups([containing, exact], { terms: TERMS, primarySlots: 3 });
    assert.deepEqual(
      selection.groups.find((group) => group.group === "primary")?.items.map((item) => item.id),
      ["z-exact"],
    );
  });

  test("a case-insensitive exact match is still exact", () => {
    const selection = selectGroups([candidate({ id: "ci", relativePath: "src/a.ts", symbol: "RefreshSession" })], {
      terms: ["refreshSession"],
    });
    assert.equal(selection.groups[0]?.group, "primary");
    assert.equal(selection.groups[0]?.label, "Primary implementation");
  });

  test("without an exact match the closest names stay primary and are labeled inexact", () => {
    const selection = selectGroups(
      [candidate({ id: "near", relativePath: "src/a.ts", symbol: "refreshSessionLegacy" })],
      { terms: ["refreshSession"] },
    );
    const primary = selection.groups.find((group) => group.group === "primary");
    assert.deepEqual(primary?.items.map((item) => item.id), ["near"]);
    assert.match(primary?.label ?? "", /inexact/i);
  });

  test("import and file nodes are locations, never primary implementations", () => {
    const imported = candidate({
      id: "import",
      relativePath: "src/session/refresh.ts",
      startLine: 1,
      endLine: 1,
      symbol: "../session/refresh.ts",
      symbolKind: "import",
    });
    const fileNode = candidate({
      id: "file",
      relativePath: "src/session/refresh.ts",
      startLine: 1,
      endLine: 13,
      symbol: "refresh.ts",
      symbolKind: "file",
    });
    const selection = selectGroups([imported, fileNode], { terms: ["refresh.ts"], primarySlots: 3 });
    assert.equal(selection.groups.some((group) => group.group === "primary"), false);
  });

  test("a caller relation overlapping a kept symbol range is not hidden by dedup", () => {
    const definition = candidate({
      id: "definition",
      relativePath: "src/legacy/compat.ts",
      startLine: 5,
      endLine: 7,
      symbol: "legacyRefresh",
      rank: 0,
    });
    const call = candidate({
      id: "call",
      relativePath: "src/legacy/compat.ts",
      startLine: 5,
      endLine: 7,
      kind: "relation",
      relation: "calls",
      direction: "callers",
      symbol: "legacyRefresh",
      relatedSymbol: "refreshSession",
      rank: 1,
    });

    const deduped = dedupeCandidates([definition, call]);
    assert.equal(deduped.length, 2, "the relation evidence survives the overlapping definition");
    assert.deepEqual(
      deduped.map((item) => item.kind),
      ["symbol", "relation"],
    );
  });
});

describe("definition match for the textual fallback", () => {
  test("a function definition of the queried name is authoritative on its own", () => {
    const defined = candidate({
      id: "definition",
      relativePath: "src/session.ts",
      symbol: "refreshSession",
      symbolKind: "function",
    });
    assert.equal(definesQueriedTerm([defined], ["refreshSession"]), true);
  });

  test("a property declaration is not a definition site of the token", () => {
    const property = candidate({
      id: "property",
      relativePath: "src/config.ts",
      symbol: "retryBudget",
      symbolKind: "property",
    });
    assert.equal(definesQueriedTerm([property], ["retryBudget"]), false);
  });

  test("an import or file node never defines a name", () => {
    for (const symbolKind of ["import", "file"]) {
      const node = candidate({
        id: `node-${symbolKind}`,
        relativePath: "src/session.ts",
        symbol: "refreshSession",
        symbolKind,
      });
      assert.equal(definesQueriedTerm([node], ["refreshSession"]), false, symbolKind);
    }
  });

  test("a name that merely contains the term is not an exact definition", () => {
    const near = candidate({
      id: "near",
      relativePath: "src/session/refresh-legacy.ts",
      symbol: "refreshSessionLegacy",
      symbolKind: "function",
    });
    assert.equal(definesQueriedTerm([near], ["refreshSession"]), false);
  });

  test("a case-insensitive exact definition still counts", () => {
    const defined = candidate({
      id: "definition",
      relativePath: "src/session.ts",
      symbol: "RefreshSession",
      symbolKind: "function",
    });
    assert.equal(definesQueriedTerm([defined], ["refreshSession"]), true);
  });
});
