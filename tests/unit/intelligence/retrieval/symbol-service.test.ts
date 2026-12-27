import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import type { Evidence, RelationQuery } from "../../../../contracts/evidence.ts";
import {
  planSymbolQuery,
  retrieveSymbolFacts,
} from "../../../../lib/intelligence/retrieval/symbol-service.ts";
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
 * T32 shared symbol service: the extracted "symbol with optional relations" operation,
 * exercised through the internal retrieval pipeline with caller-derived authorization.
 */

let fixture: Fixture;
let hashes: Record<string, string>;

before(async () => {
  fixture = await createFixture();
  hashes = {
    "src/session.ts": await fixture.hash("src/session.ts"),
    "src/middleware.ts": await fixture.hash("src/middleware.ts"),
    "tests/session.test.ts": await fixture.hash("tests/session.test.ts"),
  };
});

after(async () => {
  await fixture.cleanup();
});

function workspaceId(): string {
  return sha256(`workspace:${fixture.root}`);
}

function refreshDefinition(): Evidence {
  return {
    id: "codegraph:src/session.ts:refreshSession",
    kind: "symbol",
    provenance: { provider: "codegraph", operation: "query --json", revision: "gen-1" },
    confidence: "verified",
    freshness: "current",
    refs: [refTo(workspaceId(), hashes["src/session.ts"] ?? "", "src/session.ts", 10, 12, "refreshSession")],
    name: "refreshSession",
    symbolKind: "function",
  };
}

function secondDefinition(): Evidence {
  return {
    id: "codegraph:src/middleware.ts:refreshSession",
    kind: "symbol",
    provenance: { provider: "codegraph", operation: "query --json", revision: "gen-1" },
    confidence: "verified",
    freshness: "current",
    refs: [refTo(workspaceId(), hashes["src/middleware.ts"] ?? "", "src/middleware.ts", 3, 5, "refreshSession")],
    name: "refreshSession",
    symbolKind: "function",
  };
}

function refreshCaller(): Evidence {
  return {
    id: "codegraph:callers:src/middleware.ts:requireSession",
    kind: "relation",
    provenance: { provider: "codegraph", operation: "callers --json", revision: "gen-1" },
    confidence: "inferred",
    freshness: "current",
    refs: [refTo(workspaceId(), hashes["src/middleware.ts"] ?? "", "src/middleware.ts", 3, 5, "requireSession")],
    relation: "calls",
    from: "requireSession",
    to: "refreshSession",
  };
}

/** An import-only mention: a `references` relation, never a call site. */
function refreshImportOnly(): Evidence {
  return {
    id: "codegraph:references:src/middleware.ts:1",
    kind: "relation",
    provenance: { provider: "codegraph", operation: "callers --json", revision: "gen-1" },
    confidence: "inferred",
    freshness: "current",
    refs: [refTo(workspaceId(), hashes["src/middleware.ts"] ?? "", "src/middleware.ts", 1, 1, "refreshSession")],
    relation: "references",
    from: "refreshSession",
    to: "refreshSession",
  };
}

function structuralWith(overrides: {
  search?: (term: string) => Evidence[];
  relationships?: (query: RelationQuery) => Evidence[];
} = {}) {
  return fakeStructural({
    search: (q) => evidenceResult(overrides.search?.(q.term) ?? (q.term === "refreshSession" ? [refreshDefinition()] : [])),
    relationships: (q) => evidenceResult(overrides.relationships?.(q) ?? (q.symbol === "refreshSession" ? [refreshCaller()] : [])),
  });
}

describe("symbol service (T32)", () => {
  test("unique definition: verified range and engine provenance", async () => {
    const structural = structuralWith();
    const facts = await retrieveSymbolFacts(
      { identifier: "refreshSession", ctx: contextFor(fixture.root) },
      { structural, textual: fakeTextual(() => evidenceResult([])), now: () => 0 },
    );
    assert.equal(facts.definition?.status, "found");
    assert.equal(facts.definition?.locations.length, 1);
    const loc = facts.definition!.locations[0]!;
    assert.equal(loc.relativePath, "src/session.ts");
    assert.equal(loc.startLine, 10);
    assert.equal(loc.endLine, 12);
    assert.deepEqual(loc.provenance, { provider: "codegraph", operation: "query --json" });
    assert.equal(facts.backendUnavailable, false);
    assert.equal(facts.ambiguous, undefined);
  });

  test("ambiguous: more than one definition returns the authorised locations, capped at four", async () => {
    const defs = [refreshDefinition(), secondDefinition()];
    const structural = structuralWith({ search: () => defs });
    const facts = await retrieveSymbolFacts(
      { identifier: "refreshSession", relations: ["definition", "callers"], ctx: contextFor(fixture.root) },
      { structural, textual: fakeTextual(() => evidenceResult([])), now: () => 0 },
    );
    assert.equal(facts.definition?.status, "ambiguous");
    assert.ok((facts.ambiguous?.length ?? 0) >= 2, JSON.stringify(facts.ambiguous));
    assert.ok((facts.ambiguous?.length ?? 0) <= 4);
    const paths = facts.ambiguous!.map((l) => l.relativePath).sort();
    assert.deepEqual(paths, ["src/middleware.ts", "src/session.ts"]);
  });

  test("callers exclude imports without calls (bound relation sites only)", async () => {
    const structural = structuralWith({
      relationships: () => [refreshCaller(), refreshImportOnly()],
    });
    const facts = await retrieveSymbolFacts(
      { identifier: "refreshSession", relations: ["definition", "callers"], ctx: contextFor(fixture.root) },
      { structural, textual: fakeTextual(() => evidenceResult([])), now: () => 0 },
    );
    assert.equal(facts.callers?.status, "found");
    assert.ok(facts.callers!.locations.some((l) => l.relativePath === "src/middleware.ts" && l.startLine === 3), JSON.stringify(facts.callers));
    assert.ok(!facts.callers!.locations.some((l) => l.startLine === 1), "import-only line 1 is not a caller");
  });

  test("tests are candidates, never coverage", async () => {
    const structural = structuralWith();
    const facts = await retrieveSymbolFacts(
      { identifier: "refreshSession", relations: ["tests"], ctx: contextFor(fixture.root) },
      { structural, textual: fakeTextual(() => evidenceResult([])), now: () => 0 },
    );
    assert.ok(facts.tests !== undefined);
    assert.equal(facts.tests!.status, "candidates");
    assert.equal(facts.tests!.coverage, "unknown");
    // No coverage claim anywhere in the tests fact.
    assert.doesNotMatch(JSON.stringify(facts.tests), /complete-within-scope|"coverage":\s*"(?!unknown)/);
  });

  test("missing backend: unknown, not an empty/absent claim", async () => {
    const structural = fakeStructural({
      open: { status: "unavailable", detail: "none composed" },
    });
    const facts = await retrieveSymbolFacts(
      { identifier: "refreshSession", relations: ["definition", "callers", "tests", "impact"], ctx: contextFor(fixture.root) },
      { structural, textual: fakeTextual(() => evidenceResult([])), now: () => 0 },
    );
    assert.equal(facts.backendUnavailable, true);
    assert.equal(facts.definition?.status, "unknown");
    assert.equal(facts.definition?.reason, "index unavailable");
    assert.equal(facts.callers?.status, "unknown");
  });

  test("scope-limited when the filter excludes the needed definition", async () => {
    const structural = structuralWith();
    const facts = await retrieveSymbolFacts(
      // Definition lives in src/session.ts; the caller scope restricts to tests/.
      { identifier: "refreshSession", scope: "tests", ctx: contextFor(fixture.root) },
      { structural, textual: fakeTextual(() => evidenceResult([])), now: () => 0 },
    );
    assert.equal(facts.definition?.status, "scope_limited");
    assert.deepEqual(facts.definition?.locations, []);
    // Excluded names/paths are never revealed.
    assert.doesNotMatch(facts.definition?.reason ?? "", /src\/session/);
  });

  test("caller authorization is respected: the provider sees the caller's context verbatim", async () => {
    const structural = structuralWith();
    const ctx = contextFor(fixture.root, {
      authorizedScope: { readRoots: [fixture.root], allowedTools: ["grep"], policyVersion: "grep-derived-1" },
      sessionId: "grep-session",
      branchId: "grep-branch",
    });
    await retrieveSymbolFacts(
      { identifier: "refreshSession", ctx },
      { structural, textual: fakeTextual(() => evidenceResult([])), now: () => 0 },
    );
    assert.ok(structural.opens.length > 0, "provider opened under caller authorization");
    const seen = structural.opens[0]!.authorizedScope;
    assert.deepEqual(seen.readRoots, [fixture.root]);
    assert.deepEqual(seen.allowedTools, ["grep"]);
    assert.equal(seen.policyVersion, "grep-derived-1");
    assert.equal(structural.opens[0]!.sessionId, "grep-session");
  });

  test("relation mapping: definition is symbol-without-relations; references/flow are refused, never translated", () => {
    const def = planSymbolQuery("refreshSession", ["definition"]);
    assert.equal(def.mode, "symbol");
    assert.deepEqual(def.engineRelations, []);
    assert.equal(def.includeDefinition, true);
    const callers = planSymbolQuery("refreshSession", ["definition", "callers"]);
    assert.equal(callers.mode, "callers");
    assert.deepEqual(callers.engineRelations, ["callers"]);
    const tests = planSymbolQuery("refreshSession", ["tests"]);
    assert.equal(tests.mode, "tests");
    assert.match(tests.query, /which tests cover refreshSession/);
    assert.throws(() => planSymbolQuery("refreshSession", ["references"] as never), /never translated to callers/);
    assert.throws(() => planSymbolQuery("refreshSession", ["flow"] as never), /unsupported symbol relation "flow"/);
  });
});
