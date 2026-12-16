import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { Value } from "typebox/value";

import type { ExploreRequest, ExploreRetrievalDeps } from "../../../../lib/intelligence/retrieval/retrieve.ts";
import type { WorkspaceIdentity } from "../../../../contracts/workspace.ts";
import type { ExploreResult } from "../../../../contracts/tools.ts";
import {
  aliasFindExtension,
  createFindAliasTool,
  type FindPathRequest,
} from "../../../../benchmarks/agents/extensions/alias-find.ts";

/**
 * Arm F's same-name `find`: the model keeps the native name and habit, but symbol, identifier and
 * question patterns are answered by the structural/explore pipeline, with path matching as the
 * direct route for globs/paths and the fallback when structural retrieval cannot answer.
 */

const roots: string[] = [];

after(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
});

function workspaceRoot(): WorkspaceIdentity {
  const root = mkdtempSync(join(tmpdir(), "alias-find-"));
  roots.push(root);
  return { id: "workspace-alias-find", root };
}

interface ToolResult {
  readonly content: readonly { readonly type?: string; readonly text?: string }[];
  readonly isError?: boolean;
}

async function call(
  tool: ReturnType<typeof createFindAliasTool>,
  params: Record<string, unknown>,
  cwd: string,
): Promise<{ readonly text: string; readonly isError: boolean | undefined }> {
  const result = (await tool.execute(
    "call-1",
    params as never,
    undefined,
    undefined,
    { cwd } as ExtensionToolContext,
  )) as unknown as ToolResult;
  return { text: result.content.map((block) => block.text ?? "").join(""), isError: result.isError };
}

function found(query: string): ExploreResult {
  return {
    outcome: "found",
    query,
    intent: { shape: "identifier", mode: "structural" },
    groups: [
      {
        group: "primary",
        label: "Primary implementation",
        items: [
          {
            group: "primary",
            kind: "symbol",
            relativePath: "src/session.ts",
            startLine: 4,
            endLine: 8,
            symbol: "refreshSession",
            provenance: { provider: "codegraph", operation: "query --json" },
            confidence: "verified",
            freshness: "current",
          },
        ],
      },
    ],
    coverage: {
      completeness: "complete-within-scope",
      unresolved: [],
      limits: [],
      providers: [
        { name: "codegraph", role: "structural", status: "answered" },
        { name: "ripgrep", role: "textual", status: "skipped" },
      ],
      estimatedTokens: 8,
      truncated: false,
      deadlineMs: 30_000,
    },
  };
}

function unavailable(query: string): ExploreResult {
  return {
    outcome: "empty",
    query,
    intent: { shape: "identifier", mode: "structural" },
    groups: [],
    coverage: {
      completeness: "partial",
      unresolved: [],
      limits: [],
      providers: [
        { name: "codegraph", role: "structural", status: "unavailable", detail: "codegraph missing" },
        { name: "ripgrep", role: "textual", status: "no-matches" },
      ],
      estimatedTokens: 0,
      truncated: false,
      deadlineMs: 30_000,
    },
    message: "no matching evidence was found",
  };
}

test("registers one tool named find with a symbol/question-aware surface", () => {
  const registered: Array<{ name?: string; description?: string }> = [];
  aliasFindExtension({
    registerTool: (tool: { name?: string; description?: string }) => registered.push(tool),
  } as never);
  assert.equal(registered.length, 1);
  assert.equal(registered[0]?.name, "find");

  const tool = createFindAliasTool();
  assert.equal(tool.name, "find");
  for (const word of ["symbol", "identifier", "question", "glob", "path"]) {
    assert.match(tool.description, new RegExp(word, "i"), `description names ${word}`);
  }
  assert.equal(Value.Check(tool.parameters, {}), false, "pattern is required");
  assert.equal(Value.Check(tool.parameters, { pattern: "refreshSession" }), true);
  assert.equal(Value.Check(tool.parameters, { pattern: "src/**/*.ts", path: "src", limit: 50 }), true);
});

test("symbol and identifier patterns route through the structural/explore pipeline", async () => {
  const workspace = workspaceRoot();
  const queries: Array<{ readonly query: string; readonly structural: boolean }> = [];
  const pathCalls: FindPathRequest[] = [];
  const retrieve = async (request: ExploreRequest, deps?: ExploreRetrievalDeps): Promise<ExploreResult> => {
    queries.push({ query: request.query, structural: deps?.structural !== undefined });
    return found(request.query);
  };
  const tool = createFindAliasTool({
    resolveWorkspace: async () => ({ status: "resolved", workspace }),
    retrieve,
    pathSearch: async (request) => {
      pathCalls.push(request);
      return "unused";
    },
  });

  const response = await call(tool, { pattern: "refreshSession" }, workspace.root);
  assert.deepEqual(queries, [{ query: "refreshSession", structural: true }]);
  assert.equal(pathCalls.length, 0, "a structural answer does not fall back to path matching");
  assert.match(response.text, /src\/session\.ts:4-8/);
  assert.match(response.text, /refreshSession/);
});

test("a question pattern is passed whole to the explore pipeline", async () => {
  const workspace = workspaceRoot();
  const queries: string[] = [];
  const tool = createFindAliasTool({
    resolveWorkspace: async () => ({ status: "resolved", workspace }),
    retrieve: async (request) => {
      queries.push(request.query);
      return found(request.query);
    },
    pathSearch: async () => "unused",
  });

  await call(tool, { pattern: "who calls refreshSession?" }, workspace.root);
  assert.deepEqual(queries, ["who calls refreshSession?"]);
});

test("glob and path patterns use path matching directly and never ask structural retrieval", async () => {
  const workspace = workspaceRoot();
  const pathCalls: FindPathRequest[] = [];
  let retrievals = 0;
  const tool = createFindAliasTool({
    resolveWorkspace: async () => ({ status: "resolved", workspace }),
    retrieve: async () => {
      retrievals += 1;
      return found("unexpected");
    },
    pathSearch: async (request) => {
      pathCalls.push(request);
      return "src/a.ts\nsrc/b.ts";
    },
  });

  const glob = await call(tool, { pattern: "src/**/*.ts", path: "src", limit: 10 }, workspace.root);
  assert.equal(glob.text, "src/a.ts\nsrc/b.ts");
  assert.equal(retrievals, 0);
  assert.equal(pathCalls[0]?.pattern, "src/**/*.ts");
  assert.equal(pathCalls[0]?.path, "src");
  assert.equal(pathCalls[0]?.limit, 10);

  const path = await call(tool, { pattern: "src/session.ts" }, workspace.root);
  assert.equal(path.text, "src/a.ts\nsrc/b.ts");
  assert.equal(retrievals, 0);
  assert.equal(pathCalls[1]?.pattern, "src/session.ts");
});

test("an empty or unavailable structural answer falls back to path matching for the pattern's term", async () => {
  const workspace = workspaceRoot();
  const pathCalls: FindPathRequest[] = [];
  const tool = createFindAliasTool({
    resolveWorkspace: async () => ({ status: "resolved", workspace }),
    retrieve: async (request) => unavailable(request.query),
    pathSearch: async (request) => {
      pathCalls.push(request);
      return "src/refresh-session.ts";
    },
  });

  const response = await call(tool, { pattern: "refreshSession", path: "src" }, workspace.root);
  assert.equal(pathCalls.length, 1);
  assert.match(pathCalls[0]?.pattern ?? "", /refreshSession/);
  assert.equal(pathCalls[0]?.pattern, "*refreshSession*");
  assert.equal(pathCalls[0]?.path, "src");
  assert.match(response.text, /structural|fallback/i);
  assert.match(response.text, /src\/refresh-session\.ts/);

  const question = await call(tool, { pattern: "who calls refreshSession?" }, workspace.root);
  assert.equal(pathCalls.length, 2);
  assert.equal(pathCalls[1]?.pattern, "*refreshSession*", "a question falls back to its identifier term");
  assert.match(question.text, /src\/refresh-session\.ts/);
});
