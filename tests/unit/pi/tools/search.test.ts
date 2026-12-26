import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

import { Value } from "typebox/value";

import {
  ExploreResultSchema,
  SearchOperationsResultSchema,
  type ExploreResult,
  type SearchOperationsResult,
} from "../../../../contracts/tools.ts";
import {
  SEARCH_MAX_LIMIT,
  SEARCH_OPERATIONS_TOOL_DESCRIPTION,
  SEARCH_TOOL_NAME,
  SearchInputSchema,
  SearchOperationsInputSchema,
  createSearchTool,
  gitignoreMatches,
  parseGitignore,
  registerSearchTool,
  structuralUnavailable,
  validateSearchGranularity,
  type SearchToolDeps,
} from "../../../../lib/pi/tools/search.ts";
import {
  createDeliveredFunctions,
  fingerprintDeliveredLines,
} from "../../../../lib/context/delivered-functions.ts";
import type { WorkspaceResolution } from "../../../../lib/workspace/identity.ts";
import {
  createFixture,
  evidenceResult,
  fakeStructural,
  fakeTextual,
  refTo,
  sha256,
  type Fixture,
  type RecordingStructural,
  type RecordingTextual,
} from "../../intelligence/support.ts";
import type { Evidence } from "../../../../contracts/evidence.ts";

/**
 * The production `search` tool (S2–S3, S5): one bounded query interface whose omitted `mode`
 * defaults to auto. A bare literal routes to literal text, a path/glob to file paths, a bare
 * identifier to its definition and a relationship question to verified structural evidence.
 * Every route runs under the one authorization snapshot the composition supplies; an escaping
 * scope or query is refused before any provider or host tool is reached, and no shell is used.
 */

let fixture: Fixture;
let hashes: Record<string, string>;
let outsideDir: string;

before(async () => {
  fixture = await createFixture();
  await fixture.write("src/http.ts", 'export const CONTENT_TYPE = "application/json";\n');
  await fixture.write("docs/http.md", "The client sends application/json bodies.\n");
  await fixture.write("@policy/inside.txt", "application/json inside\n");
  await fixture.write("policy/other.txt", "application/json other\n");
  hashes = {
    "src/session.ts": await fixture.hash("src/session.ts"),
    "src/middleware.ts": await fixture.hash("src/middleware.ts"),
    "src/http.ts": await fixture.hash("src/http.ts"),
  };
  outsideDir = await mkdtemp(join(tmpdir(), "search-outside-"));
  await writeFile(join(outsideDir, "secret.txt"), "application/json secret\n", "utf8");
  await symlink(outsideDir, join(fixture.root, "escape-link"));
});

after(async () => {
  await fixture.cleanup();
  await rm(outsideDir, { recursive: true, force: true });
});

interface Registered {
  name: string;
  label?: string;
  description: string;
  promptSnippet?: string;
  promptGuidelines?: readonly string[];
  parameters: unknown;
  execute: (
    id: string,
    params: Record<string, unknown>,
    signal: AbortSignal | undefined,
    onUpdate: unknown,
    ctx: unknown,
  ) => Promise<Record<string, unknown>>;
}

function host(): { tools: Registered[]; registerTool: (tool: Registered) => void } {
  const tools: Registered[] = [];
  return {
    tools,
    registerTool(tool: Registered) {
      tools.push(tool);
    },
  };
}

function toolContext(cwd: string): unknown {
  return {
    cwd,
    sessionManager: { getSessionId: () => "session-search", getLeafId: () => "leaf-search" },
    isProjectTrusted: () => false,
    signal: undefined,
  };
}

function workspaceId(): string {
  return sha256(`workspace:${fixture.root}`);
}

/** The definition of `refreshSession` at src/session.ts:10-12 of the shared fixture. */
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

/** `requireSession` calling `refreshSession` at src/middleware.ts:3-5 of the shared fixture. */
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

interface DepsOptions {
  structural?: RecordingStructural;
  textual?: RecordingTextual;
  resolveWorkspace?: (cwd: string) => Promise<WorkspaceResolution>;
  authorization?: SearchToolDeps["authorization"];
  delivered?: SearchToolDeps["delivered"];
  resolveWorkspaceFresh?: SearchToolDeps["resolveWorkspaceFresh"];
  searchOperations?: boolean;
}

function deps(options: DepsOptions = {}): SearchToolDeps {
  const structural =
    options.structural ??
    fakeStructural({
      search: (query) => evidenceResult(query.term === "refreshSession" ? [refreshDefinition()] : []),
      relationships: (query) =>
        evidenceResult(query.symbol === "refreshSession" ? [refreshCaller()] : []),
    });
  const textual = options.textual ?? fakeTextual(() => evidenceResult([]));
  return {
    providers: () => ({ structural, textual }),
    resolveWorkspace:
      options.resolveWorkspace ??
      (async (cwd: string) => ({
        status: "resolved" as const,
        workspace: { id: workspaceId(), root: cwd },
      })),
    allowedTools: () => ["read", "grep", "search"],
    defaults: () => ({ role: "worker", modelProfile: "universal" }),
    now: () => 0,
    ...(options.authorization === undefined ? {} : { authorization: options.authorization }),
    ...(options.delivered === undefined ? {} : { delivered: options.delivered }),
    ...(options.resolveWorkspaceFresh === undefined
      ? {}
      : { resolveWorkspaceFresh: options.resolveWorkspaceFresh }),
    ...(options.searchOperations === undefined ? {} : { searchOperations: options.searchOperations }),
  };
}

function textOf(outcome: Record<string, unknown>): string {
  const content = outcome["content"] as Array<{ text?: unknown }> | undefined;
  return (content ?? []).map((block) => (typeof block.text === "string" ? block.text : "")).join("");
}

interface Details {
  readonly mode?: string;
  readonly fallback?: string;
  readonly intents?: readonly string[];
}

describe("search tool surface", () => {
  test("registers one tool named search with a query-only routing contract", () => {
    const pi = host();
    const registered = registerSearchTool(pi as never, deps());
    assert.equal(registered.registered, true);
    assert.equal(pi.tools.length, 1);
    const tool = pi.tools[0];
    assert.equal(tool?.name, "search");
    assert.equal(SEARCH_TOOL_NAME, "search");
    assert.equal((tool as unknown as { outputSchema?: unknown }).outputSchema, ExploreResultSchema, "search declares the ExploreResult output schema for coding-mode callers");
    // One bounded query interface: query is required, scope/workdir optional, no mode knob.
    assert.equal(Value.Check(SearchInputSchema, { query: "application/json" }), true);
    assert.equal(Value.Check(SearchInputSchema, { query: "refreshSession", scope: "src" }), true);
    assert.equal(Value.Check(SearchInputSchema, { query: "refreshSession", workdir: "../other-worktree" }), true);
    assert.equal(Value.Check(SearchInputSchema, { query: "refreshSession", workdir: "" }), false);
    assert.equal(Value.Check(SearchInputSchema, {}), false, "query is required");
    assert.equal(Value.Check(SearchInputSchema, { query: "" }), false);
    assert.equal(Value.Check(SearchInputSchema, { query: "x", mode: "text" }), false, "mode is not published");
    for (const extra of ["mode", "pattern", "path", "glob", "depth", "literal"]) {
      assert.equal(
        Value.Check(SearchInputSchema, { query: "x", [extra]: "y" }),
        false,
        `no ${extra} knob is published`,
      );
    }
  });

  test("the description carries the combined worked example and routing shapes and stays concise", () => {
    const tool = createSearchTool(deps()) as unknown as Registered;
    const description = tool.description;
    // The prefix diet replaced the seven per-shape worked calls with the shape list below plus
    // the one same-anchor combined call; the shapes are the contract now.
    assert.ok(
      description.includes('search({query:"who calls X, which tests cover X, what breaks if I change X, related context?"})'),
      "description carries the same-anchor combined worked example",
    );
    for (const shape of ["literal (quotes=literal)", "path/glob", "identifier", "whole question"]) {
      assert.ok(description.includes(shape), `description routes the ${shape} shape`);
    }
    assert.match(description, /literal/i, "the literal shape is named literal");
    assert.match(description, /definition/i, "the identifier shape is named a definition");
    assert.match(description, /callers/i, "the question example is named callers");
    assert.match(description, /routes automatically/i, "the query shape selects the route");
    assert.match(description, /whole question/i, "the workflow asks the whole question first");
    assert.match(description, /quotes/i, "exact word text is quoted");
    assert.match(description, /start from the task/i, "the description teaches task-first evidence planning");
    assert.doesNotMatch(description, /Structural results end with a Stop line/, "Stop semantics live in the guideline, not duplicated in the description");
    assert.match(description, /read outline:true or ranges for missing bodies/, "the focused-read bridge lives in the description tail after the diet");
    assert.match(description, /Tests are static candidates, not proof of coverage\./, "test matches are static candidates, not proof of coverage");
    assert.match(description, /who calls X, which tests cover X, what breaks if I change X/, "same-anchor evidence is asked together in one query");
    assert.match(description, /parallel calls/, "distinct anchors use parallel calls");

    const snippet = tool.promptSnippet ?? "";
    assert.match(snippet, /\bsearch\b/);
    assert.equal(snippet.includes("\n"), false, "one line");
    assert.ok(Buffer.byteLength(snippet, "utf8") <= 160, "snippet within budget");
    const guidelines = tool.promptGuidelines ?? [];
    assert.ok(guidelines.length >= 1 && guidelines.length <= 3, "at most three guidelines");
    for (const guideline of guidelines) {
      assert.match(guideline, /\bsearch\b/, `every guideline names search: ${guideline}`);
    }
    const joinedGuidelines = guidelines.join("\n");
    assert.match(description, /read outline:true or ranges for missing bodies/, "description tail carries the focused-read bridge");
    assert.match(joinedGuidelines, /follow the Stop line when shown — complete-within-scope = stop; partial = named limit once, never re-grep/, "guideline carries the Stop semantics");
    assert.match(joinedGuidelines, /empty\/partial is not proof of absence/, "guideline keeps the honesty invariant");
    const bytes = (value: string): number => Buffer.byteLength(value, "utf8");
    const properties = (
      JSON.parse(JSON.stringify(tool.parameters)) as {
        properties: Record<string, { description?: string }>;
      }
    ).properties;
    for (const [name, property] of Object.entries(properties)) {
      assert.ok((property.description ?? "").trim().length > 0, `${name} carries a description`);
    }
    const parameterBytes = Object.values(properties)
      .map((property) => property.description ?? "")
      .join("\n");
    assert.ok(bytes(description) <= 2300, `description is ${String(bytes(description))} bytes`);
    assert.ok(bytes(guidelines.join("\n")) <= 900, "guidelines within budget");
    assert.ok(bytes(parameterBytes) <= 1200, "parameter descriptions within budget");
    const total =
      bytes(description) + bytes(snippet) + bytes(guidelines.join("\n")) + bytes(parameterBytes);
    assert.ok(total <= 4300, `total model-facing text is ${String(total)} bytes`);
  });
});

describe("search complete-response pricing and Stop tails (T8 blockers)", () => {
  test("structural search prices the complete response and does not stop on a past-end page", async () => {
    const tool = createSearchTool(deps()) as unknown as Registered;
    for (const params of [
      { query: "who calls refreshSession?" },
      { query: "who calls refreshSession?", offset: 500 },
    ]) {
      const text = textOf(await tool.execute("budget-tail", params, undefined, undefined, toolContext(fixture.root)));
      assert.equal(Number(text.match(/Budget: ~(\d+)/)?.[1]), Math.ceil(Buffer.byteLength(text, "utf8") / 4), text);
      if ("offset" in params) assert.doesNotMatch(text.split("\n").at(-1) ?? "", /^Stop: complete-within-scope/);
    }
  });

  test("structural search authorization and scope denials end with a denied Stop", async () => {
    const cases: Array<[DepsOptions, { query: string; scope?: string }]> = [
      [{ authorization: () => ({ status: "denied" as const, denial: { code: "tool-inactive", reason: "search inactive" } }) }, { query: "refreshSession" }],
      [{}, { query: "refreshSession", scope: "../outside" }],
    ];
    for (const [options, params] of cases) {
      const tool = createSearchTool(deps(options)) as unknown as Registered;
      const result = await tool.execute("denied-tail", params, undefined, undefined, toolContext(fixture.root));
      assert.equal(result["isError"], true);
      assert.match(textOf(result).split("\n").at(-1) ?? "", /^Stop: denied/, textOf(result));
    }
  });

  test("a positive offset over zero structural matches ends partial, not empty", async () => {
    const tool = createSearchTool(deps({ structural: fakeStructural(), textual: fakeTextual() })) as unknown as Registered;
    const result = await tool.execute("empty-offset", { query: "missingWidget", offset: 1 }, undefined, undefined, toolContext(fixture.root));
    const text = textOf(result);
    const structured = result["structuredContent"] as ExploreResult;
    assert.equal(structured.coverage.completeness, "partial");
    assert.ok(structured.coverage.limits.includes("search-pagination:offset-past-end offset=1 is past the end (0 entries)"));
    assert.match(text.split("\n").at(-1) ?? "", /^Stop: partial \u2014 /);
  });

  test("the workflow guideline scopes Stop and retains the focused-read bridge", () => {
    const tool = createSearchTool(deps()) as unknown as Registered;
    const workflow = tool.promptGuidelines?.find((line) => line.includes("Stop")) ?? "";
    assert.match(workflow, /(?:structural results|Stop line (?:when|if) (?:shown|present))/i);
    // The diet moved the focused-read bridge from the guideline to the description tail
    // ("read outline:true or ranges for missing bodies"); the bridge rule itself is unchanged.
    assert.match(tool.description, /read outline:true or ranges for missing bodies/);
  });

  test("offset-only structural suffixes do not claim complete-within-scope", async () => {
    const tool = createSearchTool(deps()) as unknown as Registered;
    const result = await tool.execute("offset-suffix", { query: "who calls refreshSession?", offset: 1 }, undefined, undefined, toolContext(fixture.root));
    const text = textOf(result);
    assert.doesNotMatch(text.split("\n").at(-1) ?? "", /^Stop: complete-within-scope/, text);
    const structured = result["structuredContent"] as ExploreResult;
    assert.equal(structured.coverage.completeness, "partial", text);
    assert.match(structured.coverage.limits.join("\n"), /offset=1/);
  });

  test("paged structural results price token overage from the shown page only", async () => {
    const tool = createSearchTool({ ...deps(), budgets: { maxModelTokens: 60 } }) as unknown as Registered;
    const budgetOf = (text: string): number => Number(text.match(/Budget: ~(\d+)/)?.[1]);
    const overageOf = (text: string): number | undefined =>
      text.match(/token-budget:60 exceeded-by:(\d+)/)?.[1] === undefined ? undefined : Number(text.match(/token-budget:60 exceeded-by:(\d+)/)?.[1]);
    const full = textOf(await tool.execute("overage-full", { query: "who calls refreshSession?" }, undefined, undefined, toolContext(fixture.root)));
    assert.equal(overageOf(full), budgetOf(full) - 60, full);
    const page = textOf(await tool.execute("overage-page", { query: "who calls refreshSession?", limit: 1 }, undefined, undefined, toolContext(fixture.root)));
    assert.equal(budgetOf(page), Math.ceil(Buffer.byteLength(page, "utf8") / 4), page);
    if (budgetOf(page) > 60) {
      assert.equal(overageOf(page), budgetOf(page) - 60, page);
    } else {
      assert.equal(overageOf(page), undefined, page);
    }
  });
});

describe("search tool routing", () => {
  test('{query:"application/json"} is a literal text search that never reaches a provider', async () => {
    const structural = fakeStructural({
      search: () => {
        assert.fail("text route reached the structural provider");
      },
    });
    const textual = fakeTextual(() => {
      assert.fail("text route reached the textual provider");
    });
    const tool = createSearchTool(deps({ structural, textual })) as unknown as Registered;

    const outcome = await tool.execute(
      "call-1",
      { query: "application/json" },
      undefined,
      undefined,
      toolContext(fixture.root),
    );
    const text = textOf(outcome);
    assert.match(text, /^\[search: mode=text\b/m, "the resolved route is visible in the result");
    assert.match(text, /src\/http\.ts:\d+:.*application\/json/, "the literal match is returned");
    assert.equal((outcome["details"] as Details).mode, "text");
    assert.equal(outcome["isError"], undefined);
    assert.equal(structural.searches.length, 0);
    assert.equal(textual.searches.length, 0);
  });

  test('{query:"src/**/*.ts"} is a path search that lists files and never reaches a provider', async () => {
    const structural = fakeStructural({
      search: () => {
        assert.fail("path route reached the structural provider");
      },
    });
    const tool = createSearchTool(deps({ structural })) as unknown as Registered;

    const outcome = await tool.execute(
      "call-1",
      { query: "src/**/*.ts" },
      undefined,
      undefined,
      toolContext(fixture.root),
    );
    const text = textOf(outcome);
    assert.match(text, /^\[search: mode=path\b/m);
    assert.match(text, /src\/session\.ts/, "matching files are listed");
    assert.match(text, /src\/middleware\.ts/);
    assert.equal((outcome["details"] as Details).mode, "path");
    assert.equal(structural.searches.length, 0);
    assert.equal(outcome["isError"], undefined);
  });

  test('{query:"refreshSession"} is a structural symbol search with a verified range', async () => {
    const tool = createSearchTool(deps()) as unknown as Registered;
    const outcome = await tool.execute(
      "call-1",
      { query: "refreshSession" },
      undefined,
      undefined,
      toolContext(fixture.root),
    );
    const text = textOf(outcome);
    assert.match(text, /^\[search: mode=symbol\b/m);
    assert.match(text, /src\/session\.ts:10-12/, "the verified definition range is returned");
    assert.equal((outcome["details"] as Details).mode, "symbol");
    const structured = outcome["structuredContent"] as ExploreResult;
    assert.equal(Value.Check(ExploreResultSchema, structured), true, JSON.stringify(structured));
    assert.equal(structured.outcome, "found");
    // T8: the decisive Stop line is the last line of a structural search result.
    assert.match(text.split("\n").at(-1) ?? "", /^Stop: /, text);
  });

  test("bare identifiers that are also routing words still request their definitions", async () => {
    const tool = createSearchTool(deps()) as unknown as Registered;
    for (const query of ["flow", "impact", "pipeline"]) {
      const result = await tool.execute("routing-word", { query }, undefined, undefined, toolContext(fixture.root));
      assert.equal((result["details"] as Details).mode, "symbol", query);
      assert.equal((result["structuredContent"] as ExploreResult).query, query);
      assert.equal(result["isError"], undefined);
    }
  });

  test("a tests-demand question routes to tests without rewriting the query; bare tests stays a symbol", async () => {
    const tool = createSearchTool(deps()) as unknown as Registered;
    for (const query of ["which tests cover refreshSession?", "find tests for refreshSession"]) {
      const outcome = await tool.execute("call-tests", { query }, undefined, undefined, toolContext(fixture.root));
      const details = outcome["details"] as Details;
      assert.equal(details.mode, "tests", query);
      assert.match(textOf(outcome), /^\[search: mode=tests\]/m, query);
      assert.equal((outcome["structuredContent"] as ExploreResult).query, query);
      assert.equal(outcome["isError"], undefined);
    }
    const bare = await tool.execute("call-bare-tests", { query: "tests" }, undefined, undefined, toolContext(fixture.root));
    assert.equal((bare["details"] as Details).mode, "symbol");
    const quoted = await tool.execute(
      "call-quoted-tests", { query: '"which tests cover refreshSession?"' }, undefined, undefined, toolContext(fixture.root),
    );
    assert.equal((quoted["details"] as Details).mode, "text");
  });

  test("a combined tests+callers query returns both asks under the precedence-winning route", async () => {
    const tool = createSearchTool(deps()) as unknown as Registered;
    for (const query of [
      "which tests and calls cover refreshSession?",
      "who calls refreshSession and which tests cover it?",
    ]) {
      const outcome = await tool.execute("call-combined", { query }, undefined, undefined, toolContext(fixture.root));
      const text = textOf(outcome);
      const details = outcome["details"] as Details;
      assert.equal(details.mode, "tests", `${query}: tests keeps routing precedence`);
      assert.deepEqual(details.intents, ["tests", "callers"], `${query}: canonical intents in details`);
      assert.match(text, /^\[search: mode=tests intents=tests\+callers\]/m, query);
      assert.match(text, /Caller: src\/middleware\.ts:3-5/, `${query}: caller evidence returned`);
      assert.equal(outcome["isError"], undefined);
    }
  });

  test("a multi-anchor combined query stays truthful: intents labeled, split-by-anchor unresolved", async () => {
    const tool = createSearchTool(deps()) as unknown as Registered;
    const query = "Which tests cover refreshSession and who invokes revokeToken?";
    const outcome = await tool.execute("call-multi-anchor", { query }, undefined, undefined, toolContext(fixture.root));
    const text = textOf(outcome);
    assert.match(text, /^\[search: mode=tests intents=tests\+callers\]/m);
    assert.deepEqual((outcome["details"] as Details).intents, ["tests", "callers"]);
    assert.match(text, /distinct anchors/, text);
    assert.match(text, /split/, text);
    const structured = outcome["structuredContent"] as ExploreResult;
    assert.equal(structured.coverage.completeness, "partial");
  });

  test("two qualified anchors stay distinct in direct search: partial with both named", async () => {
    const structural = fakeStructural({
      search: (query) => evidenceResult(query.term === "session.refreshSession" ? [refreshDefinition()] : []),
      relationships: (query) => evidenceResult(query.symbol === "refreshSession" ? [refreshCaller()] : []),
    });
    const tool = createSearchTool(deps({ structural })) as unknown as Registered;
    const query = "Which tests cover session.refreshSession and who invokes auth.refreshSession?";
    const outcome = await tool.execute("call-two-qualified", { query }, undefined, undefined, toolContext(fixture.root));
    const text = textOf(outcome);
    assert.match(text, /^\[search: mode=tests intents=tests\+callers\]/m);
    assert.match(text, /distinct anchors session\.refreshSession, auth\.refreshSession/, text);
    assert.match(text, /split into one query per anchor/, text);
    assert.equal((outcome["structuredContent"] as ExploreResult).coverage.completeness, "partial");
    const control = await tool.execute(
      "call-one-qualified",
      { query: "which tests cover refreshSession and who calls session.refreshSession?" },
      undefined, undefined, toolContext(fixture.root),
    );
    assert.doesNotMatch(textOf(control), /distinct anchors/, "bare+qualified control stays one anchor");
  });

  test("a single tests ask with definition/caller evidence but no test candidate is partial, never a complete stop", async () => {
    // Default deps: structural answers the definition and its caller, but no test candidate.
    const tool = createSearchTool(deps()) as unknown as Registered;
    const outcome = await tool.execute(
      "call-tests-missing-evidence",
      { query: "which tests cover refreshSession?" },
      undefined,
      undefined,
      toolContext(fixture.root),
    );
    const text = textOf(outcome);
    const structured = outcome["structuredContent"] as ExploreResult;
    assert.equal(text.split("\n")[0], "[search: mode=tests]", text);
    assert.equal((outcome["details"] as Details).intents, undefined, "single-intent details stay shipped");
    assert.ok(structured.groups.some((group) => group.group === "primary"), text);
    assert.ok(structured.groups.some((group) => group.group === "caller"), text);
    assert.ok(!structured.groups.some((group) => group.group === "test"), text);
    assert.equal(structured.coverage.completeness, "partial", text);
    assert.match(text, /Unresolved: requested tests evidence unresolved: no test evidence found within scope\/coverage/, text);
    assert.match(text.split("\n").at(-1) ?? "", /^Stop: partial/, text);
    assert.doesNotMatch(text.split("\n").at(-1) ?? "", /complete-within-scope/, text);
    assert.doesNotMatch(text, /Coverage: complete-within-scope/, text);
    // Budget still prices the exact complete visible response.
    assert.equal(Number(text.match(/Budget: ~(\d+)/)?.[1]), Math.ceil(Buffer.byteLength(text, "utf8") / 4), text);
    // Control: the ordinary caller ask whose requested evidence is present still stops complete.
    const callers = await tool.execute(
      "call-callers-complete",
      { query: "who calls refreshSession?" },
      undefined,
      undefined,
      toolContext(fixture.root),
    );
    const callerText = textOf(callers);
    assert.equal((callers["structuredContent"] as ExploreResult).coverage.completeness, "complete-within-scope", callerText);
    assert.match(callerText.split("\n").at(-1) ?? "", /^Stop: complete-within-scope/, callerText);
  });

  test("a single-intent query keeps the shipped header and details byte-identical", async () => {
    const tool = createSearchTool(deps()) as unknown as Registered;
    const outcome = await tool.execute(
      "call-single", { query: "which tests cover refreshSession?" }, undefined, undefined, toolContext(fixture.root),
    );
    const firstLine = textOf(outcome).split("\n")[0];
    assert.equal(firstLine, "[search: mode=tests]");
    assert.equal((outcome["details"] as Details).intents, undefined, "no intents field for one intent");
  });

  test("the description advertises combined asks within the exact prompt budget", () => {
    const tool = createSearchTool(deps()) as unknown as Registered;
    assert.match(tool.description, /same anchor/i);
    assert.match(tool.description, /ONE search query/);
    assert.match(tool.description, /per-type coverage/);
    assert.match(tool.description, /anchors differ/);
    assert.match(tool.description, /direct edges only/);
    assert.equal(tool.description.includes("One call answers one question"), false);
    assert.equal(
      tool.description.includes('search({query:"which tests and calls cover refreshSession?"})'),
      false,
      "the contract's combined example is illustrative, not quoted from the description",
    );
    const snippet = tool.promptSnippet ?? "";
    assert.match(snippet, /task evidence/);
    assert.match((tool.promptGuidelines ?? []).join("\n"), /same-anchor/);
    const bytes = (value: string): number => Buffer.byteLength(value, "utf8");
    const properties = (
      JSON.parse(JSON.stringify(tool.parameters)) as { properties: Record<string, { description?: string }> }
    ).properties;
    const parameterBytes = Object.values(properties).map((property) => property.description ?? "").join("\n");
    // Exact arithmetic after the prefix diet: Stop semantics stay in the guideline, the
    // focused-read bridge moved to the description tail:
    // description 1012 + snippet 33 + guidelines 306 + parameters 480 = 1831 <= 4300
    assert.equal(bytes(tool.description), 1012);
    assert.equal(bytes(snippet), 33);
    assert.equal(bytes((tool.promptGuidelines ?? []).join("\n")), 306);
    assert.equal(bytes(parameterBytes), 480);
    assert.equal(bytes(tool.description) + bytes(snippet) + bytes((tool.promptGuidelines ?? []).join("\n")) + bytes(parameterBytes), 1831);
  });

  test("schema carries per-variable Bash equivalents; description/guidelines teach combinations, structural extras and stop rule", () => {
    const tool = createSearchTool(deps()) as unknown as Registered;
    const description = tool.description;
    const guidelines = (tool.promptGuidelines ?? []).join("\n");
    const promptText = `${description}\n${guidelines}`;
    const properties = (JSON.parse(JSON.stringify(tool.parameters)) as { properties: Record<string, { description?: string }> }).properties;
    const field = (name: string): string => properties[name]?.description ?? "";
    // Per-variable Bash equivalence lives in each schema field description (decision point).
    assert.match(field("query"), /literal.*path.*identifier|path\/glob.*identifier/i, "query: literal/path/identifier");
    assert.match(field("query"), /whole question/i, "query: whole question");
    assert.match(field("query"), /grep|find/, "query: Bash base named");
    assert.match(field("scope"), /cd .*path/, "scope: cd path base");
    assert.match(field("workdir"), /cd /, "workdir: cd other workspace/worktree");
    assert.match(field("regex"), /grep -E/, "regex = grep -E");
    assert.match(field("ignoreCase"), /grep -i/, "ignoreCase = grep -i");
    assert.match(field("context"), /grep -C\/-A\/-B/, "context = grep -C/-A/-B");
    assert.match(field("limit"), /head|-m/, "limit = head/-m cap");
    assert.match(field("offset"), /skip|paging/i, "offset = page/skip");
    assert.match(field("output_mode"), /grep -n/, "output_mode content = grep -n");
    assert.match(field("output_mode"), /grep -rl/, "output_mode files = grep -rl");
    assert.match(field("output_mode"), /grep -c/, "output_mode count = grep -c");
    assert.match(field("include"), /grep --include/, "include = grep --include");
    assert.match(field("exclude"), /grep --exclude/, "exclude = grep --exclude");
    // Description/guidelines must NOT repeat the per-variable bridge list.
    for (const flag of [/grep -E/, /grep -rl/, /grep -C/, /regex:true/, /ignoreCase:true/, /output_mode/, /files_with_matches/]) {
      assert.doesNotMatch(promptText, flag, `description/guidelines omit per-variable flag: ${String(flag)}`);
    }
    assert.doesNotMatch(promptText, /search_many/, "no removed tool name");
    assert.doesNotMatch(promptText, /Why better/i, "no literal why-better prose");
    assert.doesNotMatch(promptText, /workspace-relative refs\/hashes|scope\/symlink safety|shell noise|structured statements\/origins/, "no behind-the-scenes internals prose");
    // Mini-training: task-first workflow and focused combinations.
    assert.match(description, /start from the task/i, "teaching starts from the task");
    assert.match(description, /explain\/flow/, "explain/flow evidence is named");
    assert.match(description, /bugfix\/debug/, "bugfix/debug evidence is named");
    assert.match(description, /refactor\/impact/, "refactor/impact evidence is named");
    assert.match(description, /implement/, "implement-feature evidence is named");
    assert.match(description, /review/, "review evidence is named");
    assert.match(guidelines, /task.*evidence.*search call/i, "guidelines: task -> evidence -> exact search call(s)");
    assert.match(promptText, /who calls X, which tests cover X, what breaks if I change X/, "same-anchor combined query taught");
    assert.match(promptText, /N Bash/, "N Bash turns named as the thing replaced");
    assert.match(promptText, /grep chains/, "grep chains named");
    assert.match(promptText, /find\+cat\/sed/, "find+cat/sed named");
    assert.match(promptText, /pipelines/, "pipelines named");
    assert.match(promptText, /ONE scoped\/combined search/, "N Bash -> ONE search taught");
    assert.match(promptText, /parallel calls/, "distinct anchors run in parallel in one turn");
    assert.match(promptText, /Codemode/, "distinct anchors may batch through Codemode");
    assert.match(promptText, /outline:true/, "read outline combo taught");
    assert.match(promptText, /missing bodies/, "read only missing bodies");
    // Structural extras beyond Bash.
    assert.match(promptText, /re-export origin/, "re-export origin taught");
    assert.match(promptText, /via re-export/, "importers distinguish direct vs via re-export");
    assert.match(promptText, /verified/, "verified evidence labelled");
    assert.match(promptText, /textual-candidate/, "textual-candidate fallback labelled");
    assert.match(promptText, /static/, "tests are static candidates");
    assert.match(promptText, /impact/, "impact taught");
    assert.match(promptText, /flow/, "flow taught");
    assert.match(promptText, /related/, "related taught");
    assert.match(promptText, /total\/nextOffset|total.*nextOffset/, "total/nextOffset taught");
    assert.match(description, /what breaks if I change/, "impact phrasing is taught");
    assert.match(description, /reach/, "flow phrasing is taught");
    assert.match(description, /related context/, "related context phrasing is taught");
    assert.match(description, /direct edges only/, "direct-edges-only callers stated");
    // Bash stays for execution; search owns source discovery.
    assert.match(description, /Bash stays for builds\/tests\/git\/scripts\/running/, "bash is reserved for builds/tests/git/scripts/running");
    assert.match(guidelines, /builds, tests, git/, "guidelines reserve bash for execution");
    // Stop / coverage discipline.
    assert.match(promptText, /complete-within-scope/, "the stop condition is named");
    assert.match(promptText, /nextOffset/, "pagination uses total/nextOffset");
    assert.match(promptText, /never re-grep/, "partial results are not re-grepped");
    assert.match(promptText, /not proof of absence/, "empty/partial is not proof of absence");
  });

  test("symbol-like test or spec definition questions keep the question route", async () => {
    const tool = createSearchTool(deps()) as unknown as Registered;
    for (const query of ["where is test defined?", "where is spec defined?", "find spec"]) {
      const outcome = await tool.execute("call-symbol-test", { query }, undefined, undefined, toolContext(fixture.root));
      assert.equal((outcome["details"] as Details).mode, "question", query);
      assert.equal((outcome["structuredContent"] as ExploreResult).query, query);
      assert.equal(outcome["isError"], undefined);
    }
  });

  test('{query:"who calls refreshSession?"} returns the verified caller relationship', async () => {
    const tool = createSearchTool(deps()) as unknown as Registered;
    const outcome = await tool.execute(
      "call-1",
      { query: "who calls refreshSession?" },
      undefined,
      undefined,
      toolContext(fixture.root),
    );
    const text = textOf(outcome);
    assert.match(text, /^\[search: mode=callers\b/m, "the route is visible, distinct from adoption");
    assert.match(text, /Caller: src\/middleware\.ts:3-5 — .*→ refreshSession/, "relationship evidence");
    assert.equal((outcome["details"] as Details).mode, "callers");
    assert.equal(outcome["isError"], undefined);
  });

  test("a related query returns definition and callers under one retrieval budget", async () => {
    const structural = fakeStructural({
      search: () => evidenceResult([refreshDefinition()]),
      relationships: () => evidenceResult([refreshCaller()]),
    });
    const tool = createSearchTool(deps({ structural })) as unknown as Registered;
    const outcome = await tool.execute(
      "call-related", { query: "related context for refreshSession" }, undefined, undefined, toolContext(fixture.root),
    );
    assert.match(textOf(outcome), /^\[search: mode=related\]/m);
    assert.match(textOf(outcome), /src\/session\.ts:10-12/);
    assert.match(textOf(outcome), /Caller: src\/middleware\.ts:3-5/);
    assert.equal(structural.opens.length, 1, "do not start a fresh retrieval budget per relation");
  });

  test("a free-form question routes to question mode and keeps the raw query", async () => {
    const structural = fakeStructural({
      search: () => evidenceResult([refreshDefinition()]),
      relationships: () => evidenceResult([]),
    });
    const tool = createSearchTool(deps({ structural })) as unknown as Registered;
    const outcome = await tool.execute(
      "call-question",
      { query: "which middleware index.ts re-export a factory from a sibling ts file?" },
      undefined, undefined, toolContext(fixture.root),
    );
    const text = textOf(outcome);
    assert.match(text, /^\[search: mode=question\]/m, "a natural-language question is not labelled symbol");
    assert.equal((outcome["details"] as Details).mode, "question");
    assert.notEqual(outcome["isError"], true);
  });

  test("a quoted word routes to literal text and strips the quotes", async () => {
    const structural = fakeStructural({ search: () => evidenceResult([]) });
    const tool = createSearchTool(deps({ structural })) as unknown as Registered;

    const asText = await tool.execute(
      "call-1",
      { query: '"refreshSession"' },
      undefined,
      undefined,
      toolContext(fixture.root),
    );
    const text = textOf(asText);
    assert.match(text, /^\[search: mode=text\b/m);
    assert.match(text, /src\/session\.ts:\d+:.*refreshSession/, "literal text matches are returned for the unquoted word");
    assert.equal((asText["details"] as Details).mode, "text");
    assert.equal(structural.searches.length, 0, "quoted literal text never reaches the structural provider");
  });

  test("quoted glob punctuation is matched literally", async () => {
    await fixture.write("literal-glob.txt", "feature*flag\nrefreshSession?\n");
    const tool = createSearchTool(deps()) as unknown as Registered;
    for (const [query, hit] of [
      ['"feature*flag"', "literal-glob.txt:1: feature*flag"],
      ['"refreshSession?"', "literal-glob.txt:2: refreshSession?"],
    ]) {
      const out = await tool.execute(
        "quoted", { query }, undefined, undefined, toolContext(fixture.root),
      );
      assert.equal(textOf(out), `[search: mode=text] literal\n${hit}`);
    }
  });

  test("unquoted literal matching preserves surrounding spaces", async () => {
    await fixture.write("literal-spaces.txt", "application/json\n  application/json  \n");
    const tool = createSearchTool(deps()) as unknown as Registered;
    const out = await tool.execute(
      "padded", { query: "  application/json  ", scope: "literal-spaces.txt" },
      undefined, undefined, toolContext(fixture.root),
    );
    const hits = textOf(out).split("\n").filter((line) => line.startsWith("literal-spaces.txt:"));
    assert.deepEqual(hits, ["literal-spaces.txt:2:   application/json  "]);
  });

  for (const [name, query, hit] of [
    ["empty quote pair", '\"\"', 'quote-boundary.txt:2: const empty = \"\";'],
    ["padded quoted word", '  \"refreshSession\"  ', "quote-boundary.txt:1: refreshSession"],
    ["backtick-quoted word", "`refreshSession`", "quote-boundary.txt:1: refreshSession"],
    ["padded backtick-quoted word", "  `refreshSession`  ", "quote-boundary.txt:1: refreshSession"],
  ] as const) {
    test(`${name} matches the intended literal`, async () => {
      await fixture.write("quote-boundary.txt", 'refreshSession\nconst empty = \"\";\n');
      const tool = createSearchTool(deps()) as unknown as Registered;
      const out = await tool.execute(
        "quoted-boundary", { query, scope: "quote-boundary.txt" },
        undefined, undefined, toolContext(fixture.root),
      );
      assert.equal(textOf(out), `[search: mode=text scope=quote-boundary.txt] literal\n${hit}`);
    });
  }

  test("an explicit scope restricts the search and is preserved in the result", async () => {
    const tool = createSearchTool(deps()) as unknown as Registered;

    const scoped = await tool.execute(
      "call-1",
      { query: "application/json", scope: "src" },
      undefined,
      undefined,
      toolContext(fixture.root),
    );
    // Host matches under a scope are relative to that scope; the header states the scope.
    assert.match(textOf(scoped), /^\[search: mode=text scope=src\]/m, "the scope is stated in the route line");
    assert.match(textOf(scoped), /http\.ts:\d+:.*application\/json/, "the match inside the scope is returned");

    const outside = await tool.execute(
      "call-2",
      { query: "application/json", scope: "config" },
      undefined,
      undefined,
      toolContext(fixture.root),
    );
    const outsideText = textOf(outside);
    assert.doesNotMatch(outsideText, /src\/http\.ts:/, "a match outside the scope is not returned");
    assert.match(outsideText, /not proof of absence/i, "empty within scope is stated, not completeness");
  });

  test("native text delegation preserves a scope beginning with @", async () => {
    const tool = createSearchTool(deps()) as unknown as Registered;
    for (const query of ["application/json", "*.txt"] as const) {
      const outcome = await tool.execute(
        "call-scope", { query, scope: "@policy" }, undefined, undefined, toolContext(fixture.root),
      );
      assert.match(textOf(outcome), /^\[search: mode=(text|path) scope=@policy\]/m);
      assert.match(textOf(outcome), /\ninside\.txt\b/);
      assert.doesNotMatch(textOf(outcome), /other\.txt/);
    }
  });

  test("an absolute file query inside scope is not prefixed by that scope again", async () => {
    const tool = createSearchTool(deps()) as unknown as Registered;
    const outcome = await tool.execute(
      "call-path", { query: join(fixture.root, "src/http.ts"), scope: "src" }, undefined, undefined, toolContext(fixture.root),
    );
    assert.match(textOf(outcome), /^\[search: mode=path scope=src\]\nhttp\.ts\s*$/m);

    const sibling = await tool.execute(
      "call-sibling", { query: join(fixture.root, "@policy/inside.txt"), scope: "src" },
      undefined, undefined, toolContext(fixture.root),
    );
    assert.equal(sibling["isError"], true);
    assert.match(textOf(sibling), /Denied: path query .* is outside the search scope/);
  });

  test("workdir targets another directory or linked worktree and scope stays inside its workspace", async () => {
    await fixture.write("worktrees/wt/only.txt", "WORKDIR_MARKER only here\n");
    const targetRoot = join(fixture.root, "worktrees", "wt");
    const seen: string[] = [];
    const tool = createSearchTool(deps({
      resolveWorkspace: async (cwd: string) => {
        seen.push(cwd);
        return { status: "resolved" as const, workspace: { id: sha256(`workspace:${targetRoot}`), root: targetRoot } };
      },
    })) as unknown as Registered;

    const relative = await tool.execute(
      "call-relative-workdir",
      { query: '"WORKDIR_MARKER"', workdir: "worktrees/wt" },
      undefined,
      undefined,
      toolContext(fixture.root),
    );
    assert.equal(relative["isError"], undefined);
    assert.match(textOf(relative), /^\[search: mode=text\] literal/m);
    assert.match(textOf(relative), /only\.txt:1:.*WORKDIR_MARKER/);
    assert.equal(seen.at(-1), targetRoot, "a relative workdir resolves against the call cwd before workspace resolution");

    const absolute = await tool.execute(
      "call-absolute-workdir",
      { query: '"WORKDIR_MARKER"', workdir: targetRoot },
      undefined,
      undefined,
      toolContext(fixture.root),
    );
    assert.equal(absolute["isError"], undefined);
    assert.match(textOf(absolute), /only\.txt:1:.*WORKDIR_MARKER/);
    assert.equal(seen.at(-1), targetRoot);

    const escaped = await tool.execute(
      "call-workdir-escaped-scope",
      { query: '"WORKDIR_MARKER"', workdir: "worktrees/wt", scope: "../.." },
      undefined,
      undefined,
      toolContext(fixture.root),
    );
    assert.equal(escaped["isError"], true, "scope cannot escape the target workdir workspace");
    assert.match(textOf(escaped), /Denied:/);
  });

  test("workdir resolves fresh, not from a stale cached alias", async () => {
    // A cached alias resolution would keep pointing at the sibling after the alias is removed.
    const textResult = fakeTextual(() => evidenceResult([]));
    const structural = fakeStructural({ search: () => evidenceResult([]) });
    let freshCalls = 0;
    const tool = createSearchTool(deps({
      structural,
      textual: textResult,
      resolveWorkspace: async (_cwd: string) => ({
        status: "resolved" as const,
        workspace: { id: workspaceId(), root: join(fixture.root, "other-worktrees", "sibling") },
      }),
      resolveWorkspaceFresh: async () => {
        freshCalls += 1;
        return { status: "unresolved" as const, reason: "cwd-unresolvable", detail: "symlink alias was removed" };
      },
    })) as unknown as Registered;
    const outcome = await tool.execute(
      "call-stale-alias",
      { query: '"SHARED_TOKEN"', workdir: "alias-link" },
      undefined,
      undefined,
      toolContext(fixture.root),
    );
    assert.equal(freshCalls, 1, "explicit workdir takes the fresh resolver");
    assert.equal(outcome["isError"], true);
    assert.match(textOf(outcome), /Error: the workspace of alias-link cannot be resolved \(cwd-unresolvable\)/);
    assert.equal(textResult.searches.length, 0, "stale target is never searched");
    assert.equal(structural.opens.length, 0);
  });

  test("an unresolvable workdir reports an explicit error without touching a provider or host search", async () => {
    const structural = fakeStructural({ search: () => evidenceResult([]) });
    const textual = fakeTextual(() => evidenceResult([]));
    const tool = createSearchTool(deps({
      structural,
      textual,
      resolveWorkspace: async (cwd: string) => {
        if (cwd.endsWith("missing-worktree")) {
          return { status: "unresolved" as const, reason: "cwd-unresolvable", detail: "cannot resolve path" };
        }
        return { status: "resolved" as const, workspace: { id: workspaceId(), root: cwd } };
      },
    })) as unknown as Registered;
    const outcome = await tool.execute(
      "call-bad-workdir",
      { query: "refreshSession", workdir: "missing-worktree" },
      undefined,
      undefined,
      toolContext(fixture.root),
    );
    assert.equal(outcome["isError"], true);
    assert.match(textOf(outcome), /Error: the workspace of missing-worktree cannot be resolved \(cwd-unresolvable\)/);
    assert.equal(structural.opens.length, 0);
    assert.equal(structural.searches.length, 0);
    assert.equal(textual.searches.length, 0);
  });

  test("structural timeout and cancellation are returned, not retried as literal text", async () => {
    const structural = fakeStructural({ search: () => ({ status: "timeout", deadlineMs: 1 }) });
    const tool = createSearchTool(deps({ structural })) as unknown as Registered;
    const input = { query: "refreshSession" };
    const timed = await tool.execute("call-timeout", input, undefined, undefined, toolContext(fixture.root));
    const cancelled = await tool.execute("call-cancelled", input, AbortSignal.abort(), undefined, toolContext(fixture.root));
    assert.match(textOf(timed), /structural-timeout:1/);
    assert.equal((cancelled["structuredContent"] as ExploreResult | undefined)?.outcome, "cancelled");
    for (const result of [timed, cancelled]) {
      assert.doesNotMatch(textOf(result), /fallback=|fell back|src\/session\.ts:/);
    }
  });

  test("an unavailable structural index falls back to literal text and says so", async () => {
    const structural = fakeStructural({
      open: { status: "unavailable", detail: "codegraph missing" },
      search: () => evidenceResult([]),
    });
    const tool = createSearchTool(deps({ structural })) as unknown as Registered;

    const outcome = await tool.execute(
      "call-1",
      { query: "refreshSession" },
      undefined,
      undefined,
      toolContext(fixture.root),
    );
    const text = textOf(outcome);
    assert.match(text, /^\[search: mode=symbol\b/m);
    assert.match(text, /fell back to literal text/i, "the fallback is explicit in the result");
    assert.match(text, /src\/session\.ts:\d+:.*refreshSession/, "the fallback returns real matches");
    assert.equal((outcome["details"] as Details).mode, "symbol");
    assert.equal((outcome["details"] as Details).fallback, "text");
    assert.equal(outcome["isError"], undefined);

    const scoped = await tool.execute(
      "call-empty", { query: "noSuchItem", scope: "src" }, undefined, undefined, toolContext(fixture.root),
    );
    assert.match(textOf(scoped), /^\[search: mode=symbol scope=src\] fallback=text/m);
    assert.match(textOf(scoped), /no match within scope\/coverage; empty is not proof of absence/);
  });

  test("real relation phrasing still routes to its relation after the bare-identifier fix", async () => {
    const tool = createSearchTool(deps()) as unknown as Registered;
    for (const [query, mode] of [
      ["how does execution flow through refreshSession?", "flow"],
      ["what breaks if I change refreshSession?", "impact"],
      ["who calls refreshSession?", "callers"],
    ] as const) {
      const outcome = await tool.execute("relation-phrasing", { query }, undefined, undefined, toolContext(fixture.root));
      assert.equal((outcome["details"] as Details).mode, mode, query);
      assert.equal(outcome["isError"], undefined);
    }
  });

  test("an unavailable index does not grep a filename taken from a generic question", async () => {
    await fixture.write("fallback-anchor.txt", "see index.ts for details\nwho calls it?\nstringify(value)\nSession.refresh(input)\n");
    const structural = fakeStructural({
      open: { status: "unavailable", detail: "codegraph missing" },
      search: () => evidenceResult([]),
      relationships: () => evidenceResult([]),
    });
    const tool = createSearchTool(deps({ structural })) as unknown as Registered;

    const question = await tool.execute(
      "fallback-question",
      { query: "which middleware index.ts re-export a factory from a sibling ts file?" },
      undefined, undefined, toolContext(fixture.root),
    );
    const questionText = textOf(question);
    assert.match(questionText, /^\[search: mode=question\]/m);
    assert.match(questionText, /structural retrieval unavailable/i);
    assert.match(questionText, /no usable code anchor/i);
    assert.match(questionText, /exact identifier/i);
    assert.match(questionText, /scope|glob/i);
    assert.doesNotMatch(questionText, /fallback=text/, "no guessed-term lexical search ran");
    assert.doesNotMatch(questionText, /fallback-anchor\.txt/, "the filename index.ts was not grepped for generic hits");
    assert.equal((question["details"] as Details).fallback, undefined);
    assert.equal(question["isError"], undefined);

    const pronoun = await tool.execute(
      "fallback-pronoun",
      { query: "who calls it?" },
      undefined, undefined, toolContext(fixture.root),
    );
    const pronounText = textOf(pronoun);
    assert.match(pronounText, /^\[search: mode=callers\]/m);
    assert.match(pronounText, /no usable code anchor/i);
    assert.doesNotMatch(pronounText, /fallback-anchor\.txt/, "the whole sentence was not grepped");
    assert.equal((pronoun["details"] as Details).fallback, undefined);
  });

  test("relation fallback skips prose words and keeps the named code anchor lexical-only", async () => {
    await fixture.write("fallback-prose.txt", "we change into this subsystem\n");
    const structural = fakeStructural({
      open: { status: "unavailable", detail: "codegraph missing" },
      search: () => evidenceResult([]),
      relationships: () => evidenceResult([]),
    });
    const tool = createSearchTool(deps({ structural })) as unknown as Registered;

    const impact = await tool.execute(
      "fallback-impact-we",
      { query: "What breaks if we change refreshSession?" },
      undefined, undefined, toolContext(fixture.root),
    );
    const impactText = textOf(impact);
    assert.match(impactText, /^\[search: mode=impact\] fallback=text/m);
    assert.match(impactText, /fell back to literal text search for "refreshSession"/);
    assert.match(impactText, /lexical-only; not verified structural evidence/);
    assert.match(impactText, /src\/session\.ts:\d+:.*refreshSession/);
    assert.doesNotMatch(impactText, /fallback-prose\.txt/, "question words were not used as anchors");
    assert.equal((impact["details"] as Details).fallback, "text");

    const prose = await tool.execute(
      "fallback-prose-prose",
      { query: "Who calls into the session subsystem?" },
      undefined, undefined, toolContext(fixture.root),
    );
    const proseText = textOf(prose);
    assert.doesNotMatch(proseText, /fell back to literal text search for "into"/);
    assert.doesNotMatch(proseText, /fallback-prose\.txt/, "unrelated prose is not treated as a code anchor");
  });

  test("relation fallback skips prose words: a prose noun after skipped words and a path segment are not anchors", async () => {
    await fixture.write("fallback-prose-session.txt", "files are grouped into the session directory\n");
    await fixture.write("docs/path-note.md", "The src directory contains session code.\n");
    const structural = fakeStructural({
      open: { status: "unavailable", detail: "codegraph missing" },
      search: () => evidenceResult([]),
      relationships: () => evidenceResult([]),
    });
    const tool = createSearchTool(deps({ structural })) as unknown as Registered;
    const prose = textOf(await tool.execute(
      "prose-noun", { query: "Who calls into the session subsystem?" }, undefined, undefined, toolContext(fixture.root),
    ));
    assert.doesNotMatch(prose, /fallback-prose-session\.txt/);
    for (const query of ["Who calls src/session.ts?", "What breaks if we change src/session.ts?"]) {
      const path = textOf(await tool.execute(
        "path-segment", { query }, undefined, undefined, toolContext(fixture.root),
      ));
      assert.doesNotMatch(path, /fallback=text/, query);
      assert.doesNotMatch(path, /docs\/path-note\.md/, query);
    }
  });

  test("an unavailable index still falls back to the exact anchor a relation names", async () => {
    await fixture.write("fallback-anchor.txt", "see index.ts for details\nwho calls it?\nstringify(value)\nSession.refresh(input)\n");
    const structural = fakeStructural({
      open: { status: "unavailable", detail: "codegraph missing" },
      search: () => evidenceResult([]),
      relationships: () => evidenceResult([]),
    });
    const tool = createSearchTool(deps({ structural })) as unknown as Registered;

    for (const [query, hit] of [
      ["who calls refreshSession?", /src\/session\.ts:\d+:.*refreshSession/],
      ["who calls stringify?", /fallback-anchor\.txt:\d+: stringify\(value\)/],
      ["who calls Session.refresh?", /fallback-anchor\.txt:\d+: Session\.refresh\(input\)/],
    ] as const) {
      const outcome = await tool.execute("fallback-anchor", { query }, undefined, undefined, toolContext(fixture.root));
      const text = textOf(outcome);
      assert.match(text, /fallback=text/, query);
      assert.match(text, /fell back to literal text search/i, `${query}: lexical fallback is labelled, not verified structural evidence`);
      assert.match(text, hit, query);
      assert.equal((outcome["details"] as Details).fallback, "text", query);
      assert.equal(outcome["isError"], undefined);
    }
  });
});

describe("search delivery recording (S9-S10)", () => {
  test("a structural result showing a complete block records it with its exact-lines fingerprint", async () => {
    const delivered = createDeliveredFunctions();
    const tool = createSearchTool(deps({ delivered })) as unknown as Registered;
    const outcome = await tool.execute(
      "call-record", { query: "refreshSession" }, undefined, undefined, toolContext(fixture.root),
    );
    assert.match(textOf(outcome), /src\/session\.ts:10-12/);
    const sourceLines = (await fixture.read("src/session.ts")).split("\n");
    assert.deepEqual(delivered.lookup(fixture.root, "src/session.ts"), [
      {
        startLine: 10,
        endLine: 12,
        symbol: "refreshSession",
        fingerprint: fingerprintDeliveredLines(sourceLines.slice(9, 12)),
      },
    ]);
  });

  test("a truncated snippet records nothing", async () => {
    const lines = ["export function longThing(): number {"];
    for (let index = 2; index <= 44; index += 1) {
      lines.push(`  const step${String(index)} = ${String(index)};`);
    }
    lines.push("  return step44;", "}");
    await fixture.write("src/long.ts", `${lines.join("\n")}\n`);
    const longDefinition: Evidence = {
      id: "codegraph:src/long.ts:longThing",
      kind: "symbol",
      provenance: { provider: "codegraph", operation: "query --json", revision: "gen-1" },
      confidence: "verified",
      freshness: "current",
      refs: [refTo(workspaceId(), await fixture.hash("src/long.ts"), "src/long.ts", 1, 46, "longThing")],
      name: "longThing",
      symbolKind: "function",
    };
    const structural = fakeStructural({ search: () => evidenceResult([longDefinition]) });
    const delivered = createDeliveredFunctions();
    const tool = createSearchTool(deps({ structural, delivered })) as unknown as Registered;
    const outcome = await tool.execute(
      "call-truncated", { query: "longThing" }, undefined, undefined, toolContext(fixture.root),
    );
    assert.match(textOf(outcome), /snippet truncated/);
    assert.deepEqual(delivered.lookup(fixture.root, "src/long.ts"), []);
  });

  test("an item without a snippet records nothing", async () => {
    const delivered = createDeliveredFunctions();
    const tool = createSearchTool(deps({ delivered })) as unknown as Registered;
    const outcome = await tool.execute(
      "call-caller", { query: "who calls refreshSession?" }, undefined, undefined, toolContext(fixture.root),
    );
    assert.match(textOf(outcome), /Caller: src\/middleware\.ts:3-5/);
    assert.deepEqual(delivered.lookup(fixture.root, "src/middleware.ts"), []);
  });

  test("text and path routes record nothing", async () => {
    const delivered = createDeliveredFunctions();
    const tool = createSearchTool(deps({ delivered })) as unknown as Registered;
    await tool.execute("call-text", { query: "application/json" }, undefined, undefined, toolContext(fixture.root));
    await tool.execute("call-path", { query: "src/**/*.ts" }, undefined, undefined, toolContext(fixture.root));
    assert.deepEqual(delivered.lookup(fixture.root, "src/http.ts"), []);
    assert.deepEqual(delivered.lookup(fixture.root, "src/session.ts"), []);
  });

  test("a call nested inside a codemode script records nothing", async () => {
    const delivered = createDeliveredFunctions();
    const tool = createSearchTool(deps({ delivered })) as unknown as Registered;
    const nested = { ...(toolContext(fixture.root) as Record<string, unknown>), parentToolCallId: "parent-call" };
    await tool.execute("call-nested", { query: "refreshSession" }, undefined, undefined, nested);
    assert.deepEqual(delivered.lookup(fixture.root, "src/session.ts"), [], "a script result is not agent-visible delivery");
  });
});

describe("search tool authorization and scope safety", () => {
  test("a denied authorization stops a text call before workspace, provider and host search", async () => {
    let resolved = 0;
    let decisions = 0;
    const structural = fakeStructural({ search: () => evidenceResult([]) });
    const textual = fakeTextual(() => evidenceResult([]));
    const tool = createSearchTool({
      ...deps({
        structural,
        textual,
        resolveWorkspace: async (cwd: string) => {
          resolved += 1;
          return { status: "resolved" as const, workspace: { id: workspaceId(), root: cwd } };
        },
      }),
      authorization: () => {
        decisions += 1;
        return {
          status: "denied" as const,
          denial: { code: "authorization-unknown", reason: "the host reported no authorization for this call" },
        };
      },
    }) as unknown as Registered;

    const outcome = await tool.execute(
      "call-1",
      { query: "application/json" },
      undefined,
      undefined,
      toolContext(fixture.root),
    );
    const text = textOf(outcome);
    assert.equal(outcome["isError"], true);
    assert.match(text, /Denied: the host reported no authorization/m);
    assert.doesNotMatch(text, /src\/http\.ts:/, "no host text search ran for the denied call");
    assert.equal(decisions, 1, "the authorization is decided once per call");
    assert.equal(resolved, 0, "denial precedes workspace resolution");
    assert.equal(structural.opens.length, 0);
    assert.equal(structural.searches.length, 0);
    assert.equal(textual.searches.length, 0);
  });

  test("an active-tool snapshot that omits search denies before touching the workspace", async () => {
    let resolved = 0;
    const tool = createSearchTool({
      ...deps(),
      allowedTools: () => ["read", "grep"],
      resolveWorkspace: async (cwd) => {
        resolved += 1;
        return { status: "resolved", workspace: { id: workspaceId(), root: cwd } };
      },
    }) as unknown as Registered;
    const outcome = await tool.execute(
      "call-inactive", { query: "application/json" }, undefined, undefined, toolContext(fixture.root),
    );
    assert.equal(outcome["isError"], true);
    assert.match(textOf(outcome), /^Denied: search is not active/m);
    assert.equal(resolved, 0);
  });

  test("a scope escaping the workspace is refused before any provider is reached", async () => {
    const structural = fakeStructural({ search: () => evidenceResult([]) });
    const textual = fakeTextual(() => evidenceResult([]));
    const tool = createSearchTool(deps({ structural, textual })) as unknown as Registered;

    for (const scope of ["../outside", join(outsideDir, "secret.txt")]) {
      const outcome = await tool.execute(
        "call-1",
        { query: "refreshSession", scope },
        undefined,
        undefined,
        toolContext(fixture.root),
      );
      assert.equal(outcome["isError"], true, `scope ${scope} is refused as an error`);
      assert.match(textOf(outcome), /Denied:/, `scope ${scope} is refused as denied`);
    }
    assert.equal(structural.searches.length, 0);
    assert.equal(textual.searches.length, 0);
  });

  test("a scope that is a symlink escaping the workspace is refused", async () => {
    const structural = fakeStructural({ search: () => evidenceResult([]) });
    const tool = createSearchTool(deps({ structural })) as unknown as Registered;

    const outcome = await tool.execute(
      "call-1",
      { query: "application/json", scope: "escape-link" },
      undefined,
      undefined,
      toolContext(fixture.root),
    );
    assert.equal(outcome["isError"], true);
    assert.match(textOf(outcome), /Denied:/);
    assert.doesNotMatch(textOf(outcome), /secret\.txt/, "nothing outside the workspace was searched");
    assert.equal(structural.searches.length, 0);
  });

  test("a path query escaping the workspace is refused before any file search runs", async () => {
    const tool = createSearchTool(deps()) as unknown as Registered;

    for (const query of ["../*.txt", join(outsideDir, "*.txt")]) {
      const outcome = await tool.execute(
        "call-1",
        { query },
        undefined,
        undefined,
        toolContext(fixture.root),
      );
      assert.equal(outcome["isError"], true, `query ${query} is refused as an error`);
      assert.match(textOf(outcome), /Denied:/, `query ${query} is refused as denied`);
      assert.doesNotMatch(textOf(outcome), /secret\.txt/, "nothing outside the workspace was listed");
    }
  });

  test("an unresolvable workspace is an explicit error and reaches no provider or host search", async () => {
    const structural = fakeStructural({ search: () => evidenceResult([]) });
    const tool = createSearchTool(
      deps({
        structural,
        resolveWorkspace: async () => ({
          status: "unresolved" as const,
          reason: "cwd-unresolvable",
          detail: "gone",
        }),
      }),
    ) as unknown as Registered;

    const outcome = await tool.execute(
      "call-1",
      { query: "application/json" },
      undefined,
      undefined,
      toolContext(fixture.root),
    );
    assert.equal(outcome["isError"], true);
    assert.match(textOf(outcome), /cannot be resolved/);
    assert.doesNotMatch(textOf(outcome), /src\/http\.ts:/, "no host text search ran");
    assert.equal(structural.searches.length, 0);
  });
});

describe("search granularity options (T1 S1-S4)", () => {
  test("schema accepts bounded granularity fields and rejects out-of-range values", () => {
    assert.equal(Value.Check(SearchInputSchema, { query: "x", regex: true, ignoreCase: true, context: 5, limit: 500, offset: 3, output_mode: "count", include: ["src/**"], exclude: ["docs/**"] }), true);
    assert.equal(Value.Check(SearchInputSchema, { query: "x", limit: 0 }), false);
    assert.equal(Value.Check(SearchInputSchema, { query: "x", limit: 501 }), true, "ADR-0017: 501 is reachable");
    assert.equal(Value.Check(SearchInputSchema, { query: "x", limit: 1000 }), true, "ADR-0017: the path default 1000 is reachable");
    assert.equal(Value.Check(SearchInputSchema, { query: "x", limit: 1001 }), false);
    assert.equal(Value.Check(SearchInputSchema, { query: "x", context: 6 }), false);
    assert.equal(Value.Check(SearchInputSchema, { query: "x", context: -1 }), false);
    assert.equal(Value.Check(SearchInputSchema, { query: "x", output_mode: "json" }), false);
    assert.equal(Value.Check(SearchInputSchema, { query: "x", output_mode: "files" }), false, "Bash-aligned snake values only");
    assert.equal(Value.Check(SearchInputSchema, { query: "x", offset: -1 }), false);
    assert.equal(Value.Check(SearchInputSchema, { query: "x", offset: 10001 }), false);
    assert.equal(Value.Check(SearchInputSchema, { query: "x", format: "count" }), false, "no duplicate format alias");
    assert.equal(Value.Check(SearchInputSchema, { query: "x", include: Array.from({ length: 9 }, (_, i) => `f${String(i)}`) }), false);
    assert.equal(Value.Check(SearchInputSchema, { query: "x", include: [""] }), false);
    assert.equal(Value.Check(SearchInputSchema, { query: "x", mode: "text" }), false, "mode knob still not published");
  });

  test("ADR-0017: limit units per route, 500/501/1000 accepted, >1000 rejected, path default 1000, lower provider cap named", async () => {
    assert.equal(SEARCH_MAX_LIMIT, 1000);
    assert.equal(Value.Check(SearchInputSchema, { query: "x", content: "docs" }), false, "no content selector in production schema");
    assert.equal(Value.Check(SearchInputSchema, { query: "x", mode: "text" }), false, "no mode knob in production schema");
    // Schema accepts/rejects identically for every route shape; the route decides the unit.
    for (const query of ['"application/json"', "src/**/*.ts", "refreshSession", "who calls refreshSession?"]) {
      for (const limit of [500, 501, 1000]) {
        assert.equal(Value.Check(SearchInputSchema, { query, limit }), true, `${query} limit=${String(limit)} accepted`);
      }
      assert.equal(Value.Check(SearchInputSchema, { query, limit: 1001 }), false, `${query} limit=1001 rejected`);
      assert.equal(Value.Check(SearchInputSchema, { query, limit: 0 }), false, `${query} limit=0 rejected`);
    }
    assert.equal(validateSearchGranularity({ limit: 500 }), undefined);
    assert.equal(validateSearchGranularity({ limit: 1000 }), undefined);
    assert.match(validateSearchGranularity({ limit: 1001 }) ?? "", /"limit" must be an integer between 1 and 1000/);
    // Text route: >1000 is a named error before any provider runs; 1000 reaches the provider as maxMatches.
    const hit = (line: number): Evidence => ({
      id: `text:${String(line)}`, kind: "text-match",
      provenance: { provider: "ripgrep", operation: "rg --json", revision: hashes["src/http.ts"] ?? "" },
      confidence: "verified", freshness: "current",
      refs: [refTo(workspaceId(), hashes["src/http.ts"] ?? "", "src/http.ts", line, line)],
      mode: "literal", line, preview: "application/json",
    });
    const textual = fakeTextual(() => evidenceResult([hit(1)], ["match-limit:1 (provider cap)"]));
    const textTool = createSearchTool(deps({ textual })) as unknown as Registered;
    const rejected = await textTool.execute("adr17-text-reject", { query: '"application/json"', limit: 1001 }, undefined, undefined, toolContext(fixture.root));
    assert.equal(rejected["isError"], true, textOf(rejected));
    assert.match(textOf(rejected), /"limit" must be an integer between 1 and 1000/, textOf(rejected));
    assert.equal(textual.searches.length, 0, "rejected text limit reaches no provider");
    const accepted = await textTool.execute("adr17-text-accept", { query: '"application/json"', ignoreCase: true, limit: 1000 }, undefined, undefined, toolContext(fixture.root));
    assert.equal(accepted["isError"], undefined, textOf(accepted));
    assert.equal(textual.searches[0]?.maxMatches, 1000, "text units are matches, plumbed as maxMatches");
    assert.match(textOf(accepted), /\[search: match-limit:1 \(provider cap\)\]/, "a lower provider cap is named, not hidden behind the caller limit");
    // Path route: default 1000 and explicit 501/1000 all truncate by file/entry with a named footer.
    const manyDir = join(fixture.root, "adr17-many");
    await mkdir(manyDir, { recursive: true });
    for (let i = 0; i < 1001; i += 1) {
      await writeFile(join(manyDir, `f${String(i).padStart(4, "0")}.txt`), "x\n", "utf8");
    }
    const pathTool = createSearchTool(deps()) as unknown as Registered;
    const defaulted = await pathTool.execute("adr17-path-default", { query: "*.txt", scope: "adr17-many", output_mode: "count" }, undefined, undefined, toolContext(fixture.root));
    assert.equal(defaulted["isError"], undefined, textOf(defaulted));
    assert.match(textOf(defaulted), /count: 1001/, textOf(defaulted));
    assert.match(textOf(defaulted), /\[search: limit=1000 reached; 1 more paths omitted\]/, "path default is 1000 files/entries and its truncation is named");
    for (const limit of [501, 1000]) {
      const paged = await pathTool.execute(`adr17-path-${String(limit)}`, { query: "*.txt", scope: "adr17-many", limit }, undefined, undefined, toolContext(fixture.root));
      assert.equal(paged["isError"], undefined, textOf(paged));
      const listed = textOf(paged).split("\n").filter((l) => l.endsWith(".txt"));
      assert.equal(listed.length, limit, `path limit=${String(limit)} lists that many files`);
      assert.match(textOf(paged), new RegExp(`\\[search: limit=${String(limit)} reached;`));
    }
    // Structural route: 501/1000 slice presentation items and keep the route/coverage.
    const structuralTool = createSearchTool(deps()) as unknown as Registered;
    for (const limit of [501, 1000]) {
      const out = await structuralTool.execute(`adr17-structural-${String(limit)}`, { query: "refreshSession", limit }, undefined, undefined, toolContext(fixture.root));
      assert.equal(out["isError"], undefined, textOf(out));
      assert.equal((out["details"] as Details).mode, "symbol");
      assert.match(textOf(out), /src\/session\.ts:10-12/, "structural presentation item returned under a raised limit");
    }
  });

  test("ADR-0017: filter precedence workdir > scope > include/exclude and context dual role are published and honoured", async () => {
    const tool = createSearchTool(deps()) as unknown as Registered;
    const properties = (JSON.parse(JSON.stringify(tool.parameters)) as { properties: Record<string, { description?: string }> }).properties;
    assert.match(properties["scope"]?.description ?? "", /workdir resolves workspace.*scope.*include\/exclude intersect/i, "scope description publishes the precedence chain");
    assert.match(properties["limit"]?.description ?? "", /\(1-1000\).*matches\/files\/presentation items/i, "limit description states per-route units");
    assert.match(properties["context"]?.description ?? "", /text lines \(0-5\).*structural excerpts.*omitted\/0 unchanged/i, "context description states both roles and the omitted/0 identity");
    assert.equal("mode" in properties, false, "no production mode param");
    assert.equal("content" in properties, false, "no production content param");
    const { createRipgrepProvider } = await import("../../../../lib/providers/ripgrep.ts");
    const ripTool = createSearchTool(deps({ textual: createRipgrepProvider() as never })) as unknown as Registered;
    // include intersects scope: it cannot widen a scope to docs, and it narrows within scope.
    const widened = await ripTool.execute("adr17-prec-widen", { query: '"application/json"', scope: "src", include: ["docs/**"] }, undefined, undefined, toolContext(fixture.root));
    assert.equal(widened["isError"], undefined, textOf(widened));
    assert.doesNotMatch(textOf(widened), /http\.ts:|http\.md/, "include outside scope does not widen scope");
    assert.match(textOf(widened), /not proof of absence/i);
    const narrowed = await ripTool.execute("adr17-prec-narrow", { query: '"application/json"', scope: "src", include: ["src/**"] }, undefined, undefined, toolContext(fixture.root));
    assert.match(textOf(narrowed), /src\/http\.ts:/, "include inside scope keeps the in-scope hit");
    const excluded = await ripTool.execute("adr17-prec-exclude", { query: '"application/json"', scope: "src", exclude: ["src/http.ts"] }, undefined, undefined, toolContext(fixture.root));
    assert.doesNotMatch(textOf(excluded), /http\.ts:/, "exclude intersects inside scope");
    // workdir resolves first: scope is validated inside that workspace, never the call cwd.
    await fixture.write("worktrees/wt/only.txt", "WORKDIR_MARKER only here\n");
    const inWorkdir = await ripTool.execute("adr17-prec-workdir", { query: '"WORKDIR_MARKER"', workdir: "worktrees/wt", scope: "only.txt", ignoreCase: true }, undefined, undefined, toolContext(fixture.root));
    assert.equal(inWorkdir["isError"], undefined, textOf(inWorkdir));
    assert.match(textOf(inWorkdir), /only\.txt:1:.*WORKDIR_MARKER/, "scope applies inside the workdir workspace");
    const escaped = await ripTool.execute("adr17-prec-escape", { query: '"WORKDIR_MARKER"', workdir: "worktrees/wt", scope: "../.." }, undefined, undefined, toolContext(fixture.root));
    assert.equal(escaped["isError"], true, "scope cannot escape the workdir workspace");
  });

  test("regex is opt-in: literal default matches metachars, regex:true interprets them", async () => {
    await fixture.write("gran-regex.txt", "a+b literal\naaab regex\na-b other\n");
    const { createRipgrepProvider } = await import("../../../../lib/providers/ripgrep.ts");
    const tool = createSearchTool(deps({ textual: createRipgrepProvider() as never })) as unknown as Registered;
    const literal = await tool.execute("g1", { query: '"a+b"', scope: "gran-regex.txt" }, undefined, undefined, toolContext(fixture.root));
    assert.match(textOf(literal), /gran-regex\.txt:1: a\+b literal/);
    assert.doesNotMatch(textOf(literal), /aaab/);
    const regex = await tool.execute("g2", { query: '"a+b"', scope: "gran-regex.txt", regex: true }, undefined, undefined, toolContext(fixture.root));
    assert.equal(regex["isError"], undefined, textOf(regex));
    assert.match(textOf(regex), /gran-regex\.txt:2: aaab regex/);
    assert.doesNotMatch(textOf(regex), /a\+b literal/);
    const bad = await tool.execute("g3", { query: '"(unclosed"', scope: "gran-regex.txt", regex: true }, undefined, undefined, toolContext(fixture.root));
    assert.equal(bad["isError"], true);
    assert.match(textOf(bad), /regex.*invalid/i);
  });

  test("ignoreCase, context, limit and output_modes over the textual provider", async () => {
    await fixture.write("gran-ctx.txt", "before\nAPPLICATION/JSON here\nafter\nneedle two\nneedle three\n");
    const { createRipgrepProvider } = await import("../../../../lib/providers/ripgrep.ts");
    const tool = createSearchTool(deps({ textual: createRipgrepProvider() as never })) as unknown as Registered;
    const ci = await tool.execute("g4", { query: '"application/json"', scope: "gran-ctx.txt", ignoreCase: true, context: 1 }, undefined, undefined, toolContext(fixture.root));
    assert.equal(ci["isError"], undefined, textOf(ci));
    assert.match(textOf(ci), /gran-ctx\.txt-1- before/);
    assert.match(textOf(ci), /gran-ctx\.txt:2: APPLICATION\/JSON here/);
    assert.match(textOf(ci), /gran-ctx\.txt-3- after/);
    const cs = await tool.execute("g5", { query: '"application/json"', scope: "gran-ctx.txt", ignoreCase: false }, undefined, undefined, toolContext(fixture.root));
    assert.match(textOf(cs), /no match within scope\/coverage/);
    const limited = await tool.execute("g6", { query: '"needle"', scope: "gran-ctx.txt", limit: 1 }, undefined, undefined, toolContext(fixture.root));
    const hitLines = textOf(limited).split("\n").filter((l) => /^gran-ctx\.txt:\d+:/.test(l));
    assert.equal(hitLines.length, 1, textOf(limited));
    const files = await tool.execute("g7", { query: '"needle"', scope: "gran-ctx.txt", output_mode: "files_with_matches" }, undefined, undefined, toolContext(fixture.root));
    assert.equal(textOf(files), "[search: mode=text scope=gran-ctx.txt] literal\ngran-ctx.txt");
    const count = await tool.execute("g8", { query: '"needle"', scope: "gran-ctx.txt", output_mode: "count" }, undefined, undefined, toolContext(fixture.root));
    assert.equal(textOf(count), "[search: mode=text scope=gran-ctx.txt] literal\ngran-ctx.txt: 2");
    const emptyCount = await tool.execute("g9", { query: '"ABSENT_NEEDLE_XYZ"', scope: "gran-ctx.txt", output_mode: "count" }, undefined, undefined, toolContext(fixture.root));
    assert.match(textOf(emptyCount), /count: 0/);
  });

  test("include/exclude filter text candidates and escaping or symlink patterns are refused", async () => {
    const { createRipgrepProvider } = await import("../../../../lib/providers/ripgrep.ts");
    const tool = createSearchTool(deps({ textual: createRipgrepProvider() as never })) as unknown as Registered;
    const inc = await tool.execute("g10", { query: '"application/json"', include: ["src/**"] }, undefined, undefined, toolContext(fixture.root));
    assert.match(textOf(inc), /src\/http\.ts:/);
    assert.doesNotMatch(textOf(inc), /docs\/http\.md/);
    const exc = await tool.execute("g11", { query: '"application/json"', exclude: ["src/**", "docs/**", "@policy/**", "policy/**"], output_mode: "files_with_matches" }, undefined, undefined, toolContext(fixture.root));
    assert.doesNotMatch(textOf(exc), /^(src|docs|@policy|policy)\//m, textOf(exc));
    for (const include of [["../outside/**"], ["/etc/**"], ["escape-link/**"], ["src\\**.ts"]]) {
      const refused = await tool.execute("g12", { query: '"application/json"', include }, undefined, undefined, toolContext(fixture.root));
      assert.equal(refused["isError"], true, include.join(","));
      assert.match(textOf(refused), /include/);
    }
  });

  test("T3: explicit text controls on a structural-looking query select the text route (observed RED calls)", async () => {
    const { createRipgrepProvider } = await import("../../../../lib/providers/ripgrep.ts");
    const structural = fakeStructural({
      search: (query) => evidenceResult(query.term === "refreshSession" ? [refreshDefinition()] : []),
      relationships: (query) => evidenceResult(query.symbol === "refreshSession" ? [refreshCaller()] : []),
    });
    const tool = createSearchTool(deps({ structural, textual: createRipgrepProvider() as never })) as unknown as Registered;
    const regex = await tool.execute("t3-1", { query: "refreshSession", regex: true, scope: "src" }, undefined, undefined, toolContext(fixture.root));
    assert.equal(regex["isError"], undefined, textOf(regex));
    assert.equal((regex["details"] as Details).mode, "text");
    assert.match(textOf(regex), /^\[search: mode=text scope=src\] literal/m);
    assert.match(textOf(regex), /src\/session\.ts:\d+:.*refreshSession/, "workspace-relative hit keeps the scope prefix");
    assert.doesNotMatch(textOf(regex), /^session\.ts:/m, "scoped paths are not stripped to package-relative");
    const ctx = await tool.execute("t3-2", { query: "refreshSession", context: 1, scope: "src/session.ts" }, undefined, undefined, toolContext(fixture.root));
    assert.equal(ctx["isError"], undefined, textOf(ctx));
    assert.equal((ctx["details"] as Details).mode, "symbol", "context alone keeps the auto structural route for a bare symbol");
    assert.match(textOf(ctx), /Primary implementation: src\/session\.ts:10-12/, "structural evidence, not a text hit list");
    assert.match(textOf(ctx), /  10 \| export function refreshSession/, "the primary snippet keeps its bounded gutter");
    assert.doesNotMatch(textOf(ctx), /^src\/session\.ts:\d+:.*refreshSession/m, "not the text-route line format");
    const files = await tool.execute("t3-3", { query: "refreshSession", output_mode: "files_with_matches" }, undefined, undefined, toolContext(fixture.root));
    assert.equal(files["isError"], undefined, textOf(files));
    assert.equal((files["details"] as Details).mode, "text");
    assert.match(textOf(files), /^src\/session\.ts$/m);
    assert.doesNotMatch(textOf(files), /^session\.ts$/m);
    const question = await tool.execute("t3-4", { query: "who calls refreshSession?", context: 1 }, undefined, undefined, toolContext(fixture.root));
    assert.equal(question["isError"], undefined, textOf(question));
    assert.equal((question["details"] as Details).mode, "callers", "context alone keeps the structural callers route");
    assert.match(textOf(question), /Caller: src\/middleware\.ts:3-5/, "verified caller evidence");
    assert.match(textOf(question), /  4 \|   return refreshSession\(state\);/, "the caller excerpt shows the call line with its gutter");
    const callerItem = (question["structuredContent"] as ExploreResult).groups.flatMap((g) => g.items).find((i) => i.group === "caller");
    assert.equal(callerItem?.snippetStartLine, 2, "excerpt starts one context line before the caller range");
    assert.match(callerItem?.snippet ?? "", /return refreshSession\(state\)/);
    const pathLike = await tool.execute("t3-5", { query: "src/**/*.ts", ignoreCase: true }, undefined, undefined, toolContext(fixture.root));
    assert.equal(pathLike["isError"], undefined, textOf(pathLike));
    assert.equal((pathLike["details"] as Details).mode, "text", "a text-only option on a path-like query routes text, not a refusal");
    const included = await tool.execute("t3-6", { query: "refreshSession", include: ["src/**"] }, undefined, undefined, toolContext(fixture.root));
    assert.equal(included["isError"], undefined, textOf(included));
    assert.equal((included["details"] as Details).mode, "text");
    assert.match(textOf(included), /src\/session\.ts:/);
    const pathCtx = await tool.execute("t3-7b", { query: "src/**/*.ts", context: 2 }, undefined, undefined, toolContext(fixture.root));
    assert.equal(pathCtx["isError"], undefined, textOf(pathCtx));
    assert.equal((pathCtx["details"] as Details).mode, "text", "a path-like query with context still routes text as before");
    assert.ok(structural.searches.length > 0, "context on structural queries reaches the structural provider; the text controls above did not need it");
  });

  test("context alone expands structural excerpts; omitted and context:0 stay byte-identical", async () => {
    const testHash = await fixture.hash("tests/session.test.ts");
    const testRelation: Evidence = {
      id: "codegraph:callers:tests/session.test.ts:testRefresh",
      kind: "relation",
      provenance: { provider: "codegraph", operation: "callers --json", revision: "gen-1" },
      confidence: "inferred",
      freshness: "current",
      refs: [refTo(workspaceId(), testHash, "tests/session.test.ts", 3, 5, "testRefresh")],
      relation: "calls",
      from: "testRefresh",
      to: "refreshSession",
    };
    const structural = fakeStructural({
      search: (query) => evidenceResult(query.term === "refreshSession" ? [refreshDefinition()] : []),
      relationships: (query) => evidenceResult(query.symbol === "refreshSession" ? [refreshCaller(), testRelation] : []),
    });
    const tool = createSearchTool(deps({ structural })) as unknown as Registered;
    const omitted = await tool.execute("ctx-0", { query: "who calls refreshSession?" }, undefined, undefined, toolContext(fixture.root));
    const zero = await tool.execute("ctx-0z", { query: "who calls refreshSession?", context: 0 }, undefined, undefined, toolContext(fixture.root));
    assert.equal(textOf(zero), textOf(omitted), "context:0 is byte-identical to omitting context");
    const omittedCaller = (omitted["structuredContent"] as ExploreResult).groups.flatMap((g) => g.items).find((i) => i.group === "caller");
    assert.equal(omittedCaller?.snippet, undefined, "omitted context keeps location-only caller items");
    const widened = await tool.execute("ctx-2", { query: "who calls refreshSession?", context: 2 }, undefined, undefined, toolContext(fixture.root));
    assert.equal((widened["details"] as Details).mode, "callers");
    const caller = (widened["structuredContent"] as ExploreResult).groups.flatMap((g) => g.items).find((i) => i.group === "caller");
    assert.ok(caller, textOf(widened));
    assert.equal(caller.snippetStartLine, 1, "3-2 clamped at the file start");
    const excerptLines = (caller.snippet ?? "").replace(/\n$/, "").split("\n");
    assert.equal(excerptLines.length, 5, "range 3-5 expanded by 2 and clamped at EOF (file has 5 lines)");
    assert.match(textOf(widened), /  1 \| import \{ refreshSession, type SessionState \} from "\.\/session\.ts";/);
    assert.match(textOf(widened), /  5 \| \}/);
    const primary = (widened["structuredContent"] as ExploreResult).groups.flatMap((g) => g.items).find((i) => i.group === "primary");
    assert.equal(primary?.snippetStartLine, undefined, "primary snippets keep their shipped start line");
    assert.match(primary?.snippet ?? "", /^export function refreshSession/);
    const tests = await tool.execute("ctx-tests", { query: "which tests cover refreshSession?", context: 2 }, undefined, undefined, toolContext(fixture.root));
    assert.equal((tests["details"] as Details).mode, "tests");
    const testItem = (tests["structuredContent"] as ExploreResult).groups.flatMap((g) => g.items).find((i) => i.group === "test");
    assert.ok(testItem, textOf(tests));
    assert.equal(testItem.snippetStartLine, 1);
    assert.match(textOf(tests), /  4 \|   refreshSession\(\{ id: "a", expiresAt: 0 \}\);/, "the test-candidate excerpt shows the calling line");
    const scoped = await tool.execute("ctx-scope", { query: "refreshSession", context: 2, scope: "src/session.ts" }, undefined, undefined, toolContext(fixture.root));
    assert.equal((scoped["details"] as Details).mode, "symbol");
    assert.doesNotMatch(textOf(scoped), /Caller:|Test candidate:/, "no out-of-scope items are shown");
    assert.doesNotMatch(textOf(scoped), /return refreshSession\(state\)/, "excerpts never escape the authorized scope (the out-of-scope paths may be named unresolved)");
    assert.match(textOf(scoped), /outside-scope/, "the scope exclusion is stated, not hidden");
  });

  test("T3: limit/offset alone keep the structural route and paginate it deterministically", async () => {
    const second: Evidence = {
      id: "codegraph:src/middleware.ts:requireSession", kind: "symbol",
      provenance: { provider: "codegraph", operation: "query --json", revision: "gen-1" },
      confidence: "verified", freshness: "current",
      refs: [refTo(workspaceId(), hashes["src/middleware.ts"] ?? "", "src/middleware.ts", 3, 5, "requireSession")],
      name: "requireSession", symbolKind: "function",
    };
    const structural = fakeStructural({ search: () => evidenceResult([refreshDefinition(), second]) });
    const tool = createSearchTool(deps({ structural })) as unknown as Registered;
    const omitted = await tool.execute("t3-7", { query: "refreshSession" }, undefined, undefined, toolContext(fixture.root));
    assert.equal(omitted["isError"], undefined, textOf(omitted));
    assert.equal((omitted["structuredContent"] as ExploreResult).groups.flatMap((g) => g.items).length, 2, "omitted options keep the full structural result");
    const first = await tool.execute("t3-8", { query: "refreshSession", limit: 1 }, undefined, undefined, toolContext(fixture.root));
    assert.equal(first["isError"], undefined, textOf(first));
    assert.equal((first["details"] as Details).mode, "symbol");
    assert.equal((first["structuredContent"] as ExploreResult).groups.flatMap((g) => g.items).length, 1);
    assert.match(textOf(first), /src\/session\.ts:10-12/);
    assert.doesNotMatch(textOf(first), /src\/middleware\.ts:3-5/, "limit slices in presentation order");
    assert.match(textOf(first), /Coverage:/, "coverage/details are preserved when paginating");
    const secondPage = await tool.execute("t3-9", { query: "refreshSession", offset: 1, limit: 1 }, undefined, undefined, toolContext(fixture.root));
    assert.equal(secondPage["isError"], undefined, textOf(secondPage));
    assert.equal((secondPage["details"] as Details).mode, "symbol");
    assert.match(textOf(secondPage), /src\/middleware\.ts:3-5/);
    assert.doesNotMatch(textOf(secondPage), /src\/session\.ts:10-12/);
    const past = await tool.execute("t3-10", { query: "refreshSession", offset: 99, limit: 5 }, undefined, undefined, toolContext(fixture.root));
    assert.equal(past["isError"], undefined, textOf(past));
    assert.equal((past["details"] as Details).mode, "symbol");
    assert.match(textOf(past), /\[search: offset=99 is past the end \(2 entries\); no entries at this offset\]/);
    assert.doesNotMatch(textOf(past), /no match within scope\/coverage/, "past-end pagination is not a false empty");
    assert.match(textOf(past), /Coverage:/, "past-end keeps coverage, never a bare empty claim");
    assert.equal((past["structuredContent"] as ExploreResult).groups.flatMap((g) => g.items).length, 0);
    const question = await tool.execute("t3-11", { query: "where is refreshSession defined?", limit: 1 }, undefined, undefined, toolContext(fixture.root));
    assert.equal(question["isError"], undefined, textOf(question));
    assert.equal((question["details"] as Details).mode, "question", "limit alone keeps a question structural");
  });

  test("T3: genuine contradictions stay named errors", async () => {
    const tool = createSearchTool(deps()) as unknown as Registered;
    const contradiction = await tool.execute("t3-c1", { query: "refreshSession", context: 2, output_mode: "count" }, undefined, undefined, toolContext(fixture.root));
    assert.equal(contradiction["isError"], true);
    assert.match(textOf(contradiction), /"context" cannot be combined with output_mode "count"/);
    const invalidLimit = await tool.execute("t3-c2", { query: "refreshSession", limit: 0 }, undefined, undefined, toolContext(fixture.root));
    assert.equal(invalidLimit["isError"], true);
    assert.match(textOf(invalidLimit), /"limit" must be an integer between 1 and 1000/);
    const invalidGlob = await tool.execute("t3-c3", { query: "refreshSession", regex: true, include: ["../outside/**"] }, undefined, undefined, toolContext(fixture.root));
    assert.equal(invalidGlob["isError"], true);
    assert.match(textOf(invalidGlob), /include/);
  });

  test("T1: neutral regex/ignoreCase/context/output_mode values keep the structural route and its intents", async () => {
    const makeTool = () => {
      const structural = fakeStructural({
        search: (query) => evidenceResult(query.term === "refreshSession" ? [refreshDefinition()] : []),
        relationships: (query) => evidenceResult(query.symbol === "refreshSession" ? [refreshCaller()] : []),
      });
      const textual = fakeTextual(() => evidenceResult([]));
      return { structural, textual, tool: createSearchTool(deps({ structural, textual })) as unknown as Registered };
    };
    const withoutTokens = (value: ExploreResult): unknown => ({
      ...value,
      coverage: { ...value.coverage, estimatedTokens: 0, deadlineMs: 0 },
    });
    const query = "who calls refreshSession and which tests cover it?";
    const base = makeTool();
    const omitted = await base.tool.execute("t1-neutral-base", { query }, undefined, undefined, toolContext(fixture.root));
    assert.equal((omitted["details"] as Details).mode, "tests");
    assert.deepEqual((omitted["details"] as Details).intents, ["tests", "callers"]);
    assert.match(textOf(omitted), /^\[search: mode=tests intents=tests\+callers\]/m);
    assert.ok(base.structural.searches.length > 0 || base.structural.opens.length > 0, "omitted multi-intent reaches the structural provider");
    const neutralCases: Array<[string, Record<string, unknown>]> = [
      ["regex:false", { regex: false }],
      ["ignoreCase:false", { ignoreCase: false }],
      ["context:0", { context: 0 }],
      ["output_mode:content", { output_mode: "content" }],
      ["all together", { regex: false, ignoreCase: false, context: 0, output_mode: "content" }],
    ];
    for (const [name, extra] of neutralCases) {
      const run = makeTool();
      const out = await run.tool.execute(`t1-neutral-${name}`, { query, ...extra }, undefined, undefined, toolContext(fixture.root));
      assert.equal(out["isError"], undefined, `${name}: ${textOf(out)}`);
      assert.equal(textOf(out), textOf(omitted), `${name}: text identical to omitted`);
      assert.deepEqual(out["details"], omitted["details"], `${name}: details identical to omitted`);
      assert.deepEqual(withoutTokens(out["structuredContent"] as ExploreResult), withoutTokens(omitted["structuredContent"] as ExploreResult), `${name}: structured content identical to omitted (token/deadline estimates excluded)`);
      assert.equal(run.textual.searches.length, base.textual.searches.length, `${name}: textual provider calls identical to omitted (hybrid retrieval may consult it either way)`);
      assert.ok(run.structural.searches.length > 0 || run.structural.opens.length > 0, `${name}: structural provider reached`);
    }
    // The bare-identifier structural route behaves the same way, together and alone.
    const symbolBase = makeTool();
    const symbolOmitted = await symbolBase.tool.execute("t1-symbol-base", { query: "refreshSession" }, undefined, undefined, toolContext(fixture.root));
    assert.equal((symbolOmitted["details"] as Details).mode, "symbol");
    for (const [name, extra] of neutralCases) {
      const run = makeTool();
      const out = await run.tool.execute(`t1-symbol-${name}`, { query: "refreshSession", ...extra }, undefined, undefined, toolContext(fixture.root));
      assert.equal(textOf(out), textOf(symbolOmitted), `${name}: symbol text identical to omitted`);
      assert.deepEqual(out["details"], symbolOmitted["details"], `${name}: symbol details identical to omitted`);
      assert.equal(run.textual.searches.length, symbolBase.textual.searches.length, `${name}: symbol textual provider calls identical to omitted`);
    }
  });

  test("T1: neutral context:0 does not switch an auto-path query to text", async () => {
    const structural = fakeStructural({ search: () => evidenceResult([]) });
    const textual = fakeTextual(() => evidenceResult([]));
    const tool = createSearchTool(deps({ structural, textual })) as unknown as Registered;
    const out = await tool.execute("t1-path-ctx0", { query: "src/**/*.ts", context: 0 }, undefined, undefined, toolContext(fixture.root));
    assert.equal(out["isError"], undefined, textOf(out));
    assert.equal((out["details"] as Details).mode, "path", textOf(out));
    assert.match(textOf(out), /^\[search: mode=path\]/m);
    assert.match(textOf(out), /src\/session\.ts/);
    assert.match(textOf(out), /src\/middleware\.ts/);
    assert.equal(textual.searches.length, 0, "path route with neutral context never reaches the textual provider");
    assert.equal(structural.searches.length, 0);
  });

  test("T1 regression: path query with positive context and explicit output_mode=\"content\" stays on the path route", async () => {
    const structural = fakeStructural({ search: () => evidenceResult([]) });
    const textual = fakeTextual(() => evidenceResult([]));
    const tool = createSearchTool(deps({ structural, textual })) as unknown as Registered;
    const out = await tool.execute("t1-path-ctx1-content", { query: "src/**/*.ts", context: 1, output_mode: "content" }, undefined, undefined, toolContext(fixture.root));
    assert.equal(out["isError"], undefined, textOf(out));
    assert.equal((out["details"] as Details).mode, "path", textOf(out));
    assert.match(textOf(out), /^\[search: mode=path\]/m);
    assert.match(textOf(out), /src\/session\.ts/);
    assert.match(textOf(out), /src\/middleware\.ts/);
    assert.match(textOf(out), /src\/http\.ts/);
    assert.doesNotMatch(textOf(out), /No matches found/, "the glob is listed as paths, not searched as a literal");
    assert.equal(textual.searches.length, 0, "no textual provider call on the path route");
    assert.equal(structural.searches.length, 0);
    // Positive context alone on the same path-like query keeps its shipped text selection.
    const textOnly = await tool.execute("t1-path-ctx1-alone", { query: "src/**/*.ts", context: 1 }, undefined, undefined, toolContext(fixture.root));
    assert.equal((textOnly["details"] as Details).mode, "text", textOf(textOnly));
    // Active regex still outranks the explicit content mode on a path query.
    const active = await tool.execute("t1-path-ctx1-regex", { query: "src/**/*.ts", context: 1, output_mode: "content", regex: true }, undefined, undefined, toolContext(fixture.root));
    assert.equal((active["details"] as Details).mode, "text", textOf(active));
  });

  test("T1 PRESERVE: active overrides and already-effective text literal behavior are unchanged", async () => {
    const { createRipgrepProvider } = await import("../../../../lib/providers/ripgrep.ts");
    const makeTool = () => {
      const structural = fakeStructural({
        search: (query) => evidenceResult(query.term === "refreshSession" ? [refreshDefinition()] : []),
        relationships: (query) => evidenceResult(query.symbol === "refreshSession" ? [refreshCaller()] : []),
      });
      const textual = fakeTextual(() => evidenceResult([]));
      return { structural, textual, tool: createSearchTool(deps({ structural, textual })) as unknown as Registered };
    };
    // Active values still select text on a structural-looking query.
    for (const [extra, pattern] of [
      [{ regex: true }, /^\[search: mode=text/],
      [{ ignoreCase: true }, /^\[search: mode=text/],
      [{ output_mode: "count" }, /^\[search: mode=text/],
      [{ output_mode: "files_with_matches" }, /^\[search: mode=text/],
    ] as const) {
      const run = makeTool();
      const out = await run.tool.execute("t1-active", { query: "refreshSession", ...extra }, undefined, undefined, toolContext(fixture.root));
      assert.equal((out["details"] as Details).mode, "text", `${JSON.stringify(extra)}: ${textOf(out)}`);
      assert.match(textOf(out), pattern);
    }
    const ripTool = createSearchTool(deps({ textual: createRipgrepProvider() as never })) as unknown as Registered;
    // Active output modes keep the path route on a path query.
    const pathCount = await ripTool.execute("t1-preserve-path-count", { query: "src/**/*.ts", output_mode: "count" }, undefined, undefined, toolContext(fixture.root));
    assert.equal((pathCount["details"] as Details).mode, "path", textOf(pathCount));
    assert.match(textOf(pathCount), /count: [1-9]\d*$/m);
    // Positive context still expands structural excerpts.
    const ctxRun = makeTool();
    const ctx = await ctxRun.tool.execute("t1-preserve-ctx", { query: "who calls refreshSession?", context: 1 }, undefined, undefined, toolContext(fixture.root));
    assert.equal((ctx["details"] as Details).mode, "callers", textOf(ctx));
    assert.match(textOf(ctx), /Caller: src\/middleware\.ts:3-5/);
    // On an already-effective text route, explicit regex:false stays literal (provider mode literal).
    const litRun = makeTool();
    const lit = await litRun.tool.execute("t1-preserve-literal", { query: '"application/json"', scope: "gran-ctx.txt", regex: false }, undefined, undefined, toolContext(fixture.root));
    assert.equal((lit["details"] as Details).mode, "text", textOf(lit));
    assert.equal(litRun.textual.searches[0]?.mode, "literal", "explicit regex:false on the text route is passed to the provider as literal, not dropped");
    assert.equal(litRun.textual.searches[0]?.pattern, "application/json");
    const litCtx = await ripTool.execute("t1-preserve-literal-real", { query: '"application/json"', scope: "gran-ctx.txt", regex: false }, undefined, undefined, toolContext(fixture.root));
    assert.equal((litCtx["details"] as Details).mode, "text", textOf(litCtx));
    assert.match(textOf(litCtx), /no match within scope\/coverage/, "case-sensitive literal default: gran-ctx.txt only carries the uppercase form");
    // A neutral value beside an active selector does not neutralize the active selector.
    const mixed = await ripTool.execute("t1-preserve-mixed", { query: '"needle"', scope: "gran-ctx.txt", regex: false, ignoreCase: true, context: 1 }, undefined, undefined, toolContext(fixture.root));
    assert.equal(mixed["isError"], undefined, textOf(mixed));
    assert.equal((mixed["details"] as Details).mode, "text");
    assert.match(textOf(mixed), /gran-ctx\.txt:4: needle two/);
  });

  test("path route supports files/count/limit/include/exclude with bounded walker", async () => {
    const tool = createSearchTool(deps()) as unknown as Registered;
    const count = await tool.execute("g15", { query: "src/**/*.ts", output_mode: "count" }, undefined, undefined, toolContext(fixture.root));
    assert.match(textOf(count), /count: [1-9]\d*$/m, textOf(count));
    const limited = await tool.execute("g16", { query: "src/**/*.ts", limit: 1 }, undefined, undefined, toolContext(fixture.root));
    const lines = textOf(limited).split("\n").filter((l) => l.endsWith(".ts"));
    assert.equal(lines.length, 1, textOf(limited));
    const filtered = await tool.execute("g17", { query: "src/**/*.ts", exclude: ["src/session.ts"] }, undefined, undefined, toolContext(fixture.root));
    assert.doesNotMatch(textOf(filtered), /session\.ts/);
    assert.match(textOf(filtered), /middleware\.ts/);
  });

  test("options route names textual-provider unavailability instead of empty proof", async () => {
    const structural = fakeStructural({ search: () => evidenceResult([]) });
    const custom = {
      ...deps({ structural }),
      providers: () => ({ structural }),
    } as SearchToolDeps;
    const tool = createSearchTool(custom) as unknown as Registered;
    const out = await tool.execute("g18", { query: '"application/json"', regex: true }, undefined, undefined, toolContext(fixture.root));
    assert.equal(out["isError"], true);
    assert.match(textOf(out), /textual provider.*unavailable|unavailable.*textual provider/i);
    const plain = await tool.execute("g19", { query: '"application/json"' }, undefined, undefined, toolContext(fixture.root));
    assert.equal(plain["isError"], undefined, "omitting options keeps the host literal route");
    assert.match(textOf(plain), /application\/json/);
  });

  test("context coalesces overlapping windows and keeps match markers in numeric line order", async () => {
    const path = "gran-overlap.txt";
    const lines = Array.from({ length: 12 }, (_, i) => `line ${String(i + 1)}`);
    lines[8] = "needle nine";
    lines[9] = "needle ten";
    await fixture.write(path, lines.join("\n"));
    const hash = await fixture.hash(path);
    const hits = [10, 9, 10].map((line): Evidence => ({
      id: `text:${String(line)}`,
      kind: "text-match",
      provenance: { provider: "ripgrep", operation: "rg --json", revision: hash },
      confidence: "verified",
      freshness: "current",
      refs: [refTo(workspaceId(), hash, path, line, line)],
      mode: "literal",
      line,
      preview: lines[line - 1] ?? "",
    }));
    const textual = fakeTextual(() => evidenceResult(hits, ["match-limit:3"]));
    const tool = createSearchTool(deps({ textual })) as unknown as Registered;
    const outcome = await tool.execute(
      "context-overlap", { query: '"needle"', scope: path, context: 1, offset: 1, limit: 2 },
      undefined, undefined, toolContext(fixture.root),
    );

    assert.equal(outcome["isError"], undefined, textOf(outcome));
    assert.deepEqual(textual.searches, [{ pattern: "needle", mode: "literal", paths: [path], maxMatches: 3 }]);
    assert.deepEqual(textOf(outcome).split("\n").slice(1), [
      `${path}-9- needle nine`,
      `${path}:10: needle ten`,
      `${path}-11- line 11`,
      "[search: match-limit:3]",
    ]);

    const both = await tool.execute(
      "context-both", { query: '"needle"', scope: path, context: 1 },
      undefined, undefined, toolContext(fixture.root),
    );
    assert.equal(both["isError"], undefined, textOf(both));
    assert.deepEqual(textOf(both).split("\n").slice(1), [
      `${path}-8- line 8`,
      `${path}:9: needle nine`,
      `${path}:10: needle ten`,
      `${path}-11- line 11`,
      "[search: match-limit:3]",
    ]);
  });

  test("cancellation while the textual provider responds takes precedence over an empty result", async () => {
    const controller = new AbortController();
    const textual = fakeTextual(() => {
      controller.abort();
      return { status: "no-matches", value: { items: [], completeness: "complete-within-scope", unresolved: [], limits: [] } };
    });
    const tool = createSearchTool(deps({ textual })) as unknown as Registered;
    const result = await tool.execute(
      "text-cancel", { query: '"needle"', output_mode: "count" },
      controller.signal, undefined, toolContext(fixture.root),
    );

    assert.equal(textual.searches.length, 1);
    assert.equal(result["isError"], true);
    assert.match(textOf(result), /textual search cancelled/);
    assert.doesNotMatch(textOf(result), /count: 0|No matches found/);
  });

  test("offset+limit paginate content/files_with_matches/count; past end is an explicit notice", async () => {
    const { createRipgrepProvider } = await import("../../../../lib/providers/ripgrep.ts");
    const tool = createSearchTool(deps({ textual: createRipgrepProvider() as never })) as unknown as Registered;
    const page2 = await tool.execute("g20", { query: '"needle"', scope: "gran-ctx.txt", offset: 1, limit: 1 }, undefined, undefined, toolContext(fixture.root));
    assert.equal(page2["isError"], undefined, textOf(page2));
    assert.match(textOf(page2), /gran-ctx\.txt:5: needle three/);
    assert.doesNotMatch(textOf(page2), /needle two/);
    const past = await tool.execute("g21", { query: '"needle"', scope: "gran-ctx.txt", offset: 99, limit: 5 }, undefined, undefined, toolContext(fixture.root));
    assert.match(textOf(past), /offset=99 is past the end \(2 matches\); no entries at this offset/);
    assert.doesNotMatch(textOf(past), /no match within scope\/coverage/, "past-end offset is not a false empty");
    const filesPast = await tool.execute("g22", { query: '"needle"', scope: "gran-ctx.txt", output_mode: "files_with_matches", offset: 1 }, undefined, undefined, toolContext(fixture.root));
    assert.match(textOf(filesPast), /offset=1 is past the end \(1 file\); no entries at this offset/);
    const countPast = await tool.execute("g23", { query: '"needle"', scope: "gran-ctx.txt", output_mode: "count", offset: 1 }, undefined, undefined, toolContext(fixture.root));
    assert.match(textOf(countPast), /no entries at this offset/);
  });

  test("path route offset paginates files and past-end is explicit", async () => {
    const tool = createSearchTool(deps()) as unknown as Registered;
    const past = await tool.execute("g24", { query: "src/**/*.ts", offset: 9999 }, undefined, undefined, toolContext(fixture.root));
    assert.match(textOf(past), /offset=9999 is past the end \([1-9]\d* files\); no entries at this offset/, textOf(past));
  });

  test("schema descriptions carry Bash equivalents for the new options; description/guidelines omit the per-variable list", () => {
    const tool = createSearchTool(deps()) as unknown as Registered;
    const properties = (JSON.parse(JSON.stringify(tool.parameters)) as { properties: Record<string, { description?: string }> }).properties;
    const field = (name: string): string => properties[name]?.description ?? "";
    assert.match(field("regex"), /grep -E/);
    assert.match(field("ignoreCase"), /grep -i/);
    assert.match(field("context"), /grep -C\/.*-A\/.*-B/);
    assert.match(field("output_mode"), /grep -n/);
    assert.match(field("output_mode"), /grep -rl/);
    assert.match(field("output_mode"), /grep -c/);
    assert.match(field("include"), /grep --include/);
    assert.match(field("exclude"), /grep --exclude/);
    assert.doesNotMatch(tool.description, /output_mode|files_with_matches|grep -E|grep -rl/);
    assert.doesNotMatch((tool.promptGuidelines ?? []).join("\n"), /output_mode|files_with_matches|grep -E|grep -rl/);
  });

  test("verifier: scoped structural fallback paginates bracket-leading filenames and keeps the scope prefix", async () => {
    await fixture.write("packages/core/[entry].ts", "export const entryNeedle = 'refreshSessionEntry';\n");
    await fixture.write("packages/core/z.ts", "export const zNeedle = 'refreshSessionZed';\n");
    const structural = fakeStructural({
      open: { status: "unavailable", detail: "codegraph missing" },
      search: () => evidenceResult([]),
      relationships: () => evidenceResult([]),
    });
    const tool = createSearchTool(deps({ structural })) as unknown as Registered;
    const base = { query: "refreshSession", scope: "packages/core" };
    const page1 = await tool.execute("v-fb-1", { ...base, limit: 1 }, undefined, undefined, toolContext(fixture.root));
    assert.equal(page1["isError"], undefined, textOf(page1));
    const rows1 = textOf(page1).split("\n").filter((l) => !l.startsWith("[search") && /:\d+: /.test(l));
    assert.equal(rows1.length, 1, `limit:1 returns exactly one fallback row:\n${textOf(page1)}`);
    assert.match(rows1[0] ?? "", /^packages\/core\//, "scoped fallback row keeps the workspace prefix");
    // Host traversal order across files is not promised, so cross-page disjointness is not
    // asserted; a wide page proves both bracket-leading and plain rows survive with prefix.
    const wide = await tool.execute("v-fb-2", { ...base, limit: 10 }, undefined, undefined, toolContext(fixture.root));
    const wideRows = textOf(wide).split("\n").filter((l) => !l.startsWith("[search") && /:\d+: /.test(l));
    assert.equal(wideRows.length, 2, textOf(wide));
    assert.deepEqual(new Set(wideRows.map((l) => l.split(":")[0])), new Set(["packages/core/[entry].ts", "packages/core/z.ts"]));
    const past = await tool.execute("v-fb-3", { ...base, offset: 2, limit: 1 }, undefined, undefined, toolContext(fixture.root));
    assert.match(textOf(past), /offset=2 is past the end \(2 matches\); no entries at this offset/, textOf(past));
    const omitted = await tool.execute("v-fb-4", base, undefined, undefined, toolContext(fixture.root));
    assert.match(textOf(omitted), /^\[entry\]\.ts:\d+:/m, "omitted options keep the shipped host baseline byte-identical");
    assert.match(textOf(omitted), /^z\.ts:\d+:/m);
  });

  test("verifier: capped structural fallback never claims an exact past-end offset", async () => {
    await fixture.write("packages/cap/many.txt", Array.from({ length: 105 }, (_, i) => `refreshSession cap line ${String(i + 1)}`).join("\n") + "\n");
    const structural = fakeStructural({
      open: { status: "unavailable", detail: "codegraph missing" },
      search: () => evidenceResult([]),
      relationships: () => evidenceResult([]),
    });
    const tool = createSearchTool(deps({ structural })) as unknown as Registered;
    const base = { query: "refreshSession", scope: "packages/cap" };
    const beyond = await tool.execute("v-cap-1", { ...base, offset: 104, limit: 1 }, undefined, undefined, toolContext(fixture.root));
    assert.equal(beyond["isError"], undefined, textOf(beyond));
    assert.doesNotMatch(textOf(beyond), /offset=104 is past the end/, "a capped host fallback cannot prove the exact total");
    assert.match(textOf(beyond), /100 matches limit reached/, "the host cap footer is surfaced");
    assert.match(textOf(beyond), /unresolved/, textOf(beyond));
    const first = await tool.execute("v-cap-2", { ...base, limit: 1 }, undefined, undefined, toolContext(fixture.root));
    const matchRows = textOf(first).split("\n").filter((l) => /^packages\/cap\/many\.txt:\d+:/.test(l));
    assert.equal(matchRows.length, 1, textOf(first));
    assert.match(textOf(first), /100 matches limit reached/, "cap footer survives a within-window page");
    const line100 = await tool.execute("v-cap-3", { ...base, offset: 99, limit: 1 }, undefined, undefined, toolContext(fixture.root));
    assert.match(textOf(line100), /packages\/cap\/many\.txt:100: refreshSession cap line 100/);
  });

  test("T3: scoped fallback prefixes a nested path even when it starts with the scope", async () => {
    await fixture.write("packages/repeat/match.ts", "unrelated sibling\n");
    await fixture.write("packages/repeat/packages/repeat/match.ts", "refreshSession nested\n");
    const structural = fakeStructural({
      open: { status: "unavailable", detail: "codegraph missing" },
      search: () => evidenceResult([]),
      relationships: () => evidenceResult([]),
    });
    const tool = createSearchTool(deps({ structural })) as unknown as Registered;
    const out = await tool.execute("t3-nested-1", { query: "refreshSession", scope: "packages/repeat", limit: 1 }, undefined, undefined, toolContext(fixture.root));
    assert.equal(out["isError"], undefined, textOf(out));
    assert.match(textOf(out), /^packages\/repeat\/packages\/repeat\/match\.ts:1: refreshSession nested$/m, textOf(out));
  });

  test("T3: scoped fallback pages are stable across real host invocations", async () => {
    await fixture.write("packages/stable/[entry].ts", "export const stableEntry = 'refreshSession';\n");
    await fixture.write("packages/stable/z.ts", "export const stableZed = 'refreshSession';\n");
    const structural = fakeStructural({
      open: { status: "unavailable", detail: "codegraph missing" },
      search: () => evidenceResult([]),
      relationships: () => evidenceResult([]),
    });
    const tool = createSearchTool(deps({ structural })) as unknown as Registered;
    let call = 0;
    const page = async (offset: number): Promise<string> => {
      call += 1;
      const out = await tool.execute(`t3-stable-${String(call)}`, { query: "refreshSession", scope: "packages/stable", offset, limit: 1 }, undefined, undefined, toolContext(fixture.root));
      assert.equal(out["isError"], undefined, textOf(out));
      const rows = textOf(out).split("\n").filter((l) => /^packages\/stable\/.+:\d+: /.test(l));
      assert.equal(rows.length, 1, textOf(out));
      return rows[0] ?? "";
    };
    const firstPage0 = await page(0);
    const firstPage1 = await page(1);
    assert.notEqual(firstPage0, firstPage1, "pages 0 and 1 are distinct rows");
    assert.deepEqual(
      new Set([firstPage0.split(":")[0], firstPage1.split(":")[0]]),
      new Set(["packages/stable/[entry].ts", "packages/stable/z.ts"]),
      "both pages carry workspace-relative paths",
    );
    for (let i = 0; i < 24; i += 1) {
      assert.equal(await page(0), firstPage0, `repeated page(0) call ${String(i + 1)} differs`);
      assert.equal(await page(1), firstPage1, `repeated page(1) call ${String(i + 1)} differs`);
    }
  });

  test("scoped fallback distinguishes match rows from host notices", async () => {
    const structural = fakeStructural({
      open: { status: "unavailable", detail: "codegraph missing" },
    });
    const tool = createSearchTool(deps({ structural })) as unknown as Registered;
    const cases = [
      ["packages/notice-row", "[entry].ts", "refreshSession [limit reached]"],
      ["packages/empty-row", "no matches.ts", "refreshSession fixture"],
    ] as const;
    for (const [scope, file, source] of cases) {
      await fixture.write(`${scope}/${file}`, `${source}\n`);
      const args = { query: "refreshSession", scope, limit: 1 };
      const first = await tool.execute(`${scope}-first`, args, undefined, undefined, toolContext(fixture.root));
      assert.equal(first["isError"], undefined, textOf(first));
      assert.ok(textOf(first).split("\n").includes(`${scope}/${file}:1: ${source}`), textOf(first));
      const past = await tool.execute(`${scope}-past`, { ...args, offset: 1 }, undefined, undefined, toolContext(fixture.root));
      assert.equal(past["isError"], undefined, textOf(past));
      assert.equal(textOf(past).split("\n").at(-2), "[search: offset=1 is past the end (1 match); no entries at this offset]");
      assert.match(textOf(past).split("\n").at(-1) ?? "", /^Stop: partial \u2014 fallback/, textOf(past));
    }
  });

  test("T3: a scoped fallback row is not an empty notice after prefix restoration", async () => {
    await fixture.write("no files here/ordinary.ts", "refreshSession scoped prefix\n");
    const structural = fakeStructural({
      open: { status: "unavailable", detail: "codegraph missing" },
      search: () => evidenceResult([]),
      relationships: () => evidenceResult([]),
    });
    const tool = createSearchTool(deps({ structural })) as unknown as Registered;
    const out = await tool.execute(
      "t3-scope-empty-note",
      { query: "refreshSession", scope: "no files here", limit: 1 },
      undefined, undefined, toolContext(fixture.root),
    );
    assert.equal(out["isError"], undefined, textOf(out));
    assert.match(textOf(out), /^no files here\/ordinary\.ts:1: refreshSession scoped prefix$/m);
    assert.doesNotMatch(textOf(out), /\[search: no match within scope\/coverage; empty is not proof of absence\]/);
  });

  test("T3: paginated fallback keeps the empty note only for a genuine host-empty response", async () => {
    await fixture.write("packages/zero-note/empty.ts", "");
    const structural = fakeStructural({
      open: { status: "unavailable", detail: "codegraph missing" },
      search: () => evidenceResult([]),
      relationships: () => evidenceResult([]),
    });
    const tool = createSearchTool(deps({ structural })) as unknown as Registered;
    const zeroByte = await tool.execute(
      "t3-zero-note",
      { query: "refreshSession", scope: "packages/zero-note", limit: 1 },
      undefined, undefined, toolContext(fixture.root),
    );
    assert.equal(zeroByte["isError"], undefined, textOf(zeroByte));
    assert.match(textOf(zeroByte), /^No matches found$/m, textOf(zeroByte));
    assert.match(textOf(zeroByte), /\[search: no match within scope\/coverage; empty is not proof of absence\]/);
    const past = await tool.execute(
      "t3-zero-past",
      { query: "refreshSession", scope: "packages/zero-note", offset: 1, limit: 1 },
      undefined, undefined, toolContext(fixture.root),
    );
    assert.equal(past["isError"], undefined, textOf(past));
    assert.match(textOf(past), /offset=1 is past the end \(0 matches\); no entries at this offset/, textOf(past));
    assert.doesNotMatch(textOf(past), /\[search: no match within scope\/coverage; empty is not proof of absence\]/);
  });

  test("literal regex-looking empty query hints regex:true without changing literal semantics", async () => {
    await fixture.write("packages/regex-hint/sample.ts", "res.links = function (links) { return links; };\n");
    const tool = createSearchTool(deps({ structural: fakeStructural({ open: { status: "unavailable", detail: "none" } }) })) as unknown as Registered;
    const literal = await tool.execute(
      "regex-hint-literal",
      { query: "res\\.|proto\\.", scope: "packages/regex-hint" },
      undefined,
      undefined,
      toolContext(fixture.root),
    );
    assert.equal(literal["isError"], undefined, textOf(literal));
    assert.match(textOf(literal), /No matches found/, textOf(literal));
    assert.match(textOf(literal), /pass regex:true/, textOf(literal));
    const regex = await tool.execute(
      "regex-hint-regex",
      { query: "res\\.|proto\\.", regex: true, scope: "packages/regex-hint" },
      undefined,
      undefined,
      toolContext(fixture.root),
    );
    assert.equal(regex["isError"], undefined, textOf(regex));
    assert.doesNotMatch(textOf(regex), /pass regex:true/, textOf(regex));
  });

  test("sorts fallback pages by the full path of timestamped filenames", async () => {
    const scope = "exports";
    const names = ["2026-12-20T10-notes.txt", "2026-12-20T10:30:00Z.txt"];
    for (const name of names) {
      await fixture.write(`${scope}/${name}`, "refreshSession export\n");
    }
    const structural = fakeStructural({
      open: { status: "unavailable", detail: "synthetic missing index" },
    });
    const tool = createSearchTool(deps({ structural })) as unknown as Registered;
    for (const [offset, name] of names.entries()) {
      const result = await tool.execute(
        `timestamp-page-${offset}`,
        { query: "refreshSession", scope, limit: 1, offset },
        undefined, undefined, toolContext(fixture.root),
      );
      assert.equal(result["isError"], undefined, textOf(result));
      assert.deepEqual(
        textOf(result).split("\n").filter((line) => line.startsWith(`${scope}/`)),
        [`${scope}/${name}:1: refreshSession export`],
      );
    }
  });

  test("verifier: option-route walker returns workspace-relative scoped paths; omitted route baseline unchanged", async () => {
    const tool = createSearchTool(deps()) as unknown as Registered;
    const filtered = await tool.execute("v-walk-1", { query: "*.ts", scope: "packages/core", output_mode: "files_with_matches", exclude: ["z.ts"] }, undefined, undefined, toolContext(fixture.root));
    assert.equal(filtered["isError"], undefined, textOf(filtered));
    assert.match(textOf(filtered), /^packages\/core\/\[entry\]\.ts$/m, "option route keeps the workspace prefix");
    assert.doesNotMatch(textOf(filtered), /^\[entry\]\.ts$/m);
    assert.doesNotMatch(textOf(filtered), /z\.ts/);
    const counted = await tool.execute("v-walk-2", { query: "*.ts", scope: "packages/core", output_mode: "count", exclude: ["z.ts"] }, undefined, undefined, toolContext(fixture.root));
    assert.match(textOf(counted), /count: 1$/m, textOf(counted));
    const page2 = await tool.execute("v-walk-3", { query: "*.ts", scope: "packages/core", offset: 1, limit: 1 }, undefined, undefined, toolContext(fixture.root));
    assert.match(textOf(page2), /^packages\/core\/z\.ts$/m, textOf(page2));
    assert.doesNotMatch(textOf(page2), /^z\.ts$/m);
    const omitted = await tool.execute("v-walk-4", { query: "*.ts", scope: "packages/core" }, undefined, undefined, toolContext(fixture.root));
    assert.match(textOf(omitted), /^\[entry\]\.ts$/m, "omitted options keep the shipped scoped host baseline");
    assert.match(textOf(omitted), /^z\.ts$/m);
  });

  test("option-backed walker respects root/nested .gitignore (negation, dir-only, anchored, unsupported named)", async () => {
    // Pure matcher pins: last rule wins, dir-only never matches a file of that name,
    // anchored patterns match only from their .gitignore's directory.
    const root = parseGitignore("*.log\n!important.log\nbuild/\n/root-only.txt\n", "");
    assert.deepEqual(root.unsupported, []);
    assert.equal(gitignoreMatches(root.rules, "a/x.log", false), true);
    assert.equal(gitignoreMatches(root.rules, "a/important.log", false), false);
    assert.equal(gitignoreMatches(root.rules, "build", false), false, "dir-only does not match a file");
    assert.equal(gitignoreMatches(root.rules, "build/out.txt", false), true, "dir pattern excludes beneath");
    assert.equal(gitignoreMatches(root.rules, "root-only.txt", false), true);
    assert.equal(gitignoreMatches(root.rules, "a/root-only.txt", false), false);
    const nested = parseGitignore("nested-ignored.txt\n", "parity/sub");
    assert.equal(gitignoreMatches(nested.rules, "parity/sub/nested-ignored.txt", false), true);
    assert.equal(gitignoreMatches(nested.rules, "parity/nested-ignored.txt", false), false);
    const unsupported = parseGitignore("a**b.txt\n", "");
    assert.deepEqual(unsupported.unsupported, ["a**b.txt"]);
    assert.equal(gitignoreMatches(unsupported.rules, "axxb.txt", false), false, "unsupported never excludes");

    const tmpRoot = await mkdtemp(join(tmpdir(), "search-walker-ignore-"));
    try {
      const write = async (rel: string): Promise<void> => {
        const target = join(tmpRoot, rel);
        await mkdir(join(target, ".."), { recursive: true });
        await writeFile(target, "x\n", "utf8");
      };
      await write(".gitignore");
      await writeFile(join(tmpRoot, ".gitignore"), "*.log\n!keep.log\nbuild/\n", "utf8");
      await write("sub/.gitignore");
      await writeFile(join(tmpRoot, "sub/.gitignore"), "nested-ignored.txt\nweird**name.txt\n", "utf8");
      for (const rel of ["a.log", "keep.log", "kept.txt", "build/out.txt", "sub/nested-ignored.txt", "sub/kept.txt", "sub/weirdxxname.txt", ".hidden.txt"]) await write(rel);
      const tool = createSearchTool(deps()) as unknown as Registered;
      const glob = await tool.execute("w-ign-1", { query: "**/*.txt", limit: 50 }, undefined, undefined, toolContext(tmpRoot));
      const globLines = textOf(glob).split("\n");
      assert.equal(glob["isError"], undefined, textOf(glob));
      assert.ok(!globLines.includes("sub/nested-ignored.txt"), textOf(glob));
      assert.ok(!globLines.includes("build/out.txt"), textOf(glob));
      assert.ok(globLines.includes("sub/kept.txt") && globLines.includes("kept.txt"), textOf(glob));
      assert.ok(globLines.includes(".hidden.txt"), "dotfiles stay included");
      assert.match(textOf(glob), /unsupported \.gitignore pattern\(s\) not applied: weird\*\*name\.txt/, textOf(glob));
      const logs = await tool.execute("w-ign-2", { query: "*.log", limit: 50 }, undefined, undefined, toolContext(tmpRoot));
      const logLines = textOf(logs).split("\n");
      assert.ok(!logLines.includes("a.log"), textOf(logs));
      assert.ok(logLines.includes("keep.log"), "negation re-includes", );
      const counted = await tool.execute("w-ign-3", { query: "**/*.txt", output_mode: "count" }, undefined, undefined, toolContext(tmpRoot));
      assert.match(textOf(counted), /count: \d+/, textOf(counted));
      assert.doesNotMatch(textOf(counted), /nested-ignored/);
    } finally {
      await rm(tmpRoot, { recursive: true, force: true });
    }
  });

  test("structuralUnavailable is role-based: a cie-named answered report is available, an unsupported one is not", () => {
    // Retrieval reports the structural role under the provider's own name (cie for the
    // native provider, codegraph by default), so availability keys on role+status, never name.
    const resultWith = (status: string): ExploreResult =>
      ({
        outcome: "found",
        query: "refreshSession",
        intent: { shape: "definition", mode: "structural" },
        groups: [],
        coverage: {
          completeness: "complete-within-scope",
          unresolved: [],
          limits: [],
          providers: [{ name: "cie", role: "structural", status }],
          estimatedTokens: 0,
          truncated: false,
          deadlineMs: 1_000,
        },
        truncated: false,
        estimatedTokens: 0,
      }) as ExploreResult;
    assert.equal(structuralUnavailable(resultWith("answered")), false);
    assert.equal(structuralUnavailable(resultWith("no-matches")), false);
    assert.equal(structuralUnavailable(resultWith("unsupported")), true);
    assert.equal(structuralUnavailable(resultWith("unavailable")), true);
    assert.equal(structuralUnavailable(resultWith("failed")), true);
  });
});

describe("search with the real CIE provider (providers.structural=cie composition)", () => {
  async function cieTool(withCodegraphFallback = false): Promise<{ tool: Registered; root: string; cleanup: () => Promise<void> }> {
    const root = await mkdtemp(join(tmpdir(), "search-cie-e2e-"));
    const write = async (rel: string, content: string): Promise<void> => {
      const target = join(root, rel);
      await mkdir(join(target, ".."), { recursive: true });
      await writeFile(target, content, "utf8");
    };
    await write("package.json", JSON.stringify({ name: "demo", type: "module" }));
    await write("README.md", "# demo needle-text-here\n");
    await write("docs/notes.txt", "needle-text-here in notes\n");
    await write("tsconfig.json", JSON.stringify({ compilerOptions: { strict: true } }));
    await write("src/stringify.ts", [
      "export interface StringifyOptions { pretty?: boolean }",
      "export function stringify(value: unknown, options?: StringifyOptions): string {",
      "  return JSON.stringify(value);",
      "}",
      "export function encodePayload(value: unknown): string {",
      "  return stringify(value);",
      "}",
      "",
    ].join("\n"));
    await write("src/barrel.ts", 'export { stringify } from "./stringify.ts";\n');
    await write("src/consumer.ts", 'import { stringify } from "./barrel.ts";\nexport function useBarrel(): string { return stringify({}); }\n');
    await write("src/alias.ts", 'import { stringify as stringifyValue } from "./stringify.ts";\nexport function useAlias(): string { return stringifyValue({}); }\n');
    await write("src/importonly.ts", 'import { stringify } from "./stringify.ts";\nexport const stringifyRef = stringify;\n');
    await write("src/decoy.ts", "export function decoy(): string { return JSON.stringify({}); }\n");
    await write("src/hono.ts", "export function createHonoApp() { return { get(path: string) { return path; } }; }\nexport const app = createHonoApp();\n");
    await write("src/nest.ts", "export class ExecutionContextHost {\n  getHandler(): string { return \"h\"; }\n}\nexport function createHost(): ExecutionContextHost { return new ExecutionContextHost(); }\n");
    await write("tests/stringify.test.ts", 'import { stringify } from "../src/barrel.ts";\nexport function testStringify(): string { return stringify({}); }\n');
    await write("src/payload.py", "def build_payload(item: object) -> str:\n    return str(item)\n");
    await write("src/caller.py", "from payload import build_payload\n\ndef use_payload():\n    return build_payload({})\n");
    await write("data.json", '{ "jsonOnlyKey": "x", "count": 3 }\n');
    await write("src/dynamic.ts", 'export async function loadIt(): Promise<unknown> { return import("./decoy.ts"); }\n');
    const { createCodeIntelligenceProvider } = await import("../../../../lib/providers/code-intelligence.ts");
    const { createRipgrepProvider } = await import("../../../../lib/providers/ripgrep.ts");
    // Optional delegated fallback standing in for the composed CodeGraph provider: it
    // answers only relationships, with codegraph provenance on its evidence.
    const fallback = withCodegraphFallback
      ? Object.assign(
          fakeStructural({
            relationships: (query) =>
              evidenceResult([
                {
                  id: "codegraph:callers:src/payload.py:payload_caller",
                  kind: "relation",
                  provenance: { provider: "codegraph", operation: "callers --json", revision: "gen-1" },
                  confidence: "inferred",
                  freshness: "current",
                  refs: [
                    refTo(
                      sha256(`workspace:${root}`),
                      sha256("def build_payload(item: object) -> str:\n    return str(item)\n"),
                      "src/payload.py",
                      1,
                      2,
                      "payload_caller",
                    ),
                  ],
                  relation: "calls",
                  from: "payload_caller",
                  to: query.symbol,
                },
              ]),
          }),
          { providerName: "codegraph" },
        )
      : undefined;
    const structural = createCodeIntelligenceProvider(fallback === undefined ? {} : { fallback });
    const textual = createRipgrepProvider() as never;
    const cieDeps: SearchToolDeps = {
      providers: () => ({ structural, textual }),
      resolveWorkspace: async (cwd: string) => ({
        status: "resolved" as const,
        workspace: { id: sha256(`workspace:${cwd}`), root: cwd },
      }),
      allowedTools: () => ["read", "grep", "search"],
      defaults: () => ({ role: "worker", modelProfile: "universal" }),
      now: () => 0,
    };
    const tool = createSearchTool(cieDeps) as unknown as Registered;
    return {
      tool,
      root,
      cleanup: async () => { await structural.close(); await rm(root, { recursive: true, force: true }); },
    };
  }

  async function run(tool: Registered, root: string, label: string, params: Record<string, unknown>): Promise<string> {
    const outcome = await tool.execute(`cie-${label}`, params, undefined, undefined, toolContext(root));
    assert.equal(outcome["isError"], undefined, textOf(outcome).slice(0, 600));
    return textOf(outcome);
  }

  test("definition/callers/importers/tests/impact answer complete-within-scope with no Limitations noise", async () => {
    const { tool, root, cleanup } = await cieTool();
    try {
      const definition = await run(tool, root, "def", { query: "stringify" });
      assert.match(definition, /src\/stringify\.ts/, definition);
      assert.match(definition, /providers: cie \(structural\) answered/, definition);
      assert.doesNotMatch(definition, /codegraph \(structural\)/, definition);
      assert.match(definition, /Coverage: complete-within-scope/, definition);
      assert.doesNotMatch(definition, /Limitations:/, definition);
      assert.ok(Buffer.byteLength(definition, "utf8") <= 2000, `definition bytes ${Buffer.byteLength(definition, "utf8")}`);

      const callers = await run(tool, root, "callers", { query: "who calls stringify?" });
      assert.match(callers, /providers: cie \(structural\) answered/, callers);
      assert.doesNotMatch(callers, /codegraph/, callers);
      assert.match(callers, /Caller: src\/alias\.ts/, callers);
      assert.match(callers, /Caller: src\/consumer\.ts/, callers);
      assert.doesNotMatch(callers, /Caller: [^\n]*decoy/, callers);
      assert.match(callers, /Coverage: complete-within-scope/, callers);
      assert.doesNotMatch(callers, /Limitations:/, callers);

      const importers = await run(tool, root, "importers", { query: "importers of stringify" });
      assert.match(importers, /src\/importonly\.ts/, importers);
      assert.match(importers, /Coverage: complete-within-scope/, importers);

      const tests = await run(tool, root, "tests", { query: "which tests cover stringify?" });
      assert.match(tests, /Test candidate: tests\/stringify\.test\.ts/, tests);
      assert.match(tests, /Coverage: complete-within-scope/, tests);

      const impact = await run(tool, root, "impact", { query: "what breaks if I change stringify?" });
      assert.match(impact, /Caller:/, impact);
      assert.match(impact, /Test candidate:/, impact);
      assert.match(impact, /Coverage: complete-within-scope/, impact);
      assert.doesNotMatch(impact, /Limitations:/, impact);

      const combined = await run(tool, root, "combined", { query: "who calls stringify and which tests cover stringify?" });
      assert.match(combined, /Test candidate:/, combined);
      assert.match(combined, /Caller:/, combined);
      assert.match(combined, /Coverage: complete-within-scope/, combined);

      for (const symbol of ["createHonoApp", "ExecutionContextHost"]) {
        const found = await run(tool, root, symbol, { query: symbol });
        assert.match(found, new RegExp(symbol), found);
        assert.match(found, /Coverage: complete-within-scope/, found);
      }
    } finally {
      await cleanup();
    }
  });

  test("flow stays honestly partial (syntactic callees) while showing the dependency edge", async () => {
    const { tool, root, cleanup } = await cieTool();
    try {
      const flow = await run(tool, root, "flow", { query: "how does encodePayload reach stringify?" });
      assert.match(flow, /encodePayload/, flow);
      assert.match(flow, /Dependency:/, flow);
      assert.match(flow, /Coverage: partial/, flow);
      assert.match(flow, /callees: syntactic/, flow);
    } finally {
      await cleanup();
    }
  });

  test("plain text/path queries are not intercepted by CIE; multilang (python) relationships answer natively as cie", async () => {
    const { tool, root, cleanup } = await cieTool();
    try {
      const text = await run(tool, root, "text", { query: '"needle-text-here"' });
      assert.match(text, /^\[search: mode=text\b/m, text);
      assert.match(text, /README\.md/, text);
      assert.doesNotMatch(text, /^Coverage:/m, text);

      const path = await run(tool, root, "path", { query: "src/**/*.ts" });
      assert.match(path, /^\[search: mode=path\b/m, path);
      assert.match(path, /src\/stringify\.ts/, path);

      const pyDef = await run(tool, root, "pydef", { query: "build_payload" });
      assert.match(pyDef, /src\/payload\.py/, pyDef);
      const pyCallers = await run(tool, root, "pyrel", { query: "who calls build_payload?" });
      assert.match(pyCallers, /build_payload/, pyCallers);
      assert.match(pyCallers, /Caller: src\/caller\.py/, pyCallers);
      assert.match(pyCallers, /providers: cie \(structural\) answered/, pyCallers);
      assert.doesNotMatch(pyCallers, /structural-relations:unsupported/, pyCallers);
      assert.doesNotMatch(pyCallers, /codegraph/, pyCallers);
    } finally {
      await cleanup();
    }
  });

  test("python relationships never delegate; a JSON property key renders as an honest CIE reference with no false fallback label", async () => {
    const { tool, root, cleanup } = await cieTool(true);
    try {
      const pyCallers = await run(tool, root, "pynative", { query: "who calls build_payload?" });
      assert.match(pyCallers, /Caller: src\/caller\.py/, pyCallers);
      assert.doesNotMatch(pyCallers, /cie\+codegraph-fallback/, pyCallers);
      assert.doesNotMatch(pyCallers, /payload_caller/, pyCallers);
      // JSON keys have no code relationships in CIE; retrieval does not expand
      // callers for property definitions, so the honest tool answer is the CIE
      // reference itself (provider-level delegation is covered in the CIE
      // provider tests) — never a fabricated caller or fallback claim.
      const jsonCallers = await run(tool, root, "pyfallback", { query: "who calls jsonOnlyKey?" });
      assert.match(jsonCallers, /data\.json/, jsonCallers);
      assert.match(jsonCallers, /providers: cie \(structural\) answered/, jsonCallers);
      assert.doesNotMatch(jsonCallers, /payload_caller/, jsonCallers);
      assert.doesNotMatch(jsonCallers, /Caller:/, jsonCallers);
    } finally {
      await cleanup();
    }
  });
});

describe("searchOperations gate (T5 base)", () => {
  test("gate off: schema, description and execution are the query-first surface", async () => {
    const off = createSearchTool(deps()) as unknown as Registered;
    const explicitOff = createSearchTool(deps({ searchOperations: false })) as unknown as Registered;
    assert.equal(JSON.stringify(off.parameters), JSON.stringify(SearchInputSchema));
    assert.equal(JSON.stringify(explicitOff.parameters), JSON.stringify(SearchInputSchema));
    assert.equal(off.description, explicitOff.description);
    assert.notEqual(off.description, SEARCH_OPERATIONS_TOOL_DESCRIPTION);
    const out = await off.execute("ops-off", { query: "refreshSession" }, undefined, undefined, toolContext(fixture.root));
    assert.equal(out["isError"], undefined, textOf(out));
    assert.match(textOf(out), /mode=symbol/);
  });

  test("gate on: flat schema, no root union, queries minItems 1", () => {
    const on = createSearchTool(deps({ searchOperations: true })) as unknown as Registered;
    assert.equal(on.description, SEARCH_OPERATIONS_TOOL_DESCRIPTION);
    assert.equal(JSON.stringify(on.parameters), JSON.stringify(SearchOperationsInputSchema));
    const schema = on.parameters as Record<string, unknown>;
    assert.equal(schema["type"], "object");
    for (const kw of ["oneOf", "anyOf", "allOf"]) assert.equal(kw in schema, false, kw);
    const props = schema["properties"] as Record<string, Record<string, unknown>>;
    assert.deepEqual(Object.keys(props).sort(), ["queries", "scope", "workdir"]);
    assert.deepEqual(schema["required"], ["queries"]);
    assert.equal(props["queries"]?.["minItems"], 1);
    const item = props["queries"]?.["items"] as Record<string, unknown>;
    assert.equal(item["type"], "object");
    for (const kw of ["oneOf", "anyOf", "allOf"]) assert.equal(kw in item, false, kw);
    assert.deepEqual(item["required"], ["type"]);
    const typeProp = (item["properties"] as Record<string, Record<string, unknown>>)["type"];
    assert.deepEqual(typeProp?.["enum"], ["text", "glob", "directory", "symbol"]);
    assert.equal(Value.Check(SearchOperationsInputSchema, { queries: [] }), false);
    assert.equal(Value.Check(SearchOperationsInputSchema, {}), false);
    assert.equal(Value.Check(SearchOperationsInputSchema, { queries: [{ type: "text", pattern: "x" }] }), true);
    assert.equal(Value.Check(SearchOperationsInputSchema, { queries: [{ type: "text", pattern: "x" }, { type: "glob", pattern: "y" }] }), true);
    assert.equal(props["queries"]?.["maxItems"], 8);
    assert.equal(Value.Check(SearchOperationsInputSchema, { queries: [{ type: "text", pattern: "x" }], query: "y" }), false);
  });

  test("gate on: validation refusals name the field, run before providers, and leave bytes unchanged", async () => {
    const structural = fakeStructural();
    const textual = fakeTextual(() => evidenceResult([]));
    const tool = createSearchTool(deps({ structural, textual, searchOperations: true })) as unknown as Registered;
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [{ queries: Array.from({ length: 9 }, () => ({ type: "text", pattern: "a" })) }, /"queries" must contain at most 8 operations/],
      [{ queries: [{ type: "flow", name: "x" }] }, /"queries\[0\]\.type" "flow" is not an implemented operation/],
      [{ queries: [{ type: "keywords", pattern: "x" }] }, /not an implemented operation/],
      [{ queries: [{ type: "text", pattern: "x", name: "y" }] }, /"queries\[0\]\.name" is not allowed for type "text"/],
      [{ queries: [{ type: "symbol", name: "x", pattern: "y" }] }, /"queries\[0\]\.pattern" is not allowed for type "symbol"/],
      [{ queries: [{ type: "text" }] }, /"queries\[0\]\.pattern" is required/],
      [{ queries: [{ type: "symbol", name: "" }] }, /"queries\[0\]\.name" must be a non-empty string/],
      [{ queries: [{ type: "symbol", name: "x", relations: ["flow"] }] }, /"queries\[0\]\.relations" unsupported relation "flow"/],
      [{ queries: [{ type: "text", pattern: "x" }], bogus: 1 }, /"bogus" is not allowed/],
      [{ queries: [{ type: "text", pattern: "x", limit: 0 }] }, /"limit" must be an integer/],
      [{ queries: [{ type: "text", pattern: "x", context: 1, output_mode: "count" }] }, /"context" cannot be combined/],
    ];
    for (const [params, pattern] of cases) {
      const out = await tool.execute("ops-refuse", params, undefined, undefined, toolContext(fixture.root));
      assert.equal(out["isError"], true, JSON.stringify(params));
      assert.match(textOf(out), pattern, textOf(out));
    }
    assert.equal(structural.searches.length + structural.relations.length, 0, "no structural provider call");
    assert.equal(textual.searches.length, 0, "no textual provider call");
  });

  test("gate on: text literal and regex are forced text routes, include/exclude honoured", async () => {
    const { createRipgrepProvider } = await import("../../../../lib/providers/ripgrep.ts");
    await fixture.write("ops-text.txt", "a+b literal\napplication/json here\nAPPLICATION/JSON upper\n");
    const tool = createSearchTool(deps({ textual: createRipgrepProvider() as never, searchOperations: true })) as unknown as Registered;
    const literal = await tool.execute("ops-text-lit", { queries: [{ type: "text", pattern: "a+b" }] }, undefined, undefined, toolContext(fixture.root));
    assert.equal(literal["isError"], undefined, textOf(literal));
    assert.equal((literal["details"] as Details).mode, "text");
    assert.match(textOf(literal), /ops-text\.txt:1: a\+b literal/);
    assert.doesNotMatch(textOf(literal), /a\+b literal[\s\S]*:2:/);
    const regex = await tool.execute("ops-text-rx", { queries: [{ type: "text", pattern: "application/json", regex: true, ignoreCase: true, include: ["ops-text.txt"] }] }, undefined, undefined, toolContext(fixture.root));
    assert.equal(regex["isError"], undefined, textOf(regex));
    assert.match(textOf(regex), /ops-text\.txt:2:/);
    assert.match(textOf(regex), /ops-text\.txt:3:/);
    const excluded = await tool.execute("ops-text-exc", { queries: [{ type: "text", pattern: "application/json", regex: true, exclude: ["ops-text.txt"] }] }, undefined, undefined, toolContext(fixture.root));
    assert.doesNotMatch(textOf(excluded), /ops-text\.txt:/);
    const bad = await tool.execute("ops-text-bad", { queries: [{ type: "text", pattern: "(unclosed", regex: true }] }, undefined, undefined, toolContext(fixture.root));
    assert.equal(bad["isError"], true);
    assert.match(textOf(bad), /regex.*invalid/i);
  });

  test("gate on: glob lists paths and directory lists immediate entries with dirs marked, dotfiles included, empty honest, no structural hit", async () => {
    await fixture.write("opsdir/file.txt", "x\n");
    await fixture.write("opsdir/.hidden", "x\n");
    await fixture.write("opsdir/sub/nested.txt", "x\n");
    await mkdir(join(fixture.root, "opsempty"), { recursive: true });
    const structural = fakeStructural();
    const tool = createSearchTool(deps({ structural, searchOperations: true })) as unknown as Registered;
    const glob = await tool.execute("ops-glob", { queries: [{ type: "glob", pattern: "opsdir/**/*.txt" }] }, undefined, undefined, toolContext(fixture.root));
    assert.equal(glob["isError"], undefined, textOf(glob));
    assert.equal((glob["details"] as Details).mode, "path");
    assert.match(textOf(glob), /opsdir\/file\.txt/);
    assert.match(textOf(glob), /opsdir\/sub\/nested\.txt/);
    const dir = await tool.execute("ops-dir", { queries: [{ type: "directory", path: "opsdir" }] }, undefined, undefined, toolContext(fixture.root));
    assert.equal(dir["isError"], undefined, textOf(dir));
    assert.match(textOf(dir), /opsdir\/\.hidden/, textOf(dir));
    assert.match(textOf(dir), /opsdir\/file\.txt/, textOf(dir));
    assert.match(textOf(dir), /opsdir\/sub\//, textOf(dir));
    assert.doesNotMatch(textOf(dir), /nested\.txt/, "immediate entries only");
    const empty = await tool.execute("ops-dir-empty", { queries: [{ type: "directory", path: "opsempty" }] }, undefined, undefined, toolContext(fixture.root));
    assert.equal(empty["isError"], undefined, textOf(empty));
    assert.match(textOf(empty), /no match within scope\/coverage|no entries/i, textOf(empty));
    const defaulted = await tool.execute("ops-dir-default", { queries: [{ type: "directory" }], scope: "opsdir" }, undefined, undefined, toolContext(fixture.root));
    assert.match(textOf(defaulted), /opsdir\/file\.txt|file\.txt/, textOf(defaulted));
    assert.equal(structural.searches.length + structural.relations.length, 0, "glob/directory never build or call CIE");
  });

  test("gate on: symbol uses structural engine, relations route, no-provider is honest (no text fallback)", async () => {
    const structural = fakeStructural({
      search: (q) => evidenceResult(q.term === "refreshSession" ? [refreshDefinition()] : []),
      relationships: (q) => evidenceResult(q.symbol === "refreshSession" ? [refreshCaller()] : []),
    });
    const tool = createSearchTool(deps({ structural, searchOperations: true })) as unknown as Registered;
    const symbol = await tool.execute("ops-sym", { queries: [{ type: "symbol", name: "refreshSession" }] }, undefined, undefined, toolContext(fixture.root));
    assert.equal(symbol["isError"], undefined, textOf(symbol));
    assert.match(textOf(symbol), /mode=symbol/);
    assert.match(textOf(symbol), /src\/session\.ts/);
    const callers = await tool.execute("ops-sym-rel", { queries: [{ type: "symbol", name: "refreshSession", relations: ["callers"] }] }, undefined, undefined, toolContext(fixture.root));
    assert.equal(callers["isError"], undefined, textOf(callers));
    assert.match(textOf(callers), /requireSession|Caller:/, textOf(callers));
    const absent = await tool.execute("ops-sym-absent", { queries: [{ type: "symbol", name: "noSuchSymbolXYZ" }] }, undefined, undefined, toolContext(fixture.root));
    assert.doesNotMatch(textOf(absent), /fallback=text/, textOf(absent));
    assert.match(textOf(absent), /mode=symbol/, textOf(absent));
    // No structural provider composed: honest unavailable, never lexical fallback.
    const noProvider = fakeStructural({ open: { status: "unavailable", detail: "none composed" } });
    const tool2 = createSearchTool(deps({ structural: noProvider, searchOperations: true })) as unknown as Registered;
    const denied = await tool2.execute("ops-sym-none", { queries: [{ type: "symbol", name: "refreshSession" }] }, undefined, undefined, toolContext(fixture.root));
    assert.doesNotMatch(textOf(denied), /fallback=text|fell back to literal/, textOf(denied));
    assert.match(textOf(denied), /unavailable|not-initialized|skipped|partial|empty/i, textOf(denied));
  });

  test("gate on: symbol+tests reaches the textual call sites inside test blocks, not only the import line", async () => {
    // Regression (T5b q11 gap): translating symbol+tests to a bare-name query made the
    // pipeline skip textual search (structural definition answered), so the only test
    // evidence was the test file's line-1 import relation. Explicit tests must mean the
    // same as the query-first "which tests cover X?": textual call sites are reached.
    await fixture.write("tests/refreshSession.test.ts", 'import { refreshSession } from "../src/session.ts";\n\nit("refreshes", () => {\n  refreshSession();\n});\n');
    const testHash = await fixture.hash("tests/refreshSession.test.ts");
    const callSite: Evidence = {
      id: "text:tests/refreshSession.test.ts:4", kind: "text-match",
      provenance: { provider: "ripgrep", operation: "rg --json", revision: testHash },
      confidence: "verified", freshness: "current",
      refs: [refTo(workspaceId(), testHash, "tests/refreshSession.test.ts", 4, 4)],
      mode: "literal", line: 4, preview: "refreshSession();",
    };
    const structural = fakeStructural({
      search: (q) => evidenceResult(q.term === "refreshSession" ? [refreshDefinition()] : []),
      relationships: (q) => evidenceResult(q.symbol === "refreshSession" ? [refreshCaller()] : []),
    });
    const textual = fakeTextual(() => evidenceResult([callSite]));
    const tool = createSearchTool(deps({ structural, textual, searchOperations: true })) as unknown as Registered;
    const out = await tool.execute("ops-sym-tests", { queries: [{ type: "symbol", name: "refreshSession", relations: ["tests"] }] }, undefined, undefined, toolContext(fixture.root));
    assert.equal(out["isError"], undefined, textOf(out));
    assert.equal((out["details"] as Details).mode, "tests");
    assert.ok(textual.searches.length > 0, "tests relation must reach textual search for call sites");
    const structured = out["structuredContent"] as SearchOperationsResult;
    assert.equal(Value.Check(SearchOperationsResultSchema, structured), true, JSON.stringify(structured));
    const testBlocks = structured.blocks.filter((b) => b.path === "tests/refreshSession.test.ts");
    assert.ok(testBlocks.some((b) => b.range !== undefined && b.range.startLine <= 4 && 4 <= b.range.endLine), JSON.stringify(testBlocks));
    assert.ok(testBlocks.some((b) => b.range === undefined || !(b.range.startLine === 1 && b.range.endLine === 1)), "call-site evidence present, not only the line-1 import");
    // Query-first parity: the equivalent natural-language question reaches the same call site.
    const queryFirst = createSearchTool(deps()) as unknown as Registered;
    const qf = await queryFirst.execute("qf-tests", { query: "which tests cover refreshSession?" }, undefined, undefined, toolContext(fixture.root));
    assert.match(textOf(qf), /mode=tests/, textOf(qf));
  });

  test("gate on: Unicode/spaces, dotfiles, empty directory and symlink safety match query-first routes", async () => {
    const { createRipgrepProvider } = await import("../../../../lib/providers/ripgrep.ts");
    await fixture.write("t5uni/résumé café.txt", "t5needle unicode\n");
    await fixture.write("t5uni/.hidden.txt", "t5needle hidden\n");
    await fixture.write("t5uni/sub dir/nested café.txt", "t5needle nested\n");
    await mkdir(join(fixture.root, "t5uni/empty dir"), { recursive: true });
    await symlink(join(outsideDir, "secret.txt"), join(fixture.root, "t5uni/link-out.txt"));
    await symlink(outsideDir, join(fixture.root, "t5uni/linkdir"));
    const structural = fakeStructural();
    const ops = createSearchTool(deps({ structural, textual: createRipgrepProvider() as never, searchOperations: true })) as unknown as Registered;
    const queryFirst = createSearchTool(deps()) as unknown as Registered;
    const textPaths = (text: string): string[] =>
      text.split("\n").flatMap((line) => {
        const m = /^(.+?):\d+: /.exec(line);
        return m === null ? [] : [m[1]!];
      }).sort();
    const pathLines = (text: string): string[] =>
      text.split("\n").filter((l) => l.trim() !== "" && !l.startsWith("[search:")).map((l) => l.trim()).sort();

    // Text, pattern-only: forced literal route == query-first quoted literal (native host grep):
    // Unicode/space paths and dotfiles are found; the symlink file is never followed.
    const opsText = await ops.execute("t5uni-text", { queries: [{ type: "text", pattern: "t5needle" }] }, undefined, undefined, toolContext(fixture.root));
    assert.equal(opsText["isError"], undefined, textOf(opsText));
    const qfText = await queryFirst.execute("t5uni-text-qf", { query: '"t5needle"' }, undefined, undefined, toolContext(fixture.root));
    assert.equal(qfText["isError"], undefined, textOf(qfText));
    assert.deepEqual(textPaths(textOf(opsText)), textPaths(textOf(qfText)), "ops text == query-first native literal");
    assert.ok(textPaths(textOf(opsText)).includes("t5uni/résumé café.txt"), textOf(opsText));
    assert.ok(textPaths(textOf(opsText)).includes("t5uni/sub dir/nested café.txt"), textOf(opsText));
    assert.ok(textPaths(textOf(opsText)).includes("t5uni/.hidden.txt"), "native grep includes dotfiles");
    assert.ok(!textOf(opsText).includes("link-out"), "symlink file not followed");
    assert.ok(!textOf(opsText).includes("secret"), "outside secret never surfaced");

    // Text with an option: ops == query-first option-backed literal (ripgrep provider route).
    // The provider's defaults are its own, shared by both forms: hidden files are not searched.
    const opsTextOpt = await ops.execute("t5uni-text-opt", { queries: [{ type: "text", pattern: "t5needle", limit: 50 }] }, undefined, undefined, toolContext(fixture.root));
    assert.equal(opsTextOpt["isError"], undefined, textOf(opsTextOpt));
    const qfTextOpt = await createSearchTool(deps({ textual: createRipgrepProvider() as never })) as unknown as Registered;
    const qfOpt = await qfTextOpt.execute("t5uni-text-opt-qf", { query: '"t5needle"', limit: 50 }, undefined, undefined, toolContext(fixture.root));
    assert.equal(qfOpt["isError"], undefined, textOf(qfOpt));
    assert.deepEqual(textPaths(textOf(opsTextOpt)), textPaths(textOf(qfOpt)), "ops text+limit == query-first text+limit");
    assert.ok(textPaths(textOf(opsTextOpt)).includes("t5uni/résumé café.txt"), textOf(opsTextOpt));
    assert.ok(!textPaths(textOf(opsTextOpt)).includes("t5uni/.hidden.txt"), "ripgrep provider default excludes hidden (both forms)");

    // Glob, pattern-only: ops == query-first native find for the same pattern.
    const glob = await ops.execute("t5uni-glob", { queries: [{ type: "glob", pattern: "t5uni/**/*.txt" }] }, undefined, undefined, toolContext(fixture.root));
    assert.equal(glob["isError"], undefined, textOf(glob));
    const qfGlob = await queryFirst.execute("t5uni-glob-qf", { query: "t5uni/**/*.txt" }, undefined, undefined, toolContext(fixture.root));
    assert.equal(qfGlob["isError"], undefined, textOf(qfGlob));
    assert.deepEqual(pathLines(textOf(glob)), pathLines(textOf(qfGlob)), "ops glob == query-first native find");
    assert.ok(pathLines(textOf(glob)).includes("t5uni/résumé café.txt"), textOf(glob));
    assert.ok(pathLines(textOf(glob)).includes("t5uni/sub dir/nested café.txt"), textOf(glob));
    // Native find lists a symlink's own name but never descends through the link.
    assert.ok(pathLines(textOf(glob)).includes("t5uni/link-out.txt"), textOf(glob));
    assert.ok(!pathLines(textOf(glob)).some((p) => p.includes("linkdir")), "symlinked dirs never descended");

    // Glob with an option: ops == query-first bounded walker for the same pattern+option.
    const globOpt = await ops.execute("t5uni-glob-opt", { queries: [{ type: "glob", pattern: "t5uni/**/*.txt", limit: 50 }] }, undefined, undefined, toolContext(fixture.root));
    assert.equal(globOpt["isError"], undefined, textOf(globOpt));
    const qfGlobOpt = await queryFirst.execute("t5uni-glob-opt-qf", { query: "t5uni/**/*.txt", output_mode: "content", limit: 50 }, undefined, undefined, toolContext(fixture.root));
    assert.equal(qfGlobOpt["isError"], undefined, textOf(qfGlobOpt));
    assert.deepEqual(pathLines(textOf(globOpt)), pathLines(textOf(qfGlobOpt)), "ops glob+limit == query-first walker");
    assert.ok(pathLines(textOf(globOpt)).includes("t5uni/.hidden.txt"), "walker includes dotfiles");

    // Directory: immediate entries only, Unicode/space names intact, dotfiles in, symlinks out.
    const dir = await ops.execute("t5uni-dir", { queries: [{ type: "directory", path: "t5uni" }] }, undefined, undefined, toolContext(fixture.root));
    assert.equal(dir["isError"], undefined, textOf(dir));
    const dirLines = pathLines(textOf(dir));
    assert.ok(dirLines.includes("t5uni/résumé café.txt"), textOf(dir));
    assert.ok(dirLines.includes("t5uni/.hidden.txt"), textOf(dir));
    assert.ok(dirLines.includes("t5uni/sub dir/"), textOf(dir));
    assert.ok(dirLines.includes("t5uni/empty dir/"), textOf(dir));
    assert.ok(!dirLines.some((p) => p.includes("link")), "symlink entries never listed");
    assert.ok(!dirLines.some((p) => p.includes("nested")), "immediate entries only");
    const subDir = await ops.execute("t5uni-dir-sub", { queries: [{ type: "directory", path: "t5uni/sub dir" }] }, undefined, undefined, toolContext(fixture.root));
    assert.ok(pathLines(textOf(subDir)).includes("t5uni/sub dir/nested café.txt"), textOf(subDir));
    const empty = await ops.execute("t5uni-dir-empty", { queries: [{ type: "directory", path: "t5uni/empty dir" }] }, undefined, undefined, toolContext(fixture.root));
    assert.equal(empty["isError"], undefined, textOf(empty));
    assert.match(textOf(empty), /No entries found/, textOf(empty));

    // Scope/symlink denials reach no provider for every ops kind.
    const textual = fakeTextual(() => evidenceResult([]));
    const denied = createSearchTool(deps({ structural, textual, searchOperations: true })) as unknown as Registered;
    for (const [id, params] of [
      ["t5uni-deny-scope-text", { queries: [{ type: "text", pattern: "t5needle" }], scope: "../outside" }],
      ["t5uni-deny-scope-glob", { queries: [{ type: "glob", pattern: "**/*.txt" }], scope: "../outside" }],
      ["t5uni-deny-scope-dir", { queries: [{ type: "directory", path: "." }], scope: "../outside" }],
      ["t5uni-deny-linkdir", { queries: [{ type: "directory", path: "t5uni/linkdir" }] }],
      ["t5uni-deny-linkglob", { queries: [{ type: "glob", pattern: "t5uni/linkdir/**/*.txt" }] }],
    ] as const) {
      const out = await denied.execute(id, params, undefined, undefined, toolContext(fixture.root));
      assert.equal(out["isError"], true, `${id}: ${textOf(out)}`);
      assert.match(textOf(out), /denied|not readable/i, `${id}: ${textOf(out)}`);
    }
    assert.equal(textual.searches.length, 0, "denials reach no textual provider");
    assert.equal(structural.searches.length + structural.relations.length, 0, "text/glob/directory ops never reach CIE");
  });

  test("gate on: auth and scope denial reach no provider (text and symbol)", async () => {
    const structural = fakeStructural();
    const textual = fakeTextual(() => evidenceResult([]));
    const deniedAuth = createSearchTool(deps({
      structural, textual, searchOperations: true,
      authorization: () => ({ status: "denied", denial: { code: "nope", reason: "denied for test" } }),
    })) as unknown as Registered;
    const a = await deniedAuth.execute("ops-auth", { queries: [{ type: "text", pattern: "x" }] }, undefined, undefined, toolContext(fixture.root));
    assert.equal(a["isError"], true);
    assert.match(textOf(a), /denied/i);
    const tool = createSearchTool(deps({ structural, textual, searchOperations: true })) as unknown as Registered;
    const s = await tool.execute("ops-scope", { queries: [{ type: "symbol", name: "refreshSession" }], scope: "../outside" }, undefined, undefined, toolContext(fixture.root));
    assert.equal(s["isError"], true, textOf(s));
    const d = await tool.execute("ops-dir-escape", { queries: [{ type: "directory", path: "escape-link" }] }, undefined, undefined, toolContext(fixture.root));
    assert.equal(d["isError"], true, textOf(d));
    assert.equal(structural.searches.length + structural.relations.length, 0);
    assert.equal(textual.searches.length, 0);
  });
});

describe("searchOperations multi-query (T6a consolidation)", () => {
  test("same-file overlapping/adjacent ranges union once with Q1..Qn attribution", async () => {
    await fixture.write("opsmulti/a.txt", "l1 filler\nl2 alpha\nl3 beta\nl4 alpha beta\nl5 filler\n");
    const { createRipgrepProvider } = await import("../../../../lib/providers/ripgrep.ts");
    const tool = createSearchTool(deps({ textual: createRipgrepProvider() as never, searchOperations: true })) as unknown as Registered;
    const out = await tool.execute("t6a-union", {
      queries: [
        { type: "text", pattern: "alpha" },
        { type: "text", pattern: "beta" },
      ],
    }, undefined, undefined, toolContext(fixture.root));
    assert.equal(out["isError"], undefined, textOf(out));
    const text = textOf(out);
    // Adjacent lines 2-4 (Q1: 2,4 / Q2: 3,4) merge into one block; line 4 delivered once.
    assert.equal((text.match(/alpha beta/g) ?? []).length, 1, text);
    assert.match(text, /opsmulti\/a\.txt[^\n]*Q1/, text);
    assert.match(text, /Q1[^\n]*Q2|Q2[^\n]*Q1/, text);
    assert.match(text, /lines? 2(?:-|–|:)4|2-4/, text);
    assert.match(text, /found=\d+ delivered=\d+/, text);
  });

  test("duplicates across queries dedup; distinct same-byte files stay distinct", async () => {
    await fixture.write("opsdup/one.txt", "samebytes needle\n");
    await fixture.write("opsdup/two.txt", "samebytes needle\n");
    const { createRipgrepProvider } = await import("../../../../lib/providers/ripgrep.ts");
    const tool = createSearchTool(deps({ textual: createRipgrepProvider() as never, searchOperations: true })) as unknown as Registered;
    const out = await tool.execute("t6a-dup", {
      queries: [
        { type: "text", pattern: "samebytes" },
        { type: "text", pattern: "samebytes" },
        { type: "glob", pattern: "opsdup/*.txt" },
      ],
    }, undefined, undefined, toolContext(fixture.root));
    const text = textOf(out);
    assert.equal((text.match(/samebytes needle/g) ?? []).length, 2, `one per distinct file, not per query:\n${text}`);
    assert.match(text, /opsdup\/one\.txt/, text);
    assert.match(text, /opsdup\/two\.txt/, text);
    assert.match(text, /Q1[^\n]*Q2|Q2[^\n]*Q1/, text);
  });

  test("heterogeneous text+glob+directory+symbol consolidate; no fabricated path ranges; text/glob/directory reach no CIE", async () => {
    await fixture.write("opshetero/hit.txt", "heteroneedle here\n");
    await fixture.write("opshetero/other.txt", "plain\n");
    const structural = fakeStructural({
      search: (q) => evidenceResult(q.term === "refreshSession" ? [refreshDefinition()] : []),
      relationships: (q) => evidenceResult(q.symbol === "refreshSession" ? [refreshCaller()] : []),
    });
    const tool = createSearchTool(deps({ structural, searchOperations: true })) as unknown as Registered;
    const out = await tool.execute("t6a-hetero", {
      queries: [
        { type: "text", pattern: "heteroneedle" },
        { type: "glob", pattern: "opshetero/*.txt" },
        { type: "directory", path: "opshetero" },
        { type: "symbol", name: "refreshSession" },
      ],
    }, undefined, undefined, toolContext(fixture.root));
    const text = textOf(out);
    assert.match(text, /heterohit|opshetero\/hit\.txt/, text);
    assert.match(text, /opshetero\/other\.txt/, text);
    assert.match(text, /src\/session\.ts/, text);
    assert.match(text, /refreshSession/, text);
    for (const q of ["Q1", "Q2", "Q3", "Q4"]) assert.ok(text.includes(q), `${q} named in ${text}`);
    // CIE cold proof for the non-symbol lanes: only the symbol lane reached structural search.
    assert.equal(structural.searches.length, 1, "exactly one structural search (the symbol lane)");
    // Glob/directory items carry no fabricated line ranges.
    assert.doesNotMatch(text, /opshetero\/other\.txt:\d+/, text);
  });

  test("isolated lane error: a bad regex lane does not fail its sibling", async () => {
    await fixture.write("opsiso/good.txt", "isolatedgood needle\n");
    const tool = createSearchTool(deps({ searchOperations: true })) as unknown as Registered;
    const out = await tool.execute("t6a-iso", {
      queries: [
        { type: "text", pattern: "(unclosed", regex: true },
        { type: "text", pattern: "isolatedgood" },
      ],
    }, undefined, undefined, toolContext(fixture.root));
    const text = textOf(out);
    assert.match(text, /isolatedgood needle/, text);
    assert.match(text, /Q1[^\n]*(error|Error|invalid)/, text);
    assert.equal(out["isError"], undefined, "sibling success is not failed by one lane");
  });

  test("shared context: workspace resolves once for a multi call; scope denial reaches no provider", async () => {
    let resolved = 0;
    const structural = fakeStructural();
    const textual = fakeTextual(() => evidenceResult([]));
    const tool = createSearchTool(deps({
      structural, textual, searchOperations: true,
      resolveWorkspace: async (cwd: string) => { resolved += 1; return { status: "resolved" as const, workspace: { id: workspaceId(), root: cwd } }; },
    })) as unknown as Registered;
    const denied = await tool.execute("t6a-shared-deny", {
      queries: [{ type: "text", pattern: "x" }, { type: "glob", pattern: "**/*.txt" }],
      scope: "../outside",
    }, undefined, undefined, toolContext(fixture.root));
    assert.match(textOf(denied), /denied|not readable/i, textOf(denied));
    assert.equal(resolved, 1, "workspace resolved once for the whole multi call");
    assert.equal(textual.searches.length, 0);
    assert.equal(structural.searches.length + structural.relations.length, 0);
    const ok = await tool.execute("t6a-shared-ok", {
      queries: [{ type: "text", pattern: "application/json" }, { type: "glob", pattern: "src/*.ts" }, { type: "directory", path: "src" }],
    }, undefined, undefined, toolContext(fixture.root));
    assert.equal(resolved, 2, "one resolution per call, not per query");
    assert.match(textOf(ok), /Q1/, textOf(ok));
  });

  test("budget: hard envelope, anchor protection, per-query floor/redistribution, no silent loss", async () => {
    const long = "budgetneedle " + "x".repeat(200);
    // Hits separated by a filler line stay distinct blocks (non-adjacent ranges never merge).
    await fixture.write("opsbudget/many.txt", Array.from({ length: 120 }, (_, i) => `${long} line${i}\nfiller ${i}`).join("\n") + "\n");
    const structural = fakeStructural({
      search: (q) => evidenceResult(q.term === "refreshSession" ? [refreshDefinition()] : []),
      relationships: (q) => evidenceResult(q.symbol === "refreshSession" ? [refreshCaller()] : []),
    });
    const { createRipgrepProvider } = await import("../../../../lib/providers/ripgrep.ts");
    const tool = createSearchTool(deps({ structural, textual: createRipgrepProvider() as never, searchOperations: true })) as unknown as Registered;
    const out = await tool.execute("t6a-budget", {
      queries: [
        { type: "symbol", name: "refreshSession" },
        { type: "text", pattern: "budgetneedle", limit: 120 },
        { type: "glob", pattern: "opsbudget/*.txt" },
      ],
    }, undefined, undefined, toolContext(fixture.root));
    const text = textOf(out);
    const tokens = Math.ceil(Buffer.byteLength(text, "utf8") / 4);
    assert.ok(tokens <= 2000, `hard envelope respected: ${tokens} estimated tokens\n${text.slice(0, 400)}`);
    assert.match(text, /refreshSession/, "explicit symbol anchor protected from the cliff");
    assert.match(text, /src\/session\.ts/, text);
    for (const q of ["Q1", "Q2", "Q3"]) assert.ok(text.includes(q), `${q} never silently disappears`);
    // Overflow is accounted, not silent: found > delivered is named with an elision/cliff marker.
    assert.match(text, /found=\d+ delivered=\d+/, text);
    assert.match(text, /elided|cliff|budget/i, text);
    const q2 = /Q2[^\n]*found=(\d+) delivered=(\d+)/.exec(text);
    assert.ok(q2 !== null, text);
    assert.ok(Number(q2[1]) > Number(q2[2]), `Q2 found more than delivered under budget: ${q2[0]}`);
    assert.ok(Number(q2[2]) >= 1, "Q2 keeps its floor instead of vanishing");
  });

  test("single-query gate-on output and gate-off surface stay byte-identical shapes", async () => {
    const { createRipgrepProvider } = await import("../../../../lib/providers/ripgrep.ts");
    await fixture.write("opssingle/one.txt", "singleparity needle\n");
    const on = createSearchTool(deps({ textual: createRipgrepProvider() as never, searchOperations: true })) as unknown as Registered;
    const single = await on.execute("t6a-single", { queries: [{ type: "text", pattern: "singleparity", limit: 5 }] }, undefined, undefined, toolContext(fixture.root));
    const st = textOf(single);
    assert.match(st, /^\[search: mode=text\] literal\n/);
    assert.match(st, /opssingle\/one\.txt:1: singleparity needle/);
    assert.doesNotMatch(st, /\[Q1\]/);
    assert.doesNotMatch(st, /operations queries=/);
    const off = createSearchTool(deps()) as unknown as Registered;
    assert.equal(JSON.stringify(off.parameters), JSON.stringify(SearchInputSchema));
    assert.notEqual(off.description, SEARCH_OPERATIONS_TOOL_DESCRIPTION);
    const gateOffWrite = await off.execute("t6a-gateoff", { queries: [{ type: "text", pattern: "x" }, { type: "glob", pattern: "y" }] }, undefined, undefined, toolContext(fixture.root));
    assert.equal(gateOffWrite["isError"], true);
    assert.match(textOf(gateOffWrite), /"query" is required/);
  });
});

describe("searchOperations canonical structured result (T6b)", () => {
  const opsResult = (out: Record<string, unknown>): SearchOperationsResult => {
    const structured = out["structuredContent"] as SearchOperationsResult;
    assert.equal(Value.Check(SearchOperationsResultSchema, structured), true, JSON.stringify(structured));
    return structured;
  };

  test("single text/glob/directory/symbol emit the canonical object; direct text/details unchanged", async () => {
    const { createRipgrepProvider } = await import("../../../../lib/providers/ripgrep.ts");
    await fixture.write("opsb6/hit.txt", "t6needle here\nsecond t6needle\n");
    await fixture.write("opsb6/other.md", "plain\n");
    const structural = fakeStructural({
      search: (q) => evidenceResult(q.term === "refreshSession" ? [refreshDefinition()] : []),
    });
    const tool = createSearchTool(deps({ structural, textual: createRipgrepProvider() as never, searchOperations: true })) as unknown as Registered;

    const text = await tool.execute("t6b-text", { queries: [{ type: "text", pattern: "t6needle" }] }, undefined, undefined, toolContext(fixture.root));
    assert.equal(text["isError"], undefined, textOf(text));
    assert.match(textOf(text), /mode=text/);
    assert.equal((text["details"] as Details).mode, "text");
    const textR = opsResult(text);
    assert.equal(textR.schemaVersion, "search-operations.v1");
    assert.equal(textR.outcome, "found");
    assert.equal(textR.queries[0]?.type, "text");
    assert.equal(textR.queries[0]?.queryId, "Q1");
    assert.ok((textR.queries[0]?.found ?? 0) >= 1);
    assert.equal(textR.queries[0]?.delivered, textR.queries[0]?.found);
    assert.ok(textR.queries[0]?.coverage !== undefined);
    assert.ok(textR.blocks.some((b) => b.path === "opsb6/hit.txt" && b.range?.startLine === 1 && b.lines.some((l) => l.includes("t6needle"))));

    const glob = await tool.execute("t6b-glob", { queries: [{ type: "glob", pattern: "opsb6/*.txt" }] }, undefined, undefined, toolContext(fixture.root));
    const globR = opsResult(glob);
    assert.equal(globR.outcome, "found");
    assert.ok(globR.blocks.length >= 1);
    assert.ok(globR.blocks.every((b) => !("range" in b) || b.range === undefined), "glob blocks carry no fabricated range");
    assert.ok(globR.blocks.some((b) => b.path === "opsb6/hit.txt"));

    const dir = await tool.execute("t6b-dir", { queries: [{ type: "directory", path: "opsb6" }] }, undefined, undefined, toolContext(fixture.root));
    const dirR = opsResult(dir);
    assert.ok(dirR.blocks.every((b) => b.range === undefined), "directory blocks carry no fabricated range");
    assert.ok(dirR.blocks.some((b) => b.path === "opsb6/other.md"));

    const sym = await tool.execute("t6b-sym", { queries: [{ type: "symbol", name: "refreshSession" }] }, undefined, undefined, toolContext(fixture.root));
    assert.match(textOf(sym), /mode=symbol/);
    const symR = opsResult(sym);
    assert.equal(symR.queries[0]?.type, "symbol");
    assert.ok(symR.blocks.some((b) => b.path === "src/session.ts" && b.range !== undefined && b.symbols.includes("refreshSession")));
    assert.ok(symR.blocks.some((b) => b.provenance.some((p) => p.provider.length > 0 && p.operation.length > 0)), "structural provenance carried");
  });

  test("multi: attribution, found vs delivered, per-query outcome/coverage, no fake path ranges", async () => {
    const { createRipgrepProvider } = await import("../../../../lib/providers/ripgrep.ts");
    await fixture.write("opsb6m/a.txt", "multi needle one\nmulti needle two\n");
    const tool = createSearchTool(deps({ textual: createRipgrepProvider() as never, searchOperations: true })) as unknown as Registered;
    const out = await tool.execute("t6b-multi", {
      queries: [
        { type: "text", pattern: "multi needle" },
        { type: "glob", pattern: "opsb6m/*.txt" },
        { type: "text", pattern: "nomatchneedle" },
      ],
    }, undefined, undefined, toolContext(fixture.root));
    assert.equal(out["isError"], undefined, textOf(out));
    const r = opsResult(out);
    assert.deepEqual(r.queries.map((q) => q.queryId), ["Q1", "Q2", "Q3"]);
    assert.deepEqual(r.queries.map((q) => q.type), ["text", "glob", "text"]);
    assert.equal(r.queries[0]?.outcome === "found" || r.queries[0]?.outcome === "partial", true, JSON.stringify(r.queries[0]));
    assert.equal(r.queries[2]?.outcome, "empty");
    assert.equal(r.queries[2]?.found, 0);
    for (const q of r.queries) {
      assert.ok(q.coverage !== undefined && Array.isArray(q.coverage.limits));
      assert.ok(q.delivered <= q.found, JSON.stringify(q));
    }
    assert.ok(r.blocks.some((b) => b.queryIds.includes("Q1") && b.range !== undefined));
    assert.ok(r.blocks.some((b) => b.queryIds.includes("Q2") && b.range === undefined), "glob block has no fabricated range");
    assert.ok(r.coverage.deadlineMs >= 1);
  });

  test("gate-off/default query-first is unchanged: ExploreResult for structural, no structured for text", async () => {
    const off = createSearchTool(deps()) as unknown as Registered;
    const sym = await off.execute("t6b-off-sym", { query: "refreshSession" }, undefined, undefined, toolContext(fixture.root));
    const structured = sym["structuredContent"] as ExploreResult;
    assert.equal(Value.Check(ExploreResultSchema, structured), true);
    assert.ok(Array.isArray(structured.groups));
    assert.equal((structured as unknown as Record<string, unknown>)["schemaVersion"], undefined);
    const text = await off.execute("t6b-off-text", { query: '"application/json"' }, undefined, undefined, toolContext(fixture.root));
    assert.equal(text["structuredContent"], undefined, "gate-off text route keeps no structuredContent");
  });

  test("error/denial semantics under the gate are explicit: lane objects, validation stays text-only", async () => {
    const structural = fakeStructural();
    const textual = fakeTextual(() => evidenceResult([]));
    const tool = createSearchTool(deps({ structural, textual, searchOperations: true })) as unknown as Registered;
    // Scope denial (single): canonical denied object, isError kept direct, no provider reached.
    const denied = await tool.execute("t6b-deny", { queries: [{ type: "text", pattern: "x" }], scope: "../outside" }, undefined, undefined, toolContext(fixture.root));
    assert.equal(denied["isError"], true);
    const deniedR = opsResult(denied);
    assert.equal(deniedR.outcome, "denied");
    assert.equal(deniedR.queries[0]?.outcome, "denied");
    assert.equal(structural.searches.length + structural.relations.length, 0);
    assert.equal(textual.searches.length, 0);
    // Validation refusal: text-only (rejects in Code Mode), exactly as gate-off validation.
    const invalid = await tool.execute("t6b-invalid", { queries: [{ type: "text" }] }, undefined, undefined, toolContext(fixture.root));
    assert.equal(invalid["isError"], true);
    assert.match(textOf(invalid), /pattern.*required/);
    assert.equal(invalid["structuredContent"], undefined, "pre-routing validation carries no canonical object");
    // Multi isolated lane error: Q1 error object beside Q2 evidence; call not isError.
    const { createRipgrepProvider } = await import("../../../../lib/providers/ripgrep.ts");
    await fixture.write("opsb6e/good.txt", "lane good needle\n");
    const tool2 = createSearchTool(deps({ textual: createRipgrepProvider() as never, searchOperations: true })) as unknown as Registered;
    const multi = await tool2.execute("t6b-lane-err", {
      queries: [
        { type: "text", pattern: "(unclosed", regex: true },
        { type: "text", pattern: "lane good needle" },
      ],
    }, undefined, undefined, toolContext(fixture.root));
    assert.equal(multi["isError"], undefined, textOf(multi));
    const multiR = opsResult(multi);
    assert.equal(multiR.queries[0]?.outcome, "error");
    assert.ok((multiR.queries[0]?.message ?? "").length > 0);
    assert.equal(multiR.queries[1]?.found, 1);
    assert.equal(multiR.queries[1]?.delivered, 1);
  });

  test("declared outputSchema switches with the gate; root stays a flat object", () => {
    const on = createSearchTool(deps({ searchOperations: true })) as unknown as Registered & { outputSchema?: unknown };
    const off = createSearchTool(deps()) as unknown as Registered & { outputSchema?: unknown };
    assert.equal(JSON.stringify(on.outputSchema), JSON.stringify(SearchOperationsResultSchema));
    assert.equal(JSON.stringify(off.outputSchema), JSON.stringify(ExploreResultSchema));
    const root = on.outputSchema as Record<string, unknown>;
    assert.equal(root["type"], "object");
    assert.equal(root["additionalProperties"], false);
    for (const kw of ["oneOf", "anyOf", "allOf"]) assert.equal(kw in root, false, kw);
  });
});
