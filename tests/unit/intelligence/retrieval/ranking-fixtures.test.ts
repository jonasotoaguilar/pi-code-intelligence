import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import type { Evidence } from "../../../../contracts/evidence.ts";
import type { ExploreResult } from "../../../../contracts/tools.ts";
import { retrieveExploration } from "../../../../lib/intelligence/retrieval/retrieve.ts";
import {
  contextFor,
  createFixture,
  evidenceResult,
  fakeKnowledge,
  fakeStructural,
  fakeTextual,
  refTo,
  sha256,
  type Fixture,
} from "../support.ts";

/**
 * Ranking fixtures for the three roles plan §6 E01 names — primary implementation, contract or
 * interface, and test — plus the ambiguity fallback.
 *
 * The roles are asserted through `retrieveExploration`, so what is pinned is the answer the caller
 * receives: which evidence holds a primary slot and which group carries the contract and the test.
 * The fallback asserts the documented outcome for an ambiguous query instead of a speculative one.
 */

let fixture: Fixture;
let hashes: Record<string, string>;

before(async () => {
  fixture = await createFixture();
  hashes = {
    "src/session.ts": await fixture.hash("src/session.ts"),
    "src/types.ts": await fixture.hash("src/types.ts"),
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

/** One symbol evidence as a graph provider reports it, anchored at a real range of the fixture. */
function symbol(
  relativePath: string,
  startLine: number,
  endLine: number,
  name: string,
  symbolKind: string,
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

/** The three roles the plan names: a production implementation, a contract and a test candidate. */
function roles(): { implementation: Evidence; contract: Evidence; testCandidate: Evidence } {
  return {
    implementation: symbol("src/session.ts", 10, 12, "refreshSession", "function"),
    contract: symbol("src/types.ts", 1, 3, "SessionResult", "interface"),
    testCandidate: symbol("tests/session.test.ts", 3, 5, "testRefresh", "function"),
  };
}

function answerFor(items: readonly Evidence[]): ExploreResult | Promise<ExploreResult> {
  return retrieveExploration(
    { query: "refreshSession", ctx: contextFor(fixture.root) },
    {
      structural: fakeStructural({ search: () => evidenceResult(items) }),
      textual: fakeTextual(() => evidenceResult([])),
      now: () => 0,
    },
  );
}

describe("the three ranking roles", () => {
  test("the production definition holds the primary slot and the other roles keep their groups", async () => {
    const { implementation, contract, testCandidate } = roles();
    const result = await answerFor([implementation, contract, testCandidate]);

    assert.equal(result.outcome, "found");
    assert.deepEqual(
      result.groups.map((group) => group.label),
      ["Primary implementation", "Contract", "Test candidate"],
    );
    assert.deepEqual(
      result.groups.map((group) => group.items.map((item) => item.relativePath)),
      [["src/session.ts"], ["src/types.ts"], ["tests/session.test.ts"]],
    );
    assert.deepEqual(
      result.groups.map((group) => group.items.map((item) => item.symbol)),
      [["refreshSession"], ["SessionResult"], ["testRefresh"]],
    );
  });

  test("an interface and a test never take a primary slot, whatever order they arrive in", async () => {
    const { implementation, contract: contractRole, testCandidate } = roles();
    const result = await answerFor([testCandidate, contractRole, implementation]);

    const primary = result.groups.find((group) => group.group === "primary");
    assert.ok(primary, JSON.stringify(result.groups));
    assert.deepEqual(
      primary.items.map((item) => item.relativePath),
      ["src/session.ts"],
      "only a production definition may be presented as the implementation",
    );
    const contract = result.groups.find((group) => group.label === "Contract");
    assert.ok(contract, JSON.stringify(result.groups));
    assert.deepEqual(contract.items.map((item) => item.symbol), ["SessionResult"]);
    const testGroup = result.groups.find((group) => group.label === "Test candidate");
    assert.ok(testGroup, JSON.stringify(result.groups));
    assert.deepEqual(testGroup.items.map((item) => item.symbol), ["testRefresh"]);
  });
});

describe("the ambiguity fallback", () => {
  test("an ambiguous query keeps one deterministic, documented outcome", async () => {
    const providers = () => ({
      structural: fakeStructural({ search: () => evidenceResult([]) }),
      textual: fakeTextual(() => evidenceResult([])),
      knowledge: fakeKnowledge(),
    });
    const run = async (): Promise<ExploreResult> =>
      await retrieveExploration(
        { query: "quantum entanglement", content: "auto", ctx: contextFor(fixture.root) },
        { ...providers(), now: () => 0 },
      );

    const first = await run();
    const second = await run();

    assert.equal(first.outcome, "empty");
    assert.equal(first.coverage.completeness, "complete-within-scope");
    assert.deepEqual(first.coverage.unresolved, []);
    assert.deepEqual(first.coverage.limits, []);
    assert.deepEqual(first.groups, []);
    // The hint survives instead of being replaced by a speculative single mode: both backends
    // answered nothing, so neither is claimed as the one that answered.
    assert.equal(first.intent.mode, "hybrid");
    assert.match(first.message ?? "", /no matching evidence/);
    assert.equal(
      JSON.stringify(second),
      JSON.stringify(first),
      "the same ambiguous query always yields the same answer",
    );
  });

  test("the ambiguous decision is stated, not hidden behind an empty answer", async () => {
    const knowledge = fakeKnowledge();
    const result = await retrieveExploration(
      { query: "quantum entanglement", content: "auto", ctx: contextFor(fixture.root) },
      {
        structural: fakeStructural({ search: () => evidenceResult([]) }),
        textual: fakeTextual(() => evidenceResult([])),
        knowledge,
        now: () => 0,
      },
    );

    const report = result.coverage.providers.find((provider) => provider.name === "knowledge");
    assert.ok(report, JSON.stringify(result.coverage.providers));
    assert.match(report.detail ?? "", /ambiguity:prose-without-kind-signal/);
    assert.match(report.detail ?? "", /preliminary-search:no-matches/);
    assert.equal(report.status, "no-matches");
  });
});
