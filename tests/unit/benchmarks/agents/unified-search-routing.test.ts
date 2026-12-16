import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { Value } from "typebox/value";

import type { ExploreRequest, ExploreRetrievalDeps } from "../../../../lib/intelligence/retrieval/retrieve.ts";
import { DEFAULT_EXPLORE_BUDGETS } from "../../../../lib/intelligence/retrieval/budgets.ts";
import type { WorkspaceIdentity } from "../../../../contracts/workspace.ts";
import type {
  ExploreGroup,
  ExploreItem,
  ExploreProviderReport,
  ExploreResult,
} from "../../../../contracts/tools.ts";
import {
  ROUTING_SNIPPET_MAX_LINES,
  createRoutingSearchTool,
  unifiedSearchRoutingExtension,
  type SearchPathRequest,
  type SearchTextRequest,
} from "../../../../benchmarks/agents/extensions/unified-search-routing.ts";

/**
 * Arm AR's no-mode `search` tool: the schema drops the mode selector and routes by argument shape
 * and intent, its description states verified snippets are edit-ready, and only the AR tool raises
 * the primary snippet line cap locally (80 lines) while sharing the global 40-line default.
 */

const roots: string[] = [];

after(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
});

function workspaceRoot(): WorkspaceIdentity {
  const root = mkdtempSync(join(tmpdir(), "unified-search-routing-"));
  roots.push(root);
  return { id: "workspace-routing-test", root };
}

interface ToolResult {
  readonly content: readonly { readonly type?: string; readonly text?: string }[];
  readonly isError?: boolean;
  readonly details?: unknown;
}

async function call(
  tool: ReturnType<typeof createRoutingSearchTool>,
  params: Record<string, unknown>,
  cwd: string,
): Promise<{ readonly text: string; readonly isError: boolean | undefined; readonly details: unknown }> {
  const result = (await tool.execute(
    "call-1",
    params as never,
    undefined,
    undefined,
    { cwd } as ExtensionToolContext,
  )) as unknown as ToolResult;
  return {
    text: result.content.map((block) => block.text ?? "").join(""),
    isError: result.isError,
    details: result.details,
  };
}

function item(overrides: Partial<ExploreItem> & Pick<ExploreItem, "group" | "relativePath">): ExploreItem {
  return {
    startLine: 1,
    endLine: 2,
    kind: "symbol",
    provenance: { provider: "codegraph", operation: "query --json" },
    confidence: "verified",
    freshness: "current",
    ...overrides,
  };
}

function group(name: ExploreGroup["group"], label: string, items: readonly ExploreItem[]): ExploreGroup {
  return { group: name, label, items: [...items] };
}

function result(
  query: string,
  groups: readonly ExploreGroup[],
  options: {
    readonly outcome?: ExploreResult["outcome"];
    readonly providers?: readonly ExploreProviderReport[];
    readonly message?: string;
  } = {},
): ExploreResult {
  const outcome = options.outcome ?? (groups.length > 0 ? "found" : "empty");
  const providers = options.providers ?? [
    { name: "codegraph", role: "structural", status: "answered" },
    { name: "ripgrep", role: "textual", status: "skipped" },
  ];
  return {
    outcome,
    query,
    intent: { shape: "identifier", mode: "structural" },
    groups: [...groups],
    coverage: {
      completeness: groups.length > 0 ? "complete-within-scope" : "partial",
      unresolved: [],
      limits: [],
      providers: [...providers],
      estimatedTokens: 8,
      truncated: false,
      deadlineMs: 30_000,
    },
    ...(outcome === "empty" || options.message !== undefined
      ? { message: options.message ?? "no matching evidence was found" }
      : {}),
  };
}

function found(query: string, overrides: Partial<ExploreItem> = {}): ExploreResult {
  return result(query, [
    group("primary", "Primary implementation", [
      item({
        group: "primary",
        relativePath: "src/session.ts",
        startLine: 4,
        endLine: 8,
        symbol: "refreshSession",
        ...overrides,
      }),
    ]),
  ]);
}

function unavailable(query: string): ExploreResult {
  return result(query, [], {
    outcome: "empty",
    providers: [
      { name: "codegraph", role: "structural", status: "unavailable", detail: "codegraph missing" },
      { name: "ripgrep", role: "textual", status: "no-matches", detail: "no text matched" },
    ],
  });
}

test("registers exactly one search tool with no mode field and an edit-ready bounded description", () => {
  const registered: Array<{ name?: string; description?: string }> = [];
  unifiedSearchRoutingExtension({
    registerTool: (tool: { name?: string; description?: string }) => registered.push(tool),
  } as never);
  assert.equal(registered.length, 1);
  assert.equal(registered[0]?.name, "search");

  const tool = createRoutingSearchTool();
  assert.equal(tool.name, "search");
  const properties = (tool.parameters as unknown as { properties: Record<string, unknown> }).properties;
  assert.deepEqual(
    Object.keys(properties).sort(),
    ["glob", "ignoreCase", "limit", "literal", "path", "pattern", "query", "scope"].sort(),
    "the schema exposes argument fields only and no mode selector",
  );
  assert.equal("mode" in properties, false, "mode is dropped entirely");
  assert.equal(Value.Check(tool.parameters, { mode: "auto" }), false, "a mode argument is rejected");
  assert.equal(Value.Check(tool.parameters, { query: "refreshSession" }), true);
  assert.equal(Value.Check(tool.parameters, { pattern: "maxRetries = 5" }), true);
  assert.equal(Value.Check(tool.parameters, { query: "who calls refreshSession", scope: "src" }), true);

  const description = tool.description;
  assert.match(description, /verified/i, "states snippets are verified");
  assert.match(description, /current bytes/i, "states snippets are current bytes");
  assert.match(description, /edit/i, "says snippets are usable directly to edit");
  assert.match(description, /without a separate/i, "says no separate read is needed when covered");
  assert.match(description, /pattern.*literal.*regex/i, "maps pattern to literal/regex text");
  assert.match(description, /query.*symbol/i, "maps query to a symbol");
  assert.match(description, /\btruncated\b/i, "reports truncation honestly");
  assert.equal(/\bmode\b/i.test(description), false, "description carries no mode enum/selector wording");
  assert.equal(/\btrust\b/i.test(description), false, "no unverified trust wording");
  assert.ok(
    Buffer.byteLength(description, "utf8") <= 1600,
    `description fits the 1600 UTF-8 byte budget (got ${Buffer.byteLength(description, "utf8")})`,
  );

  const snippet = tool.promptSnippet ?? "";
  assert.ok(snippet.length > 0, "prompt snippet is present");
  assert.match(snippet, /search/i);
  assert.ok(
    Buffer.byteLength(snippet, "utf8") <= 160,
    `prompt snippet fits the 160-byte budget (got ${Buffer.byteLength(snippet, "utf8")})`,
  );
  const guidelines = tool.promptGuidelines ?? [];
  assert.ok(guidelines.length > 0 && guidelines.length <= 3, "at most three guideline bullets");
  for (const guideline of guidelines) {
    assert.match(guideline, /search/i, `guideline names the tool: ${guideline}`);
  }
  const guidelineBytes = guidelines.reduce((sum, line) => sum + Buffer.byteLength(line, "utf8"), 0);
  assert.ok(guidelineBytes <= 512, `guidelines fit the 512-byte budget (got ${guidelineBytes})`);
});

test("pattern-only calls route to text, and path/glob-like shapes route to path without structural retrieval", async () => {
  const workspace = workspaceRoot();
  const textCalls: SearchTextRequest[] = [];
  const pathCalls: SearchPathRequest[] = [];
  let retrievals = 0;
  const tool = createRoutingSearchTool({
    resolveWorkspace: async () => ({ status: "resolved", workspace }),
    retrieve: async () => {
      retrievals += 1;
      return found("unexpected");
    },
    runText: async (request) => {
      textCalls.push(request);
      return "src/config.ts:12:maxRetries = 5";
    },
    runPath: async (request) => {
      pathCalls.push(request);
      return "src/a.ts\nsrc/b.ts";
    },
  });

  const text = await call(tool, { pattern: "maxRetries = 5", path: "src" }, workspace.root);
  assert.equal((text.details as { mode?: string }).mode, "text");
  assert.equal(textCalls.length, 1);
  assert.equal(textCalls[0]?.pattern, "maxRetries = 5");
  assert.equal(textCalls[0]?.path, "src");
  assert.equal(retrievals, 0, "pattern text never reaches structural retrieval");

  const glob = await call(tool, { pattern: "src/**/*.ts", path: "src" }, workspace.root);
  assert.equal((glob.details as { mode?: string }).mode, "path");
  assert.equal(pathCalls.at(-1)?.kind, "find");
  assert.equal(pathCalls.at(-1)?.pattern, "src/**/*.ts");
  assert.equal(pathCalls.at(-1)?.path, "src");

  const file = await call(tool, { pattern: "src/session.ts" }, workspace.root);
  assert.equal((file.details as { mode?: string }).mode, "path");
  assert.equal(pathCalls.at(-1)?.kind, "find");
  assert.equal(pathCalls.at(-1)?.pattern, "src/session.ts");
  assert.equal(retrievals, 0);
});

test("query identifiers and definition questions route to symbol, and path-like queries route to path", async () => {
  const workspace = workspaceRoot();
  const requests: ExploreRequest[] = [];
  const depsSeen: Array<ExploreRetrievalDeps | undefined> = [];
  const pathCalls: SearchPathRequest[] = [];
  const tool = createRoutingSearchTool({
    resolveWorkspace: async () => ({ status: "resolved", workspace }),
    retrieve: async (request, deps) => {
      requests.push(request);
      depsSeen.push(deps);
      return found(request.query);
    },
    runText: async () => "unused",
    runPath: async (request) => {
      pathCalls.push(request);
      return "src/a.ts";
    },
  });

  const identifier = await call(tool, { query: "refreshSession" }, workspace.root);
  assert.equal((identifier.details as { mode?: string }).mode, "symbol");
  assert.equal(requests.at(-1)?.query, "refreshSession");
  assert.equal(depsSeen.at(-1)?.structural !== undefined, true, "structural retrieval is composed");
  assert.equal(
    depsSeen.at(-1)?.budgets?.snippetMaxLines,
    ROUTING_SNIPPET_MAX_LINES,
    "AR passes its local snippet line cap into retrieval deps",
  );
  assert.equal(ROUTING_SNIPPET_MAX_LINES, 80);
  assert.equal(DEFAULT_EXPLORE_BUDGETS.snippetMaxLines, 40, "shared global snippet default stays 40");

  for (const query of [
    "where is refreshSession defined",
    "where is refreshSession located",
    "definition of refreshSession",
    "refreshSession defined",
  ]) {
    const response = await call(tool, { query }, workspace.root);
    assert.equal((response.details as { mode?: string }).mode, "symbol", `"${query}" routes to symbol`);
  }

  const path = await call(tool, { query: "src/**/*.ts", path: "src" }, workspace.root);
  assert.equal((path.details as { mode?: string }).mode, "path");
  assert.equal(pathCalls.at(-1)?.kind, "find");
  assert.equal(pathCalls.at(-1)?.pattern, "src/**/*.ts");
  assert.equal(pathCalls.at(-1)?.path, "src");

  const file = await call(tool, { query: "src/session.ts" }, workspace.root);
  assert.equal((file.details as { mode?: string }).mode, "path");
  assert.equal(pathCalls.at(-1)?.pattern, "src/session.ts");
});

test("relational questions route to callers, impact, flow and related", async () => {
  const workspace = workspaceRoot();
  const retrieved: string[] = [];
  const tool = createRoutingSearchTool({
    resolveWorkspace: async () => ({ status: "resolved", workspace }),
    retrieve: async (request) => {
      retrieved.push(request.query);
      return found(request.query);
    },
    runText: async () => "unused",
    runPath: async () => "unused",
  });

  const cases: ReadonlyArray<readonly [query: string, mode: string, queryShape?: RegExp]> = [
    ["who calls refreshSession", "callers", /who calls refreshSession/i],
    ["callers of refreshSession", "callers", /callers of refreshSession/i],
    ["importers of refreshSession", "callers"],
    ["consumers of refreshSession", "callers"],
    ["what breaks if I change refreshSession", "impact", /what breaks/i],
    ["impact of refreshSession", "impact", /impact/i],
    ["what is affected by refreshSession", "impact", /affected/i],
    ["how does execution flow through refreshSession", "flow", /flow|reach/i],
    ["how does startVitest reach deepMerge", "flow", /reach|flow/i],
    ["the chain through refreshSession", "flow", /chain|flow/i],
    ["related context for refreshSession", "related"],
    ["all about refreshSession", "related"],
  ];
  for (const [query, expectedMode, queryShape] of cases) {
    retrieved.length = 0;
    const response = await call(tool, { query }, workspace.root);
    assert.equal(
      (response.details as { mode?: string } | undefined)?.mode,
      expectedMode,
      `"${query}" routes to ${expectedMode}`,
    );
    assert.ok(retrieved.length >= 1, `"${query}" reaches structural retrieval`);
    if (queryShape !== undefined) {
      assert.match(retrieved[0] ?? "", queryShape, `"${query}" keeps its relational query shape`);
    }
    if (expectedMode === "related") {
      assert.ok(retrieved.length >= 3, `"${query}" asks definition, callers and imports`);
      assert.ok(retrieved.some((value) => /^who calls/i.test(value)));
      assert.ok(retrieved.some((value) => /^imports/i.test(value)));
    }
  }
});

test("an unavailable structural provider falls back to text search for an identifier", async () => {
  const workspace = workspaceRoot();
  const textCalls: SearchTextRequest[] = [];
  const tool = createRoutingSearchTool({
    resolveWorkspace: async () => ({ status: "resolved", workspace }),
    retrieve: async (request) => unavailable(request.query),
    runText: async (request) => {
      textCalls.push(request);
      return "src/fallback.ts:7: refreshSession()";
    },
    runPath: async () => "unused",
  });

  const response = await call(tool, { query: "refreshSession" }, workspace.root);
  assert.equal((response.details as { mode?: string }).mode, "symbol");
  assert.equal((response.details as { fallback?: string }).fallback, "text");
  assert.equal(textCalls.length, 1);
  assert.equal(textCalls[0]?.pattern, "refreshSession");
  assert.match(response.text, /structural retrieval unavailable/i);
  assert.match(response.text, /src\/fallback\.ts:7/);
});

test("truncated edit-ready snippets are reported honestly in the result", async () => {
  const workspace = workspaceRoot();
  const tool = createRoutingSearchTool({
    resolveWorkspace: async () => ({ status: "resolved", workspace }),
    retrieve: async (request) => found(request.query, { snippet: "  const session = make();\n", snippetTruncated: true }),
  });

  const response = await call(tool, { query: "refreshSession" }, workspace.root);
  assert.match(response.text, /src\/session\.ts:4-8/);
  assert.match(response.text, /snippet truncated by the per-item line budget/i);
  assert.equal(response.isError, undefined);
});
