import assert from "node:assert/strict";
import { symlink } from "node:fs/promises";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

import { Value } from "typebox/value";

import {
  SEARCH_MANY_TOOL_NAME,
  SearchManyInputSchema,
  SearchManyOutputSchema,
  createSearchManyTool,
  registerSearchManyTool,
  type SearchManyToolDeps,
} from "../../../../lib/pi/tools/search-many.ts";
import { createSearchTool } from "../../../../lib/pi/tools/search.ts";
import { createDeliveredFunctions } from "../../../../lib/context/delivered-functions.ts";
import { createFixture, evidenceResult, fakeStructural, fakeTextual, refTo, sha256, type Fixture, type RecordingStructural } from "../../intelligence/support.ts";
import type { Evidence } from "../../../../contracts/evidence.ts";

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
after(async () => { await fixture.cleanup(); });

function workspaceId(): string { return sha256(`workspace:${fixture.root}`); }

function refreshDefinition(): Evidence {
  return {
    id: "codegraph:src/session.ts:refreshSession", kind: "symbol",
    provenance: { provider: "codegraph", operation: "query --json", revision: "gen-1" },
    confidence: "verified", freshness: "current",
    refs: [refTo(workspaceId(), hashes["src/session.ts"] ?? "", "src/session.ts", 10, 12, "refreshSession")],
    name: "refreshSession", symbolKind: "function",
  };
}
function sessionTestSymbol(): Evidence {
  return {
    id: "codegraph:tests/session.test.ts:testRefresh", kind: "symbol",
    provenance: { provider: "codegraph", operation: "query --json", revision: "gen-1" },
    confidence: "verified", freshness: "current",
    refs: [refTo(workspaceId(), hashes["tests/session.test.ts"] ?? "", "tests/session.test.ts", 3, 5, "testRefresh")],
    name: "testRefresh", symbolKind: "function",
  };
}
function refreshCaller(): Evidence {
  return {
    id: "codegraph:callers:src/middleware.ts:requireSession", kind: "relation",
    provenance: { provider: "codegraph", operation: "callers --json", revision: "gen-1" },
    confidence: "inferred", freshness: "current",
    refs: [refTo(workspaceId(), hashes["src/middleware.ts"] ?? "", "src/middleware.ts", 3, 5, "requireSession")],
    relation: "calls", from: "requireSession", to: "refreshSession",
  };
}

function textHit(relativePath: string, line: number, hash: string, pattern: string): Evidence {
  return {
    id: `rg:${relativePath}:${String(line)}`, kind: "text-match",
    provenance: { provider: "ripgrep", operation: "rg --json", revision: "gen-1" },
    confidence: "verified", freshness: "current",
    refs: [refTo(workspaceId(), hash, relativePath, line, line, pattern)],
    mode: "literal", line,
    preview: "export function refreshSession(state: SessionState): SessionState {",
  };
}

interface DepsOptions {
  structural?: RecordingStructural;
  textual?: ReturnType<typeof fakeTextual>;
  noTextual?: boolean;
  allowedTools?: () => string[];
  delivered?: SearchManyToolDeps["delivered"];
  now?: () => number;
  budgets?: SearchManyToolDeps["budgets"];
}

function deps(options: DepsOptions = {}): SearchManyToolDeps {
  const structural = options.structural ?? fakeStructural({
    search: (query) => evidenceResult(query.term === "refreshSession" ? [refreshDefinition()] : []),
    relationships: (query) => evidenceResult(query.symbol === "refreshSession" ? [refreshCaller()] : []),
  });
  return {
    providers: () => ({
      structural,
      ...(options.noTextual === true ? {} : { textual: options.textual ?? fakeTextual(() => evidenceResult([])) }),
    }),
    resolveWorkspace: async (cwd: string) => ({ status: "resolved" as const, workspace: { id: workspaceId(), root: cwd } }),
    allowedTools: options.allowedTools ?? (() => ["read", "grep", "search"]),
    defaults: () => ({ role: "worker", modelProfile: "universal" }),
    now: options.now ?? (() => 0),
    isNestedCall: () => true,
    ...(options.budgets === undefined ? {} : { budgets: options.budgets }),
    ...(options.delivered === undefined ? {} : { delivered: options.delivered }),
  };
}

type Tool = {
  name: string; exposure?: string; outputSchema?: unknown; parameters: unknown; description: string;
  execute: (id: string, params: unknown, signal: AbortSignal | undefined, onUpdate: unknown, ctx: unknown) => Promise<Record<string, unknown>>;
};

function toolContext(): unknown {
  return { cwd: fixture.root, parentToolCallId: "script-1", sessionManager: { getSessionId: () => "s", getLeafId: () => "l" }, isProjectTrusted: () => false, signal: undefined };
}
function textOf(outcome: Record<string, unknown>): string {
  const content = outcome["content"] as Array<{ text?: unknown }> | undefined;
  return (content ?? []).map((b) => (typeof b.text === "string" ? b.text : "")).join("");
}
interface ManyResult { queries: Array<{ query: string; scope?: string; mode: string; outcome: string; hits: Array<Record<string, unknown>>; omittedHits: number; coverage: { completeness: string; truncated: boolean; limits: string[]; unresolved: string[]; providers: unknown[] }; message?: string }> }

describe("search_many surface", () => {
  test("registers codemode-only with bounded flat input and typed output", () => {
    const tool = createSearchManyTool(deps()) as unknown as Tool;
    assert.equal(tool.name, "search_many");
    assert.equal(SEARCH_MANY_TOOL_NAME, "search_many");
    assert.equal(tool.exposure, "codemode");
    assert.ok(tool.outputSchema, "outputSchema declared so scripts resolve structuredContent");
    assert.equal(Value.Check(SearchManyInputSchema, { queries: [{ query: "refreshSession" }] }), true);
    assert.equal(Value.Check(SearchManyInputSchema, { queries: [{ query: "refreshSession", scope: "src" }] }), true);
    assert.equal(Value.Check(SearchManyInputSchema, { queries: [] }), false, "at least one query");
    assert.equal(Value.Check(SearchManyInputSchema, { queries: Array.from({length:5},()=>({query:"x"})) }), false, "max 4");
    assert.equal(Value.Check(SearchManyInputSchema, { queries: [{ query: "x", workdir: "sub" }] }), false, "no workdir knob");
    assert.equal(Value.Check(SearchManyInputSchema, { queries: [{ query: "x", mode: "symbol" }] }), false, "no mode knob");
    assert.equal(Value.Check(SearchManyInputSchema, { queries: [{ query: "x" }], workdir: "sub" }), false);
  });

  test("the Codemode-only description carries a concrete batch example (T2)", () => {
    const tool = createSearchManyTool(deps()) as unknown as Tool;
    assert.equal(tool.exposure, "codemode", "the example surfaces only through Codemode exposure");
    assert.ok(
      tool.description.includes(
        'search_many({queries:[{query:"refreshSession"},{query:"who calls refreshSession?",scope:"src"},{query:"src/**/*.ts"}]})',
      ),
      "description carries the mixed batch example with a glob",
    );
    assert.match(tool.description, /quoted literal term searches/, "literal text is advertised");
    assert.match(tool.description, /path or glob lists matching files/, "path/glob is advertised");
    assert.equal(tool.description.includes("unsupported"), false, "no stale unsupported wording");
    assert.match(tool.description, /combine evidence types for the same anchor \(tests\+callers, tests\+impact, callers\+flow\)/, "combined asks are advertised");
    assert.match(tool.description, /callers are direct edges only and tests are static candidates, not proof of coverage/);
    assert.match(tool.description, /Codemode script/, "the example is framed for scripts, not direct calls");
  });

  test("fails closed without registering when host tools expose no exposure field", () => {
    const registered: Tool[] = [];
    const piOld = { registerTool: (t: Tool) => { registered.push(t); }, getAllTools: () => [{ name: "search" }] };
    assert.equal(registerSearchManyTool(piOld as never, deps()).registered, false);
    assert.equal(registered.length, 0, "old host ignoring exposure must not get a direct declaration");
    const piNoApi = { registerTool: (t: Tool) => { registered.push(t); } };
    assert.equal(registerSearchManyTool(piNoApi as never, deps()).registered, false);
    assert.equal(registered.length, 0);
  });

  test("registers when host tools carry exposure and search is active", () => {
    const registered: Tool[] = [];
    const pi = { registerTool: (t: Tool) => { registered.push(t); }, getAllTools: () => [{ name: "search", exposure: "direct" }], getActiveTools: () => ["read", "search", "codemode"] };
    assert.equal(registerSearchManyTool(pi as never, deps()).registered, true);
    assert.equal(registered[0]?.exposure, "codemode");
  });

  test("does not register when search is not in the known active tools", () => {
    const registered: Tool[] = [];
    const pi = { registerTool: (t: Tool) => { registered.push(t); }, getAllTools: () => [{ name: "search", exposure: "direct" }], getActiveTools: () => ["read", "codemode"] };
    assert.equal(registerSearchManyTool(pi as never, deps()).registered, false);
    assert.equal(registered.length, 0, "never advertised when direct search is not active");
    const piUnknown = { registerTool: (t: Tool) => { registered.push(t); }, getAllTools: () => [{ name: "search", exposure: "direct" }] };
    assert.equal(registerSearchManyTool(piUnknown as never, deps()).registered, false, "unknown active set fails closed");
    assert.equal(registered.length, 0);
  });
});

describe("search_many execution", () => {
  test("two qualified anchors: partial naming both, evidence preserved; bare+qualified control complete", async () => {
    const structural = fakeStructural({
      search: (query) =>
        evidenceResult(query.term === "session.refreshSession" ? [refreshDefinition(), sessionTestSymbol()] : []),
      relationships: (query) => evidenceResult(query.symbol === "refreshSession" ? [refreshCaller()] : []),
    });
    const tool = createSearchManyTool(deps({ structural })) as unknown as Tool;
    const outcome = await tool.execute("c-two-qualified", { queries: [
      { query: "Which tests cover session.refreshSession and who invokes auth.refreshSession?" },
    ] }, undefined, undefined, toolContext());
    assert.equal(outcome["isError"], undefined, textOf(outcome));
    const structured = outcome["structuredContent"] as ManyResult;
    const combined = structured.queries[0];
    assert.equal(combined?.mode, "tests");
    assert.ok(combined?.hits.some((hit) => hit["group"] === "caller"), "session-anchor caller evidence preserved");
    assert.equal(combined?.coverage.completeness, "partial", "no false complete-within-scope");
    const entry = combined?.coverage.unresolved.find((text) => text.includes("distinct anchors"));
    assert.ok(entry, combined?.coverage.unresolved.join(";"));
    assert.match(entry, /session\.refreshSession/);
    assert.match(entry, /auth\.refreshSession/);
    assert.match(entry, /split into one query per anchor/);
    assert.match(textOf(outcome), /intents=tests\+callers/);
    // Control: bare + one qualified spelling stays one anchor and may complete.
    const control = await tool.execute("c-one-qualified", { queries: [
      { query: "which tests cover refreshSession and who calls session.refreshSession?" },
    ] }, undefined, undefined, toolContext());
    const controlQuery = (control["structuredContent"] as ManyResult).queries[0];
    assert.ok(
      !controlQuery?.coverage.unresolved.some((text) => text.includes("distinct anchors")),
      controlQuery?.coverage.unresolved.join(";"),
    );
    assert.equal(controlQuery?.coverage.completeness, "complete-within-scope");
  });

  test("a combined query carries both evidence groups, per-type coverage and the intents suffix", async () => {
    const tool = createSearchManyTool(deps()) as unknown as Tool;
    const outcome = await tool.execute("c-combined", { queries: [
      { query: "who calls refreshSession?" },
      { query: "which tests and calls cover refreshSession?" },
    ] }, undefined, undefined, toolContext());
    assert.equal(outcome["isError"], undefined, textOf(outcome));
    const structured = outcome["structuredContent"] as ManyResult;
    assert.equal(Value.Check(SearchManyOutputSchema, structured), true, "no schema break for a combined query");
    const combined = structured.queries[1];
    assert.equal(combined?.mode, "tests", "mode enum keeps the precedence winner");
    const groups = combined?.hits.map((hit) => hit["group"]);
    assert.ok(groups?.includes("caller"), `caller hits present: ${JSON.stringify(groups)}`);
    assert.ok(groups?.includes("primary"), `definition hits present: ${JSON.stringify(groups)}`);
    assert.ok(
      combined?.coverage.unresolved.some((entry) => entry.includes("requested tests evidence unresolved")),
      `per-type coverage names the missing tests group: ${combined?.coverage.unresolved.join(";")}`,
    );
    const lines = textOf(outcome).split("\n");
    assert.equal(lines[0]?.includes("intents="), false, "single-intent line carries no suffix");
    assert.match(lines[1] ?? "", /mode=tests intents=tests\+callers outcome=/, "multi-intent line carries the canonical suffix");
  });

  test("2+ structural queries preserve order, typed hits without snippets, per-query coverage", async () => {
    const tool = createSearchManyTool(deps()) as unknown as Tool;
    const outcome = await tool.execute("c1", { queries: [
      { query: "refreshSession" },
      { query: "who calls refreshSession?" },
    ] }, undefined, undefined, toolContext());
    assert.equal(outcome["isError"], undefined, textOf(outcome));
    const structured = outcome["structuredContent"] as ManyResult;
    assert.equal(Value.Check(SearchManyOutputSchema, structured), true, JSON.stringify(structured));
    assert.deepEqual(structured.queries.map((q) => q.query), ["refreshSession", "who calls refreshSession?"]);
    assert.deepEqual(structured.queries.map((q) => q.mode), ["symbol", "callers"]);
    assert.deepEqual(structured.queries.map((q) => q.outcome), ["found", "found"]);
    const first = structured.queries[0]!;
    assert.ok(first.hits.length >= 1, "symbol query returns at least the definition hit");
    const hit = first.hits[0]!;
    assert.equal(hit["path"], "src/session.ts");
    assert.equal(hit["startLine"], 10); assert.equal(hit["endLine"], 12);
    assert.equal(hit["group"], "primary"); assert.equal(hit["kind"], "symbol");
    assert.equal(hit["symbol"], "refreshSession");
    assert.equal(hit["confidence"], "verified"); assert.equal(hit["freshness"], "current");
    assert.deepEqual(hit["provenance"], { provider: "codegraph", operation: "query --json" });
    assert.equal("snippet" in hit, false, "snippets omitted so scripts use read");
    assert.equal(first.omittedHits, 0);
    assert.equal(first.coverage.truncated, false);
    assert.ok(Array.isArray(first.coverage.providers) && first.coverage.providers.length > 0);
    const second = structured.queries[1]!;
    const callerHit = second.hits.find((h) => h["path"] === "src/middleware.ts");
    assert.ok(callerHit, JSON.stringify(second.hits));
    assert.equal(callerHit["relatedSymbol"], "refreshSession");
  });

  test("mixed structural+literal+glob batch answers in order with typed snippet-free hits", async () => {
    const structural = fakeStructural({
      search: (query) => evidenceResult(query.term === "refreshSession" ? [refreshDefinition()] : []),
      relationships: (query) => evidenceResult(query.symbol === "refreshSession" ? [refreshCaller()] : []),
    });
    const textual = fakeTextual((query) =>
      query.pattern === "refreshSession"
        ? evidenceResult([textHit("src/session.ts", 10, hashes["src/session.ts"] ?? "", "refreshSession")])
        : evidenceResult([]),
    );
    const tool = createSearchManyTool(deps({ structural, textual })) as unknown as Tool;
    const outcome = await tool.execute("c2", { queries: [
      { query: "refreshSession" },
      { query: '"refreshSession"' },
      { query: "src/**/*.ts" },
      { query: "who calls refreshSession?" },
    ] }, undefined, undefined, toolContext());
    assert.equal(outcome["isError"], undefined, textOf(outcome));
    const s = outcome["structuredContent"] as ManyResult;
    assert.equal(Value.Check(SearchManyOutputSchema, s), true, JSON.stringify(s));
    assert.deepEqual(s.queries.map((q) => q.query), ["refreshSession", '"refreshSession"', "src/**/*.ts", "who calls refreshSession?"]);
    assert.deepEqual(s.queries.map((q) => q.mode), ["symbol", "text", "path", "callers"]);
    assert.deepEqual(s.queries.map((q) => q.outcome), ["found", "found", "found", "found"], JSON.stringify(s.queries.map((q) => [q.mode, q.outcome, q.message])));
    const textQuery = s.queries[1]!;
    assert.ok(textual.searches.some((search) => search.pattern === "refreshSession" && search.mode === "literal"), "quoted literal reaches the textual provider unquoted");
    assert.equal(textQuery.hits[0]?.["path"], "src/session.ts");
    assert.equal(textQuery.hits[0]?.["kind"], "text-match");
    assert.equal("snippet" in (textQuery.hits[0] ?? {}), false, "text hits carry no snippet");
    assert.equal("preview" in (textQuery.hits[0] ?? {}), false, "text hits carry no preview");
    const pathQuery = s.queries[2]!;
    const paths = pathQuery.hits.map((h) => String(h["path"]));
    assert.ok(paths.includes("src/session.ts") && paths.includes("src/middleware.ts"), paths.join(","));
    assert.ok(paths.every((p) => p.startsWith("src/") && p.endsWith(".ts")), paths.join(","));
    assert.deepEqual(paths, [...paths].sort(), "path hits are in deterministic order");
    for (const hit of pathQuery.hits) {
      assert.equal(hit["kind"], "source");
      assert.equal(hit["startLine"], 1);
      assert.equal("snippet" in hit, false);
    }
    assert.equal(structural.opens.length, 2, "only the two structural queries reached retrieval");
  });

  test("literal word text, plain file path and empty glob keep honest outcomes", async () => {
    const textual = fakeTextual((query) =>
      query.pattern === "application/json"
        ? evidenceResult([textHit("src/session.ts", 3, hashes["src/session.ts"] ?? "", "application/json")])
        : evidenceResult([]),
    );
    const tool = createSearchManyTool(deps({ textual })) as unknown as Tool;
    const outcome = await tool.execute("c2b", { queries: [
      { query: "application/json" },
      { query: "src/session.ts" },
      { query: "src/**/*.rb" },
    ] }, undefined, undefined, toolContext());
    const s = outcome["structuredContent"] as ManyResult;
    assert.deepEqual(s.queries.map((q) => q.mode), ["text", "path", "path"], JSON.stringify(s.queries.map((q) => q.mode)));
    assert.deepEqual(s.queries.map((q) => q.outcome), ["found", "found", "empty"], JSON.stringify(s.queries.map((q) => q.message)));
    assert.equal(s.queries[1]?.hits[0]?.["path"], "src/session.ts");
    assert.equal(s.queries[2]?.hits.length, 0);
    assert.equal(s.queries[2]?.coverage.completeness, "complete-within-scope");
  });

  test("text provider terminal outcomes map honestly and never claim empty proof", async () => {
    const cases: Array<{ name: string; handler: () => unknown; outcome: string }> = [
      { name: "no-matches", handler: () => ({ status: "no-matches", value: { items: [], completeness: "complete-within-scope", unresolved: [], limits: [] } }), outcome: "empty" },
      { name: "missing backend", handler: () => ({ status: "backend-failure", reason: "missing-backend", detail: "rg is not installed" }), outcome: "unavailable" },
      { name: "exit failure", handler: () => ({ status: "backend-failure", reason: "exit-failure", detail: "rg exited 2" }), outcome: "error" },
      { name: "timeout", handler: () => ({ status: "timeout", deadlineMs: 1234 }), outcome: "timeout" },
      { name: "cancelled", handler: () => ({ status: "cancelled" }), outcome: "cancelled" },
      { name: "unsupported", handler: () => ({ status: "unsupported", capability: "literal", detail: "no literal search" }), outcome: "unavailable" },
    ];
    for (const [index, entry] of cases.entries()) {
      const textual = fakeTextual(() => entry.handler() as never);
      const tool = createSearchManyTool(deps({ textual })) as unknown as Tool;
      const outcome = await tool.execute(`ct${String(index)}`, { queries: [{ query: '"refreshSession"' }] }, undefined, undefined, toolContext());
      const s = outcome["structuredContent"] as ManyResult;
      assert.equal(s.queries[0]?.outcome, entry.outcome, `${entry.name}: ${JSON.stringify(s.queries[0])}`);
      assert.equal(s.queries[0]?.hits.length, 0, entry.name);
      assert.ok((s.queries[0]?.message ?? "").length > 0, `${entry.name} carries a message`);
    }
  });

  test("a missing textual provider is unavailable, never empty proof", async () => {
    const tool = createSearchManyTool(deps({ noTextual: true })) as unknown as Tool;
    const outcome = await tool.execute("c2c", { queries: [{ query: '"refreshSession"' }, { query: "src/**/*.ts" }] }, undefined, undefined, toolContext());
    const s = outcome["structuredContent"] as ManyResult;
    assert.equal(s.queries[0]?.outcome, "unavailable", JSON.stringify(s.queries[0]));
    assert.match(s.queries[0]?.message ?? "", /no textual provider/);
    assert.equal(s.queries[0]?.hits.length, 0);
    assert.equal(s.queries[1]?.outcome, "found", "the path query does not need the textual provider");
  });

  test("a throwing textual provider is a per-query error and siblings still answer", async () => {
    const textual = fakeTextual(() => { throw new Error("provider exploded"); });
    const tool = createSearchManyTool(deps({ textual })) as unknown as Tool;
    const outcome = await tool.execute("c2d", { queries: [{ query: '"refreshSession"' }, { query: "src/**/*.ts" }] }, undefined, undefined, toolContext());
    const s = outcome["structuredContent"] as ManyResult;
    assert.equal(s.queries[0]?.outcome, "error");
    assert.match(s.queries[0]?.message ?? "", /provider exploded/);
    assert.equal(s.queries[1]?.outcome, "found");
  });

  test("scope denial applies per text/path query without reaching providers; scoped text passes its path", async () => {
    const textual = fakeTextual(() => evidenceResult([textHit("src/session.ts", 10, hashes["src/session.ts"] ?? "", "refreshSession")]));
    const tool = createSearchManyTool(deps({ textual })) as unknown as Tool;
    const outcome = await tool.execute("c2e", { queries: [
      { query: '"refreshSession"', scope: "../outside" },
      { query: "src/**/*.ts", scope: "../outside" },
      { query: '"refreshSession"', scope: "src" },
    ] }, undefined, undefined, toolContext());
    const s = outcome["structuredContent"] as ManyResult;
    assert.deepEqual(s.queries.map((q) => q.outcome), ["denied", "denied", "found"], JSON.stringify(s.queries.map((q) => [q.outcome, q.message])));
    assert.deepEqual(textual.searches.map((search) => search.paths ?? []), [["src"]], "only the admitted scoped text query reached the provider");
    // Escaping path queries run in their own call (max-4 is enforced by shape validation).
    const escapes = await tool.execute("c2f", { queries: [{ query: "../outside.ts" }, { query: "/etc/passwd" }] }, undefined, undefined, toolContext());
    const e = escapes["structuredContent"] as ManyResult;
    assert.deepEqual(e.queries.map((q) => q.outcome), ["denied", "denied"], JSON.stringify(e.queries.map((q) => q.message)));
  });

  test("text hits are capped at 24 with exact omitted count and truncated coverage", async () => {
    const items: Evidence[] = [];
    for (let i = 0; i < 30; i += 1) {
      const rel = `cap/file${String(i).padStart(2, "0")}.ts`;
      await fixture.write(rel, "export function capText(): number { return 1; }\n");
      items.push(textHit(rel, 1, await fixture.hash(rel), "capText"));
    }
    const textual = fakeTextual(() => evidenceResult(items));
    const tool = createSearchManyTool(deps({ textual })) as unknown as Tool;
    const outcome = await tool.execute("c2g", { queries: [{ query: '"capText"' }] }, undefined, undefined, toolContext());
    const q = (outcome["structuredContent"] as ManyResult).queries[0]!;
    assert.equal(q.outcome, "found", JSON.stringify(q));
    assert.equal(q.hits.length, 24);
    assert.equal(q.omittedHits, 6);
    assert.equal(q.coverage.truncated, true);
    assert.ok(q.coverage.limits.some((limit) => limit.includes("search-many-hit-cap:24")), q.coverage.limits.join(","));
    for (const hit of q.hits) assert.equal("snippet" in hit, false);
  });

  test("unavailable structural provider yields unavailable, never empty-as-proof, no host fallback hits", async () => {
    const structural = fakeStructural({ open: { status: "unavailable", detail: "codegraph missing" }, search: () => evidenceResult([]), relationships: () => evidenceResult([]) });
    const tool = createSearchManyTool(deps({ structural })) as unknown as Tool;
    const outcome = await tool.execute("c3", { queries: [{ query: "refreshSession" }, { query: "who calls refreshSession?" }] }, undefined, undefined, toolContext());
    const s = outcome["structuredContent"] as ManyResult;
    assert.deepEqual(s.queries.map((q) => q.outcome), ["unavailable", "unavailable"]);
    for (const q of s.queries) { assert.equal(q.hits.length, 0); assert.notEqual(q.outcome, "empty"); }
  });

  test("structural unavailable discards textual-fallback hits instead of returning found", async () => {
    const textualHit: Evidence = {
      id: "rg:src/session.ts:10", kind: "text-match",
      provenance: { provider: "ripgrep", operation: "rg --json", revision: "gen-1" },
      confidence: "verified", freshness: "current",
      refs: [refTo(workspaceId(), hashes["src/session.ts"] ?? "", "src/session.ts", 10, 10, "refreshSession")],
      mode: "literal", line: 10,
      preview: "export function refreshSession(state: SessionState): SessionState {",
    };
    const structural = fakeStructural({ open: { status: "unavailable", detail: "codegraph missing" }, search: () => evidenceResult([]), relationships: () => evidenceResult([]) });
    const textual = fakeTextual(() => evidenceResult([textualHit]));
    const tool = createSearchManyTool(deps({ structural, textual })) as unknown as Tool;
    const outcome = await tool.execute("c3b", { queries: [{ query: "refreshSession" }, { query: "who calls refreshSession?" }] }, undefined, undefined, toolContext());
    const s = outcome["structuredContent"] as ManyResult;
    assert.ok(textual.searches.length > 0, "the textual fallback really ran inside retrieval (RED precondition)");
    assert.deepEqual(s.queries.map((q) => q.outcome), ["unavailable", "unavailable"], JSON.stringify(s.queries.map((q) => [q.outcome, q.hits.length])));
    for (const q of s.queries) {
      assert.equal(q.hits.length, 0, "fallback hits are discarded");
      assert.equal(q.omittedHits, 0);
      assert.match(q.message ?? "", /unavailable/, "coverage/provider reason is preserved in the message");
    }
  });

  test("malformed, empty and too-many queries are rejected before any provider", async () => {
    const structural = fakeStructural({ search: () => evidenceResult([refreshDefinition()]) });
    const tool = createSearchManyTool(deps({ structural })) as unknown as Tool;
    for (const params of [
      { queries: [] },
      { queries: Array.from({ length: 5 }, () => ({ query: "refreshSession" })) },
      { queries: [{ query: "" }] },
      { queries: [{ query: "   " }] },
      { queries: [{ query: "refreshSession", workdir: "sub" }] },
      { queries: [{ query: "refreshSession", mode: "symbol" }] },
      {},
      { queries: "refreshSession" },
    ] as unknown[]) {
      const outcome = await tool.execute("bad", params, undefined, undefined, toolContext());
      assert.equal(outcome["isError"], true, JSON.stringify(params));
    }
    assert.equal(structural.opens.length, 0);
    assert.equal(structural.searches.length, 0);
  });

  test("scope denial is per-query denied, reaches no provider for that query, sibling succeeds, no writes", async () => {
    const before = await fixture.read("src/session.ts");
    const structural = fakeStructural({ search: () => evidenceResult([refreshDefinition()]) });
    const tool = createSearchManyTool(deps({ structural })) as unknown as Tool;
    const outcome = await tool.execute("c4", { queries: [
      { query: "refreshSession", scope: "../outside" },
      { query: "refreshSession" },
    ] }, undefined, undefined, toolContext());
    const s = outcome["structuredContent"] as ManyResult;
    assert.equal(s.queries[0]?.outcome, "denied");
    assert.match(s.queries[0]?.message ?? "", /scope/);
    assert.equal(s.queries[1]?.outcome, "found");
    assert.equal(structural.opens.length, 1);
    assert.equal(await fixture.read("src/session.ts"), before, "no writes");
  });

  test("search not active in host selection denies every query and never claims success", async () => {
    const structural = fakeStructural({ search: () => evidenceResult([refreshDefinition()]) });
    const tool = createSearchManyTool(deps({ structural, allowedTools: () => ["read", "grep"] })) as unknown as Tool;
    const outcome = await tool.execute("c5", { queries: [{ query: "refreshSession" }] }, undefined, undefined, toolContext());
    assert.equal(outcome["isError"], true);
    const s = outcome["structuredContent"] as ManyResult;
    assert.equal(s.queries[0]?.outcome, "denied");
    assert.match(s.queries[0]?.message ?? "", /not active/);
    assert.equal(structural.opens.length, 0);
  });

  test("never records delivered blocks, even complete ones", async () => {
    const delivered = createDeliveredFunctions();
    const textual = fakeTextual(() => evidenceResult([textHit("src/session.ts", 10, hashes["src/session.ts"] ?? "", "refreshSession")]));
    const tool = createSearchManyTool(deps({ delivered, textual })) as unknown as Tool;
    const outcome = await tool.execute("c6", { queries: [{ query: "refreshSession" }, { query: '"refreshSession"' }, { query: "src/**/*.ts" }] }, undefined, undefined, toolContext());
    const s = outcome["structuredContent"] as ManyResult;
    assert.deepEqual(s.queries.map((q) => q.outcome), ["found", "found", "found"], JSON.stringify(s.queries.map((q) => q.message)));
    assert.deepEqual(delivered.lookup(fixture.root, "src/session.ts"), []);
  });

  test("hits are capped per query with exact omitted count and truncated coverage", async () => {
    const items: Evidence[] = [];
    for (let i = 0; i < 30; i += 1) {
      const rel = `cap/file${String(i).padStart(2, "0")}.ts`;
      await fixture.write(rel, "export function capSymbol(): number { return 1; }\n");
      const hash = await fixture.hash(rel);
      items.push({
        id: `codegraph:${rel}:capSymbol`, kind: "symbol",
        provenance: { provider: "codegraph", operation: "query --json", revision: "gen-1" },
        confidence: "verified", freshness: "current",
        refs: [refTo(workspaceId(), hash, rel, 1, 1, "capSymbol")],
        name: "capSymbol", symbolKind: "function",
      });
    }
    const structural = fakeStructural({ search: () => evidenceResult(items), relationships: () => evidenceResult([]) });
    const tool = createSearchManyTool(deps({ structural })) as unknown as Tool;
    const outcome = await tool.execute("c7", { queries: [{ query: "which files define capSymbol?" }] }, undefined, undefined, toolContext());
    const s = outcome["structuredContent"] as ManyResult;
    const q = s.queries[0]!;
    assert.equal(q.outcome, "found", JSON.stringify(q));
    assert.ok(q.hits.length <= 24, `capped at 24, got ${String(q.hits.length)}`);
    assert.ok(q.omittedHits > 0, `omitted reported, got ${String(q.omittedHits)}`);
    assert.equal(q.hits.length + q.omittedHits, 30, "hits + omitted accounts for all flattened hits");
    assert.equal(q.coverage.truncated, true);
    for (const hit of q.hits) assert.equal("snippet" in hit, false);
  });

  test("a non-nested direct call is refused (fail-closed if a host ignores exposure)", async () => {
    const tool = createSearchManyTool({
      ...deps(), isNestedCall: () => false,
    }) as unknown as Tool;
    const ctx = { cwd: fixture.root, sessionManager: { getSessionId: () => "s", getLeafId: () => "l" }, signal: undefined };
    const outcome = await tool.execute("direct", { queries: [{ query: "refreshSession" }] }, undefined, undefined, ctx);
    assert.equal(outcome["isError"], true);
    assert.match(textOf(outcome), /codemode/i);
  });

  test("scope is echoed on the query result", async () => {
    const tool = createSearchManyTool(deps()) as unknown as Tool;
    const outcome = await tool.execute("c8", { queries: [{ query: "refreshSession", scope: "src" }] }, undefined, undefined, toolContext());
    const s = outcome["structuredContent"] as ManyResult;
    assert.equal(s.queries[0]?.scope, "src");
  });
});

describe("search_many path containment, glob parity and abort (verifier blockers)", () => {
  test("scoped plain path through a symlink escaping the anchor is never found outside it", async () => {
    await fixture.write("other.ts", "export function other(): void {}\n");
    await symlink(join(fixture.root, "other.ts"), join(fixture.root, "src", "alias.ts"));
    await symlink(join(fixture.root, "src", "session.ts"), join(fixture.root, "src", "inside-link.ts"));
    const tool = createSearchManyTool(deps()) as unknown as Tool;
    const scoped = await tool.execute("v1", { queries: [{ query: "alias.ts", scope: "src" }] }, undefined, undefined, toolContext());
    const s = scoped["structuredContent"] as ManyResult;
    assert.equal(s.queries[0]?.outcome, "denied", JSON.stringify(s.queries[0]));
    assert.deepEqual(s.queries[0]?.hits, [], "no hit names the outside target");
    const unscoped = await tool.execute("v2", { queries: [{ query: "src/alias.ts" }, { query: "inside-link.ts", scope: "src" }] }, undefined, undefined, toolContext());
    const u = unscoped["structuredContent"] as ManyResult;
    assert.deepEqual(u.queries.map((q) => q.outcome), ["empty", "empty"], JSON.stringify(u.queries.map((q) => [q.outcome, q.hits.map((h) => String(h["path"]))])));
    for (const q of u.queries) assert.equal(q.hits.some((h) => String(h["path"]).includes("other")), false);
  });

  test("in-root symlink is hit-free under both relative and absolute spellings", async () => {
    const tool = createSearchManyTool(deps()) as unknown as Tool;
    const outcome = await tool.execute("v1abs", { queries: [{ query: "src/alias.ts" }, { query: join(fixture.root, "src/alias.ts") }, { query: join(fixture.root, "src/session.ts") }] }, undefined, undefined, toolContext());
    const s = outcome["structuredContent"] as ManyResult;
    assert.deepEqual(s.queries.map((q) => q.outcome), ["empty", "empty", "found"], JSON.stringify(s.queries.map((q) => [q.query, q.outcome, q.hits.map((h) => String(h["path"]))])));
    assert.deepEqual(s.queries.map((q) => q.hits), [[], [], s.queries[2]!.hits], "both symlink spellings are hit-free");
    assert.equal(s.queries[2]?.hits[0]?.["path"], "src/session.ts", "valid absolute file path still found");
  });

  test("directory listings skip symlink and ignored entries; ignored anchors list nothing", async () => {
    await fixture.write("listing/real.ts", "export function real(): void {}\n");
    await fixture.write("listing/.git/inner.ts", "export function inner(): void {}\n");
    await fixture.write("listing/node_modules/pkg.ts", "export function pkg(): void {}\n");
    await symlink(join(fixture.root, "other.ts"), join(fixture.root, "listing", "link.ts"));
    await symlink(join(fixture.root, "src"), join(fixture.root, "listing", "outdir"));
    await fixture.write(".git/inner.ts", "export function gitInner(): void {}\n");
    await fixture.write("node_modules/pkg2.ts", "export function pkg2(): void {}\n");
    const tool = createSearchManyTool(deps()) as unknown as Tool;
    const listed = await tool.execute("v3", { queries: [{ query: "./listing" }] }, undefined, undefined, toolContext());
    const l = listed["structuredContent"] as ManyResult;
    assert.equal(l.queries[0]?.outcome, "found", JSON.stringify(l.queries[0]));
    assert.deepEqual(l.queries[0]?.hits.map((h) => String(h["path"])), ["listing/real.ts"]);
    const anchored = await tool.execute("v4", { queries: [
      { query: "*.ts", scope: ".git" },
      { query: "inner.ts", scope: ".git" },
      { query: "pkg2.ts", scope: "node_modules" },
      { query: "*.ts", scope: "node_modules" },
    ] }, undefined, undefined, toolContext());
    const a = anchored["structuredContent"] as ManyResult;
    assert.deepEqual(a.queries.map((q) => q.outcome), ["empty", "empty", "empty", "empty"], JSON.stringify(a.queries.map((q) => [q.query, q.outcome, q.hits.length])));
    const globbed = await tool.execute("v5", { queries: [{ query: ".git/**/*.ts" }, { query: "listing/.git/**/*.ts" }] }, undefined, undefined, toolContext());
    const g = globbed["structuredContent"] as ManyResult;
    assert.deepEqual(g.queries.map((q) => q.outcome), ["empty", "empty"], JSON.stringify(g.queries.map((q) => q.hits.map((h) => String(h["path"])) )));
  });

  test("glob semantics match direct search on the same fixture (*.ts nested, character classes)", async () => {
    await fixture.write("src/a.ts", "export function aSym(): void {}\n");
    await fixture.write("src/deep/parity.ts", "export function paritySym(): void {}\n");
    await fixture.write("parity-root.ts", "export function parityRoot(): void {}\n");
    const tool = createSearchManyTool(deps()) as unknown as Tool;
    const outcome = await tool.execute("v6", { queries: [{ query: "*.ts", scope: "src" }, { query: "src/[ab].ts" }] }, undefined, undefined, toolContext());
    const s = outcome["structuredContent"] as ManyResult;
    const scopedPaths = (s.queries[0]?.hits ?? []).map((h) => String(h["path"]));
    assert.ok(scopedPaths.includes("src/a.ts"), scopedPaths.join(","));
    assert.ok(scopedPaths.includes("src/deep/parity.ts"), scopedPaths.join(","));
    assert.ok(scopedPaths.includes("src/session.ts"), scopedPaths.join(","));
    assert.deepEqual((s.queries[1]?.hits ?? []).map((h) => String(h["path"])), ["src/a.ts"], JSON.stringify(s.queries[1]));
    // Direct search on the same fixture answers the same two patterns (parity oracle).
    const direct = createSearchTool(deps()) as unknown as Tool;
    const d1 = await direct.execute("vd1", { query: "*.ts", scope: "src" }, undefined, undefined, toolContext());
    const d1Text = textOf(d1);
    assert.match(d1Text, /(^|\n)a\.ts(\n|:|$)/, d1Text);
    assert.match(d1Text, /deep\/parity\.ts/, d1Text);
    const d2 = await direct.execute("vd2", { query: "src/[ab].ts" }, undefined, undefined, toolContext());
    assert.match(textOf(d2), /src\/a\.ts/, textOf(d2));
  });

  test("pre-aborted plain-file and glob calls are cancelled with no hits", async () => {
    const tool = createSearchManyTool(deps()) as unknown as Tool;
    const controller = new AbortController();
    controller.abort();
    const outcome = await tool.execute("v7", { queries: [{ query: "src/session.ts" }, { query: "src/**/*.ts" }] }, controller.signal, undefined, toolContext());
    const s = outcome["structuredContent"] as ManyResult;
    assert.deepEqual(s.queries.map((q) => q.outcome), ["cancelled", "cancelled"], JSON.stringify(s.queries.map((q) => q.outcome)));
    for (const q of s.queries) assert.deepEqual(q.hits, []);
  });

  test("abort raised during the glob walk cancels instead of returning found", async () => {
    await fixture.write("timer/only.ts", "export function onlySym(): void {}\n");
    const controller = new AbortController();
    let calls = 0;
    const now = (): number => {
      calls += 1;
      if (calls === 4) controller.abort();
      return 0;
    };
    const tool = createSearchManyTool(deps({ now })) as unknown as Tool;
    const outcome = await tool.execute("v8", { queries: [{ query: "*.ts", scope: "timer" }] }, controller.signal, undefined, toolContext());
    const s = outcome["structuredContent"] as ManyResult;
    assert.equal(s.queries[0]?.outcome, "cancelled", JSON.stringify(s.queries[0]));
    assert.deepEqual(s.queries[0]?.hits, []);
  });

  test("split guidance stays per query within a batch", async () => {
    const structural = fakeStructural({
      search: (q) => evidenceResult(
        q.term === "session.refreshSession" ? [refreshDefinition(), sessionTestSymbol()] : [],
      ),
      relationships: (q) => evidenceResult(q.symbol === "refreshSession" ? [refreshCaller()] : []),
    });
    const tool = createSearchManyTool(deps({ structural })) as unknown as Tool;
    const result = await tool.execute("mixed-anchor-batch", { queries: [
      { query: "Which tests cover session.refreshSession and who invokes auth.refreshSession?" },
      { query: "Which tests cover session.refreshSession and who invokes refreshSession?" },
    ] }, undefined, undefined, toolContext());
    const [mixed, control] = (result["structuredContent"] as ManyResult).queries;
    assert.equal(mixed?.coverage.completeness, "partial");
    assert.deepEqual(mixed?.coverage.unresolved, [
      "multi-anchor query: requested evidence spans distinct anchors session.refreshSession, auth.refreshSession; split into one query per anchor before claiming complete same-anchor coverage",
    ]);
    assert.equal(control?.coverage.completeness, "complete-within-scope");
    assert.deepEqual(control?.coverage.unresolved, []);
    assert.deepEqual(mixed?.hits, control?.hits);
  });

  test("deadline expiry after the final directory read times out instead of returning found", async () => {
    await fixture.write("timer2/only.ts", "export function onlySym2(): void {}\n");
    let calls = 0;
    const now = (): number => {
      calls += 1;
      return calls >= 5 ? 100_000 : 0;
    };
    const tool = createSearchManyTool(deps({ now, budgets: { deadlineMs: 1_000 } })) as unknown as Tool;
    const outcome = await tool.execute("v9", { queries: [{ query: "*.ts", scope: "timer2" }] }, undefined, undefined, toolContext());
    const s = outcome["structuredContent"] as ManyResult;
    assert.equal(s.queries[0]?.outcome, "timeout", JSON.stringify(s.queries[0]));
    assert.deepEqual(s.queries[0]?.hits, []);
  });
});

describe("search_many granularity options (T1)", () => {
  test("schema accepts bounded per-query granularity fields", () => {
    assert.equal(Value.Check(SearchManyInputSchema, { queries: [{ query: "x", regex: true, ignoreCase: true, context: 2, limit: 10, offset: 1, output_mode: "content", include: ["src/**"], exclude: ["docs/**"] }] }), true);
    assert.equal(Value.Check(SearchManyInputSchema, { queries: [{ query: "x", limit: 0 }] }), false);
    assert.equal(Value.Check(SearchManyInputSchema, { queries: [{ query: "x", limit: 501 }] }), false);
    assert.equal(Value.Check(SearchManyInputSchema, { queries: [{ query: "x", context: 6 }] }), false);
    assert.equal(Value.Check(SearchManyInputSchema, { queries: [{ query: "x", offset: -1 }] }), false);
    assert.equal(Value.Check(SearchManyInputSchema, { queries: [{ query: "x", output_mode: "files" }] }), false);
    assert.equal(Value.Check(SearchManyInputSchema, { queries: [{ query: "x", include: Array.from({ length: 9 }, () => "a") }] }), false);
    assert.equal(Value.Check(SearchManyInputSchema, { queries: [{ query: "x", mode: "text" }] }), false);
  });

  test("text query forwards regex/ignoreCase/limit and applies include filtering", async () => {
    const textual = fakeTextual((q) => evidenceResult([textHit("src/session.ts", 10, hashes["src/session.ts"] ?? "", q.pattern), textHit("tests/session.test.ts", 3, hashes["tests/session.test.ts"] ?? "", q.pattern)]));
    const tool = createSearchManyTool(deps({ textual })) as unknown as Tool;
    const outcome = await tool.execute("m1", { queries: [{ query: '"refreshSession"', regex: true, ignoreCase: true, limit: 5, include: ["src/**"] }] }, undefined, undefined, toolContext());
    assert.equal(textual.searches[0]?.mode, "regex");
    assert.equal(textual.searches[0]?.caseSensitive, false);
    assert.equal(textual.searches[0]?.maxMatches, 5);
    const s = outcome["structuredContent"] as ManyResult;
    assert.equal(s.queries[0]?.outcome, "found", JSON.stringify(s.queries[0]));
    assert.deepEqual(s.queries[0]?.hits.map((h) => h["path"]), ["src/session.ts"]);
  });

  test("limit caps typed hits below the batch cap with omitted count", async () => {
    const textual = fakeTextual((q) => evidenceResult([textHit("src/session.ts", 10, hashes["src/session.ts"] ?? "", q.pattern), textHit("src/session.ts", 11, hashes["src/session.ts"] ?? "", q.pattern)]));
    const tool = createSearchManyTool(deps({ textual })) as unknown as Tool;
    const outcome = await tool.execute("m2", { queries: [{ query: '"refreshSession"', limit: 1 }] }, undefined, undefined, toolContext());
    const s = outcome["structuredContent"] as ManyResult;
    assert.equal(s.queries[0]?.hits.length, 1);
    assert.equal(s.queries[0]?.omittedHits, 1);
  });

  test("path query applies include/exclude and limit", async () => {
    const tool = createSearchManyTool(deps()) as unknown as Tool;
    const outcome = await tool.execute("m3", { queries: [{ query: "src/**/*.ts", exclude: ["src/session.ts"], limit: 1 }] }, undefined, undefined, toolContext());
    const s = outcome["structuredContent"] as ManyResult;
    assert.equal(s.queries[0]?.outcome, "found", JSON.stringify(s.queries[0]));
    assert.equal(s.queries[0]?.hits.length, 1);
    assert.notEqual(s.queries[0]?.hits[0]?.["path"], "src/session.ts");
  });

  test("T3: text controls select the text route per query; context/output_mode stay named errors, siblings still answer", async () => {
    const textual = fakeTextual((q) => evidenceResult([textHit("src/session.ts", 10, hashes["src/session.ts"] ?? "", q.pattern)]));
    const tool = createSearchManyTool(deps({ textual })) as unknown as Tool;
    const outcome = await tool.execute("m4", { queries: [{ query: "refreshSession", regex: true }, { query: '"application/json"', context: 1 }, { query: "refreshSession", output_mode: "files_with_matches" }, { query: "src/**/*.ts", ignoreCase: true }] }, undefined, undefined, toolContext());
    const s = outcome["structuredContent"] as ManyResult;
    assert.equal(s.queries[0]?.mode, "text", "regex on a structural-looking query routes text");
    assert.equal(s.queries[0]?.outcome, "found", JSON.stringify(s.queries[0]));
    assert.equal(s.queries[0]?.hits[0]?.["path"], "src/session.ts");
    assert.equal(s.queries[1]?.outcome, "error");
    assert.match(s.queries[1]?.message ?? "", /"context" is not supported in search_many/);
    assert.equal(s.queries[2]?.mode, "text", "output_mode on a structural-looking query routes text before the unsupported refusal");
    assert.equal(s.queries[2]?.outcome, "error");
    assert.match(s.queries[2]?.message ?? "", /"output_mode" is not supported in search_many/);
    assert.equal(s.queries[3]?.mode, "text", "ignoreCase on a path-like query routes text");
    assert.equal(s.queries[3]?.outcome, "found", JSON.stringify(s.queries[3]));
  });

  test("T3: limit/offset alone paginate a structural query per query", async () => {
    const structural = fakeStructural({ search: () => evidenceResult([refreshDefinition(), sessionTestSymbol()]) });
    const tool = createSearchManyTool(deps({ structural })) as unknown as Tool;
    const outcome = await tool.execute("m8", { queries: [{ query: "refreshSession", limit: 1 }, { query: "refreshSession", offset: 1, limit: 1 }, { query: "refreshSession", offset: 99 }] }, undefined, undefined, toolContext());
    const s = outcome["structuredContent"] as ManyResult;
    assert.equal(s.queries[0]?.mode, "symbol");
    assert.equal(s.queries[0]?.hits.length, 1);
    assert.equal(s.queries[0]?.hits[0]?.["path"], "src/session.ts");
    assert.equal(s.queries[0]?.omittedHits, 1);
    assert.equal(s.queries[1]?.mode, "symbol");
    assert.equal(s.queries[1]?.hits[0]?.["path"], "tests/session.test.ts");
    assert.equal(s.queries[2]?.mode, "symbol");
    assert.equal(s.queries[2]?.outcome, "empty");
    assert.deepEqual(s.queries[2]?.hits, []);
    assert.match(s.queries[2]?.message ?? "", /offset=99: no entries at this offset/);
    const omitted = await tool.execute("m9", { queries: [{ query: "refreshSession" }] }, undefined, undefined, toolContext());
    const s2 = omitted["structuredContent"] as ManyResult;
    assert.equal(s2.queries[0]?.hits.length, 2, "omitted options keep the full structural hits");
  });

  test("offset paginates typed text hits and past-end names the offset", async () => {
    const textual = fakeTextual((q) => evidenceResult([textHit("src/session.ts", 10, hashes["src/session.ts"] ?? "", q.pattern), textHit("src/session.ts", 11, hashes["src/session.ts"] ?? "", q.pattern), textHit("src/session.ts", 12, hashes["src/session.ts"] ?? "", q.pattern)]));
    const tool = createSearchManyTool(deps({ textual })) as unknown as Tool;
    const page = await tool.execute("m6", { queries: [{ query: '"refreshSession"', offset: 2, limit: 1 }] }, undefined, undefined, toolContext());
    const s1 = page["structuredContent"] as ManyResult;
    assert.equal(s1.queries[0]?.hits.length, 1);
    assert.equal(s1.queries[0]?.hits[0]?.["startLine"], 12);
    const past = await tool.execute("m7", { queries: [{ query: '"refreshSession"', offset: 99 }] }, undefined, undefined, toolContext());
    const s2 = past["structuredContent"] as ManyResult;
    assert.equal(s2.queries[0]?.outcome, "empty", JSON.stringify(s2.queries[0]));
    assert.match(s2.queries[0]?.message ?? "", /offset=99: no entries at this offset/);
  });

  test("verifier: a text-rerouted item does not advertise structural intents", async () => {
    const textual = fakeTextual((q) => evidenceResult([textHit("src/session.ts", 10, hashes["src/session.ts"] ?? "", q.pattern)]));
    const tool = createSearchManyTool(deps({ textual })) as unknown as Tool;
    const rerouted = await tool.execute("v-intents-1", { queries: [{ query: "which tests and calls cover refreshSession?", regex: false }] }, undefined, undefined, toolContext());
    const s = rerouted["structuredContent"] as ManyResult;
    assert.equal(s.queries[0]?.mode, "text");
    assert.match(textOf(rerouted), /^\[search_many 1\/1 mode=text outcome=/m, textOf(rerouted));
    assert.doesNotMatch(textOf(rerouted), /intents=/, "effective text route suppresses detected structural intents");
    assert.match(tool.description, /text-only option on a path-like query routes text/, "description preserves the path-route exception");
    const structural = await tool.execute("v-intents-2", { queries: [{ query: "which tests and calls cover refreshSession?" }] }, undefined, undefined, toolContext());
    assert.match(textOf(structural), /mode=tests intents=tests\+callers outcome=/, "structural route keeps its intents suffix");
  });

  test("invalid granularity values fail the whole call before any provider", async () => {
    const textual = fakeTextual(() => evidenceResult([]));
    const tool = createSearchManyTool(deps({ textual })) as unknown as Tool;
    const outcome = await tool.execute("m5", { queries: [{ query: '"x"', context: 6 }] }, undefined, undefined, toolContext());
    assert.equal(outcome["isError"], true);
    assert.match(textOf(outcome), /context/);
    assert.equal(textual.searches.length, 0);
  });
});
