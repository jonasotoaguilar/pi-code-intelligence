import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { Value } from "typebox/value";

import type { ExploreRequest, ExploreRetrievalDeps } from "../../../../lib/intelligence/retrieval/retrieve.ts";
import type { WorkspaceIdentity } from "../../../../contracts/workspace.ts";
import type {
  ExploreGroup,
  ExploreItem,
  ExploreProviderReport,
  ExploreResult,
} from "../../../../contracts/tools.ts";
import {
  SEARCH_MODES,
  createUnifiedSearchTool,
  unifiedSearchExtension,
  type SearchPathRequest,
  type SearchTextRequest,
} from "../../../../benchmarks/agents/extensions/unified-search.ts";

/**
 * Arm U's unified `search` tool: one declared tool with a mode selector. These cases pin the
 * published surface, that `text`/`path` stay text/path, that structural modes go through the
 * package retrieval pipeline, that structural unavailability falls back to text or path, and that
 * `related` bundles definition, references, callers, tests and imports into one answer.
 */

const roots: string[] = [];

after(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
});

function workspaceRoot(): WorkspaceIdentity {
  const root = mkdtempSync(join(tmpdir(), "unified-search-"));
  roots.push(root);
  return { id: "workspace-test", root };
}

interface ToolResult {
  readonly content: readonly { readonly type?: string; readonly text?: string }[];
  readonly isError?: boolean;
  readonly details?: unknown;
}

async function call(
  tool: ReturnType<typeof createUnifiedSearchTool>,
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

function found(query: string, symbol = "refreshSession"): ExploreResult {
  return result(query, [
    group("primary", "Primary implementation", [
      item({ group: "primary", relativePath: "src/session.ts", startLine: 4, endLine: 8, symbol: symbol }),
    ]),
  ]);
}

test("registers exactly one wide search tool whose mode enum covers all eight modes", () => {
  const registered: Array<{ name?: string; description?: string }> = [];
  unifiedSearchExtension({
    registerTool: (tool: { name?: string; description?: string }) => registered.push(tool),
  } as never);
  assert.equal(registered.length, 1);
  assert.equal(registered[0]?.name, "search");

  const tool = createUnifiedSearchTool();
  assert.equal(tool.name, "search");
  assert.deepEqual([...SEARCH_MODES], [
    "auto",
    "text",
    "path",
    "symbol",
    "callers",
    "impact",
    "flow",
    "related",
  ]);
  const description = tool.description;
  assert.ok(description.length > 250, `the unified description is wider than a single old tool: ${description.length}`);
  for (const word of ["grep", "find", "list", "symbol", "callers", "impact", "flow", "related"]) {
    assert.match(description, new RegExp(word, "i"), `description names ${word}`);
  }
  assert.match(description, /defaults to auto/i, "description states an omitted mode defaults to auto");
  assert.ok(
    description.search(/callers/i) < description.search(/grep/i),
    "the description leads with the relational triggers before text/grep",
  );
  const modeSchema = (tool.parameters as unknown as { properties: { mode: { description?: string } } }).properties.mode;
  assert.match(modeSchema.description ?? "", /callers/i, "mode description leads with relational triggers");
  assert.match(modeSchema.description ?? "", /defaults to auto/i, "mode description states the default");
  for (const mode of SEARCH_MODES) {
    assert.equal(Value.Check(tool.parameters, { mode }), true, `${mode} validates`);
  }
  assert.equal(Value.Check(tool.parameters, { mode: "bogus" }), false);
  assert.equal(Value.Check(tool.parameters, {}), true, "mode may be omitted and defaults to auto");
  const snippet = tool.promptSnippet ?? "";
  assert.match(snippet, /callers/i, "prompt snippet names the relational triggers");
  assert.match(snippet, /impact/i);
  assert.match(snippet, /flow/i);
  assert.match(snippet, /related/i);
  const guidelines = tool.promptGuidelines ?? [];
  assert.ok(guidelines.length > 0 && guidelines.length <= 3, "at most three guideline bullets");
  for (const guideline of guidelines) {
    assert.match(guideline, /search/i, `guideline names the tool: ${guideline}`);
  }
  assert.ok(guidelines.some((guideline) => /callers/i.test(guideline)), "a guideline names callers");
});

test("text mode runs the textual path and never reaches structural retrieval", async () => {
  const workspace = workspaceRoot();
  const textCalls: SearchTextRequest[] = [];
  let retrievals = 0;
  const tool = createUnifiedSearchTool({
    resolveWorkspace: async () => ({ status: "resolved", workspace }),
    retrieve: async () => {
      retrievals += 1;
      return found("unexpected");
    },
    runText: async (request) => {
      textCalls.push(request);
      return "src/a.ts:3: const refreshSession = makeSession();";
    },
    runPath: async () => "unused",
  });

  const response = await call(tool, { mode: "text", pattern: "refreshSession", path: "src" }, workspace.root);
  assert.equal(retrievals, 0, "text mode does not call the retrieval pipeline");
  assert.equal(textCalls.length, 1);
  assert.equal(textCalls[0]?.cwd, workspace.root);
  assert.equal(textCalls[0]?.pattern, "refreshSession");
  assert.equal(textCalls[0]?.path, "src");
  assert.match(response.text, /refreshSession/);
  assert.equal(response.isError, undefined);
});

test("path mode finds files by glob and lists a directory when no pattern is given", async () => {
  const workspace = workspaceRoot();
  const pathCalls: SearchPathRequest[] = [];
  let retrievals = 0;
  const tool = createUnifiedSearchTool({
    resolveWorkspace: async () => ({ status: "resolved", workspace }),
    retrieve: async () => {
      retrievals += 1;
      return found("unexpected");
    },
    runText: async () => "unused",
    runPath: async (request) => {
      pathCalls.push(request);
      return request.kind === "ls" ? "src/" : "src/a.ts\nsrc/b.ts";
    },
  });

  const find = await call(tool, { mode: "path", pattern: "src/**/*.ts", path: "src" }, workspace.root);
  assert.equal(find.text, "src/a.ts\nsrc/b.ts");
  assert.equal(pathCalls[0]?.kind, "find");
  assert.equal(pathCalls[0]?.pattern, "src/**/*.ts");
  assert.equal(pathCalls[0]?.path, "src");

  const list = await call(tool, { mode: "path", query: "src" }, workspace.root);
  assert.equal(list.text, "src/");
  assert.equal(pathCalls[1]?.kind, "ls");
  assert.equal(pathCalls[1]?.path, "src");
  assert.equal(retrievals, 0, "path mode does not call the retrieval pipeline");
});

test("symbol, callers, impact and flow all route through structural retrieval with their query shape", async () => {
  const workspace = workspaceRoot();
  const requests: Array<{ readonly query: string; readonly structural: boolean }> = [];
  const retrieve = async (request: ExploreRequest, deps?: ExploreRetrievalDeps): Promise<ExploreResult> => {
    requests.push({ query: request.query, structural: deps?.structural !== undefined });
    return found(request.query);
  };
  const tool = createUnifiedSearchTool({
    resolveWorkspace: async () => ({ status: "resolved", workspace }),
    retrieve,
  });

  const cases: ReadonlyArray<readonly [mode: string, input: string, pattern: RegExp]> = [
    ["symbol", "refreshSession", /^refreshSession$/],
    ["callers", "refreshSession", /who calls refreshSession/i],
    ["impact", "refreshSession", /what breaks if I change refreshSession/i],
    ["flow", "startVitest to deepMerge", /(flow|reach).*startVitest to deepMerge/i],
  ];
  for (const [mode, input, expected] of cases) {
    requests.length = 0;
    const response = await call(tool, { mode, query: input }, workspace.root);
    assert.equal(requests.length, 1, `${mode} asks structural retrieval once`);
    assert.match(requests[0]?.query ?? "", expected, `${mode} query shape`);
    assert.equal(requests[0]?.structural, true, `${mode} composes the structural provider`);
    assert.match(response.text, /src\/session\.ts:4-8/, `${mode} renders the verified location`);
  }
});

test("auto routes relational questions to callers/impact/flow/related and literal shapes to text or path", async () => {
  const workspace = workspaceRoot();
  const retrieved: string[] = [];
  const textCalls: SearchTextRequest[] = [];
  const pathCalls: SearchPathRequest[] = [];
  const tool = createUnifiedSearchTool({
    resolveWorkspace: async () => ({ status: "resolved", workspace }),
    retrieve: async (request) => {
      retrieved.push(request.query);
      return found(request.query);
    },
    runText: async (request) => {
      textCalls.push(request);
      return "text result";
    },
    runPath: async (request) => {
      pathCalls.push(request);
      return "path result";
    },
  });

  const relational: ReadonlyArray<readonly [string, string, string, RegExp]> = [
    ["who calls refreshSession", "callers", "callers", /who calls refreshSession/i],
    ["what breaks if I change refreshSession", "impact", "impact", /what breaks/i],
    ["how does a request flow through the middleware", "flow", "flow", /flow|reach/i],
    ["related context for refreshSession", "related", "related", /refreshSession/],
  ];
  for (const [query, expectedMode, label, queryShape] of relational) {
    retrieved.length = 0;
    const response = await call(tool, { mode: "auto", query }, workspace.root);
    assert.equal(
      (response.details as { mode?: string } | undefined)?.mode,
      expectedMode,
      `${label}: auto routes "${query}" to ${expectedMode}`,
    );
    assert.ok(retrieved.length >= 1, `${label}: structural retrieval was used`);
    assert.match(retrieved[0] ?? "", queryShape, `${label}: relational query shape`);
  }

  const omitted = await call(tool, { query: "who calls refreshSession" }, workspace.root);
  assert.equal((omitted.details as { mode?: string } | undefined)?.mode, "callers", "omitted mode defaults to auto");

  const literalPattern = await call(tool, { mode: "auto", pattern: "maxRetries = 5" }, workspace.root);
  assert.equal((literalPattern.details as { mode?: string } | undefined)?.mode, "text");
  assert.equal(textCalls.at(-1)?.pattern, "maxRetries = 5");

  const regexQuery = await call(tool, { mode: "auto", query: "refreshSession\\\\(" }, workspace.root);
  assert.equal((regexQuery.details as { mode?: string } | undefined)?.mode, "text");
  assert.equal(textCalls.at(-1)?.pattern, "refreshSession\\\\(");

  const globQuery = await call(tool, { mode: "auto", query: "src/**/*.ts" }, workspace.root);
  assert.equal((globQuery.details as { mode?: string } | undefined)?.mode, "path");
  assert.equal(pathCalls.at(-1)?.kind, "find");
});

test("auto routes identifiers structurally, globs to path and pattern-only calls to text", async () => {
  const workspace = workspaceRoot();
  const retrieved: string[] = [];
  const textCalls: SearchTextRequest[] = [];
  const pathCalls: SearchPathRequest[] = [];
  const tool = createUnifiedSearchTool({
    resolveWorkspace: async () => ({ status: "resolved", workspace }),
    retrieve: async (request) => {
      retrieved.push(request.query);
      return found(request.query);
    },
    runText: async (request) => {
      textCalls.push(request);
      return "text result";
    },
    runPath: async (request) => {
      pathCalls.push(request);
      return "path result";
    },
  });

  await call(tool, { mode: "auto", query: "refreshSession" }, workspace.root);
  assert.deepEqual(retrieved, ["refreshSession"]);
  assert.equal(textCalls.length, 0);
  assert.equal(pathCalls.length, 0);

  const path = await call(tool, { mode: "auto", query: "src/**/*.ts" }, workspace.root);
  assert.equal(path.text, "path result");
  assert.equal(pathCalls[0]?.kind, "find");
  assert.equal(pathCalls[0]?.pattern, "src/**/*.ts");

  const text = await call(tool, { mode: "auto", pattern: "maxRetries = 5" }, workspace.root);
  assert.equal(text.text, "text result");
  assert.equal(textCalls[0]?.pattern, "maxRetries = 5");
});

test("an unavailable structural provider falls back to text, and to path for a path-like query", async () => {
  const workspace = workspaceRoot();
  const unavailable = (query: string): ExploreResult =>
    result(query, [], {
      outcome: "empty",
      providers: [
        { name: "codegraph", role: "structural", status: "unavailable", detail: "codegraph missing" },
        { name: "ripgrep", role: "textual", status: "no-matches", detail: "no text matched" },
      ],
    });
  const textCalls: SearchTextRequest[] = [];
  const pathCalls: SearchPathRequest[] = [];
  const tool = createUnifiedSearchTool({
    resolveWorkspace: async () => ({ status: "resolved", workspace }),
    retrieve: async (request) => unavailable(request.query),
    runText: async (request) => {
      textCalls.push(request);
      return "src/fallback.ts:7: refreshSession()";
    },
    runPath: async (request) => {
      pathCalls.push(request);
      return "src/fallback.ts";
    },
  });

  const byText = await call(tool, { mode: "symbol", query: "refreshSession" }, workspace.root);
  assert.equal(textCalls.length, 1);
  assert.equal(pathCalls.length, 0);
  assert.equal(textCalls[0]?.pattern, "refreshSession");
  assert.match(byText.text, /structural retrieval unavailable/i);
  assert.match(byText.text, /src\/fallback\.ts:7/);

  const byPath = await call(tool, { mode: "symbol", query: "src/fallback.ts" }, workspace.root);
  assert.equal(pathCalls.length, 1);
  assert.equal(pathCalls[0]?.kind, "find");
  assert.equal(pathCalls[0]?.pattern, "src/fallback.ts");
  assert.match(byPath.text, /src\/fallback\.ts/);
});

test("related returns one bundled answer with definition, references, callers, tests and imports", async () => {
  const workspace = workspaceRoot();
  const queries: string[] = [];
  const tool = createUnifiedSearchTool({
    resolveWorkspace: async () => ({ status: "resolved", workspace }),
    retrieve: async (request) => {
      queries.push(request.query);
      if (/^who calls/i.test(request.query)) {
        return result(request.query, [
          group("caller", "Caller", [
            item({
              group: "caller",
              kind: "relation",
              relativePath: "src/caller.ts",
              startLine: 9,
              endLine: 9,
              symbol: "caller",
              relatedSymbol: "refreshSession",
            }),
          ]),
        ]);
      }
      if (/^import/i.test(request.query)) {
        return result(request.query, [
          group("dependency", "Dependency", [
            item({
              group: "dependency",
              kind: "source",
              relativePath: "src/imports.ts",
              startLine: 1,
              endLine: 1,
              symbol: "refreshSession",
            }),
          ]),
        ]);
      }
      return result(request.query, [
        group("primary", "Primary implementation", [
          item({ group: "primary", relativePath: "src/definition.ts", startLine: 2, endLine: 6, symbol: "refreshSession" }),
        ]),
        group("reference", "Reference", [
          item({ group: "reference", kind: "source", relativePath: "src/references.ts", startLine: 12, endLine: 12 }),
        ]),
        group("test", "Test candidate", [
          item({ group: "test", kind: "source", relativePath: "tests/session.test.ts", startLine: 3, endLine: 5 }),
        ]),
      ]);
    },
  });

  const response = await call(tool, { mode: "related", query: "refreshSession" }, workspace.root);
  assert.ok(queries.length >= 3, `related asks definition, callers and imports: ${queries.join(" | ")}`);
  assert.ok(queries.some((query) => /^who calls/i.test(query)), `caller query: ${queries.join(" | ")}`);
  assert.ok(queries.some((query) => /^import/i.test(query)), `imports query: ${queries.join(" | ")}`);
  for (const expected of [
    "src/definition.ts:2-6",
    "src/references.ts:12-12",
    "tests/session.test.ts:3-5",
    "src/caller.ts:9-9",
    "src/imports.ts:1-1",
  ]) {
    assert.ok(response.text.includes(expected), `related bundles ${expected}:\n${response.text}`);
  }
  assert.equal(response.isError, undefined);
});
