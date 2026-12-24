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
 * ADR-0020/0022 retrieval gates: `testIntelligence`/`semanticIntelligence` deps are off by
 * default (absent === explicit false, byte-identical result). On, they append bounded
 * labels/hints to the provider report detail only — groups, completeness and limits are
 * unchanged, and nothing executes. The provider-object seam is the path `lib/pi/index.ts`
 * uses in production (the tool provider bundle has no field for these gates yet).
 */

let fixture: Fixture;
let hashes: Record<string, string>;

before(async () => {
  fixture = await createFixture();
  hashes = {
    "src/session.ts": await fixture.hash("src/session.ts"),
    "tests/session.test.ts": await fixture.hash("tests/session.test.ts"),
  };
});

after(async () => {
  await fixture.cleanup();
});

const workspaceId = (): string => sha256(`workspace:${fixture.root}`);

function symbol(relativePath: string, startLine: number, endLine: number, name: string, signature: string): Evidence {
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
    signature,
  };
}

function makeProviders() {
  return {
    structural: fakeStructural({
      search: (query) =>
        query.term === "testRefresh"
          ? evidenceResult([symbol("tests/session.test.ts", 3, 5, "testRefresh", "export function testRefresh(): void")])
          : query.term === "refreshSession"
            ? evidenceResult([symbol("src/session.ts", 10, 12, "refreshSession", "export function refreshSession(state: SessionState): SessionState")])
            : evidenceResult([]),
      relationships: () => evidenceResult([]),
    }),
    textual: fakeTextual(() => evidenceResult([])),
  };
}

const call = (query: string, extra: Record<string, unknown> = {}) => {
  const { structural, textual } = makeProviders();
  const seam = extra.seam === true;
  if (seam) Object.assign(structural, { testIntelligence: true, semanticIntelligence: true });
  const { seam: _seam, ...deps } = extra;
  return retrieveExploration(
    { query, ctx: contextFor(fixture.root) },
    { structural, textual, now: () => 0, ...deps },
  );
};

describe("test/semantic intelligence retrieval gates", () => {
  test("absent and explicit false are byte-identical (gate-off parity)", async () => {
    const absent = await call("testRefresh");
    const off = await call("testRefresh", { testIntelligence: false, semanticIntelligence: false });
    assert.deepEqual(off, absent);
    const detail = absent.coverage.providers.map((p) => p.detail ?? "").join(" ");
    assert.doesNotMatch(detail, /test-intelligence|semantic-intelligence/);
  });

  test("gate on appends bounded test labels to provider detail only; evidence/completeness unchanged", async () => {
    const off = await call("testRefresh");
    const on = await call("testRefresh", { testIntelligence: true });
    assert.deepEqual(on.groups, off.groups);
    assert.equal(on.coverage.completeness, off.coverage.completeness);
    assert.deepEqual(on.coverage.limits, off.coverage.limits);
    const detail = on.coverage.providers.map((p) => p.detail ?? "").join(" ");
    assert.match(detail, /test-intelligence labels \(signals only; nothing executed\)/);
    assert.match(detail, /test_case/);
    assert.match(detail, /tests\/session\.test\.ts#testRefresh/);
  });

  test("gate on appends syntactic-inferred semantic hints, never verified types", async () => {
    const on = await call("refreshSession", { semanticIntelligence: true });
    const detail = on.coverage.providers.map((p) => p.detail ?? "").join(" ");
    assert.match(detail, /semantic-intelligence hints \(syntactic-inferred, not verified\)/);
    assert.match(detail, /refreshSession/);
    assert.match(detail, /SessionState/);
    assert.doesNotMatch(detail, /verified-type/);
  });

  test("provider-object seam (the lib/pi/index.ts production path) enables both gates", async () => {
    const on = await call("testRefresh", { seam: true });
    const detail = on.coverage.providers.map((p) => p.detail ?? "").join(" ");
    assert.match(detail, /test-intelligence labels/);
    assert.match(detail, /semantic-intelligence/);
  });
});
