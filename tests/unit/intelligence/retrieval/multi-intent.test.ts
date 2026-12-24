import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import type { Evidence } from "../../../../contracts/evidence.ts";
import {
  detectEvidenceIntents,
  distinctCodeAnchors,
  evidenceGroupsForIntents,
  type EvidenceIntent,
} from "../../../../lib/intelligence/intent/requested.ts";
import { retrieveExploration } from "../../../../lib/intelligence/retrieval/retrieve.ts";
import { formatExploreResult } from "../../../../lib/intelligence/retrieval/render.ts";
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
 * Multi-intent evidence (search-multi-intent T1, S1–S3): one query may explicitly ask for
 * several evidence types about the same anchor. Detection is independent per intent,
 * redundant caller-group intents merge to one caller coverage, and a combined result is
 * the union of the single-intent answers modulo budget — with the definition delivered
 * once, not once per sequential call.
 */

const CANONICAL: readonly EvidenceIntent[] = ["tests", "callers", "impact", "flow", "related"];
const PHRASES: Record<EvidenceIntent, string> = {
  tests: "which tests cover refreshSession",
  callers: "who calls refreshSession",
  impact: "what breaks if I change refreshSession",
  flow: "how does execution flow through refreshSession",
  related: "related context for refreshSession",
};

function combined(intents: readonly EvidenceIntent[]): string {
  return intents.map((intent) => PHRASES[intent]).join(" and also ");
}

describe("detectEvidenceIntents: every explicit subset", () => {
  test("all 31 non-empty subsets resolve in canonical order", () => {
    for (let mask = 1; mask < 32; mask += 1) {
      const subset = CANONICAL.filter((_, i) => (mask & (1 << i)) !== 0);
      assert.deepEqual(detectEvidenceIntents(combined(subset)), subset, combined(subset));
    }
  });

  test("both mention orders of every pair resolve to the same canonical set", () => {
    for (let i = 0; i < CANONICAL.length; i += 1) {
      for (let j = i + 1; j < CANONICAL.length; j += 1) {
        const forward = combined([CANONICAL[i]!, CANONICAL[j]!]);
        const reversed = combined([CANONICAL[j]!, CANONICAL[i]!]);
        assert.deepEqual(detectEvidenceIntents(forward), [CANONICAL[i], CANONICAL[j]], forward);
        assert.deepEqual(detectEvidenceIntents(reversed), [CANONICAL[i], CANONICAL[j]], reversed);
      }
    }
  });

  test("single strict intents and the broad secondary caller cue", () => {
    assert.deepEqual(detectEvidenceIntents("which tests cover refreshSession?"), ["tests"]);
    assert.deepEqual(
      detectEvidenceIntents("which tests and calls cover refreshSession?"),
      ["tests", "callers"],
      "a broad calls cue joins an already-present strict intent",
    );
    assert.deepEqual(detectEvidenceIntents("who calls refreshSession?"), ["callers"]);
    assert.deepEqual(detectEvidenceIntents("callers of refreshSession"), ["callers"]);
    assert.deepEqual(
      detectEvidenceIntents("what calls refreshSession?"),
      [],
      "a broad calls cue alone names no strict intent",
    );
  });

  test("bare, quoted, literal and negated forms name no spurious intent", () => {
    for (const query of [
      "refreshSession",
      "tests",
      "find spec",
      "flow",
      "impact",
      '"which tests cover refreshSession and who calls refreshSession?"',
      "application/json",
      "src/**/*.ts",
      "no tests cover refreshSession",
    ]) {
      assert.deepEqual(detectEvidenceIntents(query), [], query);
    }
    assert.deepEqual(
      detectEvidenceIntents("no tests cover refreshSession, who calls refreshSession?"),
      ["callers"],
    );
    assert.deepEqual(
      detectEvidenceIntents("which tests cover refreshSession? no callers needed"),
      ["tests"],
    );
    assert.deepEqual(
      detectEvidenceIntents("not tests, but who calls refreshSession?"),
      ["callers"],
    );
  });

  test("verifier regressions: list-all-callers, used-to-verify tests, and negated flow", () => {
    assert.deepEqual(detectEvidenceIntents("List all callers of refreshSession."), ["callers"]);
    assert.deepEqual(detectEvidenceIntents("Which tests are used to verify refreshSession?"), ["tests"]);
    assert.deepEqual(detectEvidenceIntents("Which tests cover refreshSession? No flow, please."), ["tests"]);
    assert.deepEqual(detectEvidenceIntents("Which tests cover refreshSession? Not flow."), ["tests"]);
    assert.deepEqual(
      detectEvidenceIntents("how does execution flow through refreshSession and which tests cover it?"),
      ["tests", "flow"],
      "a real flow ask beside tests still counts",
    );
    assert.deepEqual(detectEvidenceIntents("everything about refreshSession"), ["related"]);
    assert.deepEqual(
      detectEvidenceIntents("related context for refreshSession and who calls refreshSession"),
      ["callers", "related"],
    );
  });

  test("distinct anchors preserve qualified names; bare collapses only into a single qualified", () => {
    assert.deepEqual(
      distinctCodeAnchors("Which tests cover session.refreshSession and who invokes auth.refreshSession?"),
      ["session.refreshSession", "auth.refreshSession"],
    );
    assert.deepEqual(
      distinctCodeAnchors("which tests cover refreshSession and who calls session.refreshSession?"),
      ["session.refreshSession"],
      "bare plus one qualified spelling of the same last segment stays one anchor",
    );
    assert.deepEqual(
      distinctCodeAnchors("which tests cover session.refreshSession and who calls refreshSession?"),
      ["session.refreshSession"],
    );
    assert.deepEqual(
      distinctCodeAnchors("which tests cover session::refreshSession and who calls session.refreshSession?"),
      ["session.refreshSession"],
      "separator spelling does not split an anchor",
    );
  });

  test("group mapping merges redundant caller intents once", () => {
    assert.deepEqual(evidenceGroupsForIntents(["tests"]), ["test"]);
    assert.deepEqual(evidenceGroupsForIntents(["callers"]), ["caller"]);
    assert.deepEqual(evidenceGroupsForIntents(["related", "callers"]), ["caller"]);
    assert.deepEqual(evidenceGroupsForIntents(["impact", "callers"]), ["caller"]);
    assert.deepEqual(evidenceGroupsForIntents(["flow", "callers"]), ["dependency", "caller"]);
    assert.deepEqual(evidenceGroupsForIntents(["tests", "related"]), ["test", "caller"]);
    assert.deepEqual(evidenceGroupsForIntents(["tests", "impact"]), ["test", "caller"]);
    assert.deepEqual(evidenceGroupsForIntents(["tests", "flow"]), ["test", "dependency", "caller"]);
  });
});

/* -------------------------------------------------------------------------- */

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

function workspaceIdFor(root: string): string {
  return sha256(`workspace:${root}`);
}

function definition(): Evidence {
  return {
    id: "codegraph:src/session.ts:refreshSession",
    kind: "symbol",
    provenance: { provider: "codegraph", operation: "query --json", revision: "gen-1" },
    confidence: "verified",
    freshness: "current",
    refs: [refTo(workspaceIdFor(fixture.root), hashes["src/session.ts"] ?? "", "src/session.ts", 10, 12, "refreshSession")],
    name: "refreshSession",
    symbolKind: "function",
  };
}

function testSymbol(): Evidence {
  return {
    id: "codegraph:tests/session.test.ts:testRefresh",
    kind: "symbol",
    provenance: { provider: "codegraph", operation: "query --json", revision: "gen-1" },
    confidence: "verified",
    freshness: "current",
    refs: [refTo(workspaceIdFor(fixture.root), hashes["tests/session.test.ts"] ?? "", "tests/session.test.ts", 3, 5, "testRefresh")],
    name: "testRefresh",
    symbolKind: "function",
  };
}

function callerRelation(): Evidence {
  return {
    id: "codegraph:callers:src/middleware.ts:requireSession",
    kind: "relation",
    provenance: { provider: "codegraph", operation: "callers --json", revision: "gen-1" },
    confidence: "inferred",
    freshness: "current",
    refs: [refTo(workspaceIdFor(fixture.root), hashes["src/middleware.ts"] ?? "", "src/middleware.ts", 3, 5, "requireSession")],
    relation: "calls",
    from: "requireSession",
    to: "refreshSession",
  };
}

function calleeRelation(): Evidence {
  return {
    id: "codegraph:callees:src/session.ts:validateSession",
    kind: "relation",
    provenance: { provider: "codegraph", operation: "callees --json", revision: "gen-1" },
    confidence: "inferred",
    freshness: "current",
    refs: [refTo(workspaceIdFor(fixture.root), hashes["src/session.ts"] ?? "", "src/session.ts", 11, 11, "refreshSession")],
    relation: "calls",
    from: "refreshSession",
    to: "validateSession",
  };
}

function providers() {
  const structural = fakeStructural({
    search: (query) => evidenceResult(query.term === "refreshSession" ? [definition(), testSymbol()] : []),
    relationships: (query) => {
      if (query.symbol !== "refreshSession") return evidenceResult([]);
      return evidenceResult(query.direction === "callees" ? [calleeRelation()] : [callerRelation()]);
    },
  });
  return { structural, textual: fakeTextual(() => evidenceResult([])) };
}

interface ItemKey {
  readonly group: string;
  readonly key: string;
}

async function run(query: string, intents: readonly EvidenceIntent[], budgets?: Record<string, number>) {
  const { structural, textual } = providers();
  const result = await retrieveExploration(
    { query, requestedEvidence: intents, ctx: contextFor(fixture.root) },
    { structural, textual, now: () => 0, ...(budgets === undefined ? {} : { budgets }) },
  );
  return { result, structural };
}

function itemKeys(result: Awaited<ReturnType<typeof run>>["result"]): ItemKey[] {
  return result.groups.flatMap((group) =>
    group.items.map((item) => ({
      group: group.group,
      key: `${item.relativePath}:${String(item.startLine)}-${String(item.endLine)}:${item.kind}:${item.symbol ?? ""}:${item.relatedSymbol ?? ""}`,
    })),
  );
}

function groupsOf(result: Awaited<ReturnType<typeof run>>["result"]): string[] {
  return result.groups.map((group) => group.group);
}

const EXPECTED_GROUPS: Record<string, readonly string[]> = {
  tests: ["test"],
  callers: ["caller"],
  impact: ["caller"],
  flow: ["dependency", "caller"],
  related: ["caller"],
};

describe("multi-intent retrieval", () => {
  test("each single intent returns its own evidence group", async () => {
    for (const intent of CANONICAL) {
      const { result } = await run(PHRASES[intent], [intent]);
      for (const group of EXPECTED_GROUPS[intent] ?? []) {
        assert.ok(groupsOf(result).includes(group), `${intent}: group ${group} in ${groupsOf(result).join(",")}`);
      }
    }
  });

  test("every explicit pair returns both groups, deduped, with one relationship direction set", async () => {
    for (let i = 0; i < CANONICAL.length; i += 1) {
      for (let j = i + 1; j < CANONICAL.length; j += 1) {
        const pair = [CANONICAL[i]!, CANONICAL[j]!];
        const query = combined(pair);
        const { result, structural } = await run(query, detectEvidenceIntents(query));
        const expected = [...new Set(pair.flatMap((intent) => EXPECTED_GROUPS[intent] ?? []))];
        for (const group of expected) {
          assert.ok(groupsOf(result).includes(group), `${pair.join("+")}: group ${group} in ${groupsOf(result).join(",")}`);
        }
        const keys = itemKeys(result).map((entry) => entry.key);
        assert.equal(new Set(keys).size, keys.length, `${pair.join("+")}: no duplicate candidate across groups`);
        const definitions = itemKeys(result).filter(
          (entry) => entry.group === "primary" && entry.key.includes(":symbol:refreshSession"),
        );
        assert.equal(definitions.length, 1, `${pair.join("+")}: definition delivered once`);
        const calleesAsked = structural.relations.some((entry) => entry.direction === "callees");
        assert.equal(calleesAsked, pair.includes("flow"), `${pair.join("+")}: callees only when flow requested`);
      }
    }
  });

  test("combined answers equal the union of sequential single answers modulo ordering", async () => {
    for (let i = 0; i < CANONICAL.length; i += 1) {
      for (let j = i + 1; j < CANONICAL.length; j += 1) {
        const pair = [CANONICAL[i]!, CANONICAL[j]!];
        const query = combined(pair);
        const combinedRun = await run(query, pair);
        const sequential = new Set<string>();
        for (const intent of pair) {
          const single = await run(PHRASES[intent], [intent]);
          for (const entry of itemKeys(single.result)) sequential.add(`${entry.group}|${entry.key}`);
        }
        const combinedKeys = new Set(itemKeys(combinedRun.result).map((entry) => `${entry.group}|${entry.key}`));
        assert.deepEqual([...combinedKeys].sort(), [...sequential].sort(), pair.join("+"));
      }
    }
  });

  test("triples and the mega query keep every requested group", async () => {
    for (const subset of [
      ["tests", "callers", "impact"] as const,
      ["tests", "flow", "related"] as const,
      [...CANONICAL] as readonly EvidenceIntent[],
    ]) {
      const query = combined(subset);
      const { result } = await run(query, detectEvidenceIntents(query));
      const expected = [...new Set(subset.flatMap((intent) => EXPECTED_GROUPS[intent] ?? []))];
      for (const group of expected) {
        assert.ok(groupsOf(result).includes(group), `${subset.join("+")}: group ${group}`);
      }
      const callerCoverage = result.coverage.unresolved.filter((entry) => entry.includes("caller evidence"));
      assert.ok(callerCoverage.length <= 1, `${subset.join("+")}: caller coverage stated once: ${callerCoverage.join(";")}`);
    }
  });

  test("a missing requested group is partial with per-intent unresolved wording, never complete", async () => {
    const structural = fakeStructural({
      search: (query) => evidenceResult(query.term === "refreshSession" ? [definition()] : []),
      relationships: () => evidenceResult([]),
    });
    const result = await retrieveExploration(
      {
        query: combined(["tests", "callers"]),
        requestedEvidence: ["tests", "callers"],
        ctx: contextFor(fixture.root),
      },
      { structural, textual: fakeTextual(() => evidenceResult([])), now: () => 0 },
    );
    assert.equal(result.coverage.completeness, "partial");
    assert.ok(
      result.coverage.unresolved.some((entry) => entry.includes("tests") && entry.includes("unresolved")),
      result.coverage.unresolved.join(";"),
    );
    assert.ok(
      result.coverage.unresolved.some((entry) => entry.includes("callers") && entry.includes("unresolved")),
      result.coverage.unresolved.join(";"),
    );
  });

  test("single tests intent with definition/caller evidence but no test candidate is partial, never complete", async () => {
    const structural = fakeStructural({
      search: (query) => evidenceResult(query.term === "refreshSession" ? [definition()] : []),
      relationships: (query) =>
        evidenceResult(query.direction === "callers" && query.symbol === "refreshSession" ? [callerRelation()] : []),
    });
    // No explicit `requestedEvidence`: the single-intent query itself requests tests evidence.
    const result = await retrieveExploration(
      { query: "which tests cover refreshSession?", ctx: contextFor(fixture.root) },
      { structural, textual: fakeTextual(() => evidenceResult([])), now: () => 0 },
    );
    assert.ok(groupsOf(result).includes("primary"), groupsOf(result).join(","));
    assert.ok(groupsOf(result).includes("caller"), groupsOf(result).join(","));
    assert.ok(!groupsOf(result).includes("test"), groupsOf(result).join(","));
    assert.equal(result.coverage.completeness, "partial", JSON.stringify(result.coverage));
    assert.ok(
      result.coverage.unresolved.some(
        (entry) =>
          entry === "requested tests evidence unresolved: no test evidence found within scope/coverage",
      ),
      result.coverage.unresolved.join(";"),
    );
    const rendered = formatExploreResult(result);
    assert.match(rendered, /Coverage: partial/, rendered);
    assert.match(rendered.split("\n").at(-1) ?? "", /^Stop: partial/, rendered);
    assert.doesNotMatch(rendered.split("\n").at(-1) ?? "", /complete-within-scope/, rendered);
  });

  test("single-intent honesty preserves complete for satisfied asks and empty for no evidence", async () => {
    // Ordinary caller query with its requested caller evidence present: still complete.
    const callerRun = await retrieveExploration(
      { query: "who calls refreshSession?", ctx: contextFor(fixture.root) },
      {
        structural: fakeStructural({
          search: (query) => evidenceResult(query.term === "refreshSession" ? [definition()] : []),
          relationships: (query) =>
            evidenceResult(query.direction === "callers" && query.symbol === "refreshSession" ? [callerRelation()] : []),
        }),
        textual: fakeTextual(() => evidenceResult([])),
        now: () => 0,
      },
    );
    assert.equal(callerRun.coverage.completeness, "complete-within-scope", JSON.stringify(callerRun.coverage));
    assert.match(formatExploreResult(callerRun).split("\n").at(-1) ?? "", /^Stop: complete-within-scope/, formatExploreResult(callerRun));
    // Tests+callers with every requested group present: still complete.
    const completeRun = await run("which tests and calls cover refreshSession?", ["tests", "callers"]);
    assert.equal(completeRun.result.coverage.completeness, "complete-within-scope", JSON.stringify(completeRun.result.coverage));
    assert.match(
      formatExploreResult(completeRun.result).split("\n").at(-1) ?? "",
      /^Stop: complete-within-scope/,
      formatExploreResult(completeRun.result),
    );
    // Tests query with zero evidence at all: honest empty, never a complete stop.
    const emptyRun = await retrieveExploration(
      { query: "which tests cover refreshSession?", ctx: contextFor(fixture.root) },
      {
        structural: fakeStructural({ search: () => evidenceResult([]), relationships: () => evidenceResult([]) }),
        textual: fakeTextual(() => evidenceResult([])),
        now: () => 0,
      },
    );
    assert.equal(emptyRun.outcome, "empty", JSON.stringify(emptyRun));
    assert.match(formatExploreResult(emptyRun).split("\n").at(-1) ?? "", /^Stop: empty/, formatExploreResult(emptyRun));
  });

  test("redundant caller intents state the missing caller coverage once", async () => {
    const structural = fakeStructural({
      search: (query) => evidenceResult(query.term === "refreshSession" ? [definition()] : []),
      relationships: () => evidenceResult([]),
    });
    const result = await retrieveExploration(
      {
        query: combined(["callers", "impact", "related"]),
        requestedEvidence: ["callers", "impact", "related"],
        ctx: contextFor(fixture.root),
      },
      { structural, textual: fakeTextual(() => evidenceResult([])), now: () => 0 },
    );
    const callerEntries = result.coverage.unresolved.filter((entry) => entry.includes("caller"));
    assert.equal(callerEntries.length, 1, callerEntries.join(";"));
    assert.equal(result.coverage.completeness, "partial");
  });

  test("reserved slots keep requested groups from starving behind many primary definitions", async () => {
    const manyDefinitions: Evidence[] = [];
    const files = [
      ["src/session.ts", 1, 3],
      ["src/session.ts", 6, 8],
      ["src/session.ts", 10, 12],
      ["src/middleware.ts", 1, 1],
      ["src/middleware.ts", 3, 5],
    ] as const;
    files.forEach(([path, start, end], index) => {
      manyDefinitions.push({
        id: `codegraph:primary-${String(index)}:${path}`,
        kind: "symbol",
        provenance: { provider: "codegraph", operation: "query --json", revision: "gen-1" },
        confidence: "verified",
        freshness: "current",
        refs: [refTo(workspaceIdFor(fixture.root), hashes[path] ?? "", path, start, end, "refreshSession")],
        name: "refreshSession",
        symbolKind: "function",
      });
    });
    const structural = fakeStructural({
      search: (query) => evidenceResult(query.term === "refreshSession" ? [...manyDefinitions, testSymbol()] : []),
      relationships: (query) =>
        evidenceResult(query.direction === "callers" && query.symbol === "refreshSession" ? [callerRelation()] : []),
    });
    const result = await retrieveExploration(
      {
        // No enumeration/relation wording: the caller's own tight item budget stands.
        query: "refreshSession tests callers",
        requestedEvidence: ["tests", "callers"],
        ctx: contextFor(fixture.root),
      },
      {
        structural,
        textual: fakeTextual(() => evidenceResult([])),
        now: () => 0,
        budgets: { maxItems: 6, primarySlots: 5, maxModelTokens: 2_000 },
      },
    );
    assert.ok(groupsOf(result).includes("primary"), groupsOf(result).join(","));
    assert.ok(groupsOf(result).includes("test"), `test group starved: ${groupsOf(result).join(",")}`);
    assert.ok(groupsOf(result).includes("caller"), `caller group starved: ${groupsOf(result).join(",")}`);
    const total = result.groups.reduce((count, group) => count + group.items.length, 0);
    assert.ok(total <= 6, `item budget honoured: ${String(total)}`);
  });

  test("without requested evidence the shipped retrieval is unchanged for a flow question", async () => {
    const { structural, textual } = providers();
    const result = await retrieveExploration(
      { query: PHRASES.flow, ctx: contextFor(fixture.root) },
      { structural, textual, now: () => 0 },
    );
    assert.ok(groupsOf(result).includes("dependency"), groupsOf(result).join(","));
    assert.ok(structural.relations.some((entry) => entry.direction === "callees"));
  });

  test("a multi-anchor combined query keeps evidence but is partial and tells the caller to split by anchor", async () => {
    const structural = fakeStructural({
      search: (query) => evidenceResult(query.term === "refreshSession" ? [definition(), testSymbol()] : []),
      relationships: (query) => evidenceResult(query.direction === "callers" && query.symbol === "refreshSession" ? [callerRelation()] : []),
    });
    const query = "Which tests cover refreshSession and who invokes revokeToken?";
    const result = await retrieveExploration(
      { query, requestedEvidence: detectEvidenceIntents(query), ctx: contextFor(fixture.root) },
      { structural, textual: fakeTextual(() => evidenceResult([])), now: () => 0 },
    );
    assert.ok(groupsOf(result).includes("caller"), "evidence for the answered anchor is preserved");
    assert.equal(result.coverage.completeness, "partial");
    const splitEntry = result.coverage.unresolved.find((entry) => entry.includes("distinct anchors"));
    assert.ok(splitEntry, result.coverage.unresolved.join(";"));
    assert.match(splitEntry, /split/);
    assert.match(splitEntry, /refreshSession/);
    assert.match(splitEntry, /revokeToken/);
    // One-anchor control: same intents, one anchor — no split entry, no false partial from anchors.
    const control = await run("which tests and calls cover refreshSession?", ["tests", "callers"]);
    assert.ok(
      !control.result.coverage.unresolved.some((entry) => entry.includes("distinct anchors")),
      control.result.coverage.unresolved.join(";"),
    );
  });

  test("two qualified anchors: evidence kept, partial, both anchors named with split advice", async () => {
    const structural = fakeStructural({
      search: (query) =>
        evidenceResult(
          query.term === "session.refreshSession" ? [definition(), testSymbol()] : [],
        ),
      relationships: (query) =>
        evidenceResult(query.direction === "callers" && query.symbol === "refreshSession" ? [callerRelation()] : []),
    });
    const query = "Which tests cover session.refreshSession and who invokes auth.refreshSession?";
    const result = await retrieveExploration(
      { query, requestedEvidence: detectEvidenceIntents(query), ctx: contextFor(fixture.root) },
      { structural, textual: fakeTextual(() => evidenceResult([])), now: () => 0 },
    );
    assert.ok(groupsOf(result).includes("caller"), "session-anchor evidence preserved");
    assert.ok(groupsOf(result).includes("test"), "session-anchor test evidence preserved");
    assert.equal(result.coverage.completeness, "partial", "never complete-within-scope for two anchors");
    const entry = result.coverage.unresolved.find((text) => text.includes("distinct anchors"));
    assert.ok(entry, result.coverage.unresolved.join(";"));
    assert.match(entry, /session\.refreshSession/);
    assert.match(entry, /auth\.refreshSession/);
    assert.match(entry, /split/);
    // Control: bare + qualified spelling of one anchor — no multi-anchor unresolved.
    const control = await retrieveExploration(
      {
        query: "which tests cover refreshSession and who calls session.refreshSession?",
        requestedEvidence: ["tests", "callers"],
        ctx: contextFor(fixture.root),
      },
      { structural, textual: fakeTextual(() => evidenceResult([])), now: () => 0 },
    );
    assert.ok(
      !control.coverage.unresolved.some((text) => text.includes("distinct anchors")),
      control.coverage.unresolved.join(";"),
    );
  });

  test("token reservation: a non-reserved overflow skips to the reserved caller group", async () => {
    const testAt = (line: number): Evidence => ({
      id: `codegraph:tests/session.test.ts:t${String(line)}`,
      kind: "symbol",
      provenance: { provider: "codegraph", operation: "query --json", revision: "gen-1" },
      confidence: "verified",
      freshness: "current",
      refs: [refTo(workspaceIdFor(fixture.root), hashes["tests/session.test.ts"] ?? "", "tests/session.test.ts", line, line, "testRefresh")],
      name: "testRefresh",
      symbolKind: "function",
    });
    const structural = fakeStructural({
      search: (query) =>
        evidenceResult(query.term === "refreshSession" ? [definition(), testAt(1), testAt(3), testAt(4)] : []),
      relationships: (query) =>
        evidenceResult(query.direction === "callers" && query.symbol === "refreshSession" ? [callerRelation()] : []),
    });
    const result = await retrieveExploration(
      {
        query: combined(["tests", "callers"]),
        requestedEvidence: ["tests", "callers"],
        ctx: contextFor(fixture.root),
      },
      {
        structural,
        textual: fakeTextual(() => evidenceResult([])),
        now: () => 0,
        budgets: { maxModelTokens: 32, snippetMaxItems: 0 },
      },
    );
    assert.deepEqual(groupsOf(result), ["primary", "test", "caller"]);
    // Honest rendered-byte accounting: the 32-token bound prices labels/gutters/footer too,
    // so the reserved slots overshoot it — named numerically, never silent.
    const rendered = formatExploreResult(result);
    assert.equal(result.coverage.estimatedTokens, Math.ceil(Buffer.byteLength(rendered, "utf8") / 4), rendered);
    assert.ok(result.coverage.estimatedTokens > 32, String(result.coverage.estimatedTokens));
    assert.ok(
      result.coverage.limits.some((limit) => /^token-budget:32 exceeded-by:\d+$/.test(limit)),
      result.coverage.limits.join(" | "),
    );
    assert.equal(result.coverage.truncated, true);
    assert.equal(result.groups.find((group) => group.group === "test")?.items.length, 2);
    assert.equal(result.groups.find((group) => group.group === "caller")?.items.length, 1);
    assert.ok(
      !result.coverage.unresolved.some((entry) => entry.startsWith("requested ")),
      `no false requested-unresolved: ${result.coverage.unresolved.join(";")}`,
    );
  });

  test("multi-anchor wording is not detected: one query, one anchor contract", async () => {
    // Detection is per-query over one anchor phrase set; a second anchor does not create a
    // second retrieval question inside one call (the description tells callers to split).
    assert.deepEqual(detectEvidenceIntents("which tests cover refreshSession and who calls validateSession?"), ["tests", "callers"]);
    const { result } = await run("which tests cover refreshSession and who calls validateSession?", ["tests", "callers"]);
    // The structural lookup still keys on the named strong terms; the assertion that matters
    // is that no extra anchor group is fabricated beyond the mapped evidence groups.
    for (const group of groupsOf(result)) {
      assert.ok(["primary", "test", "caller", "dependency", "contract", "reference"].includes(group), group);
    }
  });
});
