import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import Value from "typebox/value";

import {
  EXPLORE_TOOL_DESCRIPTION,
  EXPLORE_TOOL_DESCRIPTION_WITH_CONTENT,
  ExploreInputSchema,
  ExploreResultSchema,
  type ExploreResult,
} from "../../../../contracts/tools.ts";
import { createExploreTool, registerExploreTool, type ExploreToolDeps } from "../../../../lib/pi/tools/explore.ts";
import { createKnowledgeProvider } from "../../../../lib/providers/knowledge/index.ts";
import {
  createFixture,
  evidenceResult,
  fakeKnowledge,
  fakeStructural,
  fakeTextual,
  type Fixture,
} from "../../intelligence/support.ts";

/**
 * The feature-gated `explore.content` selector at the tool boundary (plan §4 A01 extension, E-13).
 *
 * Tool metadata is part of the model-visible prompt prefix, so with `features.knowledgeRetrieval`
 * off the description, the input schema and the results must stay byte-identical to the shipped
 * ones. Only the bytes pinned here and in `tests/unit/contracts/knowledge.test.ts` may decide that.
 */

/** Byte-for-byte copy of the shipped input schema: the flag off must not change a byte. */
const SHIPPED_EXPLORE_INPUT_JSON =
  '{"type":"object","required":["query"],"properties":{"query":{"type":"string","minLength":1,"maxLength":500,"description":"Question, symbol, path or literal to find; name the relation or job, e.g. \\"who calls refreshSession\\" or \\"what breaks if I change parseConfig\\"."},"scope":{"type":"string","minLength":1,"maxLength":500,"description":"Workspace-relative file or directory that limits the search, e.g. \\"src\\" or \\"lib/auth\\"; omit for the whole workspace."}},"additionalProperties":false}';

const OPERATIONS_DOC = ["# Operations", "", "## Retry limits", "", "Three attempts per request.", ""].join("\n");

let fixture: Fixture;

before(async () => {
  fixture = await createFixture();
  await fixture.write("docs/operations.md", OPERATIONS_DOC);
});

after(async () => {
  await fixture.cleanup();
});

interface Registered {
  name: string;
  description: string;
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
    sessionManager: { getSessionId: () => "session-content", getLeafId: () => "leaf-content" },
    isProjectTrusted: () => false,
    signal: undefined,
  };
}

function deps(
  options: {
    knowledgeRetrieval?: boolean;
    knowledge?: ReturnType<typeof fakeKnowledge>;
    defaultContent?: ExploreToolDeps["defaultContent"];
  } = {},
): ExploreToolDeps {
  return {
    providers: () => ({
      structural: fakeStructural({ search: () => evidenceResult([]) }),
      textual: fakeTextual(() => evidenceResult([])),
      ...(options.knowledge === undefined ? {} : { knowledge: options.knowledge }),
    }),
    resolveWorkspace: async (cwd: string) => ({
      status: "resolved" as const,
      workspace: { id: "ws-explore-content", root: cwd },
    }),
    allowedTools: () => ["read", "grep", "explore"],
    defaults: () => ({ role: "worker", modelProfile: "universal" }),
    ...(options.knowledgeRetrieval === undefined ? {} : { knowledgeRetrieval: options.knowledgeRetrieval }),
    ...(options.defaultContent === undefined ? {} : { defaultContent: options.defaultContent }),
    now: () => 0,
  };
}

describe("explore tool with knowledge retrieval off", () => {
  test("registers the shipped description and input schema byte for byte", () => {
    const pi = host();
    registerExploreTool(pi as never, deps());
    const tool = pi.tools[0];
    assert.ok(tool);
    assert.equal(tool.description, EXPLORE_TOOL_DESCRIPTION);
    assert.equal(JSON.stringify(tool.parameters), SHIPPED_EXPLORE_INPUT_JSON);
    assert.equal(
      Value.Check(ExploreInputSchema, { query: "retry limits", content: "docs" }),
      false,
      "the selector is not part of the shipped schema",
    );
  });

  test("a knowledge provider in the composition changes neither the surface nor one result byte", async () => {
    const withoutKnowledge = createExploreTool(deps()) as unknown as Registered;
    const knowledge = fakeKnowledge();
    const withKnowledge = createExploreTool(
      deps({ knowledgeRetrieval: false, knowledge }),
    ) as unknown as Registered;

    assert.equal(withKnowledge.description, withoutKnowledge.description);
    assert.equal(JSON.stringify(withKnowledge.parameters), JSON.stringify(withoutKnowledge.parameters));

    // A client that sends the selector anyway must not reach a provider that the flag keeps off.
    const params = { query: "refreshSession", content: "docs" };
    const baseline = await withoutKnowledge.execute("call-1", params, undefined, undefined, toolContext(fixture.root));
    const gated = await withKnowledge.execute("call-1", params, undefined, undefined, toolContext(fixture.root));

    assert.deepEqual(gated, baseline);
    assert.equal(JSON.stringify(gated), JSON.stringify(baseline));
    assert.equal(knowledge.discovers.length, 0, "no discovery ran while the flag is off");
    assert.equal(knowledge.extracts.length, 0);
    assert.equal(Value.Check(ExploreResultSchema, gated["structuredContent"]), true);
  });

  test("the result of a plain call is byte-identical to the composition without the selector", async () => {
    const withoutKnowledge = createExploreTool(deps()) as unknown as Registered;
    const knowledge = fakeKnowledge();
    const withKnowledge = createExploreTool(
      deps({ knowledgeRetrieval: false, knowledge }),
    ) as unknown as Registered;

    const baseline = await withoutKnowledge.execute(
      "call-1",
      { query: "refreshSession" },
      undefined,
      undefined,
      toolContext(fixture.root),
    );
    const gated = await withKnowledge.execute(
      "call-1",
      { query: "refreshSession" },
      undefined,
      undefined,
      toolContext(fixture.root),
    );

    assert.equal(
      (gated["content"] as Array<{ text: string }>)[0]?.text,
      (baseline["content"] as Array<{ text: string }>)[0]?.text,
    );
    assert.equal(JSON.stringify(gated["structuredContent"]), JSON.stringify(baseline["structuredContent"]));
  });
});

describe("explore tool with knowledge retrieval on", () => {
  test("declares the selector and the one added description sentence", () => {
    const pi = host();
    registerExploreTool(
      pi as never,
      deps({
        knowledgeRetrieval: true,
        knowledge: fakeKnowledge(),
      }),
    );
    const tool = pi.tools[0];
    assert.ok(tool);
    assert.equal(tool.description, EXPLORE_TOOL_DESCRIPTION_WITH_CONTENT);
    assert.match(JSON.stringify(tool.parameters), /"content"/);
  });

  test("an explicit docs request never opens the code providers", async () => {
    const structural = fakeStructural({ search: () => evidenceResult([]) });
    const textual = fakeTextual(() => evidenceResult([]));
    const tool = createExploreTool({
      ...deps({ knowledgeRetrieval: true, knowledge: fakeKnowledge() }),
      providers: () => ({ structural, textual, knowledge: createKnowledgeProvider() }),
    }) as unknown as Registered;

    const outcome = await tool.execute(
      "call-1",
      { query: "retry limits", content: "docs" },
      undefined,
      undefined,
      toolContext(fixture.root),
    );
    const structured = outcome["structuredContent"] as ExploreResult;

    assert.equal(Value.Check(ExploreResultSchema, structured), true);
    assert.equal(structural.opens.length, 0);
    assert.equal(textual.searches.length, 0);
    assert.equal(structured.outcome, "found");
    assert.deepEqual(
      structured.groups.map((group) => group.label),
      ["Documented constraint"],
    );
    assert.deepEqual(
      structured.coverage.providers.map((provider) => [provider.name, provider.status]),
      [
        ["codegraph", "skipped"],
        ["ripgrep", "skipped"],
        ["knowledge", "answered"],
      ],
    );
    assert.match(
      (outcome["content"] as Array<{ text: string }>)[0]?.text ?? "",
      /^Documented constraint: docs\/operations\.md:1-5$/m,
    );
  });

  test("auto leads with documentation and configuration for a documented setting", async () => {
    await fixture.write("config/limits.json", '{\n  "retryLimit": 3\n}\n');
    await fixture.write("README.md", "# Widgets\n\nThe retry budget is documented here.\n");
    const tool = createExploreTool({
      ...deps({ knowledgeRetrieval: true }),
      providers: () => ({
        structural: fakeStructural({ search: () => evidenceResult([]) }),
        textual: fakeTextual(() => evidenceResult([])),
        knowledge: createKnowledgeProvider(),
      }),
    }) as unknown as Registered;

    const outcome = await tool.execute(
      "call-1",
      { query: "How is retry documented in configuration?", content: "auto" },
      undefined,
      undefined,
      toolContext(fixture.root),
    );
    const structured = outcome["structuredContent"] as ExploreResult;

    const knowledge = structured.coverage.providers.find((provider) => provider.name === "knowledge");
    assert.ok(knowledge, JSON.stringify(structured.coverage.providers));
    assert.equal(knowledge.status, "answered");
    assert.match(knowledge.detail ?? "", /auto:/, "the routing decision is reported");
    assert.deepEqual(
      structured.groups.map((group) => group.label),
      ["Documented constraint", "Configuration"],
    );
  });

  test("an unknown selector value is rejected by the published schema", () => {
    const pi = host();
    registerExploreTool(pi as never, deps({ knowledgeRetrieval: true, knowledge: fakeKnowledge() }));
    const parameters = pi.tools[0]?.parameters;
    assert.equal(Value.Check(parameters as never, { query: "retry limits", content: "prose" }), false);
  });
});

/**
 * `explore.defaultContent` (config key added for B03a): the value an omitted `content` argument
 * resolves to. It ships as `code`, which is what the routing already did, so the two cases below are
 * what keep the key honest in both directions.
 */
describe("the configured default of the content selector", () => {
  const run = async (
    options: { defaultContent?: ExploreToolDeps["defaultContent"] },
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown>> => {
    const pi = host();
    registerExploreTool(pi as never, deps({ knowledgeRetrieval: true, ...options }));
    const tool = pi.tools[0];
    assert.ok(tool);
    return await tool.execute("call-default", params, undefined, undefined, toolContext(fixture.root));
  };

  test("an omitted argument resolves to the configured default, not to code", async () => {
    const omitted = await run({ defaultContent: "auto" }, { query: "retry limits" });
    const explicit = await run({}, { query: "retry limits", content: "auto" });
    assert.equal(
      JSON.stringify(omitted),
      JSON.stringify(explicit),
      "a configured default must act exactly like the explicit argument, byte for byte",
    );
  });

  test("without the key an omitted argument still consults code only", async () => {
    // An omitted selector and an explicit `content: "code"` are deliberately not byte-identical:
    // the explicit argument publishes the knowledge provider as `skipped`, while the omitted one
    // never composes it. What must stay true without the key is the shipped code-only path.
    const omitted = await run({}, { query: "retry limits" });
    const coverage = (omitted["structuredContent"] as {
      coverage?: { providers?: { name: string }[] };
    }).coverage;
    assert.deepEqual(
      (coverage?.providers ?? []).map((provider) => provider.name),
      ["codegraph", "ripgrep"],
      "the shipped behaviour is unchanged when the key is absent",
    );
  });
});
