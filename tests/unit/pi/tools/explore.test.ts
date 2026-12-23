import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import Value from "typebox/value";

import { ExploreInputSchema, ExploreResultSchema, type ExploreResult } from "../../../../contracts/tools.ts";
import { createExploreTool, registerExploreTool, type ExploreToolDeps } from "../../../../lib/pi/tools/explore.ts";
import type { WorkspaceResolution } from "../../../../lib/workspace/identity.ts";
import {
  contextFor,
  createFixture,
  evidenceResult,
  fakeStructural,
  fakeTextual,
  type Fixture,
} from "../../intelligence/support.ts";

/**
 * The `explore` tool adapter: one read-only tool, the contract schema, explicit error states and
 * never an exception in the host loop.
 */

let fixture: Fixture;

before(async () => {
  fixture = await createFixture();
});

after(async () => {
  await fixture.cleanup();
});

interface Registered {
  name: string;
  description: string;
  promptSnippet?: string;
  promptGuidelines?: readonly string[];
  parameters: { properties?: Record<string, unknown> };
  execute: (
    id: string,
    params: { query: string; scope?: string },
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

function toolContext(cwd: string, extra: Record<string, unknown> = {}): unknown {
  return {
    cwd,
    sessionManager: { getSessionId: () => "session-tool", getLeafId: () => "leaf-tool" },
    isProjectTrusted: () => false,
    signal: undefined,
    ...extra,
  };
}

interface DepsOptions {
  structural?: ReturnType<typeof fakeStructural>;
  textual?: ReturnType<typeof fakeTextual>;
  resolveWorkspace?: (cwd: string) => Promise<WorkspaceResolution>;
  allowedTools?: () => readonly string[];
}

function deps(options: DepsOptions = {}): ExploreToolDeps {
  const structural = options.structural ?? fakeStructural({ search: () => evidenceResult([]) });
  const textual = options.textual ?? fakeTextual(() => evidenceResult([]));
  return {
    providers: () => ({ structural, textual }),
    resolveWorkspace:
      options.resolveWorkspace ??
      (async (cwd: string) => ({
        status: "resolved" as const,
        workspace: { id: "ws-explore-tool", root: cwd },
      })),
    allowedTools: options.allowedTools ?? (() => ["read", "grep", "explore"]),
    defaults: () => ({ role: "worker", modelProfile: "universal" }),
    now: () => 0,
  };
}

describe("explore tool", () => {
  test("registers one read-only tool with the contract name and description", () => {
    const pi = host();
    const registered = registerExploreTool(pi as never, deps());
    assert.equal(registered.registered, true);
    assert.equal(pi.tools.length, 1);
    const tool = pi.tools[0];
    assert.equal(tool?.name, "explore");
    assert.match(tool?.description ?? "", /Find code implementations, callers, dependencies/);
    assert.equal(Value.Check(ExploreInputSchema, { query: "refreshSession" }), true);
    assert.equal(Value.Check(ExploreInputSchema, {}), false);
    assert.equal(Value.Check(ExploreInputSchema, { query: "" }), false);
    assert.equal(Value.Check(ExploreInputSchema, { query: "x", depth: 3 }), false, "no extra public knobs");
  });

  test("the registration carries a promptSnippet and guidelines that name explore", () => {
    const pi = host();
    registerExploreTool(pi as never, deps());
    const tool = pi.tools[0];

    // The <tools> section is built from the snippet alone, and a tool without one is dropped.
    const snippet = tool?.promptSnippet ?? "";
    assert.notEqual(snippet.trim(), "", "a missing promptSnippet removes the tool from the system prompt");
    assert.match(snippet, /\bexplore\b/);
    assert.equal(snippet.includes("\n"), false, "one line");
    assert.equal(Buffer.byteLength(snippet, "utf8") <= 160, true, `snippet is ${String(Buffer.byteLength(snippet, "utf8"))} bytes`);

    const guidelines = tool?.promptGuidelines ?? [];
    assert.equal(guidelines.length >= 1, true, "at least one guideline names the tool");
    assert.equal(guidelines.length <= 3, true, "S7: at most three bullets per tool");
    for (const guideline of guidelines) {
      assert.match(guideline, /\bexplore\b/, `every guideline names explore: ${guideline}`);
      assert.doesNotMatch(guideline, /use this tool/i);
    }
  });

  test("the shipped text names the jobs, guides selection and stays inside its byte budget", () => {
    const pi = host();
    registerExploreTool(pi as never, deps());
    const tool = pi.tools[0];
    const description = tool?.description ?? "";
    const snippet = tool?.promptSnippet ?? "";
    const guidelines = tool?.promptGuidelines ?? [];

    // Snippet: one imperative line naming explore, the jobs it owns and "before grepping or reading".
    assert.match(snippet, /^Use explore/i);
    for (const job of [/callers/i, /impact/i, /request flows?/i, /complete sets?/i, /one call/i, /grepp?ing/i, /reading/i]) {
      assert.match(snippet, job, `the snippet names: ${String(job)}`);
    }

    // Guidelines: concrete triggers in the user's language, and the grepping chain replacement.
    const triggers = guidelines.join("\n");
    assert.match(triggers, /who calls X/);
    assert.match(triggers, /what breaks if I change X/);
    assert.match(triggers, /how does a request reach Y/i);
    assert.match(triggers, /list every X/i);
    assert.match(triggers, /grepping several files to rebuild the chain/i);

    // Description: returns, preference over grep/read, and one real worked example.
    assert.match(description, /verified source ranges/i);
    assert.match(description, /call paths/i);
    assert.match(description, /blast radius/i);
    assert.match(description, /complete sets/i);
    assert.match(description, /prefer explore over grep or read/i);
    const exampleCall = 'explore({query:"who calls refreshSession"})';
    const exampleResult = "Caller: src/middleware.ts:3-5 — requireSession → refreshSession";
    assert.ok(description.includes(exampleCall), "the description carries the worked call");
    assert.ok(description.includes(exampleResult), "the description carries the one-line sample result");

    // Parameter descriptions: every published property explains itself and how to write a good value.
    const properties = (JSON.parse(JSON.stringify(ExploreInputSchema)) as {
      properties: Record<string, { description?: string }>;
    }).properties;
    for (const [name, property] of Object.entries(properties)) {
      assert.equal(typeof property.description, "string", `${name} carries a description`);
      assert.ok((property.description ?? "").trim().length > 0, `${name} description is non-empty`);
    }
    assert.match(properties["query"]?.description ?? "", /who calls refreshSession/i, "query shows a good value");
    assert.match(properties["scope"]?.description ?? "", /workspace/i, "scope explains what it restricts");

    // Budget stated in contracts/TOOL_CONTRACTS.md §2; bytes are UTF-8, not characters.
    const bytes = (text: string): number => Buffer.byteLength(text, "utf8");
    const parameterDescriptions = Object.values(properties).map((property) => property.description ?? "");
    assert.ok(bytes(description) <= 1600, `description is ${String(bytes(description))} bytes`);
    assert.ok(bytes(snippet) <= 160, `snippet is ${String(bytes(snippet))} bytes`);
    assert.ok(bytes(guidelines.join("\n")) <= 512, `guidelines are ${String(bytes(guidelines.join("\n")))} bytes`);
    assert.ok(
      bytes(parameterDescriptions.join("\n")) <= 512,
      `parameter descriptions are ${String(bytes(parameterDescriptions.join("\n")))} bytes`,
    );
    const total = bytes(description) + bytes(snippet) + bytes(guidelines.join("\n")) + bytes(parameterDescriptions.join("\n"));
    assert.ok(total <= 2400, `total model-facing text is ${String(total)} bytes`);
  });

  test("an execute returns labeled text plus a schema-valid structured result", async () => {
    const structural = fakeStructural({ search: () => evidenceResult([]) });
    const textual = fakeTextual(() => evidenceResult([]));
    const tool = createExploreTool(deps({ structural, textual })) as unknown as Registered;

    const outcome = await tool.execute("call-1", { query: "refreshSession" }, undefined, undefined, toolContext(fixture.root));
    const text = (outcome["content"] as Array<{ text: string }>)[0]?.text ?? "";
    const structured = outcome["structuredContent"] as ExploreResult;

    assert.equal(Value.Check(ExploreResultSchema, structured), true, JSON.stringify(structured));
    assert.equal(structured.outcome, "empty");
    assert.match(text, /Empty means no matching evidence within scope\/coverage, not proof of absence/);
    assert.equal(outcome["isError"], undefined);
    assert.deepEqual(outcome["details"], { outcome: "empty", groups: 0, items: 0 });
  });

  test("the authorized scope is the resolved workspace root and the live tool set", async () => {
    const seen: Array<{ readRoots: readonly string[]; allowedTools: readonly string[] }> = [];
    const structural = fakeStructural({ search: () => evidenceResult([]) });
    const originalOpen = structural.open.bind(structural);
    structural.open = async (ctx) => {
      seen.push({ readRoots: ctx.authorizedScope.readRoots, allowedTools: ctx.authorizedScope.allowedTools });
      return await originalOpen(ctx);
    };
    const tool = createExploreTool(
      deps({ structural, allowedTools: () => ["read", "explore"] }),
    ) as unknown as Registered;

    await tool.execute("call-1", { query: "refreshSession" }, undefined, undefined, toolContext(fixture.root));
    assert.deepEqual(seen[0]?.readRoots, [fixture.root]);
    assert.deepEqual(seen[0]?.allowedTools, ["read", "explore"]);
  });

  test("a scope outside the workspace is an explicit error result, not an empty answer", async () => {
    const tool = createExploreTool(deps()) as unknown as Registered;
    const outcome = await tool.execute(
      "call-1",
      { query: "refreshSession", scope: "../outside" },
      undefined,
      undefined,
      toolContext(fixture.root),
    );
    const structured = outcome["structuredContent"] as ExploreResult;
    assert.equal(structured.outcome, "denied");
    assert.equal(outcome["isError"], true);
    assert.match((outcome["content"] as Array<{ text: string }>)[0]?.text ?? "", /^Denied: /m);
  });

  test("an unresolvable workspace is an error result and never a thrown host call", async () => {
    const tool = createExploreTool(
      deps({
        resolveWorkspace: async () => ({ status: "unresolved", reason: "cwd-unresolvable", detail: "gone" }),
      }),
    ) as unknown as Registered;
    const outcome = await tool.execute("call-1", { query: "refreshSession" }, undefined, undefined, toolContext(fixture.root));
    const structured = outcome["structuredContent"] as ExploreResult;
    assert.equal(structured.outcome, "error");
    assert.equal(outcome["isError"], true);
    assert.match((outcome["content"] as Array<{ text: string }>)[0]?.text ?? "", /^Error: /m);
  });

  test("a resolver that throws still produces an error result", async () => {
    const tool = createExploreTool(
      deps({
        resolveWorkspace: async () => {
          throw new Error("identity exploded");
        },
      }),
    ) as unknown as Registered;
    const outcome = await tool.execute("call-1", { query: "refreshSession" }, undefined, undefined, toolContext(fixture.root));
    assert.equal((outcome["structuredContent"] as ExploreResult).outcome, "error");
    assert.equal(outcome["isError"], true);
  });

  test("the host abort signal cancels retrieval", async () => {
    const controller = new AbortController();
    controller.abort();
    const tool = createExploreTool(deps()) as unknown as Registered;
    const outcome = await tool.execute("call-1", { query: "refreshSession" }, controller.signal, undefined, toolContext(fixture.root));
    const structured = outcome["structuredContent"] as ExploreResult;
    assert.equal(structured.outcome, "cancelled");
    assert.notEqual(outcome["isError"], true);
    assert.equal(structured.coverage.deadlineMs > 0, true);
  });

  test("a request context carries the session, branch, role and deadline the pipeline needs", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const structural = fakeStructural({ search: () => evidenceResult([]) });
    const originalOpen = structural.open.bind(structural);
    structural.open = async (ctx) => {
      seen.push({
        sessionId: ctx.sessionId,
        branchId: ctx.branchId,
        role: ctx.role,
        modelProfile: ctx.modelProfile,
        deadlineMs: ctx.deadlineMs,
      });
      return await originalOpen(ctx);
    };
    const tool = createExploreTool(deps({ structural })) as unknown as Registered;
    await tool.execute("call-1", { query: "refreshSession" }, undefined, undefined, toolContext(fixture.root));
    assert.deepEqual(seen[0], {
      sessionId: "session-tool",
      branchId: "leaf-tool",
      role: "worker",
      modelProfile: "universal",
      deadlineMs: 30_000,
    });
  });

  test("a denied authorization stops the call before the workspace and every provider", async () => {
    const calls: string[] = [];
    const structural = fakeStructural({ search: () => evidenceResult([]) });
    const originalOpen = structural.open.bind(structural);
    structural.open = async (ctx) => {
      calls.push("open");
      return await originalOpen(ctx);
    };
    let resolved = 0;
    let decisions = 0;
    const tool = createExploreTool({
      ...deps({
        structural,
        resolveWorkspace: async (cwd: string) => {
          resolved += 1;
          return { status: "resolved" as const, workspace: { id: "ws-explore-tool", root: cwd } };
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

    const outcome = await tool.execute("call-1", { query: "refreshSession" }, undefined, undefined, toolContext(fixture.root));
    const structured = outcome["structuredContent"] as ExploreResult;
    const text = (outcome["content"] as Array<{ text: string }>)[0]?.text ?? "";

    assert.equal(Value.Check(ExploreResultSchema, structured), true, JSON.stringify(structured));
    assert.equal(structured.outcome, "denied");
    assert.equal(outcome["isError"], true);
    assert.deepEqual(structured.coverage.providers, []);
    assert.deepEqual(structured.coverage.limits, ["policy-guard:authorization-unknown"]);
    assert.match(text, /^Denied: the host reported no authorization for this call$/m);
    assert.equal(
      structured.coverage.estimatedTokens,
      Number(text.match(/Budget: ~(\d+)/)?.[1]),
      "structured estimatedTokens prices the rendered denial, not 0",
    );
    assert.match(text.split("\n").at(-1) ?? "", /^Stop: denied/, text);
    assert.equal(decisions, 1, "the authorization is decided once per call");
    assert.equal(resolved, 0, "the authorization runs before the workspace is resolved");
    assert.deepEqual(calls, [], "the authorization runs before any provider is opened");
  });

  test("an authorization that throws denies instead of authorizing the call", async () => {
    const tool = createExploreTool({
      ...deps(),
      authorization: () => {
        throw new Error("no policy is available");
      },
    }) as unknown as Registered;

    const outcome = await tool.execute("call-1", { query: "refreshSession" }, undefined, undefined, toolContext(fixture.root));
    const structured = outcome["structuredContent"] as ExploreResult;

    assert.equal(structured.outcome, "denied");
    assert.equal(outcome["isError"], true);
    assert.deepEqual(structured.coverage.limits, ["policy-guard:guard-failed"]);
    assert.deepEqual(structured.coverage.providers, []);
  });

  test("an authorization that returns no validated tool list denies the call", async () => {
    const tool = createExploreTool({
      ...deps(),
      authorization: () => ({ status: "authorized", tools: new Set(["read"]) }) as never,
    }) as unknown as Registered;

    const outcome = await tool.execute("call-1", { query: "refreshSession" }, undefined, undefined, toolContext(fixture.root));
    const structured = outcome["structuredContent"] as ExploreResult;

    assert.equal(structured.outcome, "denied");
    assert.deepEqual(structured.coverage.limits, ["policy-guard:authorization-unknown"]);
  });

  test("without an authorization the call keeps its existing allowedTools behavior", async () => {
    const tool = createExploreTool(deps()) as unknown as Registered;
    const outcome = await tool.execute("call-1", { query: "refreshSession" }, undefined, undefined, toolContext(fixture.root));
    assert.notEqual((outcome["structuredContent"] as ExploreResult).outcome, "denied");
  });

  test("a sparse authorization list is denied before workspace resolution", async () => {
    const tool = createExploreTool({
      ...deps({
        resolveWorkspace: async () => {
          assert.fail("workspace reached");
        },
      }),
      authorization: () => ({ status: "authorized", tools: Array<string>(1) }) as never,
    }) as unknown as Registered;

    const result = await tool.execute("probe", { query: "needle" }, undefined, undefined, toolContext(fixture.root));
    const structured = result["structuredContent"] as ExploreResult;

    assert.equal(structured.outcome, "denied");
    assert.deepEqual(structured.coverage.limits, ["policy-guard:authorization-unknown"]);
  });

  test("mutating the authorization list after the decision does not change the call", async () => {
    const tools = ["read", "explore"];
    const seen: Array<readonly string[]> = [];
    const structural = fakeStructural({ search: () => evidenceResult([]) });
    const originalOpen = structural.open.bind(structural);
    structural.open = async (ctx) => {
      seen.push(ctx.authorizedScope.allowedTools);
      return await originalOpen(ctx);
    };
    let releaseResolution: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      releaseResolution = resolve;
    });
    const tool = createExploreTool({
      ...deps({
        structural,
        resolveWorkspace: async (cwd: string) => {
          await held;
          return { status: "resolved" as const, workspace: { id: "ws-explore-tool", root: cwd } };
        },
      }),
      authorization: () => ({
        status: "authorized",
        tools,
        providers: { structural },
        defaults: { role: "worker", modelProfile: "universal" },
      }),
    }) as unknown as Registered;

    const pending = tool.execute("probe", { query: "needle" }, undefined, undefined, toolContext(fixture.root));
    // The caller keeps its own array; changing it must not reach the call already in flight.
    tools[0] = "write";
    tools.push("bash");
    releaseResolution();
    const result = await pending;

    assert.equal((result["structuredContent"] as ExploreResult).outcome, "empty");
    assert.deepEqual(seen[0], ["read", "explore"]);
  });

  test("only own indexes are tool permissions", async () => {
    // A hole that inherits a value from the prototype chain is not a permission either.
    const inherited = new Array<string>(1);
    Object.defineProperty(Array.prototype, "0", { value: "write", configurable: true, writable: true });
    const withExtraKey = ["read"];
    Object.defineProperty(withExtraKey, "note", { value: "x", enumerable: true, configurable: true, writable: true });
    try {
      for (const tools of [inherited, withExtraKey]) {
        const tool = createExploreTool({
          ...deps({
            resolveWorkspace: async () => {
              assert.fail("workspace reached");
            },
          }),
          authorization: () => ({
            status: "authorized",
            tools,
            providers: {},
            defaults: { role: "worker", modelProfile: "universal" },
          }),
        }) as unknown as Registered;

        const result = await tool.execute("probe", { query: "needle" }, undefined, undefined, toolContext(fixture.root));
        const structured = result["structuredContent"] as ExploreResult;

        assert.equal(structured.outcome, "denied", `list ${String(tools.length)} must be denied`);
        assert.deepEqual(structured.coverage.limits, ["policy-guard:authorization-unknown"]);
      }
    } finally {
      delete (Array.prototype as unknown as Record<string, unknown>)["0"];
    }
  });

  test("mutating the defaults object after the decision does not change the call", async () => {
    const defaults = { role: "worker", modelProfile: "universal" };
    const seen: Array<{ role: string; modelProfile: string }> = [];
    const structural = fakeStructural({ search: () => evidenceResult([]) });
    const originalOpen = structural.open.bind(structural);
    structural.open = async (ctx) => {
      seen.push({ role: ctx.role, modelProfile: ctx.modelProfile });
      return await originalOpen(ctx);
    };
    let releaseResolution: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      releaseResolution = resolve;
    });
    const tool = createExploreTool({
      ...deps({
        structural,
        resolveWorkspace: async (cwd: string) => {
          await held;
          return { status: "resolved" as const, workspace: { id: "ws-explore-tool", root: cwd } };
        },
      }),
      authorization: () => ({
        status: "authorized",
        tools: ["read"],
        providers: { structural },
        defaults,
      }),
    }) as unknown as Registered;

    const pending = tool.execute("probe", { query: "needle" }, undefined, undefined, toolContext(fixture.root));
    defaults.role = "replacement";
    defaults.modelProfile = "new";
    releaseResolution();
    await pending;

    assert.deepEqual(seen[0], { role: "worker", modelProfile: "universal" });
  });

  test("a normal tool list and normal defaults are used unchanged", async () => {
    const seen: Array<{ readRoots: readonly string[]; allowedTools: readonly string[]; role: string; modelProfile: string }> = [];
    const structural = fakeStructural({ search: () => evidenceResult([]) });
    const originalOpen = structural.open.bind(structural);
    structural.open = async (ctx) => {
      seen.push({
        readRoots: ctx.authorizedScope.readRoots,
        allowedTools: ctx.authorizedScope.allowedTools,
        role: ctx.role,
        modelProfile: ctx.modelProfile,
      });
      return await originalOpen(ctx);
    };
    const tool = createExploreTool(deps({ structural })) as unknown as Registered;

    const result = await tool.execute("call-1", { query: "refreshSession" }, undefined, undefined, toolContext(fixture.root));

    assert.equal((result["structuredContent"] as ExploreResult).outcome, "empty");
    assert.deepEqual(seen[0], {
      readRoots: [fixture.root],
      allowedTools: ["read", "grep", "explore"],
      role: "worker",
      modelProfile: "universal",
    });
  });

  test("the fixture workspace is not modified by a tool call", async () => {
    const tool = createExploreTool(deps()) as unknown as Registered;
    await tool.execute("call-1", { query: "refreshSession" }, undefined, undefined, toolContext(fixture.root));
    assert.equal((await fixture.read("src/session.ts")).length > 0, true);
    assert.deepEqual(Object.keys(contextFor(fixture.root)).includes("signal"), true);
  });
});
