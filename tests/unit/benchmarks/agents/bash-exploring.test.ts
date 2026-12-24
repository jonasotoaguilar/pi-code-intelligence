import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { Value } from "typebox/value";

import type { WorkspaceIdentity } from "../../../../contracts/workspace.ts";
import {
  BASH_EXPLORING_DESCRIPTION,
  BASH_EXPLORING_TOOL_NAME,
  bashExploringExtension,
  createBashExploringTool,
} from "../../../../benchmarks/agents/extensions/bash-exploring.ts";
import { armById } from "../../../../benchmarks/agents/arms.ts";

/**
 * Arm SX: benchmark-only alias named `bash_exploring` over the parameterized benchmark unified
 * search factory. The production `lib/pi/tools/search.ts` is untouched (noted confound: the alias
 * reuses the older benchmark search implementation). The tool registers under the alias name with
 * a question-oriented `query` description, executes like `search`, and swaps cleanly into the
 * arm's tools/backendTools in place of `search`.
 */

const roots: string[] = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function workspaceRoot(): WorkspaceIdentity {
  const root = mkdtempSync(join(tmpdir(), "bash-exploring-"));
  roots.push(root);
  return { id: "workspace-test", root };
}

test("registers exactly one callable tool named bash_exploring with a question-oriented query schema", () => {
  const registered: Array<{ name?: string; description?: string; parameters?: unknown }> = [];
  bashExploringExtension({
    registerTool: (tool: { name?: string; description?: string; parameters?: unknown }) =>
      registered.push(tool),
  } as never);
  assert.equal(registered.length, 1);
  assert.equal(registered[0]?.name, BASH_EXPLORING_TOOL_NAME);
  assert.equal(BASH_EXPLORING_TOOL_NAME, "bash_exploring");

  const tool = createBashExploringTool();
  assert.equal(tool.name, "bash_exploring");
  assert.match(tool.description ?? "", /query/i, "description leads with the question/query input");
  assert.match(tool.description ?? "", /who calls/i, "description gives the question form");
  assert.match(tool.description ?? "", /bash_exploring\(\{query:/, "description shows the call shape");
  assert.match(BASH_EXPLORING_DESCRIPTION, /static|candidate/i, "caveats carried over from search");
  assert.equal(Value.Check(tool.parameters, { query: "who calls refreshSession?" }), true);
  assert.equal(Value.Check(tool.parameters, { query: "src/**/*.ts" }), true);
  const props = (tool.parameters as unknown as { properties: Record<string, unknown> }).properties;
  assert.ok("query" in props, "schema publishes query");
  assert.match(
    String((props.query as { description?: string }).description ?? ""),
    /question|who calls/i,
    "query description is question-oriented",
  );
});

test("bash_exploring executes like search: question routes to callers, glob routes to path", async () => {
  const workspace = workspaceRoot();
  const queries: string[] = [];
  const tool = createBashExploringTool({
    resolveWorkspace: async () => ({ status: "resolved", workspace }),
    retrieve: async (request: { query: string }) => {
      queries.push(request.query);
      return {
        outcome: "found",
        query: request.query,
        intent: { shape: "identifier", mode: "structural" },
        groups: [
          {
            group: "caller",
            label: "Caller",
            items: [
              {
                group: "caller",
                relativePath: "src/a.ts",
                startLine: 3,
                endLine: 5,
                kind: "relation",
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
          providers: [{ name: "codegraph", role: "structural", status: "answered" }],
          estimatedTokens: 8,
          truncated: false,
          deadlineMs: 30_000,
        },
      } as never;
    },
    runPath: async () => "src/a.ts\nsrc/b.ts",
  });

  const result = (await tool.execute(
    "call-1",
    { query: "who calls refreshSession?" } as never,
    undefined,
    undefined,
    { cwd: workspace.root } as ExtensionToolContext,
  )) as unknown as { content: readonly { text?: string }[]; isError?: boolean };
  assert.equal(result.isError, undefined, "alias is actually callable");
  assert.match(result.content.map((b) => b.text ?? "").join(""), /src\/a\.ts:3-5/);
  assert.ok(queries.some((q) => /who calls refreshSession/i.test(q)), `caller query sent: ${queries.join(" | ")}`);

  const glob = (await tool.execute(
    "call-2",
    { query: "src/**/*.ts" } as never,
    undefined,
    undefined,
    { cwd: workspace.root } as ExtensionToolContext,
  )) as unknown as { content: readonly { text?: string }[] };
  assert.match(glob.content.map((b) => b.text ?? "").join(""), /src\/a\.ts/);
});

test("SX swaps bash_exploring for search in tools/backendTools on the S base and stays callable via extension list", () => {
  const sx = armById("SX");
  const s = armById("S");
  assert.deepEqual(sx.tools, [...s.tools.filter((name) => name !== "search"), "bash_exploring"]);
  assert.deepEqual(sx.backendTools, ["bash_exploring"]);
  assert.equal(sx.tools.includes("search"), false);
  // Production read/edit/bash replacement surface stays: same integration and quiet cellEnv as S.
  assert.deepEqual(sx.integration, s.integration);
  assert.deepEqual(sx.cellEnv, s.cellEnv);
  assert.deepEqual(sx.features, s.features);
  assert.ok(
    sx.extensions.includes("benchmarks/agents/extensions/bash-exploring.ts"),
    "the alias extension is loaded",
  );
  assert.equal(
    sx.extensions.includes("benchmarks/agents/extensions/unified-search.ts"),
    false,
    "the plain search bench extension is not also loaded (it would register search)",
  );
});
