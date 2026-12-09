import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import type { Evidence } from "../../../../contracts/evidence.ts";
import { retrieveExploration } from "../../../../lib/intelligence/retrieval/retrieve.ts";
import {
  contextFor,
  createFixture,
  evidenceResult,
  fakeStructural,
  fakeTextual,
  refTo,
  sha256,
  type Fixture,
} from "../support.ts";

/**
 * Evidence-based selection (plan §6/§11, E01b).
 *
 * `lib/intelligence/intent/resolve.ts` reads only the query text, so its `shape` and `mode` are a
 * hint. Once both backends have answered, what they returned decides which evidence is
 * authoritative: a shape hint only breaks a tie between two positive answers, and an empty answer
 * from one backend never discards the other. With no evidence at all the hint is published
 * unchanged, which is the behaviour every earlier caller relies on.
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

function hashOf(relativePath: string): string {
  const contentHash = hashes[relativePath];
  assert.ok(contentHash, `missing hash for ${relativePath}`);
  return contentHash;
}

function symbol(
  relativePath: string,
  startLine: number,
  endLine: number,
  name: string,
  symbolKind = "function",
): Evidence {
  return {
    id: `codegraph:${relativePath}:${name}`,
    kind: "symbol",
    provenance: { provider: "codegraph", operation: "query --json", revision: "gen-1" },
    confidence: "verified",
    freshness: "current",
    refs: [refTo(workspaceId(), hashOf(relativePath), relativePath, startLine, endLine, name)],
    name,
    symbolKind,
  };
}

function textMatch(relativePath: string, line: number, preview: string): Evidence {
  const contentHash = hashOf(relativePath);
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

const CONFIG_HITS = (): Evidence[] => [
  textMatch("config/gateway.json", 2, '  "retryBudget": 3'),
  textMatch("src/config.ts", 6, "  retryBudget: number;"),
];

describe("evidence-based selection", () => {
  test("a symbol-shaped query the graph cannot answer is published as text evidence", async () => {
    const structural = fakeStructural();
    const textual = fakeTextual((query) =>
      query.pattern === "retryBudget" ? evidenceResult(CONFIG_HITS()) : evidenceResult([]),
    );
    const result = await retrieveExploration(
      { query: "retryBudget", ctx: contextFor(fixture.root) },
      { structural, textual, now: () => 0 },
    );

    assert.deepEqual(structural.searches.map((search) => search.term), ["retryBudget"]);
    assert.equal(result.outcome, "found", JSON.stringify(result.coverage));
    // The query looked like a bare name, but the graph holds no such symbol and the text search
    // did answer: the published intent says which evidence actually answered.
    assert.deepEqual(result.intent, { shape: "identifier", mode: "textual" });
    assert.deepEqual(
      result.groups.flatMap((group) => group.items).map((item) => item.relativePath),
      ["config/gateway.json", "src/config.ts"],
    );
  });

  test("a path-shaped query the text search cannot answer is published as structural evidence", async () => {
    const structural = fakeStructural({
      search: (query) =>
        query.term === "session.ts"
          ? evidenceResult([symbol("src/session.ts", 1, 12, "session.ts", "file")])
          : evidenceResult([]),
    });
    const textual = fakeTextual();
    const result = await retrieveExploration(
      { query: "src/session.ts", ctx: contextFor(fixture.root) },
      { structural, textual, now: () => 0 },
    );

    assert.equal(textual.searches.length > 0, true, "a path shape is still searched textually");
    assert.equal(result.outcome, "found", JSON.stringify(result.coverage));
    // No literal matched, so the structural answer is the authoritative one even though the path
    // shape expected text: the reported evidence is the file the graph holds, not an empty text
    // answer, and the file node is a location rather than a symbol.
    assert.deepEqual(result.intent, { shape: "file-path", mode: "structural" });
    const flat = result.groups.flatMap((group) => group.items);
    assert.deepEqual(
      flat.map((item) => [item.relativePath, item.startLine, item.endLine, item.symbol]),
      [["src/session.ts", 1, 12, undefined]],
    );
  });

  test("a text shape whose literal is not in any file leads with the definition, not an empty text group", async () => {
    const structural = fakeStructural({
      search: (query) =>
        query.term === "refreshSession"
          ? evidenceResult([
              symbol("src/session.ts", 10, 12, "refreshSession"),
              symbol("src/middleware.ts", 1, 1, "../session.ts", "import"),
            ])
          : evidenceResult([]),
    });
    const textual = fakeTextual();
    const result = await retrieveExploration(
      { query: '"refreshSession(state)"', ctx: contextFor(fixture.root) },
      { structural, textual, now: () => 0 },
    );

    assert.deepEqual(textual.searches.map((search) => search.pattern), ["refreshSession(state)"]);
    assert.equal(result.outcome, "found", JSON.stringify(result.coverage));
    assert.deepEqual(result.intent, { shape: "literal", mode: "structural" });
    assert.deepEqual(
      result.groups.map((group) => group.group),
      ["primary", "reference"],
      "a definition leads when no text evidence exists to lead",
    );
    assert.equal(result.groups[0]?.items[0]?.symbol, "refreshSession");
    assert.equal(result.groups[1]?.items[0]?.symbol, undefined, "an import node stays a location");
  });

  test("an unavailable structural provider leaves the text answer authoritative", async () => {
    const structural = fakeStructural({
      open: { status: "unavailable", detail: "codegraph is not installed on PATH" },
    });
    const textual = fakeTextual(() =>
      evidenceResult([textMatch("src/session.ts", 10, "export function refreshSession(")]),
    );
    const result = await retrieveExploration(
      { query: "How does session refresh work?", ctx: contextFor(fixture.root) },
      { structural, textual, now: () => 0 },
    );

    assert.equal(result.outcome, "found");
    assert.deepEqual(result.intent, { shape: "question", mode: "textual" });
    assert.ok(
      result.coverage.limits.some((limit) => limit.startsWith("structural-provider-unavailable")),
      result.coverage.limits.join(" | "),
    );
  });

  test("with no evidence from either backend the published intent is the shape hint", async () => {
    for (const [query, expected] of [
      ["refreshSession", { shape: "identifier", mode: "structural" }],
      ["How does session refresh work?", { shape: "question", mode: "hybrid" }],
      ['"x-service/1.2"', { shape: "literal", mode: "textual" }],
    ] as const) {
      const result = await retrieveExploration(
        { query, ctx: contextFor(fixture.root) },
        { structural: fakeStructural(), textual: fakeTextual(), now: () => 0 },
      );
      assert.equal(result.outcome, "empty", query);
      assert.deepEqual(result.intent, expected, query);
    }
  });

  test("two positive answers keep the shape hint as the tie-breaker", async () => {
    const definition = symbol("src/session.ts", 10, 12, "refreshSession");
    const hit = textMatch("src/session.ts", 10, "export function refreshSession(");
    const run = async (query: string, expectedMode: string): Promise<void> => {
      const result = await retrieveExploration(
        { query, ctx: contextFor(fixture.root) },
        {
          structural: fakeStructural({ search: () => evidenceResult([definition]) }),
          textual: fakeTextual(() => evidenceResult([hit])),
          now: () => 0,
        },
      );
      assert.equal(result.outcome, "found", query);
      assert.equal(result.intent.mode, expectedMode, query);
    };
    // A symbol query stays structural and a literal stays textual: evidence on both sides leaves
    // the hint in charge, so an explicit code shape keeps its display order.
    await run("refreshSession", "structural");
    await run('"x-service/1.2"', "textual");
    await run("How does session refresh work?", "hybrid");
  });
});
