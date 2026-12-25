import assert from "node:assert/strict";
import { describe, test } from "node:test";
import Value from "typebox/value";

import {
  ACTIVITY_GET_TOOL_NAME,
  ACTIVITY_SEARCH_TOOL_NAME,
  ActivityGetInputSchema,
  ActivityGetOutcomeSchema,
  ActivitySearchInputSchema,
  ActivitySearchOutcomeSchema,
  createActivityGetTool,
  createActivitySearchTool,
  registerActivityTools,
} from "../../../../lib/pi/tools/activity.ts";
import { createActivityService } from "../../../../lib/intelligence/activity/service.ts";
import { createSampleGitRunner } from "../../intelligence/activity/support.ts";
import { createFakeHost } from "../support.ts";

interface RegisteredTool {
  name: string;
  label: string;
  description: string;
  parameters: unknown;
  execute: (
    id: string,
    params: unknown,
    signal: unknown,
    onUpdate: unknown,
    ctx: unknown,
  ) => Promise<Record<string, unknown>>;
}

function toolsOf(host: ReturnType<typeof createFakeHost>): RegisteredTool[] {
  return host.tools as unknown as RegisteredTool[];
}

function serviceWith(runner = createSampleGitRunner({}).runner) {
  return createActivityService({ runner, defaultWorkdir: "/repo" });
}

describe("activity tool registration", () => {
  test("registers both tools only when enabled and a service exists", () => {
    const off = createFakeHost();
    const r1 = registerActivityTools(off.pi as never, { enabled: false, service: () => serviceWith() });
    assert.equal(r1.registered, false);
    assert.equal(off.tools.length, 0);

    const noService = createFakeHost();
    const r2 = registerActivityTools(noService.pi as never, { enabled: true, service: () => undefined });
    assert.equal(r2.registered, false);
    assert.equal(noService.tools.length, 0);

    const on = createFakeHost();
    const r3 = registerActivityTools(on.pi as never, { enabled: true, service: () => serviceWith() });
    assert.equal(r3.registered, true);
    assert.deepEqual(toolsOf(on).map((t) => t.name), [ACTIVITY_SEARCH_TOOL_NAME, ACTIVITY_GET_TOOL_NAME]);

    // Parent-gated by call site: omitting `enabled` registers when a service exists.
    const parentGated = createFakeHost();
    const r4 = registerActivityTools(parentGated.pi as never, { service: () => serviceWith() });
    assert.equal(r4.registered, true);
    assert.equal(parentGated.tools.length, 2);
  });

  test("factories return definitions with bounded TypeBox parameter schemas", () => {
    const deps = { service: () => serviceWith() };
    const search = createActivitySearchTool(deps) as unknown as RegisteredTool;
    const get = createActivityGetTool(deps) as unknown as RegisteredTool;
    assert.equal(search.name, "activity_search");
    assert.equal(get.name, "activity_get");
    assert.equal(search.parameters, ActivitySearchInputSchema);
    assert.equal(get.parameters, ActivityGetInputSchema);
    assert.equal((search as unknown as { outputSchema?: unknown }).outputSchema, ActivitySearchOutcomeSchema);
    assert.equal((get as unknown as { outputSchema?: unknown }).outputSchema, ActivityGetOutcomeSchema);
    assert.match(search.description, /local/i);
    assert.match(search.description, /bug fix or triage, a new feature or change/i);
    assert.match(search.description, /Skip it for direct known-file reads\/edits/i);
    assert.match(search.description, /fix\/triage/i);
    assert.match(search.description, /state:\"open\"/i);
    assert.match(get.description, /bounded/i);
    const searchMeta = search as unknown as { promptSnippet?: string; promptGuidelines?: readonly string[] };
    assert.match(String(searchMeta.promptSnippet ?? ""), /activity_search/);
    assert.ok((searchMeta.promptGuidelines ?? []).some((line: string) => /bug fix\/triage/i.test(line) && /Skip it for direct/i.test(line)));

    assert.equal(Value.Check(ActivitySearchInputSchema, { query: "token", limit: 5 }), true);
    assert.equal(Value.Check(ActivitySearchInputSchema, { query: "token", limit: 5000 }), false);
    assert.equal(Value.Check(ActivitySearchInputSchema, { query: "token", types: ["bogus"] }), false);
    assert.equal(Value.Check(ActivitySearchInputSchema, { query: "token", shell: "rm -rf" }), false);
    assert.equal(Value.Check(ActivityGetInputSchema, { ref: "commit:abc1234", view: "summary" }), true);
    assert.equal(Value.Check(ActivityGetInputSchema, { ref: "x", view: "bogus" }), false);
    assert.equal(Value.Check(ActivityGetInputSchema, { view: "summary" }), false);
  });
});

describe("activity tool execution", () => {
  async function executeSearch(params: unknown, service = serviceWith()) {
    const host = createFakeHost();
    registerActivityTools(host.pi as never, { enabled: true, service: () => service });
    const tool = toolsOf(host)[0];
    assert.ok(tool);
    return tool.execute("call-1", params, undefined, undefined, { cwd: "/repo" });
  }

  test("activity_search renders compact grouped text with recoverable handles and structured content", async () => {
    const outcome = await executeSearch({ query: "refresh token", limit: 2 });
    const text = (outcome["content"] as Array<{ text: string }>)[0]?.text ?? "";
    assert.match(text, /commit:/);
    assert.match(text, /local-history/);
    const structured = outcome["structuredContent"] as { status: string; total: number };
    assert.equal(Value.Check(ActivitySearchOutcomeSchema, structured), true, "structured search outcome matches its declared outputSchema");
    assert.equal(structured.status, "ok");
    assert.ok(structured.total >= 2);
    assert.equal(outcome["isError"], undefined);
  });

  test("activity_get summary renders the bounded view", async () => {
    const host = createFakeHost();
    registerActivityTools(host.pi as never, { enabled: true, service: () => serviceWith() });
    const tool = toolsOf(host).find((t) => t.name === ACTIVITY_GET_TOOL_NAME);
    assert.ok(tool);
    const outcome = await tool.execute(
      "call-2",
      { ref: `commit:${"a".repeat(40)}`, view: "summary" },
      undefined,
      undefined,
      { cwd: "/repo" },
    );
    const text = (outcome["content"] as Array<{ text: string }>)[0]?.text ?? "";
    assert.match(text, /Refs: #42/);
    assert.equal(outcome["isError"], undefined);
  });

  test("unavailable service and unknown refs are honest errors, never exceptions", async () => {
    const host = createFakeHost();
    registerActivityTools(host.pi as never, { enabled: true, service: () => serviceWith() });
    const get = toolsOf(host).find((t) => t.name === ACTIVITY_GET_TOOL_NAME);
    assert.ok(get);
    const missing = await get.execute(
      "call-3",
      { ref: `commit:${"e".repeat(40)}`, view: "summary" },
      undefined,
      undefined,
      { cwd: "/repo" },
    );
    assert.equal(missing["isError"], true);
    const missingText = (missing["content"] as Array<{ text: string }>)[0]?.text ?? "";
    assert.match(missingText, /not-found/);

    const empty = createFakeHost();
    const tool = createActivitySearchTool({ service: () => undefined }) as unknown as RegisteredTool;
    void empty;
    const unavailable = await tool.execute("call-4", { query: "token" }, undefined, undefined, { cwd: "/repo" });
    assert.equal(unavailable["isError"], true);
    const text = (unavailable["content"] as Array<{ text: string }>)[0]?.text ?? "";
    assert.match(text, /unavailable/);
  });

  test("a throwing service is contained as an unavailable result", async () => {
    const throwing = {
      async search() {
        throw new Error("service exploded");
      },
      async get() {
        throw new Error("service exploded");
      },
    };
    const outcome = await executeSearch({ query: "token" }, throwing as never);
    assert.equal(outcome["isError"], true);
    const text = (outcome["content"] as Array<{ text: string }>)[0]?.text ?? "";
    assert.match(text, /unavailable/);
  });
});
