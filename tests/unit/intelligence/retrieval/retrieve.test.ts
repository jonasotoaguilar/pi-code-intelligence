import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import type { Evidence, EvidenceOutcome, RelationQuery } from "../../../../contracts/evidence.ts";
import { retrieveExploration } from "../../../../lib/intelligence/retrieval/retrieve.ts";
import { formatExploreResult } from "../../../../lib/intelligence/retrieval/render.ts";
import { createCodeIntelligenceProvider } from "../../../../lib/providers/code-intelligence.ts";
import {
  contextFor,
  createFixture,
  evidenceResult,
  fakeStructural,
  fakeTextual,
  MIDDLEWARE_SOURCE,
  refTo,
  SESSION_SOURCE,
  sha256,
  TYPES_SOURCE,
  type Fixture,
} from "../support.ts";

/**
 * The retrieval pipeline (TECHNICAL_SPEC §3, PRD E-01..E-04): one bounded call that combines the
 * structural provider with textual evidence, expands within budgets, verifies source, and reports
 * every fallback, limit and gap instead of inventing an answer.
 */

let fixture: Fixture;
let hashes: Record<string, string>;

before(async () => {
  fixture = await createFixture();
  hashes = {
    "src/session.ts": await fixture.hash("src/session.ts"),
    "src/middleware.ts": await fixture.hash("src/middleware.ts"),
    "src/types.ts": await fixture.hash("src/types.ts"),
    "src/config.ts": await fixture.hash("src/config.ts"),
    "config/gateway.json": await fixture.hash("config/gateway.json"),
    "tests/session.test.ts": await fixture.hash("tests/session.test.ts"),
  };
});

after(async () => {
  await fixture.cleanup();
});

function workspaceId(): string {
  return sha256(`workspace:${fixture.root}`);
}

function symbol(
  relativePath: string,
  startLine: number,
  endLine: number,
  name: string,
  symbolKind = "function",
): Evidence {
  const contentHash = hashes[relativePath];
  assert.ok(contentHash, `missing hash for ${relativePath}`);
  return {
    id: `codegraph:${relativePath}:${name}`,
    kind: "symbol",
    provenance: { provider: "codegraph", operation: "query --json", revision: "gen-1" },
    confidence: "verified",
    freshness: "current",
    refs: [refTo(workspaceId(), contentHash, relativePath, startLine, endLine, name)],
    name,
    symbolKind,
  };
}

function relation(
  relativePath: string,
  startLine: number,
  endLine: number,
  from: string,
  to: string,
  confidence: "inferred" | "ambiguous" = "inferred",
): Evidence {
  const contentHash = hashes[relativePath];
  assert.ok(contentHash, `missing hash for ${relativePath}`);
  return {
    id: `codegraph:callers:${relativePath}:${from}`,
    kind: "relation",
    provenance: { provider: "codegraph", operation: "callers --json", revision: "gen-1" },
    confidence,
    freshness: "current",
    refs: [refTo(workspaceId(), contentHash, relativePath, startLine, endLine, from)],
    relation: "calls",
    from,
    to,
  };
}

function cieSymbol(
  relativePath: string,
  startLine: number,
  endLine: number,
  name: string,
): Evidence {
  const contentHash = hashes[relativePath];
  assert.ok(contentHash, `missing hash for ${relativePath}`);
  return {
    id: `cie:${relativePath}:${name}`,
    kind: "symbol",
    provenance: { provider: "cie", operation: "search:declaration", revision: "cie-1" },
    confidence: "verified",
    freshness: "current",
    refs: [refTo(workspaceId(), contentHash, relativePath, startLine, endLine, name)],
    name,
    symbolKind: "function",
  };
}

function cieRelation(
  relativePath: string,
  startLine: number,
  endLine: number,
  from: string,
  to: string,
): Evidence {
  const contentHash = hashes[relativePath];
  assert.ok(contentHash, `missing hash for ${relativePath}`);
  return {
    id: `cie:callers:${relativePath}:${from}`,
    kind: "relation",
    provenance: { provider: "cie", operation: "relationships:callers:resolved", revision: "cie-1" },
    confidence: "inferred",
    freshness: "current",
    refs: [refTo(workspaceId(), contentHash, relativePath, startLine, endLine, from)],
    relation: "calls",
    from,
    to,
  };
}

/** Labels a scripted structural double as the CIE composition (providerName + fallback). */
function asCie<T>(provider: T, fallbackProviderName?: string): T {
  const labeled = provider as unknown as Record<string, unknown>;
  labeled["providerName"] = "cie";
  if (fallbackProviderName !== undefined) labeled["fallbackProviderName"] = fallbackProviderName;
  return provider;
}

function textMatch(relativePath: string, line: number, preview: string): Evidence {
  const contentHash = hashes[relativePath];
  assert.ok(contentHash, `missing hash for ${relativePath}`);
  return {
    id: `rg:${relativePath}:${String(line)}`,
    kind: "text-match",
    provenance: { provider: "ripgrep", operation: "rg --json", revision: contentHash },
    confidence: "verified",
    freshness: "current",
    refs: [refTo(workspaceId(), contentHash, relativePath, line, line)],
    mode: "literal",
    line,
    preview,
  };
}

function callersOf(
  map: Record<string, Evidence[]>,
  limits: readonly string[] = [],
): (query: RelationQuery) => EvidenceOutcome {
  return (query) => {
    const items = map[query.symbol] ?? [];
    return evidenceResult(items, limits);
  };
}

describe("explore retrieval", () => {
  test("does not pass multiline implementation prose as one textual search pattern", async () => {
    const query = 'Add a timeout in `src/session.ts`.\nReject invalid values with new TypeError("invalid timeout").';
    const patterns: string[] = [];
    const textual = fakeTextual((request) => {
      patterns.push(request.pattern);
      return evidenceResult([]);
    });
    await retrieveExploration({ query, ctx: contextFor(fixture.root) }, { textual, now: () => 0 });
    assert.ok(patterns.length > 0);
    assert.ok(patterns.every((pattern) => !/[\r\n]/.test(pattern)), JSON.stringify(patterns));
  });

  test("searches every explicit file named in a multi-file request", async () => {
    const query = "Where is the timeout handled in lib/utils.js, lib/response.js, and lib/application.js?";
    const structural = fakeStructural();
    const textual = fakeTextual();
    await retrieveExploration({ query, ctx: contextFor(fixture.root) }, { structural, textual, now: () => 0 });
    const searched = [...structural.searches.map((request) => request.term), ...textual.searches.map((request) => request.pattern)];
    for (const file of ["utils.js", "response.js", "application.js"]) {
      assert.ok(searched.includes(file), `${file} was not searched: ${JSON.stringify(searched)}`);
    }
  });

  test("a flow question returns the implementation, a caller and the test candidate with exact snippets", async () => {
    const structural = fakeStructural({
      search: (query) => {
        if (query.term === "refresh") {
          return evidenceResult([symbol("src/session.ts", 10, 12, "refreshSession")]);
        }
        if (query.term === "session") {
          return evidenceResult([
            symbol("src/session.ts", 6, 8, "validateSession"),
            symbol("src/types.ts", 1, 3, "SessionResult", "interface"),
          ]);
        }
        return evidenceResult([]);
      },
      relationships: callersOf({
        refreshSession: [
          relation("src/middleware.ts", 3, 5, "requireSession", "refreshSession"),
          relation("tests/session.test.ts", 3, 5, "testRefresh", "refreshSession"),
        ],
      }),
    });
    const textual = fakeTextual((query) =>
      query.pattern === "refresh"
        ? evidenceResult([textMatch("src/session.ts", 10, "export function refreshSession(")])
        : evidenceResult([textMatch("tests/session.test.ts", 4, "  refreshSession({ id: \"a\", expiresAt: 0 });")]),
    );

    const result = await retrieveExploration(
      { query: "How does session refresh work?", ctx: contextFor(fixture.root) },
      { structural, textual, now: () => 0 },
    );

    assert.equal(result.outcome, "found", JSON.stringify(result.coverage));
    const primary = result.groups.find((group) => group.group === "primary");
    assert.ok(primary, "no primary group");
    const implementation = primary.items.find((item) => item.symbol === "refreshSession");
    assert.ok(implementation, JSON.stringify(primary.items));
    assert.equal(implementation.relativePath, "src/session.ts");
    assert.equal(implementation.startLine, 10);
    assert.equal(implementation.endLine, 12);
    assert.equal(implementation.provenance.provider, "codegraph");
    assert.equal(implementation.confidence, "verified");
    assert.equal(implementation.freshness, "current");
    assert.equal(
      implementation.snippet,
      "export function refreshSession(state: SessionState): SessionState {\n  return { ...state, expiresAt: Date.now() + 60_000 };\n}\n",
    );

    const caller = result.groups.find((group) => group.group === "caller");
    assert.ok(caller, "no caller group");
    assert.equal(caller.label, "Caller");
    assert.deepEqual(
      caller.items.map((item) => [item.relativePath, item.symbol, item.relatedSymbol]),
      [["src/middleware.ts", "requireSession", "refreshSession"]],
    );

    const testGroup = result.groups.find((group) => group.group === "test");
    assert.ok(testGroup, "no test candidate group");
    assert.equal(testGroup.label, "Test candidate");
    assert.deepEqual(
      testGroup.items.map((item) => item.relativePath),
      ["tests/session.test.ts"],
    );
    assert.equal(
      testGroup.items.every((item) => item.snippet === undefined),
      true,
      "a test match is a location, not a snippet claim",
    );

    assert.deepEqual(
      result.coverage.providers.map((provider) => [provider.name, provider.role, provider.status]),
      [
        ["cie", "structural", "answered"],
        ["ripgrep", "textual", "answered"],
      ],
    );
    assert.equal(result.coverage.completeness, "complete-within-scope");
    assert.ok(result.coverage.estimatedTokens > 0);
    assert.deepEqual(result.intent, { shape: "question", mode: "hybrid" });
  });

  test("the default (unlabelled) structural provider reports cie, keeping its evidence provenance", async () => {
    const structural = fakeStructural({
      search: () => evidenceResult([symbol("src/session.ts", 10, 12, "refreshSession")]),
      relationships: callersOf({
        refreshSession: [relation("src/middleware.ts", 3, 5, "requireSession", "refreshSession")],
      }),
    });
    const result = await retrieveExploration(
      { query: "who calls refreshSession?", ctx: contextFor(fixture.root) },
      { structural, textual: fakeTextual(), now: () => 0 },
    );
    const primary = result.groups.find((group) => group.group === "primary");
    assert.ok(primary, JSON.stringify(result.groups));
    assert.deepEqual(primary.items[0]?.provenance, { provider: "codegraph", operation: "query --json" });
    const caller = result.groups.find((group) => group.group === "caller");
    assert.ok(caller, JSON.stringify(result.groups));
    assert.deepEqual(caller.items[0]?.provenance, { provider: "codegraph", operation: "callers --json" });
    const report = result.coverage.providers.find((p) => p.role === "structural");
    assert.deepEqual([report?.name, report?.status], ["cie", "answered"]);
  });

  test("a cie-labelled provider reports cie provenance with its real operations", async () => {
    const structural = asCie(
      fakeStructural({
        search: (query) =>
          query.term === "refreshSession"
            ? evidenceResult([cieSymbol("src/session.ts", 10, 12, "refreshSession")])
            : evidenceResult([]),
        relationships: callersOf({
          refreshSession: [cieRelation("src/middleware.ts", 3, 5, "requireSession", "refreshSession")],
        }),
      }),
    );
    const result = await retrieveExploration(
      { query: "who calls refreshSession?", ctx: contextFor(fixture.root) },
      { structural, textual: fakeTextual(), now: () => 0 },
    );
    assert.equal(result.outcome, "found", JSON.stringify(result.coverage));
    const primary = result.groups.find((group) => group.group === "primary");
    assert.ok(primary, JSON.stringify(result.groups));
    assert.deepEqual(primary.items[0]?.provenance, { provider: "cie", operation: "search:declaration" });
    const caller = result.groups.find((group) => group.group === "caller");
    assert.ok(caller, JSON.stringify(result.groups));
    assert.deepEqual(caller.items[0]?.provenance, {
      provider: "cie",
      operation: "relationships:callers:resolved",
    });
    const report = result.coverage.providers.find((p) => p.role === "structural");
    assert.equal(report?.name, "cie");
    assert.equal(report?.status, "answered");
    const rendered = formatExploreResult(result);
    assert.match(rendered, /providers: cie \(structural\) answered/);
    assert.doesNotMatch(rendered, /codegraph/);
  });

  test("delegated fallback evidence keeps the fallback provider provenance and is labelled cie+other-index-fallback", async () => {
    const delegated: EvidenceOutcome = {
      status: "partial",
      value: {
        items: [relation("src/middleware.ts", 3, 5, "requireSession", "refreshSession")],
        completeness: "partial",
        unresolved: [],
        limits: ["fallback:cie-unsupported:relationships:multilang-relationships-unsupported"],
      },
      limits: ["fallback:cie-unsupported:relationships:multilang-relationships-unsupported"],
    };
    const structural = asCie(
      fakeStructural({
        search: () => evidenceResult([cieSymbol("src/session.ts", 10, 12, "refreshSession")]),
        relationships: () => delegated,
      }),
      "other-index",
    );
    const result = await retrieveExploration(
      { query: "who calls refreshSession?", ctx: contextFor(fixture.root) },
      { structural, textual: fakeTextual(), now: () => 0 },
    );
    const caller = result.groups.find((group) => group.group === "caller");
    assert.ok(caller, JSON.stringify(result.groups));
    // The delegated edge is never claimed as a CIE answer: its own provenance stays the fallback fixture's.
    assert.deepEqual(caller.items[0]?.provenance, { provider: "codegraph", operation: "callers --json" });
    const primary = result.groups.find((group) => group.group === "primary");
    assert.deepEqual(primary?.items[0]?.provenance, { provider: "cie", operation: "search:declaration" });
    const report = result.coverage.providers.find((p) => p.role === "structural");
    assert.equal(report?.name, "cie+other-index-fallback");
    assert.ok(
      result.coverage.limits.some((l) => l.startsWith("fallback:cie-unsupported:")),
      result.coverage.limits.join(" | "),
    );
    assert.equal(result.coverage.completeness, "partial");
    assert.match(formatExploreResult(result), /cie\+other-index-fallback \(structural\)/);
  });

  test("an explicit structural report label survives an unnamed fallback without changing item provenance", async () => {
    const delegation = "fallback:cie-unsupported:relationships";
    const definition = cieSymbol("src/session.ts", 10, 12, "refreshSession");
    const caller = relation("src/middleware.ts", 3, 5, "requireSession", "refreshSession");
    const request = { query: "who calls refreshSession?", ctx: contextFor(fixture.root) };
    for (const { limits, expected } of [
      { limits: [], expected: "local-index" },
      { limits: [delegation], expected: "local-index-fallback" },
    ]) {
      const structural = asCie(fakeStructural({
        search: () => evidenceResult([definition]),
        relationships: () => limits.length > 0 ? evidenceResult([caller], limits) : evidenceResult([]),
      }));
      const result = await retrieveExploration(request, {
        structural, structuralProviderName: "local-index", now: () => 0,
      });

      const reports = result.coverage.providers.filter((p) => p.role === "structural");
      assert.deepEqual(reports.map((p) => [p.name, p.status]), [[expected, "answered"]]);
      const items = result.groups.flatMap((group) => group.items);
      assert.deepEqual(items.find((item) => item.symbol === "refreshSession")?.provenance,
        { provider: "cie", operation: "search:declaration" });
      assert.equal(result.coverage.limits.includes(delegation), limits.length > 0);
      if (limits.length > 0) {
        assert.equal(result.coverage.completeness, "partial");
        assert.deepEqual(items.find((item) => item.symbol === "requireSession")?.provenance,
          { provider: "codegraph", operation: "callers --json" });
      }
    }
  });

  test("real CIE multilang (python) callers are accepted by retrieval as cie evidence, never labelled fallback", async () => {
    await fixture.write("src/pygreet.py", "def pygreet():\n    return 1\n");
    await fixture.write("src/pycaller.py", "from pygreet import pygreet\n\ndef use_pygreet():\n    return pygreet()\n");
    const structural = createCodeIntelligenceProvider();
    try {
      const result = await retrieveExploration(
        { query: "who calls pygreet?", ctx: contextFor(fixture.root) },
        { structural, textual: fakeTextual(), now: () => 0 },
      );
      assert.equal(result.outcome, "found", JSON.stringify(result.coverage));
      const caller = result.groups.find((group) => group.group === "caller");
      assert.ok(caller, JSON.stringify(result.groups.map((g) => g.group)));
      const item = caller.items.find((i) => i.relativePath === "src/pycaller.py");
      assert.ok(item, JSON.stringify(caller.items.map((i) => i.relativePath)));
      assert.equal(item.provenance.provider, "cie");
      const report = result.coverage.providers.find((p) => p.role === "structural");
      assert.equal(report?.name, "cie");
      assert.equal(report?.status, "answered");
      assert.doesNotMatch(formatExploreResult(result), /codegraph/);
    } finally {
      await structural.close();
    }
  });

  test("context expands non-primary excerpts within file and snippet bounds; omitted/0 keep locations only", async () => {
    const makeDeps = () => ({
      structural: fakeStructural({
        search: () => evidenceResult([symbol("src/session.ts", 10, 12, "refreshSession")]),
        relationships: callersOf({
          refreshSession: [
            relation("src/middleware.ts", 3, 5, "requireSession", "refreshSession"),
            relation("tests/session.test.ts", 3, 5, "testRefresh", "refreshSession"),
          ],
        }),
      }),
      textual: fakeTextual(() => evidenceResult([])),
      now: () => 0,
    });
    const query = "who calls refreshSession?";
    const omitted = await retrieveExploration({ query, ctx: contextFor(fixture.root) }, makeDeps());
    const zero = await retrieveExploration({ query, context: 0, ctx: contextFor(fixture.root) }, makeDeps());
    assert.deepEqual(zero.groups, omitted.groups, "context:0 shapes exactly like an omitted context");
    const omittedCaller = omitted.groups.flatMap((g) => g.items).find((i) => i.group === "caller");
    assert.equal(omittedCaller?.snippet, undefined);

    const widened = await retrieveExploration({ query, context: 2, ctx: contextFor(fixture.root) }, makeDeps());
    const caller = widened.groups.flatMap((g) => g.items).find((i) => i.group === "caller");
    assert.ok(caller, JSON.stringify(widened.groups));
    assert.equal(caller.startLine, 3);
    assert.equal(caller.snippetStartLine, 1, "start 3 expanded by 2, clamped at line 1");
    assert.equal(caller.snippet, MIDDLEWARE_SOURCE, "end 5+2 clamped at EOF (5 lines), not dropped as out of bounds");
    const primary = widened.groups.flatMap((g) => g.items).find((i) => i.group === "primary");
    assert.equal(primary?.snippetStartLine, undefined, "primary snippet bounds are unchanged by context");
    assert.match(primary?.snippet ?? "", /^export function refreshSession/);
    const testItem = widened.groups.flatMap((g) => g.items).find((i) => i.group === "test");
    assert.ok(testItem, JSON.stringify(widened.groups));
    assert.equal(testItem.snippetStartLine, 1);
    assert.match(testItem.snippet ?? "", /refreshSession\(\{ id: "a", expiresAt: 0 \}\)/);

    const capped = await retrieveExploration(
      { query, context: 2, ctx: contextFor(fixture.root) },
      { ...makeDeps(), budgets: { snippetMaxLines: 4 } },
    );
    const cappedCaller = capped.groups.flatMap((g) => g.items).find((i) => i.group === "caller");
    assert.ok(cappedCaller, JSON.stringify(capped.groups));
    assert.equal((cappedCaller.snippet ?? "").replace(/\n$/, "").split("\n").length, 4, "the excerpt respects the per-item line budget");
    assert.equal(cappedCaller.snippetTruncated, true);
    assert.equal(capped.coverage.completeness, "partial", "a capped excerpt is never claimed complete");
    assert.ok(capped.coverage.limits.some((l) => l.startsWith("context-snippet-truncated:")), capped.coverage.limits.join("; "));
  });

  test("expansion asks for callers of the ranked primary definitions at depth one", async () => {
    const structural = fakeStructural({
      search: () => evidenceResult([symbol("src/session.ts", 10, 12, "refreshSession")]),
      relationships: callersOf({
        refreshSession: [relation("src/middleware.ts", 3, 5, "requireSession", "refreshSession")],
      }),
    });
    await retrieveExploration(
      { query: "refreshSession", ctx: contextFor(fixture.root) },
      { structural, textual: fakeTextual(), now: () => 0 },
    );
    assert.deepEqual(structural.relations, [{ direction: "callers", symbol: "refreshSession", limit: 10 }]);
  });

  test("a second expansion depth only happens when an edge is observably ambiguous", async () => {
    const structural = fakeStructural({
      search: () => evidenceResult([symbol("src/session.ts", 10, 12, "refreshSession")]),
      relationships: callersOf({
        refreshSession: [
          relation("src/middleware.ts", 3, 5, "requireSession", "refreshSession", "ambiguous"),
        ],
        requireSession: [relation("tests/session.test.ts", 3, 5, "testRefresh", "requireSession")],
      }),
    });
    const result = await retrieveExploration(
      { query: "refreshSession", ctx: contextFor(fixture.root) },
      { structural, textual: fakeTextual(), now: () => 0 },
    );

    assert.equal(structural.relations.length, 2, JSON.stringify(structural.relations));
    assert.deepEqual(structural.relations[1], { direction: "callers", symbol: "requireSession", limit: 10 });
    assert.ok(result.coverage.limits.includes("expansion-depth:2"), result.coverage.limits.join(" | "));
  });

  test("without a gap there is no second expansion depth", async () => {
    const structural = fakeStructural({
      search: () => evidenceResult([symbol("src/session.ts", 10, 12, "refreshSession")]),
      relationships: callersOf({
        refreshSession: [relation("src/middleware.ts", 3, 5, "requireSession", "refreshSession")],
      }),
    });
    const result = await retrieveExploration(
      { query: "refreshSession", ctx: contextFor(fixture.root) },
      { structural, textual: fakeTextual(), now: () => 0 },
    );
    assert.equal(structural.relations.length, 1);
    assert.equal(result.coverage.limits.some((limit) => limit.startsWith("expansion-depth")), false);
  });

  test("a demand for callers through re-exports keeps the direct callers and reports the transitive portion unproven", async () => {
    const structural = fakeStructural({
      search: () => evidenceResult([symbol("src/session.ts", 10, 12, "refreshSession")]),
      relationships: callersOf({
        refreshSession: [relation("src/middleware.ts", 3, 5, "requireSession", "refreshSession")],
      }),
    });
    const result = await retrieveExploration(
      {
        query: "List every file that calls refreshSession, including callers across re-exports",
        ctx: contextFor(fixture.root),
      },
      { structural, textual: fakeTextual(), now: () => 0 },
    );

    assert.equal(result.outcome, "found", JSON.stringify(result.coverage));
    const primary = result.groups.find((group) => group.group === "primary");
    assert.deepEqual(
      primary?.items.map((item) => [item.relativePath, item.symbol]),
      [["src/session.ts", "refreshSession"]],
    );
    const caller = result.groups.find((group) => group.group === "caller");
    assert.deepEqual(
      caller?.items.map((item) => [item.relativePath, item.symbol, item.relatedSymbol]),
      [["src/middleware.ts", "requireSession", "refreshSession"]],
      "the exact direct caller evidence is returned unchanged",
    );
    assert.deepEqual(
      structural.relations,
      [{ direction: "callers", symbol: "refreshSession", limit: 10 }],
      "only the one bounded direct relationships round is spent; no transitive walk is fabricated",
    );
    assert.equal(result.coverage.completeness, "partial", JSON.stringify(result.coverage));
    assert.ok(
      result.coverage.limits.some(
        (limit) => limit.includes("direct-callers-only:refreshSession") && /re-exported bindings/.test(limit),
      ),
      result.coverage.limits.join(" | "),
    );
    assert.deepEqual(result.coverage.unresolved, [], "the gap names the unproven portion, not supposedly missing known data");
  });

  test("explicit re-export caller demand is not complete under common wording and direct-only asks stay complete", async () => {
    const run = (query: string) =>
      retrieveExploration(
        { query, ctx: contextFor(fixture.root) },
        {
          structural: fakeStructural({
            search: () => evidenceResult([symbol("src/session.ts", 10, 12, "refreshSession")]),
            relationships: callersOf({
              refreshSession: [relation("src/middleware.ts", 3, 5, "requireSession", "refreshSession")],
            }),
          }),
          textual: fakeTextual(),
          now: () => 0,
        },
      );
    for (const query of [
      "Which functions use refreshSession through re-exports?",
      "Who calls refreshSession through barrel files?",
    ]) {
      const result = await run(query);
      assert.equal(result.coverage.completeness, "partial", query);
      assert.ok(
        result.coverage.limits.some((limit) => limit.startsWith("direct-callers-only:refreshSession")),
        `${query}: ${result.coverage.limits.join(" | ")}`,
      );
    }
    for (const query of [
      "Who calls refreshSession directly, not via re-exports?",
      "Who calls refreshSession without using re-exports?",
      "Who calls refreshSession, not including re-exports?",
      "Who calls refreshSession directly, not by re-exports?",
      "Who calls refreshSession without going through barrel files?",
      "Who are the only direct callers of refreshSession, not counting re-exports?",
    ]) {
      const direct = await run(query);
      assert.equal(direct.coverage.completeness, "complete-within-scope", query);
      assert.equal(
        direct.coverage.limits.some((limit) => limit.startsWith("direct-callers-only")),
        false,
        query,
      );
    }
  });

  test("a tests request keeps test candidates inside a tight item budget", async () => {
    const structural = fakeStructural({
      search: () => evidenceResult([symbol("src/session.ts", 10, 12, "refreshSession")]),
      relationships: callersOf({
        refreshSession: [relation("src/middleware.ts", 3, 5, "requireSession", "refreshSession")],
      }),
    });
    const textual = fakeTextual(() =>
      evidenceResult([textMatch("tests/session.test.ts", 4, "  refreshSession({ id: \"a\", expiresAt: 0 });")]),
    );
    const result = await retrieveExploration(
      { query: "tests covering refreshSession", ctx: contextFor(fixture.root) },
      { structural, textual, budgets: { maxItems: 2, snippetMaxItems: 0 }, now: () => 0 },
    );
    assert.deepEqual(result.groups.map((group) => group.group), ["primary", "test"]);
    assert.ok(
      result.groups.find((group) => group.group === "test")?.items.some(
        (item) => item.relativePath === "tests/session.test.ts",
      ),
      JSON.stringify(result.groups),
    );
  });

  test("an ordinary direct-caller question and a related-context question keep complete coverage", async () => {
    const build = () =>
      fakeStructural({
        search: () => evidenceResult([symbol("src/session.ts", 10, 12, "refreshSession")]),
        relationships: callersOf({
          refreshSession: [relation("src/middleware.ts", 3, 5, "requireSession", "refreshSession")],
        }),
      });
    for (const query of ["who calls refreshSession?", "related context for refreshSession"]) {
      const result = await retrieveExploration(
        { query, ctx: contextFor(fixture.root) },
        { structural: build(), textual: fakeTextual(), now: () => 0 },
      );
      assert.equal(result.coverage.completeness, "complete-within-scope", `${query}: ${JSON.stringify(result.coverage)}`);
      assert.equal(
        result.coverage.limits.some((limit) => limit.startsWith("direct-callers-only")),
        false,
        `${query}: ${result.coverage.limits.join(" | ")}`,
      );
    }
  });

  test("a structural provider that is not initialized falls back to text and says so", async () => {
    const structural = fakeStructural({
      open: { status: "missing", detail: "structural index is not initialized" },
    });
    const textual = fakeTextual(() =>
      evidenceResult([textMatch("src/session.ts", 10, "export function refreshSession(")]),
    );
    const result = await retrieveExploration(
      { query: "How does session refresh work?", ctx: contextFor(fixture.root) },
      { structural, textual, lazyIndex: true, lazyIndexMs: 20_000, now: () => 0 },
    );

    assert.equal(structural.searches.length, 0, "an unusable index is not queried");
    assert.equal(textual.searches.length > 0, true);
    assert.equal(result.outcome, "found");
    assert.equal(
      result.coverage.providers.find((provider) => provider.role === "structural")?.status,
      "not-initialized",
    );
    assert.ok(result.coverage.limits.includes("structural-index-not-initialized"), result.coverage.limits.join(" | "));
    assert.ok(result.coverage.limits.includes("lazy-index-attempt:20000ms"), result.coverage.limits.join(" | "));
    assert.equal(result.coverage.completeness, "partial");
    const reference = result.groups.find((group) => group.group === "reference");
    assert.deepEqual(
      reference?.items.map((item) => item.relativePath),
      ["src/session.ts"],
    );
  });

  test("a missing backend binary is reported as unavailable while text evidence answers", async () => {
    const structural = fakeStructural({
      open: { status: "unavailable", detail: "structural backend is not installed on PATH" },
    });
    const textual = fakeTextual(() => evidenceResult([textMatch("src/session.ts", 10, "export function refreshSession(")]));
    const result = await retrieveExploration(
      { query: "refreshSession", ctx: contextFor(fixture.root) },
      { structural, textual, now: () => 0 },
    );

    const report = result.coverage.providers.find((provider) => provider.role === "structural");
    assert.equal(report?.status, "unavailable");
    assert.match(report?.detail ?? "", /not installed on PATH/);
    assert.equal(result.outcome, "found");
    assert.ok(
      result.coverage.limits.some((limit) => limit.startsWith("structural-provider-unavailable")),
      result.coverage.limits.join(" | "),
    );
  });

  test("a structural timeout is a limit, not an empty answer", async () => {
    const structural = fakeStructural({
      search: () => ({ status: "timeout", deadlineMs: 1_000 }),
    });
    const textual = fakeTextual(() => evidenceResult([textMatch("src/session.ts", 10, "export function refreshSession(")]));
    const result = await retrieveExploration(
      { query: "refreshSession", ctx: contextFor(fixture.root) },
      { structural, textual, now: () => 0 },
    );

    assert.equal(result.outcome, "found");
    assert.equal(result.coverage.providers.find((provider) => provider.role === "structural")?.status, "timeout");
    assert.ok(result.coverage.limits.includes("structural-timeout:1000"), result.coverage.limits.join(" | "));
    assert.equal(result.coverage.completeness, "partial");
  });

  test("a partial provider result keeps its evidence and its limits", async () => {
    const structural = fakeStructural({
      search: () => evidenceResult([symbol("src/session.ts", 10, 12, "refreshSession")], ["index-dirty:2"]),
    });
    const result = await retrieveExploration(
      { query: "refreshSession", ctx: contextFor(fixture.root) },
      { structural, textual: fakeTextual(), now: () => 0 },
    );

    assert.equal(result.outcome, "found");
    assert.equal(result.coverage.providers.find((provider) => provider.role === "structural")?.status, "answered");
    assert.ok(result.coverage.limits.includes("index-dirty:2"));
    assert.equal(result.coverage.completeness, "partial");
  });

  test("cancellation stops the call and is reported as cancelled", async () => {
    const controller = new AbortController();
    const structural = fakeStructural({
      search: () => {
        controller.abort();
        return { status: "cancelled" };
      },
    });
    const result = await retrieveExploration(
      { query: "refreshSession", ctx: contextFor(fixture.root, { signal: controller.signal }) },
      { structural, textual: fakeTextual(), now: () => 0 },
    );

    assert.equal(result.outcome, "cancelled");
    assert.deepEqual(result.groups, []);
    assert.equal(result.coverage.providers.some((provider) => provider.role === "textual"), false);
  });

  test("an expired overall deadline is reported as a timeout without calling a provider", async () => {
    let calls = 0;
    const structural = fakeStructural();
    const result = await retrieveExploration(
      { query: "refreshSession", ctx: contextFor(fixture.root, { deadlineMs: 1_000 }) },
      {
        structural,
        textual: fakeTextual(),
        now: () => {
          calls += 1;
          return calls === 1 ? 0 : 5_000;
        },
      },
    );

    assert.equal(result.outcome, "timeout");
    assert.equal(structural.opens.length, 0);
  });

  test("scope restricts both providers and never widens the search", async () => {
    const structural = fakeStructural({
      search: () =>
        evidenceResult([
          symbol("src/session.ts", 10, 12, "refreshSession"),
          symbol("tests/session.test.ts", 3, 5, "testRefresh"),
        ]),
    });
    const textual = fakeTextual(() => evidenceResult([]));
    const result = await retrieveExploration(
      { query: "refreshSession", scope: "src", ctx: contextFor(fixture.root) },
      { structural, textual, now: () => 0 },
    );

    assert.equal(result.scope, "src");
    const paths = result.groups.flatMap((group) => group.items.map((item) => item.relativePath));
    assert.deepEqual([...new Set(paths)], ["src/session.ts"]);
    assert.ok(
      structural.opens.length > 0 &&
        structural.opens.every((ctx) => ctx.authorizedScope.readRoots.includes(fixture.root)),
      "scope filters emitted items; it must not narrow provider readRoots to the scope path",
    );
    assert.ok(textual.searches.every((search) => search.paths?.join(",") === "src"), JSON.stringify(textual.searches));
    assert.ok(result.coverage.limits.some((limit) => limit.startsWith("scope-filtered")), result.coverage.limits.join(" | "));
  });

  test("a scope outside the workspace is denied instead of silently widened", async () => {
    const structural = fakeStructural();
    const textual = fakeTextual();
    for (const scope of ["../outside", "/etc", "/etc/hosts"]) {
      const result = await retrieveExploration(
        { query: "refreshSession", scope, ctx: contextFor(fixture.root) },
        { structural, textual, now: () => 0 },
      );
      assert.equal(result.outcome, "denied", `scope ${scope}`);
      assert.deepEqual(result.groups, []);
      assert.ok(result.coverage.unresolved.length > 0, "the denial reason is stated");
      assert.equal(result.coverage.providers.length, 0, "no provider was asked for a denied scope");
    }
    assert.equal(structural.opens.length, 0);
    assert.equal(textual.searches.length, 0);
  });

  test("a location whose bytes changed is stale and is never served as current source", async () => {
    const staleHash = sha256(`${SESSION_SOURCE}\n// an earlier revision\n`);
    const stale: Evidence = {
      id: "codegraph:src/session.ts:refreshSession",
      kind: "symbol",
      provenance: { provider: "codegraph", operation: "query --json", revision: "gen-0" },
      confidence: "verified",
      freshness: "current",
      refs: [refTo(workspaceId(), staleHash, "src/session.ts", 10, 12, "refreshSession")],
      name: "refreshSession",
      symbolKind: "function",
    };
    const structural = fakeStructural({ search: () => evidenceResult([stale]) });
    const result = await retrieveExploration(
      { query: "refreshSession", ctx: contextFor(fixture.root) },
      { structural, textual: fakeTextual(), now: () => 0 },
    );

    assert.equal(result.outcome, "empty");
    assert.deepEqual(result.groups, []);
    assert.ok(
      result.coverage.limits.some((limit) => limit.startsWith("stale:src/session.ts:content-changed")),
      result.coverage.limits.join(" | "),
    );
    assert.equal(result.coverage.completeness, "partial");
  });

  test("an item budget truncates the result and says it did", async () => {
    const matches = Array.from({ length: 10 }, (_unused, index) => textMatch("src/session.ts", index + 1, "line"));
    const textual = fakeTextual(() => evidenceResult(matches));
    const result = await retrieveExploration(
      { query: "export function", ctx: contextFor(fixture.root) },
      { textual, budgets: { maxItems: 4 }, now: () => 0 },
    );

    assert.equal(result.coverage.truncated, true);
    assert.equal(result.groups.flatMap((group) => group.items).length, 4);
    assert.ok(result.coverage.limits.some((limit) => limit.startsWith("item-budget:")), result.coverage.limits.join(" | "));
  });

  test("a token budget stops shaping and reports the estimate that ended it", async () => {
    const matches = Array.from({ length: 5 }, (_unused, index) => textMatch("src/session.ts", index + 1, "line"));
    const textual = fakeTextual(() => evidenceResult(matches));
    const result = await retrieveExploration(
      { query: "export function", ctx: contextFor(fixture.root) },
      { textual, budgets: { maxModelTokens: 20 }, now: () => 0 },
    );

    assert.equal(result.coverage.truncated, true);
    // Honest accounting: the estimate prices the whole rendered text (labels, gutters,
    // footer, Stop line), so with a 20-token bound the first shown item plus footer already
    // overshoots — and the overage is named numerically instead of silently absorbed.
    const rendered = formatExploreResult(result);
    assert.equal(result.coverage.estimatedTokens, Math.ceil(Buffer.byteLength(rendered, "utf8") / 4), rendered);
    assert.ok(result.coverage.estimatedTokens > 20, String(result.coverage.estimatedTokens));
    assert.ok(
      result.coverage.limits.some((limit) => /^token-budget:20 exceeded-by:\d+$/.test(limit)),
      result.coverage.limits.join(" | "),
    );
    assert.match(rendered.split("\n").at(-1) ?? "", /^Stop: partial \u2014/, rendered);
  });

  test("nothing matched is an empty answer with the coverage caveat, not a claimed absence", async () => {
    const result = await retrieveExploration(
      { query: "noSuchSymbol", ctx: contextFor(fixture.root) },
      { structural: fakeStructural(), textual: fakeTextual(), now: () => 0 },
    );

    assert.equal(result.outcome, "empty");
    assert.deepEqual(result.groups, []);
    assert.equal(result.coverage.completeness, "complete-within-scope");
    assert.deepEqual(
      result.coverage.providers.map((provider) => [provider.role, provider.status]),
      [
        ["structural", "no-matches"],
        ["textual", "no-matches"],
      ],
    );
  });

  test("a provider that throws is a reported limit, never an exception", async () => {
    const structural = fakeStructural();
    structural.open = async () => {
      throw new Error("boom");
    };
    const textual = fakeTextual();
    textual.search = async () => {
      throw new Error("rg exploded");
    };

    const result = await retrieveExploration(
      { query: "refreshSession", ctx: contextFor(fixture.root) },
      { structural, textual, now: () => 0 },
    );

    assert.equal(result.outcome, "empty");
    assert.ok(result.coverage.limits.some((limit) => limit.includes("structural-error")), result.coverage.limits.join(" | "));
    assert.ok(result.coverage.limits.some((limit) => limit.includes("textual-error")), result.coverage.limits.join(" | "));
  });

  test("the same inputs produce the same result", async () => {
    const build = () => {
      const structural = fakeStructural({
        search: () => evidenceResult([symbol("src/session.ts", 10, 12, "refreshSession")]),
        relationships: callersOf({
          refreshSession: [relation("src/middleware.ts", 3, 5, "requireSession", "refreshSession")],
        }),
      });
      const textual = fakeTextual(() => evidenceResult([textMatch("tests/session.test.ts", 4, "refresh")]));
      return { structural, textual };
    };
    const request = { query: "How does session refresh work?", ctx: contextFor(fixture.root) };
    const first = await retrieveExploration(request, { ...build(), now: () => 0 });
    const second = await retrieveExploration(request, { ...build(), now: () => 0 });
    assert.deepEqual(first, second);
  });

  test("production implementations keep the primary slot when a test match ranks first", async () => {
    const structural = fakeStructural({
      search: () => evidenceResult([symbol("src/session.ts", 10, 12, "refreshSession")]),
    });
    const textual = fakeTextual(() =>
      evidenceResult([
        textMatch("tests/session.test.ts", 4, "  refreshSession({ id: \"a\", expiresAt: 0 });"),
        textMatch("src/session.ts", 10, "export function refreshSession("),
      ]),
    );
    const result = await retrieveExploration(
      { query: "refreshSession", ctx: contextFor(fixture.root) },
      { structural, textual, now: () => 0 },
    );

    const primary = result.groups.find((group) => group.group === "primary");
    assert.ok(primary, "no primary group");
    assert.ok(primary.items.some((item) => item.relativePath === "src/session.ts"));
    assert.equal(
      primary.items.some((item) => item.relativePath.startsWith("tests/")),
      false,
      "a test match is never a primary implementation",
    );
  });

  test("a contract group appears when the query reaches an interface", async () => {
    const structural = fakeStructural({
      search: () => evidenceResult([symbol("src/types.ts", 1, 3, "SessionResult", "interface")]),
    });
    const result = await retrieveExploration(
      { query: "SessionResult", ctx: contextFor(fixture.root) },
      { structural, textual: fakeTextual(), now: () => 0 },
    );
    const contract = result.groups.find((group) => group.group === "contract");
    assert.ok(contract, JSON.stringify(result.groups.map((group) => group.group)));
    const item = contract.items[0];
    assert.equal(item?.symbol, "SessionResult");
    assert.equal(item?.relativePath, "src/types.ts");
    assert.equal(item?.startLine, 1);
    assert.equal(item?.endLine, 3);
    assert.equal(item?.snippet, undefined, "only primary results carry source text");
    assert.equal(TYPES_SOURCE.length > 0, true);
  });

  test("a snippet is capped to the configured number of lines and marked truncated", async () => {
    const structural = fakeStructural({
      search: () => evidenceResult([symbol("src/session.ts", 1, 12, "refreshSession")]),
    });
    const result = await retrieveExploration(
      { query: "refreshSession", ctx: contextFor(fixture.root) },
      { structural, textual: fakeTextual(), budgets: { snippetMaxLines: 2 }, now: () => 0 },
    );
    const primary = result.groups.find((group) => group.group === "primary");
    const item = primary?.items[0];
    assert.ok(item?.snippet !== undefined);
    assert.equal(item.snippetTruncated, true);
    assert.equal(item.snippet.split("\n").filter((line) => line.length > 0).length, 2);
  });

  test("the primary group never exceeds its reserved slots and duplicates collapse", async () => {
    const same = symbol("src/session.ts", 10, 12, "refreshSession");
    const structural = fakeStructural({
      search: (query) =>
        query.term === "refreshSession" ? evidenceResult([same, same]) : evidenceResult([]),
    });
    const textual = fakeTextual(() => evidenceResult([textMatch("src/session.ts", 11, "return { ...state };")]));
    const result = await retrieveExploration(
      { query: "refreshSession", ctx: contextFor(fixture.root) },
      { structural, textual, budgets: { primarySlots: 1 }, now: () => 0 },
    );
    const primary = result.groups.find((group) => group.group === "primary");
    assert.equal(primary?.items.length, 1);
    const locations = result.groups.flatMap((group) =>
      group.items.map((item) => `${item.relativePath}:${String(item.startLine)}`),
    );
    assert.equal(new Set(locations).size, locations.length, "a duplicated location is shown once");
  });

  test("both fixture sources stay untouched by retrieval", async () => {
    const structural = fakeStructural({
      search: () => evidenceResult([symbol("src/session.ts", 10, 12, "refreshSession")]),
    });
    await retrieveExploration(
      { query: "refreshSession", ctx: contextFor(fixture.root) },
      { structural, textual: fakeTextual(), now: () => 0 },
    );
    assert.equal(await fixture.read("src/session.ts"), SESSION_SOURCE);
    assert.equal(await fixture.read("src/middleware.ts"), MIDDLEWARE_SOURCE);
  });

  test("a literal or path intent keeps its text hits at the top of the answer", async () => {
    const structural = fakeStructural({
      search: (query) =>
        query.term === "refresh"
          ? evidenceResult([
              symbol("src/session.ts", 10, 12, "refreshSession"),
              symbol("src/session.ts", 6, 8, "validateSession"),
            ])
          : evidenceResult([]),
    });
    const textual = fakeTextual((query) =>
      query.pattern === "/v2/session/refresh"
        ? evidenceResult([
            textMatch("src/config.ts", 3, 'export const ROUTING_CONFIG = "x-service/1.2";'),
            textMatch("src/middleware.ts", 3, "export function requireSession(state: SessionState): SessionState {"),
          ])
        : evidenceResult([]),
    );
    const result = await retrieveExploration(
      { query: "/v2/session/refresh", ctx: contextFor(fixture.root) },
      { structural, textual, now: () => 0 },
    );

    assert.equal(result.outcome, "found", JSON.stringify(result.coverage));
    const flat = result.groups.flatMap((group) => group.items);
    assert.deepEqual(
      flat.slice(0, 2).map((item) => item.relativePath),
      ["src/config.ts", "src/middleware.ts"],
      "the authoritative text hits lead and structural evidence fills after them",
    );
    assert.ok(
      flat.slice(2).some((item) => item.symbol === "refreshSession"),
      "the structural evidence is still present after the text hits",
    );
  });

  test("import and file nodes are locations, not symbol definitions", async () => {
    const imported: Evidence = {
      id: "codegraph:src/middleware.ts:../session/refresh.ts",
      kind: "symbol",
      provenance: { provider: "codegraph", operation: "query --json", revision: "gen-1" },
      confidence: "verified",
      freshness: "current",
      refs: [refTo(workspaceId(), hashes["src/middleware.ts"] ?? "", "src/middleware.ts", 1, 1)],
      name: "../session/refresh.ts",
      symbolKind: "import",
    };
    const fileNode: Evidence = {
      id: "codegraph:src/types.ts:types.ts",
      kind: "symbol",
      provenance: { provider: "codegraph", operation: "query --json", revision: "gen-1" },
      confidence: "verified",
      freshness: "current",
      refs: [refTo(workspaceId(), hashes["src/types.ts"] ?? "", "src/types.ts", 1, 3)],
      name: "types.ts",
      symbolKind: "file",
    };
    const structural = fakeStructural({
      search: () =>
        evidenceResult([imported, fileNode, symbol("src/session.ts", 10, 12, "refreshSession")]),
    });
    const result = await retrieveExploration(
      { query: "refreshSession", ctx: contextFor(fixture.root) },
      { structural, textual: fakeTextual(), now: () => 0 },
    );

    const flat = result.groups.flatMap((group) => group.items);
    const importedItem = flat.find((item) => item.relativePath === "src/middleware.ts");
    assert.ok(importedItem, JSON.stringify(flat.map((item) => item.relativePath)));
    assert.equal(importedItem.symbol, undefined, "an import node is never presented as a symbol");
    const fileItem = flat.find((item) => item.relativePath === "src/types.ts");
    assert.ok(fileItem);
    assert.equal(fileItem.symbol, undefined, "a file node is never presented as a symbol");
    const primary = result.groups.find((group) => group.group === "primary");
    assert.deepEqual(
      primary?.items.map((item) => item.relativePath),
      ["src/session.ts"],
      "an import or file node never takes a primary slot",
    );
  });

  test("an import-only reference edge is a location, never a caller", async () => {
    const importEdge: Evidence = {
      id: "codegraph:callers:src/middleware.ts:handlers.ts:1",
      kind: "relation",
      provenance: { provider: "codegraph", operation: "callers --json", revision: "gen-1" },
      confidence: "inferred",
      freshness: "current",
      refs: [refTo(workspaceId(), hashes["src/middleware.ts"] ?? "", "src/middleware.ts", 1, 1)],
      relation: "references",
      from: "handlers.ts",
      to: "refreshSession",
    };
    const realCaller = relation("src/middleware.ts", 4, 4, "requireSession", "refreshSession");
    const structural = fakeStructural({
      search: () => evidenceResult([symbol("src/session.ts", 10, 12, "refreshSession")]),
      relationships: () => evidenceResult([importEdge, realCaller]),
    });
    const result = await retrieveExploration(
      { query: "refreshSession", ctx: contextFor(fixture.root) },
      { structural, textual: fakeTextual(), now: () => 0 },
    );

    const callers = result.groups.find((group) => group.group === "caller");
    assert.deepEqual(
      callers?.items.map((item) => item.symbol),
      ["requireSession"],
      "an import-only reference edge does not claim a caller",
    );
    const flat = result.groups.flatMap((group) => group.items);
    const reference = flat.find((item) => item.relativePath === "src/middleware.ts" && item.startLine === 1);
    assert.ok(reference, JSON.stringify(flat.map((item) => [item.relativePath, item.startLine])));
    assert.equal(reference.symbol, undefined, "a reference location is not rendered as a symbol");
  });

  test("a flow question follows callees of the top definitions to depth one", async () => {
    const structural = fakeStructural({
      search: (query) =>
        query.term === "refresh"
          ? evidenceResult([symbol("src/session.ts", 10, 12, "refreshSession")])
          : evidenceResult([symbol("src/session.ts", 6, 8, "validateSession")]),
      relationships: (query) => {
        if (query.direction === "callers" && query.symbol === "refreshSession") {
          return evidenceResult([relation("src/middleware.ts", 3, 5, "requireSession", "refreshSession")]);
        }
        if (query.direction === "callees" && query.symbol === "refreshSession") {
          return evidenceResult([relation("src/session.ts", 10, 10, "refreshSession", "rotateToken")]);
        }
        if (query.direction === "callees" && query.symbol === "rotateToken") {
          return evidenceResult([relation("src/session.ts", 11, 11, "rotateToken", "TokenStore.put")]);
        }
        return evidenceResult([]);
      },
    });
    const result = await retrieveExploration(
      { query: "How does a session refresh reach the token store?", ctx: contextFor(fixture.root) },
      { structural, textual: fakeTextual(), now: () => 0 },
    );

    assert.equal(
      structural.relations[0]?.direction,
      "callees",
      "a flow question spends its bounded window on the forward path first",
    );
    assert.ok(
      structural.relations.some((query) => query.direction === "callees" && query.symbol === "refreshSession"),
      JSON.stringify(structural.relations),
    );
    const flat = result.groups.flatMap((group) => group.items);
    assert.ok(
      flat.some((item) => item.symbol === "rotateToken" && item.relatedSymbol === "refreshSession"),
      "the callee edge is part of the flow answer",
    );
    assert.ok(
      flat.some((item) => item.symbol === "TokenStore.put"),
      "an observable gap lets the flow reach the next hop",
    );
  });

  test("a locate or impact query never pays for callee expansion", async () => {
    const structural = fakeStructural({
      search: () => evidenceResult([symbol("src/session.ts", 10, 12, "refreshSession")]),
      relationships: () =>
        evidenceResult([relation("src/middleware.ts", 3, 5, "requireSession", "refreshSession")]),
    });
    for (const query of ["refreshSession", "callers of refreshSession", "what breaks if I rename rotateToken?"]) {
      await retrieveExploration(
        { query, ctx: contextFor(fixture.root) },
        { structural, textual: fakeTextual(), now: () => 0 },
      );
    }
    assert.equal(
      structural.relations.every((query) => query.direction === "callers"),
      true,
      JSON.stringify(structural.relations),
    );
  });

  test("the same provider answers give the same answer no matter how long the providers take", async () => {
    let fastClock = 0;
    let slowClock = 0;
    const build = (advance: () => void) =>
      fakeStructural({
        search: (query) =>
          query.term === "refresh"
            ? evidenceResult([symbol("src/session.ts", 10, 12, "refreshSession")])
            : evidenceResult([symbol("src/session.ts", 6, 8, "validateSession")]),
        relationships: (query) => {
          advance();
          if (query.direction === "callees" && query.symbol === "refreshSession") {
            return evidenceResult([relation("src/session.ts", 10, 10, "refreshSession", "rotateToken")]);
          }
          if (query.direction === "callers" && query.symbol === "refreshSession") {
            return evidenceResult([relation("src/middleware.ts", 3, 5, "requireSession", "refreshSession")]);
          }
          return evidenceResult([]);
        },
      });
    const request = { query: "How does a session refresh reach the token store?", ctx: contextFor(fixture.root) };
    const fastStructural = build(() => {});
    const fast = await retrieveExploration(request, {
      structural: fastStructural,
      textual: fakeTextual(),
      now: () => fastClock,
    });
    const slowStructural = build(() => {
      slowClock += 4_000;
    });
    const slow = await retrieveExploration(request, {
      structural: slowStructural,
      textual: fakeTextual(),
      now: () => slowClock,
    });

    assert.equal(
      slowStructural.relations.length,
      fastStructural.relations.length,
      "a slow provider that stays inside the call deadline gets the same expansion plan",
    );
    assert.equal(
      slowStructural.relations.length,
      5,
      JSON.stringify(slowStructural.relations),
    );
    assert.deepEqual(slow, fast, "elapsed time is a budget, never a selection rule");
  });

  test("an expansion cut by the call deadline is reported, never a silent smaller answer", async () => {
    let clock = 0;
    const structural = fakeStructural({
      search: () =>
        evidenceResult([
          symbol("src/session.ts", 10, 12, "refreshSession"),
          symbol("src/session.ts", 6, 8, "validateSession"),
          symbol("src/middleware.ts", 3, 5, "createSession"),
        ]),
      relationships: (query) => {
        clock += 20_000;
        return query.symbol === "refreshSession"
          ? evidenceResult([relation("src/middleware.ts", 3, 5, "requireSession", "refreshSession")])
          : evidenceResult([]);
      },
    });
    const result = await retrieveExploration(
      { query: "session", ctx: contextFor(fixture.root) },
      { structural, textual: fakeTextual(), budgets: { expansionTargets: 3 }, now: () => clock },
    );

    assert.ok(
      result.coverage.limits.includes("time-budget:exhausted"),
      `the cut must be reported, got: ${result.coverage.limits.join(" | ")}`,
    );
    assert.equal(
      result.coverage.limits.some((limit) => limit.startsWith("expansion-window")),
      false,
      "a soft elapsed-time window no longer shapes the answer",
    );
    assert.equal(result.outcome, "found");
    assert.equal(result.coverage.completeness, "partial");
    assert.ok(
      result.groups.some((group) => group.group === "caller"),
      "the caller found before the deadline is still returned",
    );
  });

  test("a property or configuration key is still searched textually", async () => {
    const structural = fakeStructural({
      search: () =>
        evidenceResult([symbol("src/config.ts", 6, 6, "retryBudget", "property")]),
    });
    const textual = fakeTextual((query) =>
      query.pattern === "retryBudget"
        ? evidenceResult([
            textMatch("config/gateway.json", 2, '  "retryBudget": 3'),
            textMatch("src/config.ts", 6, "  retryBudget: number;"),
          ])
        : evidenceResult([]),
    );
    const result = await retrieveExploration(
      { query: "retryBudget", ctx: contextFor(fixture.root) },
      { structural, textual, now: () => 0 },
    );

    assert.equal(
      textual.searches.length > 0,
      true,
      "a property declaration is not a definition of every site the token occurs at",
    );
    const flat = result.groups.flatMap((group) => group.items);
    assert.ok(
      flat.some((item) => item.relativePath === "config/gateway.json"),
      JSON.stringify(flat.map((item) => item.relativePath)),
    );
  });

  test("a name the graph defines as a symbol is answered without a text fan-out", async () => {
    const structural = fakeStructural({
      search: () => evidenceResult([symbol("src/session.ts", 10, 12, "refreshSession")]),
    });
    const textual = fakeTextual(() =>
      evidenceResult([textMatch("src/session.ts", 10, "export function refreshSession(")]),
    );
    const result = await retrieveExploration(
      { query: "refreshSession", ctx: contextFor(fixture.root) },
      { structural, textual, now: () => 0 },
    );

    assert.equal(textual.searches.length, 0, "an exact definition needs no literal fallback");
    const primary = result.groups.find((group) => group.group === "primary");
    assert.equal(primary?.items[0]?.symbol, "refreshSession");
  });

  test("text matches are ordered and cut by the pipeline, not by provider traversal order", async () => {
    const matches = [
      textMatch("tests/session.test.ts", 4, "  refreshSession({ id: \"a\", expiresAt: 0 });"),
      textMatch("src/config.ts", 3, 'export const ROUTING_CONFIG = "x-service/1.2";'),
      textMatch("src/middleware.ts", 3, "export function requireSession(state: SessionState): SessionState {"),
    ];
    const run = async (items: Evidence[]) => {
      const structural = fakeStructural({ search: () => evidenceResult([symbol("src/session.ts", 10, 12, "refreshSession")]) });
      const textual = fakeTextual(() => evidenceResult(items));
      return await retrieveExploration(
        { query: '"x-service/1.2"', ctx: contextFor(fixture.root) },
        { structural, textual, budgets: { initialCandidates: 2 }, now: () => 0 },
      );
    };
    const first = await run(matches);
    const reordered = await run([...matches].reverse());

    assert.deepEqual(reordered, first, "provider arrival order is not evidence order");
    const flat = first.groups.flatMap((group) => group.items);
    assert.deepEqual(
      flat.filter((item) => item.kind === "text-match").map((item) => item.relativePath),
      ["src/config.ts", "src/middleware.ts"],
      "the candidate budget keeps the same two matches after deterministic ordering",
    );
    assert.ok(first.coverage.limits.includes("match-limit:2"), first.coverage.limits.join(" | "));
  });
});
