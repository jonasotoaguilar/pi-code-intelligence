import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import type { Evidence, EvidenceResult, ResourceCandidate } from "../../../../contracts/evidence.ts";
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
 * The last two routing steps and the novelty signal of plan §6 E01.
 *
 * Everything here is observed through `retrieveExploration`: how many provider rounds one call
 * spends, which kinds each round asks for, what the result states about the decision, and which
 * unit the existing ranker keeps a reserved slot for. Nothing is asserted about internal
 * bookkeeping, because the decision has to be visible in the answer.
 */

let fixture: Fixture;
let hashes: Record<string, string>;

const OPERATIONS_DOC = [
  "# Operations",
  "",
  "Values are rotated every hour by the session store.",
  "",
].join("\n");

const KEY_DOC = [
  "# Permissions",
  "",
  "Keys are documented under workers.permissions.",
  "",
].join("\n");

const CONTRACT_DOC = [
  "# Session storage",
  "",
  "The store keeps every SessionRecord for one hour.",
  "",
].join("\n");

const NOVEL_DOC = ["# Settings", "", "Numbers are documented under config settings.", ""].join("\n");
const RESTATE_DOC = ["# Retry policy", "", "retryLimits is honoured on every request.", ""].join("\n");

before(async () => {
  fixture = await createFixture();
  await fixture.write("docs/operations.md", OPERATIONS_DOC);
  await fixture.write("docs/permissions.md", KEY_DOC);
  await fixture.write("docs/storage.md", CONTRACT_DOC);
  await fixture.write("docs/novel.md", NOVEL_DOC);
  await fixture.write("docs/restate.md", RESTATE_DOC);
  hashes = {};
  for (const path of [
    "src/session.ts",
    "src/types.ts",
    "src/middleware.ts",
    "config/gateway.json",
    "tests/session.test.ts",
    "docs/operations.md",
    "docs/permissions.md",
    "docs/storage.md",
    "docs/novel.md",
    "docs/restate.md",
  ]) {
    hashes[path] = await fixture.hash(path);
  }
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

function sectionEvidence(relativePath: string, text: string): Evidence {
  return {
    id: `knowledge:${relativePath}:1-3:section`,
    kind: "document-section",
    provenance: {
      provider: "knowledge",
      operation: "extract",
      revision: "knowledge/1",
      extraction: "markdown-headings/1",
    },
    confidence: "inferred",
    freshness: "current",
    refs: [
      {
        workspaceId: workspaceId(),
        relativePath,
        contentHash: hashOf(relativePath),
        startLine: 1,
        endLine: 3,
        contentKind: "docs",
        unit: {
          kind: "section",
          headingAncestry: ["Operations"],
          extraction: "structured",
          parser: "markdown-headings/1",
          truncated: false,
        },
      },
    ],
    text,
  };
}

function codeMatch(line: number): Evidence {
  return {
    id: `rg:src/session.ts:${String(line)}`,
    kind: "text-match",
    provenance: { provider: "ripgrep", operation: "rg --json", revision: hashOf("src/session.ts") },
    confidence: "verified",
    freshness: "current",
    refs: [refTo(workspaceId(), hashOf("src/session.ts"), "src/session.ts", line, line)],
    mode: "literal",
    line,
    preview: "export function refreshSession(",
  };
}

function symbol(relativePath: string, startLine: number, endLine: number, name: string, symbolKind = "function"): Evidence {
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

function resources(...paths: readonly string[]): EvidenceResult<ResourceCandidate> {
  return {
    items: paths.map((relativePath) => ({
      relativePath,
      contentKind: relativePath.endsWith(".json") ? ("config" as const) : ("docs" as const),
      sizeBytes: 10,
      discoveredBy: "filesystem" as const,
    })),
    completeness: "complete-within-scope",
    unresolved: [],
    limits: [],
  };
}

function knowledgeReport(result: ExploreResult) {
  return result.coverage.providers.find((provider) => provider.name === "knowledge");
}

function detailOf(result: ExploreResult): string {
  return knowledgeReport(result)?.detail ?? "";
}

function silentCodeProviders() {
  return {
    structural: fakeStructural({ search: () => evidenceResult([]) }),
    textual: fakeTextual(() => evidenceResult([])),
  };
}

describe("step three: one bounded preliminary search", () => {
  test("an ambiguous prose query spends one round on the other provider and says so", async () => {
    const knowledge = fakeKnowledge({
      discover: () => ({ status: "ok", value: resources("docs/operations.md") }),
      extract: () => evidenceResult([sectionEvidence("docs/operations.md", OPERATIONS_DOC)]),
    });
    const result = await retrieveExploration(
      { query: "quantum entanglement", content: "auto", ctx: contextFor(fixture.root) },
      { ...silentCodeProviders(), knowledge, now: () => 0 },
    );

    assert.equal(knowledge.discovers.length, 1, "one round, never one round per term");
    assert.deepEqual(knowledge.discovers[0]?.kinds, ["docs", "config"]);
    assert.equal(result.outcome, "found");
    assert.equal(knowledgeReport(result)?.status, "answered");
    assert.match(detailOf(result), /evidence-based-selection/);
    assert.match(detailOf(result), /preliminary-search:docs\+config/);
    assert.match(detailOf(result), /preliminary-search:answered:1/);
    assert.match(detailOf(result), /ambiguity:prose-without-kind-signal/);
    assert.deepEqual(
      result.groups.map((group) => group.label),
      ["Documented constraint"],
      "the kind that answered leads the answer",
    );
  });

  test("a preliminary round that answers nothing keeps the ambiguity instead of guessing", async () => {
    const knowledge = fakeKnowledge();
    const run = async (): Promise<ExploreResult> =>
      await retrieveExploration(
        { query: "quantum entanglement", content: "auto", ctx: contextFor(fixture.root) },
        { ...silentCodeProviders(), knowledge: fakeKnowledge(), now: () => 0 },
      );

    const first = await run();
    const second = await run();

    assert.equal(first.outcome, "empty");
    assert.deepEqual(first.groups, []);
    assert.match(detailOf(first), /preliminary-search:no-matches/);
    assert.match(detailOf(first), /the ambiguity stays recorded/);
    assert.deepEqual(first.coverage.limits, [], "an honest empty answer states no limitation it did not hit");
    assert.equal(first.coverage.completeness, "complete-within-scope");
    assert.equal(
      JSON.stringify(second),
      JSON.stringify(first),
      "the same query and the same evidence always yield the same answer",
    );
    void knowledge;
  });

  test("no round is spent when the deadline cannot cover it, and the decision says so", async () => {
    let time = 0;
    const textual = fakeTextual(() => {
      // The one code search runs, then the call is out of time before the preliminary round.
      time = 40_000;
      return evidenceResult([]);
    });
    const knowledge = fakeKnowledge();
    const result = await retrieveExploration(
      { query: "quantum entanglement", content: "auto", ctx: contextFor(fixture.root) },
      { structural: fakeStructural({ search: () => evidenceResult([]) }), textual, knowledge, now: () => time },
    );

    assert.equal(knowledge.discovers.length, 0, "no round was spent");
    assert.ok(
      result.coverage.limits.includes("preliminary-search:skipped:time-budget"),
      result.coverage.limits.join(" | "),
    );
    assert.equal(knowledgeReport(result)?.status, "skipped");
    assert.match(detailOf(result), /preliminary-search:skipped:time-budget/);
  });

  test("an explicit selector never spends the round", async () => {
    const codeOnly = fakeKnowledge();
    const code = await retrieveExploration(
      { query: "quantum entanglement", content: "code", ctx: contextFor(fixture.root) },
      { ...silentCodeProviders(), knowledge: codeOnly, now: () => 0 },
    );
    assert.equal(codeOnly.discovers.length, 0);
    assert.match(detailOf(code), /explicit-selection/);
    assert.match(detailOf(code), /content=code/);

    const docsOnly = fakeKnowledge({
      discover: () => ({ status: "ok", value: resources("docs/operations.md") }),
      extract: () => evidenceResult([sectionEvidence("docs/operations.md", OPERATIONS_DOC)]),
    });
    await retrieveExploration(
      { query: "quantum entanglement", content: "docs", ctx: contextFor(fixture.root) },
      { ...silentCodeProviders(), knowledge: docsOnly, now: () => 0 },
    );
    assert.equal(docsOnly.discovers.length, 1);
    assert.deepEqual(docsOnly.discovers[0]?.kinds, ["docs"], "the explicit kind is asked once");
  });
});

describe("step four: expansion on an observable signal", () => {
  test("code missing while a document names a queried term expands one code lookup", async () => {
    const structural = fakeStructural({ search: () => evidenceResult([]) });
    const textual = fakeTextual((query) =>
      query.pattern === "rotated" ? evidenceResult([codeMatch(5)]) : evidenceResult([]),
    );
    const knowledge = fakeKnowledge({
      discover: () => ({ status: "ok", value: resources("docs/operations.md") }),
      extract: () => evidenceResult([sectionEvidence("docs/operations.md", OPERATIONS_DOC)]),
    });

    const result = await retrieveExploration(
      { query: "How are refresh tokens rotated and documented?", content: "auto", ctx: contextFor(fixture.root) },
      { structural, textual, knowledge, now: () => 0 },
    );

    assert.deepEqual(
      textual.searches.map((query) => query.pattern),
      ["refresh", "tokens", "rotated"],
      "exactly one extra lookup, for the name the document named",
    );
    assert.match(detailOf(result), /adaptive-expansion/);
    assert.match(detailOf(result), /expansion:code-missing-documented-identifier:code/);
    const references = result.groups
      .filter((group) => group.group === "reference")
      .flatMap((group) => group.items);
    assert.ok(
      references.some((item) => item.provenance.provider === "ripgrep" && item.startLine === 5),
      JSON.stringify(result.groups),
    );
  });

  test("a document referencing a name the code query did not return expands one lookup", async () => {
    const structural = fakeStructural({ search: () => evidenceResult([symbol("src/session.ts", 10, 12, "refreshSession")]) });
    const textual = fakeTextual((query) =>
      query.pattern === "SessionRecord" ? evidenceResult([codeMatch(6)]) : evidenceResult([]),
    );
    const knowledge = fakeKnowledge({
      discover: () => ({ status: "ok", value: resources("docs/storage.md") }),
      extract: () => evidenceResult([sectionEvidence("docs/storage.md", CONTRACT_DOC)]),
    });

    const result = await retrieveExploration(
      { query: "How is refreshSession documented?", content: "auto", ctx: contextFor(fixture.root) },
      { structural, textual, knowledge, now: () => 0 },
    );

    assert.equal(textual.searches.at(-1)?.pattern, "SessionRecord");
    assert.match(detailOf(result), /expansion:document-references-contract:code/);
    assert.match(detailOf(result), /SessionRecord/, "the referenced name travels with the decision");
  });

  test("a key mentioned without a code definition expands to configuration", async () => {
    const structural = fakeStructural({ search: () => evidenceResult([symbol("src/session.ts", 10, 12, "refreshSession")]) });
    const textual = fakeTextual(() => evidenceResult([]));
    const knowledge = fakeKnowledge({
      discover: (query) =>
        query.kinds.includes("config")
          ? { status: "no-matches", value: resources() }
          : { status: "ok", value: resources("docs/permissions.md") },
      extract: () => evidenceResult([sectionEvidence("docs/permissions.md", KEY_DOC)]),
    });

    const result = await retrieveExploration(
      { query: "How is refreshSession documented?", content: "auto", ctx: contextFor(fixture.root) },
      { structural, textual, knowledge, now: () => 0 },
    );

    assert.equal(knowledge.discovers.length, 2);
    assert.deepEqual(knowledge.discovers[0]?.kinds, ["docs"]);
    assert.deepEqual(knowledge.discovers[1]?.kinds, ["config"], "the key is looked up where a key lives");
    assert.deepEqual(knowledge.discovers[1]?.terms, ["workers.permissions"]);
    assert.match(detailOf(result), /expansion:key-without-code-definition:knowledge/);
  });

  test("a kind that answered no-matches for an ambiguous query expands once", async () => {
    const knowledge = fakeKnowledge({
      discover: () => ({ status: "no-matches", value: resources() }),
    });
    const result = await retrieveExploration(
      { query: "retry.budget", content: "auto", ctx: contextFor(fixture.root) },
      { ...silentCodeProviders(), knowledge, now: () => 0 },
    );

    assert.equal(knowledge.discovers.length, 2, "one primary round and one bounded expansion");
    assert.deepEqual(knowledge.discovers[0]?.kinds, ["config"]);
    assert.deepEqual(knowledge.discovers[1]?.kinds, ["docs"]);
    assert.match(detailOf(result), /expansion:selected-kind-no-matches:knowledge/);
    assert.match(detailOf(result), /ambiguity:key-path-or-symbol/);
  });

  test("a signal that cannot be acted on is a limit, never a silent skip", async () => {
    const knowledge = fakeKnowledge({
      discover: () => ({ status: "ok", value: resources("docs/operations.md") }),
      extract: () => evidenceResult([sectionEvidence("docs/operations.md", "The retry budget is three.")]),
    });
    // No textual provider is composed, so the documented name cannot be looked up in code.
    const result = await retrieveExploration(
      { query: "How are retry limits documented?", content: "auto", ctx: contextFor(fixture.root) },
      { structural: fakeStructural({ search: () => evidenceResult([]) }), knowledge, now: () => 0 },
    );

    assert.ok(
      result.coverage.limits.includes(
        "expansion-skipped:code-missing-documented-identifier:no-textual-provider",
      ),
      result.coverage.limits.join(" | "),
    );
    assert.match(detailOf(result), /expansion-skipped:code-missing-documented-identifier:no-textual-provider/);
  });

  test("a second gap after the one round is reported, not acted on", async () => {
    const textual = fakeTextual(() => evidenceResult([]));
    const knowledge = fakeKnowledge({
      discover: () => ({ status: "ok", value: resources("docs/operations.md") }),
      extract: () =>
        evidenceResult([sectionEvidence("docs/operations.md", "Retry is handled by SessionRecord.")]),
    });

    const result = await retrieveExploration(
      { query: "How are retry limits documented?", content: "auto", ctx: contextFor(fixture.root) },
      { structural: fakeStructural({ search: () => evidenceResult([]) }), textual, knowledge, now: () => 0 },
    );

    assert.ok(
      result.coverage.limits.includes("expansion-skipped:document-references-contract:rounds:1"),
      result.coverage.limits.join(" | "),
    );
    assert.match(detailOf(result), /expansion-skipped:document-references-contract:rounds:1/);
  });
});

describe("novelty inside the existing ranker", () => {
  function providers(codeMatches: number) {
    const matches = Array.from({ length: codeMatches }, (_unused, index) => codeMatch(index + 1));
    return {
      structural: fakeStructural({
        search: () => evidenceResult([symbol("src/session.ts", 10, 12, "retryLimits")]),
      }),
      textual: fakeTextual(() => evidenceResult(matches)),
      knowledge: fakeKnowledge({
        discover: () => ({ status: "ok", value: resources("docs/restate.md", "docs/novel.md") }),
        extract: (request) =>
          evidenceResult([
            request.relativePath === "docs/restate.md"
              ? sectionEvidence("docs/restate.md", RESTATE_DOC)
              : sectionEvidence("docs/novel.md", NOVEL_DOC),
          ]),
      }),
    };
  }

  test("a document restating primary evidence is ranked after the unit that adds something new", async () => {
    const result = await retrieveExploration(
      { query: "retry limits", content: "all", ctx: contextFor(fixture.root) },
      { ...providers(0), budgets: { maxItems: 6, knowledgeSlots: 2 }, now: () => 0 },
    );

    assert.match(detailOf(result), /novelty:1 restates retryLimits/);
    const documented = result.groups.find((group) => group.label === "Documented constraint");
    assert.ok(documented, JSON.stringify(result.groups));
    assert.deepEqual(
      documented.items.map((item) => item.relativePath),
      ["docs/novel.md", "docs/restate.md"],
      "the unit that adds something new leads its kind, even though it ranked second",
    );
    assert.equal(documented.items.length, 2, "the restatement stays available, never hidden");
    assert.equal(result.coverage.completeness, "complete-within-scope");
  });

  test("a restating unit never consumes the kind's reserved output slot", async () => {
    const result = await retrieveExploration(
      { query: "retry limits", content: "all", ctx: contextFor(fixture.root) },
      { ...providers(12), budgets: { maxItems: 3, knowledgeSlots: 2 }, now: () => 0 },
    );

    const code = result.groups.flatMap((group) => group.items).filter((item) => item.provenance.provider !== "knowledge");
    const documented = result.groups
      .filter((group) => group.label === "Documented constraint" || group.label === "Configuration")
      .flatMap((group) => group.items);
    assert.equal(code.length, 2, "only the novel unit holds a reserved slot, so code keeps two items");
    assert.deepEqual(documented.map((item) => item.relativePath), ["docs/novel.md"]);
    assert.equal(result.coverage.truncated, true);
    assert.ok(result.coverage.limits.includes("item-budget:3"), result.coverage.limits.join(" | "));
  });

  test("without a restating unit no novelty signal is claimed", async () => {
    const knowledge = fakeKnowledge({
      discover: () => ({ status: "ok", value: resources("docs/novel.md") }),
      extract: () => evidenceResult([sectionEvidence("docs/novel.md", NOVEL_DOC)]),
    });
    const result = await retrieveExploration(
      { query: "How is retry documented?", content: "auto", ctx: contextFor(fixture.root) },
      { ...silentCodeProviders(), knowledge, now: () => 0 },
    );

    assert.equal(detailOf(result).includes("novelty:"), false, detailOf(result));
  });
});
