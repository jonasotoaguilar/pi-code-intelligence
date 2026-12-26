import assert from "node:assert/strict";
import { test } from "node:test";

import { Value } from "typebox/value";

import { armById, featureLayerForArm } from "../../../../benchmarks/agents/arms.ts";
import {
  L1S_MAX_LIMIT,
  LN_TOOL_NAME,
  createL1SSearchTool,
  l1sSearchExtension,
} from "../../../../benchmarks/agents/extensions/l1s-search.ts";
import { DISCOVERY_V1_ENV } from "../../../../benchmarks/agents/extensions/discovery-v1.ts";
import { SEARCH_V1 } from "../../../../benchmarks/agents/variants/discovery-v1.ts";
import { SearchInputSchema, type SearchToolDeps } from "../../../../lib/pi/tools/search.ts";
import type { Evidence } from "../../../../contracts/evidence.ts";
import type { WorkspaceResolution } from "../../../../lib/workspace/identity.ts";
import {
  createFixture,
  evidenceResult,
  fakeStructural,
  fakeTextual,
  refTo,
  sha256,
} from "../../intelligence/support.ts";

/**
 * L1S/LN (T25, S64): the bench extension registers the real `createSearchTool` handler under the
 * exact SEARCH_V1 declaration (name `search`, or `code_search` for LN), with the public maximum
 * of 40 applied when `limit` is absent. Real-handler behaviour is exercised through injected
 * provider doubles (the established pattern in tests/unit/pi/tools/search.test.ts); the handler
 * itself is always the production factory's.
 */

function textOf(result: any): string {
  return ((result?.content ?? []) as readonly { text?: string }[]).map((b) => b.text ?? "").join("");
}

function fakeInner() {
  const calls: Array<Record<string, unknown>> = [];
  const inner = {
    name: "search",
    label: "Search",
    description: "production description (must not leak into the L1S declaration)",
    parameters: SearchInputSchema,
    async execute(_id: string, params: Record<string, unknown>) {
      calls.push(params);
      return {
        content: [{ type: "text" as const, text: "evidence" }],
        details: { mode: "text" },
      } as never;
    },
  };
  return { inner: inner as never, calls };
}

async function call(tool: any, params: unknown, cwd: string = process.cwd()) {
  return tool.execute("call-1", params, undefined, undefined, {
    cwd,
    sessionManager: { getSessionId: () => "session-l1s", getLeafId: () => "leaf-l1s" },
    isProjectTrusted: () => false,
    signal: undefined,
  });
}

test("L1S effective profile: exact SEARCH_V1 name/description/snippet/guidelines/schema", () => {
  const { inner } = fakeInner();
  const tool = createL1SSearchTool({ inner });
  assert.equal(tool.name, SEARCH_V1.name);
  assert.equal(tool.name, "search");
  assert.equal(tool.description, SEARCH_V1.description);
  assert.equal(tool.promptSnippet, SEARCH_V1.promptSnippet);
  assert.deepEqual([...(tool.promptGuidelines ?? [])], [...SEARCH_V1.promptGuidelines]);
  const declared = JSON.parse(JSON.stringify(tool.parameters)) as unknown;
  assert.deepEqual(declared, SEARCH_V1.parameters, "declared parameters JSON is exactly the SEARCH_V1 literal");
  const props = Object.keys((tool.parameters as any).properties).sort();
  assert.deepEqual(props, ["limit", "offset", "query", "scope"]);
  assert.deepEqual([...(tool.parameters as any).required], ["query"]);
  // Schema enforcement: the 1..40 limit range and the closed 4-property shape are real.
  for (const ok of [{ query: "x" }, { query: "x", limit: 1 }, { query: "x", limit: 40 }, { query: "x", scope: "src", offset: 0 }]) {
    assert.equal(Value.Check(tool.parameters as never, ok), true, JSON.stringify(ok));
  }
  for (const bad of [{}, { query: "" }, { query: "x", limit: 0 }, { query: "x", limit: 41 }, { query: "x", regex: true }, { query: "x", workdir: "y" }]) {
    assert.equal(Value.Check(tool.parameters as never, bad), false, JSON.stringify(bad));
  }
});

test("LN effective profile: same declaration as L1S except the registered name code_search", () => {
  const { inner } = fakeInner();
  const l1s = createL1SSearchTool({ inner });
  const ln = createL1SSearchTool({ inner, toolName: LN_TOOL_NAME });
  assert.equal(LN_TOOL_NAME, "code_search");
  assert.equal(ln.name, "code_search");
  assert.equal(l1s.name, "search");
  assert.equal(ln.description, l1s.description);
  assert.equal(ln.promptSnippet, l1s.promptSnippet);
  assert.deepEqual([...(ln.promptGuidelines ?? [])], [...(l1s.promptGuidelines ?? [])]);
  assert.deepEqual(
    JSON.parse(JSON.stringify(ln.parameters)),
    JSON.parse(JSON.stringify(l1s.parameters)),
    "LN parameters are byte-identical to L1S",
  );
  assert.equal(ln.label, l1s.label, "no other model-facing field moves with the rename");
});

test("handler forwarding: absent limit becomes the public maximum 40; explicit limit honoured and clamped; only SEARCH_V1 fields forwarded", async () => {
  const { inner, calls } = fakeInner();
  const tool = createL1SSearchTool({ inner });
  assert.equal(L1S_MAX_LIMIT, 40);

  await call(tool, { query: "parseConfig" });
  assert.deepEqual(calls.at(-1), { query: "parseConfig", limit: 40 }, "absent limit applies the 40 cap");

  await call(tool, { query: "parseConfig", limit: 5 });
  assert.deepEqual(calls.at(-1), { query: "parseConfig", limit: 5 }, "explicit limit below the cap is preserved");

  await call(tool, { query: "parseConfig", limit: 41 });
  assert.deepEqual(calls.at(-1), { query: "parseConfig", limit: 40 }, "explicit limit above the cap is clamped to 40");

  await call(tool, { query: "parseConfig", scope: "src", offset: 3, regex: true, workdir: "elsewhere" });
  assert.deepEqual(
    calls.at(-1),
    { query: "parseConfig", scope: "src", offset: 3, limit: 40 },
    "only query/scope/limit/offset reach the handler; scope only restricts (forwarded verbatim)",
  );
});

test("extension registers exactly one tool: search for L1S, code_search for LN (no simultaneous alias)", () => {
  for (const [variant, expected] of [[undefined, "search"], ["L1S", "search"], ["LN", "code_search"]] as const) {
    const registered: Array<{ name?: string }> = [];
    const previous = process.env[DISCOVERY_V1_ENV];
    if (variant === undefined) delete process.env[DISCOVERY_V1_ENV];
    else process.env[DISCOVERY_V1_ENV] = variant;
    try {
      l1sSearchExtension({ registerTool: (t: { name?: string }) => registered.push(t) } as never);
    } finally {
      if (previous === undefined) delete process.env[DISCOVERY_V1_ENV];
      else process.env[DISCOVERY_V1_ENV] = previous;
    }
    assert.equal(registered.length, 1, `${variant ?? "unset"} registers exactly one tool`);
    assert.equal(registered[0]?.name, expected);
  }
});

test("arm wiring: L1S/LN tools, extensions, layer suppresses production search and rewrite", () => {
  const l1s = armById("L1S");
  const ln = armById("LN");
  const l0s = armById("L0S");
  assert.ok(l1s.tools.includes("search"));
  assert.deepEqual([...l1s.tools].sort(), [...l0s.tools].sort(), "L1S keeps the L0S catalog");
  assert.ok(ln.tools.includes("code_search"));
  assert.equal(ln.tools.includes("search"), false, "LN declares no simultaneous search alias");
  assert.deepEqual(
    [...ln.tools].sort(),
    [...l0s.tools.filter((n) => n !== "search"), "code_search"].sort(),
    "LN catalog is L0S with only the name swapped",
  );
  for (const arm of [l1s, ln]) {
    assert.ok(arm.extensions.includes("benchmarks/agents/extensions/l1s-search.ts"), `${arm.id} loads the bench extension`);
    assert.deepEqual(
      featureLayerForArm(arm),
      { features: { search: false, rewrite: false }, integration: { mode: "additive", replaceTools: [] } },
      `${arm.id} layer suppresses production search (bench extension owns the name) and rewrite, no replacements`,
    );
    assert.equal(arm.features.explore, false);
  }
});

/** Real-handler deps over a temp fixture, mirroring search.test.ts's composition. */
async function realTool(fixture: Awaited<ReturnType<typeof createFixture>>, toolName?: string) {
  const workspaceId = sha256(`workspace:${fixture.root}`);
  const hash = await fixture.hash("src/session.ts");
  const callerHash = await fixture.hash("src/middleware.ts");
  const definition: Evidence = {
    id: "codegraph:src/session.ts:parseConfig",
    kind: "symbol",
    provenance: { provider: "codegraph", operation: "query --json", revision: "gen-1" },
    confidence: "verified",
    freshness: "current",
    refs: [refTo(workspaceId, hash, "src/session.ts", 10, 12, "parseConfig")],
    name: "parseConfig",
    symbolKind: "function",
  };
  const caller: Evidence = {
    id: "codegraph:callers:src/middleware.ts:requireSession",
    kind: "relation",
    provenance: { provider: "codegraph", operation: "callers --json", revision: "gen-1" },
    confidence: "inferred",
    freshness: "current",
    refs: [refTo(workspaceId, callerHash, "src/middleware.ts", 3, 5, "requireSession")],
    relation: "calls",
    from: "requireSession",
    to: "parseConfig",
  };
  const structural = fakeStructural({
    search: () => evidenceResult([definition]),
    relationships: () => evidenceResult([caller]),
  });
  const deps: SearchToolDeps = {
    providers: () => ({ structural, textual: fakeTextual(() => evidenceResult([])) }),
    resolveWorkspace: async (cwd: string): Promise<WorkspaceResolution> => ({
      status: "resolved" as const,
      workspace: { id: workspaceId, root: cwd },
    }),
    // The production handler authorizes on its own backend name `search` even under LN's
    // declared name; that internal name is backend provenance, not a second declared tool.
    allowedTools: () => ["search"],
    defaults: () => ({ role: "default", modelProfile: "universal" }),
    now: () => 0,
  };
  return createL1SSearchTool({
    ...(toolName === undefined ? {} : { toolName }),
    ...deps,
  } as never);
}

test("real handler: the caller route (who calls parseConfig?) returns caller evidence through L1S", async () => {
  const fixture = await createFixture();
  try {
    await fixture.write("src/session.ts", [
      "export interface SessionState {", "  id: string;", "  expiresAt: number;", "}", "",
      "export function validateSession(state: SessionState): boolean {", "  return state.expiresAt > Date.now();", "}", "",
      "export function parseConfig(state: SessionState): SessionState {", "  return { ...state, expiresAt: Date.now() + 60_000 };", "}", "",
    ].join("\n"));
    await fixture.write("src/middleware.ts", [
      'import { parseConfig, type SessionState } from "./session.ts";', "",
      "export function requireSession(state: SessionState): SessionState {", "  return parseConfig(state);", "}", "",
    ].join("\n"));
    const tool: any = await realTool(fixture);
    const result = await call(tool, { query: "who calls parseConfig?" }, fixture.root);
    assert.equal(result.isError, undefined, textOf(result));
    assert.match(textOf(result), /mode=callers/, "caller route selected by the real handler");
    assert.match(textOf(result), /src\/middleware\.ts/, "caller evidence returned");
    assert.equal(result.details?.mode, "callers");
  } finally {
    await fixture.cleanup();
  }
});

test("real handler: scope restricts the caller route (no caller evidence outside scope)", async () => {
  const fixture = await createFixture();
  try {
    await fixture.write("src/session.ts", [
      "export interface SessionState {", "  id: string;", "  expiresAt: number;", "}", "",
      "export function parseConfig(state: SessionState): SessionState {", "  return state;", "}", "",
    ].join("\n"));
    await fixture.write("src/middleware.ts", [
      'import { parseConfig, type SessionState } from "./session.ts";', "",
      "export function requireSession(state: SessionState): SessionState {", "  return parseConfig(state);", "}", "",
    ].join("\n"));
    const tool: any = await realTool(fixture);
    const scoped = await call(tool, { query: "who calls parseConfig?", scope: "tests" }, fixture.root);
    assert.equal(scoped.isError, undefined, textOf(scoped));
    assert.equal(/src\/middleware\.ts/.test(textOf(scoped)), false, `scope=tests excludes the src caller: ${textOf(scoped)}`);
  } finally {
    await fixture.cleanup();
  }
});
