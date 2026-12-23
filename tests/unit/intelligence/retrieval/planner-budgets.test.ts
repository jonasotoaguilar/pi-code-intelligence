import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import type { Evidence } from "../../../../contracts/evidence.ts";
import { deriveContextPlan, narrowExploreBudgets, TASK_KINDS } from "../../../../lib/intelligence/context/plan.ts";
import { DEFAULT_EXPLORE_BUDGETS, type ExploreBudgets } from "../../../../lib/intelligence/retrieval/budgets.ts";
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
  type RecordingStructural,
  type RecordingTextual,
} from "../support.ts";

/**
 * Slice 1 (Context Engine evolution): the planner gate (`features.plannerBudgets`, surfaced to
 * retrieval as the `plannerBudgets` dep) is off by default. Off (absent or false) the call is the
 * shipped call byte for byte; on, the ContextPlan only narrows budgets inside the shipped hard
 * ceilings, and AST-unit expansion is skipped for non-verified (textual-partial/unsupported-tier)
 * primary evidence while staying available for verified evidence.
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

const workspaceId = (): string => sha256(`workspace:${fixture.root}`);

function symbol(relativePath: string, startLine: number, endLine: number, name: string, confidence: "verified" | "inferred" = "verified"): Evidence {
  const contentHash = hashes[relativePath];
  assert.ok(contentHash, `missing hash for ${relativePath}`);
  return {
    id: `cie:${relativePath}:${name}:${confidence}`,
    kind: "symbol",
    provenance: { provider: "cie", operation: "search:declaration", revision: "cie-1" },
    confidence,
    freshness: "current",
    refs: [refTo(workspaceId(), contentHash, relativePath, startLine, endLine, name)],
    name,
    symbolKind: "function",
  };
}

function relation(relativePath: string, startLine: number, endLine: number, from: string, to: string): Evidence {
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

function makeProviders(primaryConfidence: "verified" | "inferred" = "verified"): {
  structural: RecordingStructural;
  textual: RecordingTextual;
} {
  const structural = fakeStructural({
    search: (query) =>
      query.term === "refreshSession"
        ? evidenceResult([symbol("src/session.ts", 10, 12, "refreshSession", primaryConfidence)])
        : evidenceResult([]),
    relationships: (query) =>
      evidenceResult(
        query.symbol === "refreshSession"
          ? [relation("src/middleware.ts", 3, 5, "requireSession", "refreshSession")]
          : [],
      ),
  });
  const textual = fakeTextual(() => evidenceResult([]));
  return { structural, textual };
}

const DOCS_QUERY = "refreshSession documentation configuration";
const workerConcise = () => contextFor(fixture.root, { role: "worker", modelProfile: "concise" });

describe("planner gate parity (off is the shipped call)", () => {
  test("absent and explicit false produce identical results and provider calls", async () => {
    const absent = makeProviders();
    const offResult = await retrieveExploration(
      { query: DOCS_QUERY, ctx: workerConcise() },
      { structural: absent.structural, textual: absent.textual, now: () => 0 },
    );
    const explicit = makeProviders();
    const falseResult = await retrieveExploration(
      { query: DOCS_QUERY, ctx: workerConcise() },
      { structural: explicit.structural, textual: explicit.textual, plannerBudgets: false, now: () => 0 },
    );
    assert.deepEqual(falseResult, offResult);
    assert.deepEqual(
      explicit.structural.searches.map((s) => ({ term: s.term, limit: s.limit })),
      absent.structural.searches.map((s) => ({ term: s.term, limit: s.limit })),
    );
    assert.deepEqual(explicit.structural.relations, absent.structural.relations);
  });

  test("off keeps the shipped candidate ceiling even for a worker/concise call", async () => {
    const { structural, textual } = makeProviders();
    await retrieveExploration(
      { query: DOCS_QUERY, ctx: workerConcise() },
      { structural, textual, now: () => 0 },
    );
    assert.ok(structural.searches.length > 0);
    assert.ok(structural.searches.every((s) => s.limit === 50), JSON.stringify(structural.searches));
  });
});

describe("planner gate on narrows inside the hard ceilings", () => {
  test("docs-config task + worker role + concise model narrows the provider candidate limit", async () => {
    const { structural, textual } = makeProviders();
    await retrieveExploration(
      { query: DOCS_QUERY, ctx: workerConcise() },
      { structural, textual, plannerBudgets: true, now: () => 0 },
    );
    assert.ok(structural.searches.length > 0);
    // docs-config candidateFactor 1 x worker 1 x concise 0.5 over the 50 ceiling.
    assert.ok(structural.searches.every((s) => s.limit === 25), JSON.stringify(structural.searches));
  });

  test("never widens a provider limit beyond the shipped ceiling (verify role, bugfix task)", async () => {
    const { structural, textual } = makeProviders();
    const ctx = contextFor(fixture.root, { role: "verify", modelProfile: "universal" });
    await retrieveExploration(
      { query: "fix the crash in refreshSession", ctx },
      { structural, textual, plannerBudgets: true, now: () => 0 },
    );
    assert.ok(structural.searches.length > 0);
    assert.ok(structural.searches.every((s) => (s.limit ?? Number.POSITIVE_INFINITY) <= 50), JSON.stringify(structural.searches));
  });

  test("an empty gate-on answer stays an honest empty, not a fabricated partial answer", async () => {
    const structural = fakeStructural();
    const textual = fakeTextual(() => evidenceResult([]));
    const result = await retrieveExploration(
      { query: "refreshSession", ctx: contextFor(fixture.root, { role: "worker", modelProfile: "concise" }) },
      { structural, textual, plannerBudgets: true, now: () => 0 },
    );
    assert.equal(result.outcome, "empty");
    assert.equal(result.groups.length, 0);
  });
});

describe("tier-aware expansion under the planner gate", () => {
  const CALLERS_QUERY = "who calls refreshSession";

  test("gate off expands from an inferred (textual-tier) primary exactly as shipped", async () => {
    const { structural, textual } = makeProviders("inferred");
    await retrieveExploration(
      { query: CALLERS_QUERY, ctx: contextFor(fixture.root) },
      { structural, textual, now: () => 0 },
    );
    assert.ok(structural.relations.length >= 1, JSON.stringify(structural.relations));
  });

  test("gate on skips AST-unit expansion for an inferred primary and names the skip", async () => {
    const { structural, textual } = makeProviders("inferred");
    const result = await retrieveExploration(
      { query: CALLERS_QUERY, ctx: contextFor(fixture.root) },
      { structural, textual, plannerBudgets: true, now: () => 0 },
    );
    assert.deepEqual(structural.relations, []);
    assert.ok(
      result.coverage.limits.some((l) => l.startsWith("expansion-skipped:textual-tier")),
      JSON.stringify(result.coverage.limits),
    );
    assert.equal(result.coverage.completeness, "partial");
  });

  test("gate on still expands from a verified primary", async () => {
    const { structural, textual } = makeProviders("verified");
    await retrieveExploration(
      { query: CALLERS_QUERY, ctx: contextFor(fixture.root) },
      { structural, textual, plannerBudgets: true, now: () => 0 },
    );
    assert.ok(structural.relations.length >= 1, JSON.stringify(structural.relations));
  });

  // Tier is a property of the file's grammar, not of the evidence confidence: CIE reports
  // custom file-level grammars (xml/properties) as verified confidence on the textual-partial
  // tier, and those must never drive relationship expansion. Native/delegated AST tiers
  // (python verified-syntax, vue delegated-ast) expand exactly as before.
  async function providersForPath(relativePath: string, lines: number): Promise<{ structural: RecordingStructural; textual: RecordingTextual }> {
    const source = Array.from({ length: lines }, (_, i) => `line ${String(i + 1)} refreshSession`).join("\n") + "\n";
    await fixture.write(relativePath, source);
    hashes[relativePath] = await fixture.hash(relativePath);
    const structural = fakeStructural({
      search: (query) =>
        query.term === "refreshSession"
          ? evidenceResult([symbol(relativePath, 1, 1, "refreshSession", "verified")])
          : evidenceResult([]),
      relationships: (query) =>
        evidenceResult(query.symbol === "refreshSession" ? [relation("src/middleware.ts", 3, 5, "requireSession", "refreshSession")] : []),
    });
    return { structural, textual: fakeTextual(() => evidenceResult([])) };
  }

  for (const relativePath of ["src/config.xml", "src/app.properties"]) {
    test(`gate on does not expand from a verified-confidence textual-partial-tier primary (${relativePath})`, async () => {
      const { structural, textual } = await providersForPath(relativePath, 3);
      const result = await retrieveExploration(
        { query: CALLERS_QUERY, ctx: contextFor(fixture.root) },
        { structural, textual, plannerBudgets: true, now: () => 0 },
      );
      assert.deepEqual(structural.relations, [], "textual-partial tier never spends a relationship round");
      assert.ok(
        result.coverage.limits.some((l) => l.startsWith("expansion-skipped:textual-tier")),
        JSON.stringify(result.coverage.limits),
      );
      assert.equal(result.coverage.completeness, "partial");
    });
  }

  for (const relativePath of ["src/session.py", "src/Session.vue"]) {
    test(`gate on still expands from a verified AST-tier primary (${relativePath})`, async () => {
      const { structural, textual } = await providersForPath(relativePath, 3);
      await retrieveExploration(
        { query: CALLERS_QUERY, ctx: contextFor(fixture.root) },
        { structural, textual, plannerBudgets: true, now: () => 0 },
      );
      assert.ok(structural.relations.length >= 1, JSON.stringify(structural.relations));
    });
  }
});

describe("planner gate preserves explicitly named files", () => {
  test("planner names the limit when it drops an explicitly requested file", async () => {
    const textual = fakeTextual();
    const result = await retrieveExploration(
      {
        query: "compare src/session.ts, src/middleware.ts and src/types.ts",
        ctx: contextFor(fixture.root),
      },
      { structural: fakeStructural(), textual, plannerBudgets: true, now: () => 0 },
    );
    if (!textual.searches.some((q) => q.pattern === "types.ts" || q.pattern === "src/types.ts")) {
      assert.equal(result.coverage.completeness, "partial");
      assert.match(result.coverage.limits.join("\n"), /types\.ts/);
    }
  });
});

describe("narrowExploreBudgets (plan -> ceilings, fieldwise min)", () => {
  const narrow = (input: Parameters<typeof deriveContextPlan>[0]): ExploreBudgets =>
    narrowExploreBudgets(deriveContextPlan(input), DEFAULT_EXPLORE_BUDGETS);

  test("docs-config + worker + concise narrows tokens, items, candidates and snippets", () => {
    const budgets = narrow({ query: "documentation configuration settings", role: "worker", modelProfile: "concise" });
    assert.equal(budgets.maxModelTokens, 450);
    assert.equal(budgets.maxItems, 8);
    assert.equal(budgets.initialCandidates, 25);
    assert.equal(budgets.snippetMaxLines, 15);
    assert.equal(budgets.snippetMaxItems, 1);
    assert.equal(budgets.perGroupLimit, 4);
    assert.equal(budgets.expansionTargets, 1);
    assert.equal(budgets.expansionLimit, 5);
    // Fields whose plan factor would widen stay at the ceiling, never above it.
    assert.equal(budgets.maxTerms, DEFAULT_EXPLORE_BUDGETS.maxTerms);
    assert.equal(budgets.knowledgeCandidates, DEFAULT_EXPLORE_BUDGETS.knowledgeCandidates);
    assert.equal(budgets.knowledgeSlots, DEFAULT_EXPLORE_BUDGETS.knowledgeSlots);
    assert.equal(budgets.deadlineMs, DEFAULT_EXPLORE_BUDGETS.deadlineMs);
  });

  test("explain-flow + explorer + explicit never exceeds any shipped ceiling", () => {
    const budgets = narrow({
      query: "explain how the flow architecture connects",
      role: "explorer",
      modelProfile: "explicit",
    });
    for (const key of Object.keys(DEFAULT_EXPLORE_BUDGETS) as Array<keyof ExploreBudgets>) {
      assert.ok(budgets[key] <= DEFAULT_EXPLORE_BUDGETS[key], `${key}: ${budgets[key]} > ${DEFAULT_EXPLORE_BUDGETS[key]}`);
    }
    assert.equal(budgets.maxModelTokens, 2000);
    assert.equal(budgets.initialCandidates, 50);
  });

  test("role and model factors narrow a generic task (worker/concise below default/universal)", () => {
    const base = narrow({ query: "refreshSession", role: "default", modelProfile: "universal" });
    const narrowed = narrow({ query: "refreshSession", role: "worker", modelProfile: "concise" });
    assert.equal(base.maxModelTokens, 2000);
    assert.equal(narrowed.maxModelTokens, 750);
    assert.equal(narrowed.maxItems, 10);
    assert.ok(narrowed.initialCandidates < base.initialCandidates);
  });

  test("every task kind stays within the ceilings for representative role/model pairs", () => {
    for (const kind of TASK_KINDS) {
      for (const [role, modelProfile] of [
        ["default", "universal"],
        ["explorer", "explicit"],
        ["worker", "concise"],
        ["orchestrator", "universal"],
        ["verify", "universal"],
      ] as const) {
        const budgets = narrow({ kind, role, modelProfile });
        for (const key of Object.keys(DEFAULT_EXPLORE_BUDGETS) as Array<keyof ExploreBudgets>) {
          assert.ok(
            budgets[key] <= DEFAULT_EXPLORE_BUDGETS[key],
            `${kind}/${role}/${modelProfile} ${key}: ${budgets[key]} > ${DEFAULT_EXPLORE_BUDGETS[key]}`,
          );
        }
      }
    }
  });

  test("refactor-impact snippet narrowing survives a wider-items role", () => {
    const budgets = narrow({ kind: "refactor-impact", role: "orchestrator", modelProfile: "universal" });
    assert.equal(budgets.snippetMaxLines, 30);
    assert.equal(budgets.maxItems, 24);
  });
});

describe("planner gate preserves honesty and reserved coverage", () => {
  test("gate on keeps a requested-but-unfound evidence group unresolved", async () => {
    const { structural, textual } = makeProviders("verified");
    const result = await retrieveExploration(
      {
        query: "who calls refreshSession and add tests for it",
        requestedEvidence: ["callers", "tests"],
        ctx: contextFor(fixture.root, { role: "worker", modelProfile: "concise" }),
      },
      { structural, textual, plannerBudgets: true, now: () => 0 },
    );
    assert.equal(result.outcome, "found");
    assert.ok(
      result.coverage.unresolved.some((u) => u.includes("tests")),
      JSON.stringify(result.coverage.unresolved),
    );
    assert.equal(result.coverage.completeness, "partial");
  });

  test("gate on keeps truncated token-budget cuts named in limits", async () => {
    const { structural, textual } = makeProviders("verified");
    const result = await retrieveExploration(
      { query: DOCS_QUERY, ctx: workerConcise() },
      { structural, textual, plannerBudgets: true, budgets: { maxModelTokens: 1 }, now: () => 0 },
    );
    assert.equal(result.outcome, "found");
    assert.ok(result.coverage.truncated, JSON.stringify(result.coverage));
    assert.ok(
      result.coverage.limits.some((l) => l.startsWith("token-budget:")),
      JSON.stringify(result.coverage.limits),
    );
    assert.equal(result.coverage.completeness, "partial");
  });
});
