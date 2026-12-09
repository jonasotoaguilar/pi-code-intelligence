import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import type { Evidence } from "../../../../contracts/evidence.ts";
import type { ExploreContent } from "../../../../contracts/tools.ts";
import { isConfigurationKey, routeContent } from "../../../../lib/intelligence/retrieval/routing.ts";
import { retrieveExploration } from "../../../../lib/intelligence/retrieval/retrieve.ts";
import { createKnowledgeProvider } from "../../../../lib/providers/knowledge/index.ts";
import { resolveIntent } from "../../../../lib/intelligence/intent/resolve.ts";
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
 * The A01 extension (plan §4, E-13): documentation and configuration reach `explore` through the
 * feature-gated content selector, as their own candidate pool inside the existing pipeline.
 *
 * The subject here is the decision, not a second ranker: which providers one call may reach, which
 * kinds lead, and what each provider state is reported as. Nothing is asserted about a second
 * fusion, because there is none.
 */

let fixture: Fixture;
let hashes: Record<string, string>;

const OPERATIONS_DOC = [
  "# Operations",
  "",
  "## Retry limits",
  "",
  "The retry limits are three attempts per request.",
  "",
].join("\n");

const README_DOC = ["# Widgets", "", "The retry budget is documented here.", ""].join("\n");

const LIMITS_CONFIG = ['{', '  "retryLimit": 3', '}', ''].join("\n");

/** The page that states the budget, and pages that only mention the query's words. */
const POOLING_DOC = [
  "# Connection pooling",
  "",
  "The gateway reuses upstream connections. This page states the budget.",
  "",
  "## Connection pooling budget",
  "",
  "Each node holds at most 64 pooled connections, and the pool is drained before the process exits.",
  "",
].join("\n");

const POOLING_SECTION = [
  "## Connection pooling budget",
  "",
  "Each node holds at most 64 pooled connections, and the pool is drained before the process exits.",
].join("\n");

const FAQ_DOC = [
  "# FAQ: pooling questions we hear often",
  "",
  "## Is connection pooling enabled by default?",
  "",
  "Connection pooling is described on the project front page. This entry repeats the summary.",
  "",
].join("\n");

before(async () => {
  fixture = await createFixture();
  await fixture.write("docs/operations.md", OPERATIONS_DOC);
  await fixture.write("README.md", README_DOC);
  await fixture.write("config/limits.json", LIMITS_CONFIG);
  await fixture.write("docs/pooling.md", POOLING_DOC);
  await fixture.write("docs/adversarial/faq-a.md", FAQ_DOC);
  await fixture.write("docs/adversarial/faq-b.md", FAQ_DOC);
  hashes = {
    "docs/operations.md": await fixture.hash("docs/operations.md"),
    "README.md": await fixture.hash("README.md"),
    "config/limits.json": await fixture.hash("config/limits.json"),
    "docs/pooling.md": await fixture.hash("docs/pooling.md"),
    "docs/adversarial/faq-a.md": await fixture.hash("docs/adversarial/faq-a.md"),
    "docs/adversarial/faq-b.md": await fixture.hash("docs/adversarial/faq-b.md"),
    "src/session.ts": await fixture.hash("src/session.ts"),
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

/** One resource discovery reported, in the order discovery reported it. */
function resource(relativePath: string, contentKind: "docs" | "config") {
  return { relativePath, contentKind, sizeBytes: 40, discoveredBy: "filesystem" as const };
}

function resourceResult(items: readonly ReturnType<typeof resource>[]) {
  return {
    status: "ok" as const,
    value: {
      items: [...items],
      completeness: "complete-within-scope" as const,
      unresolved: [],
      limits: [],
    },
  };
}

/** A verified document section, the shape a knowledge extraction produces for Markdown. */
function sectionEvidence(relativePath: string, startLine: number, endLine: number, text: string): Evidence {
  return {
    id: `knowledge:${relativePath}:${String(startLine)}-${String(endLine)}:section`,
    kind: "document-section",
    provenance: {
      provider: "knowledge",
      operation: "extract",
      revision: "knowledge/1",
      extraction: "markdown-headings/1",
    },
    confidence: "verified",
    freshness: "current",
    refs: [
      {
        workspaceId: workspaceId(),
        relativePath,
        contentHash: hashOf(relativePath),
        startLine,
        endLine,
        contentKind: "docs",
        unit: {
          kind: "section",
          headingAncestry: ["Operations", "Retry limits"],
          extraction: "structured",
          parser: "markdown-headings/1",
          truncated: false,
        },
      },
    ],
    text,
  };
}

/** A verified configuration property span, the shape a knowledge extraction produces for JSON. */
function propertyEvidence(relativePath: string, startLine: number, endLine: number, text: string): Evidence {
  return {
    id: `knowledge:${relativePath}:${String(startLine)}-${String(endLine)}:/retryLimit`,
    kind: "configuration",
    provenance: {
      provider: "knowledge",
      operation: "extract",
      revision: "knowledge/1",
      extraction: "json-pointer/1",
    },
    confidence: "verified",
    freshness: "current",
    refs: [
      {
        workspaceId: workspaceId(),
        relativePath,
        contentHash: hashOf(relativePath),
        startLine,
        endLine,
        contentKind: "config",
        unit: {
          kind: "property",
          propertyPath: "/retryLimit",
          extraction: "structured",
          parser: "json-pointer/1",
          truncated: false,
        },
      },
    ],
    text,
  };
}

function codeMatch(line = 10): Evidence {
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

function knowledgeReport(result: Awaited<ReturnType<typeof retrieveExploration>>) {
  return result.coverage.providers.find((provider) => provider.name === "knowledge");
}

function reports(result: Awaited<ReturnType<typeof retrieveExploration>>): string[] {
  return result.coverage.providers.map((provider) => `${provider.name}:${provider.status}`);
}

describe("content routing decisions", () => {
  const maxTerms = 2;

  test("an omitted selector is code only and reports why", () => {
    const routing = routeContent(resolveIntent("refreshSession"), undefined, maxTerms);
    assert.equal(routing.selection, "code");
    assert.deepEqual(routing.kinds, []);
    assert.equal(routing.structural, true);
    assert.equal(routing.textual, true);
    assert.equal(routing.knowledge, false);
    assert.equal(routing.knowledgeFirst, false);
    assert.match(routing.decision.reason, /no content selector/);
  });

  test("every explicit selector decides the providers and the leading kinds", () => {
    const intent = resolveIntent("retry limits");

    const code = routeContent(intent, "code", maxTerms);
    assert.deepEqual([code.kinds, code.structural, code.textual, code.knowledge], [[], true, true, false]);
    assert.equal(code.decision.step, "explicit-selection");

    const docs = routeContent(intent, "docs", maxTerms);
    assert.deepEqual(docs.kinds, ["docs"]);
    assert.deepEqual([docs.structural, docs.textual, docs.knowledge, docs.knowledgeFirst], [false, false, true, true]);

    const config = routeContent(intent, "config", maxTerms);
    assert.deepEqual(config.kinds, ["config"]);
    assert.deepEqual([config.structural, config.textual, config.knowledge, config.knowledgeFirst], [false, false, true, true]);

    const all = routeContent(intent, "all", maxTerms);
    assert.deepEqual(all.kinds, ["docs", "config"]);
    assert.deepEqual([all.structural, all.textual, all.knowledge, all.knowledgeFirst], [true, true, true, false]);
  });

  test("auto leads with code for an identifier and with documentation for a documented setting", () => {
    const identifier = routeContent(resolveIntent("refreshSession"), "auto", maxTerms);
    assert.equal(identifier.knowledge, false, "an identifier names no documentation or configuration signal");
    assert.equal(identifier.structural, true);
    assert.match(identifier.decision.reason, /auto:/);
    assert.ok(identifier.decision.signals.includes("shape:identifier"), identifier.decision.signals.join(","));

    const documented = routeContent(resolveIntent("How is retry configured?"), "auto", maxTerms);
    assert.equal(documented.knowledge, true);
    assert.ok(documented.decision.kinds.includes("config"), documented.decision.kinds.join(","));
    assert.equal(documented.knowledgeFirst, true);
    assert.equal(documented.decision.step, "deterministic-analysis");

    const key = routeContent(resolveIntent("workers.permissions"), "auto", maxTerms);
    assert.deepEqual(key.kinds, ["config"], "an all-lowercase dotted term is a configuration key shape");
    assert.equal(key.knowledge, true);
    assert.equal(key.knowledgeFirst, false, "code still leads for a qualified-identifier shape");
    assert.equal(key.structural, true);

    const resource = routeContent(resolveIntent("where is docs/operations.md"), "auto", maxTerms);
    assert.ok(resource.decision.kinds.includes("docs"), resource.decision.kinds.join(","));
    assert.equal(resource.knowledge, true);
  });

  test("a dotted camelCase key path is a configuration key by shape, like an all-lowercase one", () => {
    assert.equal(isConfigurationKey("workers.permissions"), true, "the shipped all-lowercase key shape");
    assert.equal(isConfigurationKey("gateway.defaultTimeoutMs"), true, "a camelCase segment is a key segment");
    assert.equal(isConfigurationKey("session.Store"), false, "a capitalized segment is a qualified symbol");
    assert.equal(isConfigurationKey("refreshSession"), false, "a bare name is not a key path");
    assert.equal(isConfigurationKey("docs/operations.md"), false, "a path is not a key path");

    const routing = routeContent(resolveIntent("gateway.defaultTimeoutMs"), "auto", maxTerms);
    assert.deepEqual(routing.kinds, ["config"], "a key path asks for configuration");
    assert.equal(routing.knowledge, true);
    assert.equal(routing.structural, true);
    assert.equal(routing.knowledgeFirst, false, "a bare key-path shape keeps the shipped code-first lead");
    assert.ok(
      routing.decision.signals.includes("key-path:gateway.defaultTimeoutMs"),
      routing.decision.signals.join(","),
    );
    assert.equal(routing.decision.ambiguous, true, "the key-path-or-symbol ambiguity stays recorded");
    assert.ok(routing.decision.signals.includes("ambiguity:key-path-or-symbol"), routing.decision.signals.join(","));
  });

  test("auto search terms drop the routing vocabulary instead of requiring it in the resource", () => {
    const routing = routeContent(resolveIntent("How do I configure retry limits?"), "auto", maxTerms);
    assert.deepEqual(routing.terms, ["retry", "limits"]);
  });
});

describe("explore with the content selector", () => {
  function codeProviders() {
    return {
      structural: fakeStructural({ search: () => evidenceResult([]) }),
      textual: fakeTextual(() => evidenceResult([codeMatch()])),
    };
  }

  test("content=code never reaches the knowledge provider and reports it as skipped", async () => {
    const knowledge = fakeKnowledge({
      discover: () => ({
        status: "ok",
        value: {
          items: [{ relativePath: "docs/operations.md", contentKind: "docs", sizeBytes: 10, discoveredBy: "filesystem" }],
          completeness: "complete-within-scope",
          unresolved: [],
          limits: [],
        },
      }),
    });
    const result = await retrieveExploration(
      { query: "retry limits", content: "code", ctx: contextFor(fixture.root) },
      { ...codeProviders(), knowledge, now: () => 0 },
    );

    assert.equal(knowledge.discovers.length, 0, "content=code made no knowledge discovery call");
    assert.equal(knowledge.extracts.length, 0);
    assert.equal(knowledgeReport(result)?.status, "skipped");
    assert.match(knowledgeReport(result)?.detail ?? "", /content=code/);
    assert.equal(result.outcome, "found");
    assert.ok(result.groups.every((group) => group.label !== "Documented constraint"));
  });

  test("content=docs calls neither code provider and answers with the documented constraint", async () => {
    const { structural, textual } = codeProviders();
    const knowledge = fakeKnowledge({
      discover: () => ({
        status: "ok",
        value: {
          items: [
            {
              relativePath: "docs/operations.md",
              contentKind: "docs",
              sizeBytes: Buffer.byteLength(OPERATIONS_DOC),
              discoveredBy: "filesystem",
            },
          ],
          completeness: "complete-within-scope",
          unresolved: [],
          limits: [],
        },
      }),
      extract: () => evidenceResult([sectionEvidence("docs/operations.md", 1, 5, OPERATIONS_DOC)]),
    });

    const result = await retrieveExploration(
      { query: "retry limits", content: "docs", ctx: contextFor(fixture.root) },
      { structural, textual, knowledge, now: () => 0 },
    );

    assert.equal(structural.opens.length, 0, "no graph query for an explicit documentation request");
    assert.equal(structural.searches.length, 0);
    assert.equal(textual.searches.length, 0, "no code text search for an explicit documentation request");
    assert.deepEqual(knowledge.discovers.map((query) => query.kinds), [["docs"]]);
    assert.deepEqual(knowledge.discovers[0]?.terms, ["retry", "limits"], "discovery is called with the query's terms");

    assert.equal(result.outcome, "found");
    assert.deepEqual(reports(result), ["codegraph:skipped", "ripgrep:skipped", "knowledge:answered"]);
    const documented = result.groups.find((group) => group.label === "Documented constraint");
    assert.ok(documented, JSON.stringify(result.groups));
    assert.equal(documented.group, "reference");
    assert.deepEqual(
      documented.items.map((item) => [item.relativePath, item.provenance.provider, item.kind]),
      [["docs/operations.md", "knowledge", "source"]],
    );
    assert.equal(result.coverage.completeness, "complete-within-scope");
    assert.match(knowledgeReport(result)?.detail ?? "", /content=docs/);
  });

  test("content=config searches configuration only and labels the group by its kind", async () => {
    const { structural, textual } = codeProviders();
    const knowledge = fakeKnowledge({
      discover: () => ({
        status: "ok",
        value: {
          items: [
            {
              relativePath: "config/limits.json",
              contentKind: "config",
              sizeBytes: Buffer.byteLength(LIMITS_CONFIG),
              discoveredBy: "filesystem",
            },
          ],
          completeness: "complete-within-scope",
          unresolved: [],
          limits: [],
        },
      }),
      extract: () => evidenceResult([propertyEvidence("config/limits.json", 2, 2, '"retryLimit": 3')]),
    });

    const result = await retrieveExploration(
      { query: "retryLimit", content: "config", ctx: contextFor(fixture.root) },
      { structural, textual, knowledge, now: () => 0 },
    );

    assert.deepEqual(knowledge.discovers.map((query) => query.kinds), [["config"]]);
    assert.equal(structural.searches.length, 0);
    assert.equal(textual.searches.length, 0);
    const configuration = result.groups.find((group) => group.label === "Configuration");
    assert.ok(configuration, JSON.stringify(result.groups));
    assert.deepEqual(
      configuration.items.map((item) => [item.relativePath, item.startLine, item.endLine]),
      [["config/limits.json", 2, 2]],
    );
  });

  test("content=all calls all three providers", async () => {
    const { structural, textual } = codeProviders();
    const knowledge = fakeKnowledge({
      discover: () => ({
        status: "ok",
        value: {
          items: [
            {
              relativePath: "docs/operations.md",
              contentKind: "docs",
              sizeBytes: Buffer.byteLength(OPERATIONS_DOC),
              discoveredBy: "filesystem",
            },
          ],
          completeness: "complete-within-scope",
          unresolved: [],
          limits: [],
        },
      }),
      extract: () => evidenceResult([sectionEvidence("docs/operations.md", 1, 5, OPERATIONS_DOC)]),
    });

    const result = await retrieveExploration(
      { query: "retry limits", content: "all", ctx: contextFor(fixture.root) },
      { structural, textual, knowledge, now: () => 0 },
    );

    assert.equal(structural.opens.length, 1);
    assert.equal(textual.searches.length > 0, true);
    assert.equal(knowledge.discovers.length, 1);
    assert.deepEqual(knowledge.discovers[0]?.kinds, ["docs", "config"]);
    assert.deepEqual(reports(result), ["codegraph:no-matches", "ripgrep:answered", "knowledge:answered"]);
  });

  test("auto reports a code-first decision instead of hiding it", async () => {
    const { structural, textual } = codeProviders();
    const knowledge = fakeKnowledge();
    const result = await retrieveExploration(
      { query: "refreshSession", content: "auto", ctx: contextFor(fixture.root) },
      { structural, textual, knowledge, now: () => 0 },
    );

    assert.equal(knowledge.discovers.length, 0);
    assert.equal(knowledgeReport(result)?.status, "skipped");
    assert.match(knowledgeReport(result)?.detail ?? "", /auto:/);
    assert.equal(structural.opens.length, 1);
  });

  test("auto for a documented setting calls the knowledge provider with the configuration kinds", async () => {
    const { structural, textual } = codeProviders();
    const knowledge = fakeKnowledge();
    await retrieveExploration(
      { query: "How is retry configured?", content: "auto", ctx: contextFor(fixture.root) },
      { structural, textual, knowledge, now: () => 0 },
    );

    assert.equal(knowledge.discovers.length, 1);
    assert.ok(knowledge.discovers[0]?.kinds.includes("config"), String(knowledge.discovers[0]?.kinds));
    assert.deepEqual(knowledge.discovers[0]?.terms, ["retry"]);
  });

  test("reserved knowledge slots survive a full code answer", async () => {
    const matches = Array.from({ length: 12 }, (_unused, index) => codeMatch(index + 1));
    const textual = fakeTextual(() => evidenceResult(matches));
    const knowledge = fakeKnowledge({
      discover: () => ({
        status: "ok",
        value: {
          items: [
            {
              relativePath: "docs/operations.md",
              contentKind: "docs",
              sizeBytes: Buffer.byteLength(OPERATIONS_DOC),
              discoveredBy: "filesystem",
            },
          ],
          completeness: "complete-within-scope",
          unresolved: [],
          limits: [],
        },
      }),
      extract: () => evidenceResult([sectionEvidence("docs/operations.md", 1, 5, OPERATIONS_DOC)]),
    });

    const result = await retrieveExploration(
      { query: "retry limits", content: "all", ctx: contextFor(fixture.root) },
      {
        structural: fakeStructural({ search: () => evidenceResult([]) }),
        textual,
        knowledge,
        budgets: { maxItems: 3 },
        now: () => 0,
      },
    );

    const labels = result.groups.map((group) => group.label);
    assert.ok(labels.includes("Documented constraint"), labels.join(","));
    assert.equal(result.coverage.truncated, true, "the code side was cut to keep the reservation");
    assert.ok(result.coverage.limits.some((limit) => limit.startsWith("item-budget:")), result.coverage.limits.join("|"));
    assert.equal(result.groups.flatMap((group) => group.items).length <= 3, true);
  });

  test("a partial extraction is a coverage limit of that candidate, never evidence", async () => {
    const knowledge = fakeKnowledge({
      discover: () => ({
        status: "ok",
        value: {
          items: [
            {
              relativePath: "docs/operations.md",
              contentKind: "docs",
              sizeBytes: Buffer.byteLength(OPERATIONS_DOC),
              discoveredBy: "filesystem",
            },
          ],
          completeness: "complete-within-scope",
          unresolved: [],
          limits: [],
        },
      }),
      extract: () => ({
        status: "partial",
        value: {
          items: [sectionEvidence("docs/operations.md", 1, 5, OPERATIONS_DOC)],
          completeness: "partial",
          unresolved: [],
          limits: ["max-lines:2"],
        },
        limits: ["max-lines:2"],
      }),
    });

    const result = await retrieveExploration(
      { query: "retry limits", content: "docs", ctx: contextFor(fixture.root) },
      { ...codeProviders(), knowledge, now: () => 0 },
    );

    assert.deepEqual(result.groups, [], "a cut extraction is not served as evidence");
    assert.equal(result.outcome, "empty");
    assert.ok(
      result.coverage.limits.includes("knowledge-partial:docs/operations.md:max-lines:2"),
      result.coverage.limits.join(" | "),
    );
    assert.equal(result.coverage.completeness, "partial");
    assert.notEqual(knowledgeReport(result)?.status, "no-matches", "a cut is not a silent no-match");
  });

  test("a stale extraction is a limit and its range is not served", async () => {
    const knowledge = fakeKnowledge({
      discover: () => ({
        status: "ok",
        value: {
          items: [
            {
              relativePath: "docs/operations.md",
              contentKind: "docs",
              sizeBytes: Buffer.byteLength(OPERATIONS_DOC),
              discoveredBy: "filesystem",
            },
          ],
          completeness: "complete-within-scope",
          unresolved: [],
          limits: [],
        },
      }),
      extract: () => ({
        status: "stale",
        value: { items: [], completeness: "unknown", unresolved: ["the file changed"], limits: [] },
        stale: [
          {
            relativePath: "docs/operations.md",
            startLine: 1,
            endLine: 6,
            reason: "content-changed",
            detail: "the file changed since this location was indexed",
          },
        ],
      }),
    });

    const result = await retrieveExploration(
      { query: "retry limits", content: "docs", ctx: contextFor(fixture.root) },
      { ...codeProviders(), knowledge, now: () => 0 },
    );

    assert.deepEqual(result.groups, []);
    assert.ok(
      result.coverage.limits.includes("knowledge-stale:docs/operations.md:content-changed"),
      result.coverage.limits.join(" | "),
    );
    assert.equal(result.coverage.completeness, "partial");
  });

  test("an unparseable format is reported as unsupported, never as a silent no-match", async () => {
    const knowledge = fakeKnowledge({
      discover: () => ({
        status: "ok",
        value: {
          items: [
            {
              relativePath: "config/limits.json",
              contentKind: "config",
              sizeBytes: 12,
              discoveredBy: "filesystem",
            },
          ],
          completeness: "complete-within-scope",
          unresolved: [],
          limits: [],
        },
      }),
      extract: () => ({
        status: "unsupported",
        capability: "knowledge:json-pointer",
        detail: "the document does not parse as JSON",
      }),
    });

    const result = await retrieveExploration(
      { query: "retryLimit", content: "config", ctx: contextFor(fixture.root) },
      { ...codeProviders(), knowledge, now: () => 0 },
    );

    assert.equal(result.outcome, "empty");
    assert.equal(knowledgeReport(result)?.status, "unsupported");
    assert.match(knowledgeReport(result)?.detail ?? "", /does not parse/);
    assert.ok(
      result.coverage.limits.includes("knowledge-unsupported:config/limits.json:knowledge:json-pointer"),
      result.coverage.limits.join(" | "),
    );
    assert.deepEqual(result.coverage.unresolved, ["the document does not parse as JSON"]);
  });

  test("a knowledge deadline cut is stated instead of answered silently", async () => {
    const knowledge = fakeKnowledge({
      discover: () => ({
        status: "ok",
        value: {
          items: [
            {
              relativePath: "docs/operations.md",
              contentKind: "docs",
              sizeBytes: Buffer.byteLength(OPERATIONS_DOC),
              discoveredBy: "filesystem",
            },
          ],
          completeness: "complete-within-scope",
          unresolved: [],
          limits: [],
        },
      }),
      extract: () => ({ status: "timeout", deadlineMs: 5 }),
    });

    const result = await retrieveExploration(
      { query: "retry limits", content: "docs", ctx: contextFor(fixture.root) },
      { ...codeProviders(), knowledge, now: () => 0 },
    );

    assert.equal(knowledgeReport(result)?.status, "timeout");
    assert.ok(
      result.coverage.limits.includes("knowledge-timeout:docs/operations.md:5"),
      result.coverage.limits.join(" | "),
    );
  });

  test("no documentation matched is reported for the kind that was searched", async () => {
    const knowledge = createKnowledgeProvider();
    const { structural, textual } = codeProviders();
    const result = await retrieveExploration(
      { query: "quantum entanglement", content: "docs", ctx: contextFor(fixture.root) },
      { structural, textual, knowledge, now: () => 0 },
    );

    assert.equal(result.outcome, "empty");
    assert.equal(knowledgeReport(result)?.status, "no-matches");
    assert.match(knowledgeReport(result)?.detail ?? "", /documentation/);
    assert.equal(result.coverage.completeness, "complete-within-scope");
    assert.deepEqual(result.coverage.limits, []);
  });

  test("no configuration matched is reported for the kind that was searched", async () => {
    const knowledge = createKnowledgeProvider();
    const result = await retrieveExploration(
      { query: "quantum entanglement", content: "config", ctx: contextFor(fixture.root) },
      { ...codeProviders(), knowledge, now: () => 0 },
    );

    assert.equal(result.outcome, "empty");
    assert.equal(knowledgeReport(result)?.status, "no-matches");
    assert.match(knowledgeReport(result)?.detail ?? "", /configuration/);
  });

  test("a documented unit is not displaced by a bare text hit on the same range", async () => {
    // The text match ranks first because it appears in both term lists; the label still survives.
    const textual = fakeTextual(() =>
      evidenceResult([
        {
          id: "rg:docs/operations.md:2",
          kind: "text-match",
          provenance: { provider: "ripgrep", operation: "rg --json", revision: hashOf("docs/operations.md") },
          confidence: "verified",
          freshness: "current",
          refs: [refTo(workspaceId(), hashOf("docs/operations.md"), "docs/operations.md", 2, 2)],
          mode: "literal",
          line: 2,
          preview: "",
        },
      ]),
    );
    const knowledge = fakeKnowledge({
      discover: () => ({
        status: "ok",
        value: {
          items: [
            {
              relativePath: "docs/operations.md",
              contentKind: "docs",
              sizeBytes: Buffer.byteLength(OPERATIONS_DOC),
              discoveredBy: "filesystem",
            },
          ],
          completeness: "complete-within-scope",
          unresolved: [],
          limits: [],
        },
      }),
      extract: () => evidenceResult([sectionEvidence("docs/operations.md", 1, 5, OPERATIONS_DOC)]),
    });

    const result = await retrieveExploration(
      { query: "retry limits", content: "all", ctx: contextFor(fixture.root) },
      { structural: fakeStructural({ search: () => evidenceResult([]) }), textual, knowledge, now: () => 0 },
    );

    const documented = result.groups.find((group) => group.label === "Documented constraint");
    assert.ok(documented, JSON.stringify(result.groups));
    assert.deepEqual(
      documented.items.map((item) => [item.relativePath, item.provenance.provider]),
      [["docs/operations.md", "knowledge"]],
    );
    const bareHits = result.groups
      .filter((group) => group.label === "Reference")
      .flatMap((group) => group.items)
      .filter((item) => item.relativePath === "docs/operations.md" && item.provenance.provider === "ripgrep");
    assert.deepEqual(bareHits, [], "the same range is answered once, by the labelled evidence");
  });

  test("the real provider reports a parse failure per candidate without hiding the good one", async () => {
    await fixture.write("config/broken.json", '{\n  "retry": \n');
    const knowledge = createKnowledgeProvider();
    const result = await retrieveExploration(
      { query: "retry", content: "config", ctx: contextFor(fixture.root) },
      { ...codeProviders(), knowledge, now: () => 0 },
    );

    assert.ok(
      result.coverage.limits.some((limit) => limit.startsWith("knowledge-partial:config/broken.json:")),
      result.coverage.limits.join(" | "),
    );
    const configuration = result.groups.find((group) => group.label === "Configuration");
    assert.ok(configuration, JSON.stringify(result.groups));
    assert.deepEqual(
      configuration.items.map((item) => item.relativePath),
      ["config/gateway.json", "config/limits.json"],
      "an unparseable document is a stated limit, never a served claim",
    );
    assert.equal(knowledgeReport(result)?.status, "answered");
  });

  test("the real provider returns verified documentation evidence with its own provenance", async () => {
    const knowledge = createKnowledgeProvider();
    const result = await retrieveExploration(
      { query: "retry limits", content: "docs", ctx: contextFor(fixture.root) },
      { ...codeProviders(), knowledge, now: () => 0 },
    );

    assert.equal(result.outcome, "found", JSON.stringify(result.coverage));
    const documented = result.groups.find((group) => group.label === "Documented constraint");
    assert.ok(documented, JSON.stringify(result.groups));
    assert.deepEqual(
      documented.items.map((item) => [item.relativePath, item.provenance.provider]),
      [["docs/operations.md", "knowledge"]],
    );
    const item = documented.items[0];
    assert.ok(item);
    assert.equal(item.startLine, 1);
    assert.equal(item.freshness, "current");
    assert.equal(item.confidence, "inferred");
    assert.equal(item.snippet, undefined, "non-code locations are not pasted in as source");
  });

  test("auto for a dotted camelCase key path asks the knowledge provider for configuration", async () => {
    const { structural, textual } = codeProviders();
    const knowledge = fakeKnowledge({
      discover: () => resourceResult([resource("config/limits.json", "config")]),
      extract: () => evidenceResult([propertyEvidence("config/limits.json", 2, 2, '"retryLimit": 3')]),
    });

    const result = await retrieveExploration(
      { query: "gateway.defaultTimeoutMs", content: "auto", ctx: contextFor(fixture.root) },
      { structural, textual, knowledge, now: () => 0 },
    );

    assert.equal(knowledge.discovers.length, 1);
    assert.deepEqual(knowledge.discovers[0]?.kinds, ["config"], "the key path routes to configuration");
    assert.equal(knowledge.extracts.length > 0, true);
    assert.ok(
      result.groups.some((group) => group.label === "Configuration"),
      JSON.stringify(result.groups.map((group) => group.label)),
    );
  });

  test("the bounded extraction slots are spent on the page that names the term, not on a restatement", async () => {
    // Discovery reports path order: the README and the two FAQ pages sort before the answer page.
    const knowledge = fakeKnowledge({
      discover: () =>
        resourceResult([
          resource("README.md", "docs"),
          resource("docs/adversarial/faq-a.md", "docs"),
          resource("docs/adversarial/faq-b.md", "docs"),
          resource("docs/pooling.md", "docs"),
        ]),
      extract: (request) =>
        request.relativePath === "docs/pooling.md"
          ? evidenceResult([sectionEvidence("docs/pooling.md", 5, 7, POOLING_SECTION)])
          : {
              status: "no-matches",
              value: { items: [], completeness: "complete-within-scope", unresolved: [], limits: [] },
            },
    });

    const result = await retrieveExploration(
      { query: "connection pooling documentation", content: "auto", ctx: contextFor(fixture.root) },
      { structural: fakeStructural({ search: () => evidenceResult([]) }), textual: fakeTextual(), knowledge, now: () => 0 },
    );

    assert.deepEqual(
      knowledge.extracts.map((request) => request.relativePath),
      ["docs/pooling.md", "README.md", "docs/adversarial/faq-a.md"],
      "the answer takes the first slot and the cut still bounds the round",
    );
    assert.ok(
      result.coverage.limits.includes("knowledge-candidate-limit:3"),
      result.coverage.limits.join(" | "),
    );
    const items = result.groups.flatMap((group) => group.items);
    assert.equal(items[0]?.relativePath, "docs/pooling.md", "a restatement does not lead the answer");
    const documented = result.groups.find((group) => group.label === "Documented constraint");
    assert.ok(documented, JSON.stringify(result.groups));
    assert.deepEqual(
      documented.items.map((item) => item.relativePath),
      ["docs/pooling.md"],
      "the pages that answer nothing are not served as documentation",
    );
  });

  test("when no candidate path names a queried term the discovery order is kept", async () => {
    const knowledge = fakeKnowledge({
      discover: () =>
        resourceResult([
          resource("docs/adversarial/faq-b.md", "docs"),
          resource("docs/operations.md", "docs"),
          resource("README.md", "docs"),
        ]),
    });

    await retrieveExploration(
      { query: "retry limits", content: "docs", ctx: contextFor(fixture.root) },
      { ...codeProviders(), knowledge, now: () => 0 },
    );

    assert.deepEqual(
      knowledge.extracts.map((request) => request.relativePath),
      ["docs/adversarial/faq-b.md", "docs/operations.md", "README.md"],
      "a round that names no path is spent in the order discovery reported",
    );
  });

  test("a scope still restricts knowledge discovery and never widens it", async () => {
    const knowledge = fakeKnowledge({
      discover: () => ({
        status: "no-matches",
        value: { items: [], completeness: "complete-within-scope", unresolved: [], limits: [] },
      }),
    });
    await retrieveExploration(
      { query: "retry limits", content: "docs", scope: "docs", ctx: contextFor(fixture.root) },
      { ...codeProviders(), knowledge, now: () => 0 },
    );

    assert.deepEqual(knowledge.discovers.map((query) => query.paths), [["docs"]]);
  });

  test("a call without a knowledge provider states that the kinds were not searched", async () => {
    const result = await retrieveExploration(
      { query: "retry limits", content: "docs", ctx: contextFor(fixture.root) },
      { ...codeProviders(), now: () => 0 },
    );

    assert.equal(result.outcome, "empty");
    assert.equal(knowledgeReport(result)?.status, "skipped");
    assert.ok(result.coverage.limits.includes("knowledge-provider-missing"), result.coverage.limits.join(" | "));
    assert.match(result.coverage.unresolved.join(" "), /knowledge provider is not composed/);
  });

  test("without a content selector the pipeline behaves exactly as before", async () => {
    const textual = fakeTextual(() => evidenceResult([codeMatch()]));
    const knowledge = fakeKnowledge();
    const before = await retrieveExploration(
      { query: "refreshSession", ctx: contextFor(fixture.root) },
      { structural: fakeStructural({ search: () => evidenceResult([]) }), textual, now: () => 0 },
    );
    const after = await retrieveExploration(
      { query: "refreshSession", ctx: contextFor(fixture.root) },
      { structural: fakeStructural({ search: () => evidenceResult([]) }), textual, knowledge, now: () => 0 },
    );

    assert.equal(knowledge.discovers.length, 0);
    assert.deepEqual(after.groups, before.groups);
    assert.equal(JSON.stringify(after.groups), JSON.stringify(before.groups));
    assert.deepEqual(reports(after), reports(before), "the knowledge provider adds no report when it was not asked");
  });
});

/** The selector values the tool accepts; used to keep the decision table honest. */
const SELECTORS: readonly ExploreContent[] = ["auto", "code", "docs", "config", "all"];

describe("content routing covers every published selector", () => {
  test("each selector yields a decision with kinds, a step and a reason", () => {
    for (const selector of SELECTORS) {
      const routing = routeContent(resolveIntent("retry limits"), selector, 2);
      assert.equal(routing.selection, selector);
      assert.ok(routing.decision.reason.length > 0, selector);
      assert.ok(
        ["explicit-selection", "deterministic-analysis"].includes(routing.decision.step),
        `${selector}: ${routing.decision.step}`,
      );
    }
  });
});
