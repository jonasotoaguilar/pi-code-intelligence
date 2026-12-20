import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { Value } from "typebox/value";

import {
  SEARCH_ADOPTION_ARMS,
  armById,
  featureLayerForArm,
} from "../../../../benchmarks/agents/arms.ts";
import {
  SEARCH_INTENT_COMMANDS,
  SEARCH_INTENTS_DESCRIPTION,
  SEARCH_INTENTS_PROMPT_GUIDELINES,
  SEARCH_INTENTS_PROMPT_SNIPPET,
  SEARCH_INTENTS_TOOL_NAME,
  commandQueryFor,
  createSearchIntentsTool,
  normalizeSearchIntentCommands,
  searchIntentsExtension,
} from "../../../../benchmarks/agents/extensions/search-intents.ts";
import { SUITES, buildPlan } from "../../../../benchmarks/agents/plan.ts";
import { main, type PilotDependencies } from "../../../../benchmarks/agents/runner.ts";
import { SEARCH_TOOL_NAME, SearchInputSchema, resolveAutoMode } from "../../../../lib/pi/tools/search.ts";
import { createFakeLauncher } from "./support/fake-rpc.ts";

/**
 * Arm SI: benchmark-only multi-valued `command` experiment registering the real tool name
 * `search` over the production `createSearchTool` handler. Schema is the production
 * SearchInputSchema plus optional `command` (grep|symbols|tests|callers|impact|related|flow,
 * single or deduped array); omitted `command` returns the production handler result verbatim;
 * explicit commands combine sections/reservations/dedupe/coverage and are never claimed complete.
 * Tests inject a fake inner production tool via `deps.inner` — no backend, network or workspace.
 */

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const MODEL = "example/model";
const VALID_SET = "grep, symbols, tests, callers, impact, related, flow";

interface InnerCall {
  readonly params: Record<string, unknown>;
}

function fakeInner(
  respond: (params: Record<string, unknown>) => {
    text?: string;
    isError?: boolean;
    details?: Record<string, unknown>;
  },
) {
  const calls: InnerCall[] = [];
  const inner = {
    name: SEARCH_TOOL_NAME,
    label: "Search",
    description: "fake production search",
    parameters: SearchInputSchema,
    async execute(_id: string, params: Record<string, unknown>) {
      calls.push({ params });
      const r = respond(params);
      return {
        content: [{ type: "text" as const, text: r.text ?? "" }],
        ...(r.details === undefined ? {} : { details: r.details }),
        ...(r.isError === undefined ? {} : { isError: r.isError }),
      } as never;
    },
  };
  return { inner: inner as never, calls };
}

async function callRaw(tool: ReturnType<typeof createSearchIntentsTool>, params: unknown): Promise<any> {
  return await tool.execute("call-1", params as never, undefined, undefined, { cwd: PACKAGE_ROOT } as never);
}

function textOf(result: any): string {
  return ((result?.content ?? []) as readonly { text?: string }[]).map((b) => b.text ?? "").join("");
}

test("schema: production props plus optional command, single/array accepted, invalid refused", () => {
  const tool = createSearchIntentsTool();
  assert.equal(tool.name, "search");
  assert.equal(SEARCH_INTENTS_TOOL_NAME, SEARCH_TOOL_NAME);
  assert.equal(SEARCH_INTENTS_TOOL_NAME, "search");
  assert.deepEqual([...SEARCH_INTENT_COMMANDS], ["grep", "symbols", "tests", "callers", "impact", "related", "flow"]);

  const props = Object.keys(
    (tool.parameters as unknown as { properties: Record<string, unknown> }).properties,
  ).sort();
  assert.deepEqual(props, [...Object.keys(SearchInputSchema.properties), "command"].sort(), "production props preserved + command");

  for (const ok of [{ query: "x" }, { query: "x", regex: true }, { query: "x", command: "grep" },
    ...SEARCH_INTENT_COMMANDS.map((c) => ({ query: "x", command: c })),
    { query: "x", command: ["grep", "flow"] },
    { query: "x", command: [...SEARCH_INTENT_COMMANDS] }]) {
    assert.equal(Value.Check(tool.parameters, ok), true, JSON.stringify(ok));
  }
  for (const bad of [{ command: "grep" }, { query: "" }, { query: 3 },
    { query: "x", command: [] }, { query: "x", command: "" }, { query: "x", command: "bogus" },
    { query: "x", command: "context" }, { query: "x", command: ["grep", "bogus"] },
    { query: "x", command: ["grep", 7] }, { query: "x", command: 7 }, { query: "x", command: null },
    { query: "x", command: ["grep", "grep", "grep", "grep", "grep", "grep", "grep", "grep"] },
    { query: "x", bogus: 1 }]) {
    assert.equal(Value.Check(tool.parameters, bad), false, JSON.stringify(bad));
  }
});

test("normalize: single/array dedupe preserving order; malformed refused by name with the valid set", () => {
  assert.deepEqual(normalizeSearchIntentCommands(undefined), { commands: undefined });
  assert.deepEqual(normalizeSearchIntentCommands("grep"), { commands: ["grep"] });
  assert.deepEqual(normalizeSearchIntentCommands([...SEARCH_INTENT_COMMANDS]), {
    commands: [...SEARCH_INTENT_COMMANDS],
  });
  assert.deepEqual(normalizeSearchIntentCommands(["symbols", "grep", "symbols", "tests", "grep"]), {
    commands: ["symbols", "grep", "tests"],
  });
  for (const [input, needle] of [
    ["bogus", "bogus"],
    ["context", "context"],
    ["", "empty"],
    ["   ", "empty"],
    [[], "empty"],
    [["grep", "nope"], "nope"],
    [["grep", ""], "empty"],
    [3, "3"],
    [null, "null"],
    [["grep", null], "null"],
  ] as const) {
    const result = normalizeSearchIntentCommands(input);
    assert.equal(result.commands, undefined, `${JSON.stringify(input)} refused`);
    assert.match(result.error ?? "", new RegExp(String(needle).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.match(result.error ?? "", new RegExp(VALID_SET.replace(/,/g, ",\\s*")), "refusal names the valid set");
    assert.match(result.error ?? "", /^search:/, "refusal is prefixed with the real tool name");
  }
});

test("execute validation: missing query and bad command error by name with zero inner calls", async () => {
  const { inner, calls } = fakeInner(() => ({ text: "must not run" }));
  const tool = createSearchIntentsTool({ inner });
  for (const [params, needle] of [
    [{ command: "grep" }, "query"],
    [{ query: "  ", command: "grep" }, "query"],
    [{ query: "x", command: "bogus" }, "bogus"],
    [{ query: "x", command: "context" }, "context"],
    [{ query: "x", command: [] }, "command"],
    [{ query: "x", command: ["grep", 7] }, "7"],
    [{ query: "x", command: 42 }, "42"],
  ] as const) {
    const result = await callRaw(tool, params);
    assert.equal(result.isError, true, JSON.stringify(params));
    assert.match(textOf(result), new RegExp(String(needle)));
    assert.match(textOf(result), /^search:/);
    assert.deepEqual(result.details, { commands: [] });
  }
  assert.match(textOf(await callRaw(tool, { query: "x", command: "bogus" })), new RegExp(VALID_SET.replace(/,/g, ",\\s*")));
  assert.equal(calls.length, 0, "refused calls reach no inner/backend");
});

test("omitted command invokes the inner production handler with untouched params and returns its result verbatim", async () => {
  const sentinel = {
    content: [{ type: "text" as const, text: "production evidence", annotations: { marker: 1 } }],
    details: { mode: "text", nested: { lines: [1, 2] } },
    isError: false,
  };
  const seen: unknown[] = [];
  const inner = {
    name: SEARCH_TOOL_NAME,
    parameters: SearchInputSchema,
    async execute(_id: string, params: unknown) {
      seen.push(params);
      return sentinel as never;
    },
  } as never;
  const tool = createSearchIntentsTool({ inner });

  // Text, path/glob and structural/question shapes all pass through untouched.
  for (const params of [
    { query: "literal needle", regex: true, ignoreCase: true },
    { query: "src/**/*.ts", output_mode: "files_with_matches", limit: 5 },
    { query: "who calls refreshSession?" },
    { query: "refreshSession", scope: "src" },
  ]) {
    seen.length = 0;
    const result: any = await callRaw(tool, params);
    assert.equal(result, sentinel, `verbatim result object for ${JSON.stringify(params)}`);
    assert.deepEqual(result.content, sentinel.content);
    assert.deepEqual(result.details, sentinel.details);
    assert.equal(seen[0], params, "params object reaches the inner handler untouched");
    assert.deepEqual(seen[0], params);
    assert.equal(Object.hasOwn(params as object, "command"), false);
  }
});

test("commandQueryFor maps each v2 command to a query production resolveAutoMode routes to the expected mode", () => {
  const expected: Record<string, string> = {
    grep: "text",
    symbols: "symbol",
    tests: "tests",
    callers: "callers",
    impact: "impact",
    related: "related",
    flow: "flow",
  };
  for (const command of SEARCH_INTENT_COMMANDS) {
    const q = commandQueryFor(command, "refreshSession");
    assert.equal(resolveAutoMode(q), expected[command], `${command}: ${JSON.stringify(q)}`);
  }
  // Structural passthrough: an already-phrased query is kept, not re-wrapped.
  assert.equal(commandQueryFor("callers", "who calls refreshSession?"), "who calls refreshSession?");
  assert.equal(commandQueryFor("symbols", "refreshSession"), "refreshSession");
  assert.equal(commandQueryFor("tests", "which tests cover refreshSession?"), "which tests cover refreshSession?");
  // Tests prose wrapping: a prose question gets a tests-shaped wrapper (double ? is the raw text).
  const wrapped = commandQueryFor("tests", "who calls refreshSession?");
  assert.ok(wrapped.startsWith("which tests cover who calls refreshSession"), wrapped);
  assert.equal(resolveAutoMode(wrapped), "tests");
  // Grep: a non-text auto route is quoted into literal text so production routes it to text.
  assert.equal(commandQueryFor("grep", "hello world"), '"hello world"');
  assert.equal(resolveAutoMode(commandQueryFor("grep", "hello world")), "text");
  assert.equal(commandQueryFor("grep", "refreshSession"), '"refreshSession"');
  // Grep with a text control passes the raw query (and, via execute, the control) through.
  for (const control of [{ regex: true }, { ignoreCase: true }, { context: 2 },
    { output_mode: "count" }, { include: ["src/**"] }, { exclude: ["tests/**"] }]) {
    assert.equal(commandQueryFor("grep", "refreshSession", control), "refreshSession", JSON.stringify(control));
  }
});

test("explicit grep with a text control forwards raw query + control to the inner handler, command stripped", async () => {
  const { inner, calls } = fakeInner((params) => ({
    text: "src/a.ts:1:hit",
    // A text control selects the text route in the production handler regardless of query shape.
    details: { mode: params.regex === true ? "text" : resolveAutoMode(String(params.query)) },
  }));
  const tool = createSearchIntentsTool({ inner });
  const result = await callRaw(tool, { query: "needle", command: "grep", regex: true, ignoreCase: true, context: 1 });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0]?.params, { query: "needle", regex: true, ignoreCase: true, context: 1 });
  assert.match(textOf(result), /## grep \(text\)/);
  assert.deepEqual(result.details.commands, ["grep"]);
});

test("array command: sections in requested order, duplicates execute once, line dedupe counted", async () => {
  const { inner, calls } = fakeInner((params) => {
    const mode = resolveAutoMode(String(params.query));
    return { text: `${mode}-evidence\nshared-line\nshared-line`, details: { mode } };
  });
  const tool = createSearchIntentsTool({ inner });
  const result = await callRaw(tool, { query: "refreshSession", command: ["symbols", "tests", "symbols", "impact"] });
  assert.equal(result.isError, undefined, textOf(result));
  assert.equal(calls.length, 3, "duplicate symbols executes once");
  assert.deepEqual(calls.map((c) => c.params.query), [
    "refreshSession",
    "which tests cover refreshSession?",
    "what breaks if I change refreshSession",
  ]);
  const text = textOf(result);
  assert.match(text, /\[search: commands=symbols,tests,impact modes=symbol\+tests\+impact\]/);
  const order = ["## symbols (symbol)", "## tests (tests)", "## impact (impact)"].map((h) => text.indexOf(h));
  assert.ok(order.every((i) => i >= 0), text);
  assert.deepEqual(order, [...order].sort((a, b) => a - b), "sections follow requested order");
  assert.match(text, /Evidence reservations: symbols=answered; tests=answered; impact=answered/);
  assert.equal((text.match(/shared-line/g) ?? []).length, 1, "duplicate lines deduped across and within sections");
  assert.match(text, /Duplicates removed: 5 line\(s\)\./, "dedupe count reported (1 intra-section + 2 per later section)");
  assert.match(text, /never claimed complete/, "combined results never claimed complete");
  assert.deepEqual(result.details, {
    commands: ["symbols", "tests", "impact"],
    modes: ["symbol", "tests", "impact"],
    statuses: { symbols: "answered", tests: "answered", impact: "answered" },
  });
  for (const call of calls) {
    assert.equal(Object.hasOwn(call.params, "command"), false, "command never forwarded to inner");
  }
});

test("fallback is partial(fallback) and empty/error evidence is unresolved — never complete", async () => {
  const { inner, calls } = fakeInner((params) => {
    const q = String(params.query);
    if (q.startsWith("who calls")) {
      return { text: "structural retrieval unavailable; fell back to literal text\nsrc/fb.ts:7:refreshSession()", details: { mode: "text" } };
    }
    if (q.startsWith("which tests")) {
      return { text: "no matches found", details: { mode: "tests" } };
    }
    return { text: "", isError: true, details: { mode: "impact" } };
  });
  const tool = createSearchIntentsTool({ inner });
  const result = await callRaw(tool, { query: "refreshSession", command: ["callers", "tests", "impact"] });
  assert.equal(calls.length, 3);
  const text = textOf(result);
  assert.match(text, /callers=partial\(fallback\) \(text\)|callers=partial\(fallback\)/, text);
  assert.match(text, /tests=unresolved/);
  assert.match(text, /impact=unresolved/);
  assert.match(text, /Partial \(fallback\): callers\./);
  assert.match(text, /Unresolved: tests, impact\./);
  assert.match(text, /never claimed complete/);
  assert.equal(/complete-within-scope/.test(text.split("Coverage:")[1] ?? ""), false);
  assert.deepEqual(result.details.statuses, {
    callers: "partial(fallback)",
    tests: "unresolved",
    impact: "unresolved",
  });
});

test("inner throw on an explicit command becomes a named search error", async () => {
  const inner = {
    name: SEARCH_TOOL_NAME,
    parameters: SearchInputSchema,
    async execute() { throw new Error("backend exploded"); },
  } as never;
  const tool = createSearchIntentsTool({ inner });
  const result = await callRaw(tool, { query: "refreshSession", command: "symbols" });
  assert.equal(result.isError, true);
  assert.match(textOf(result), /^search: backend exploded/);
});

test("description/snippet/guidelines are stable, name search (never search_intents), and document all 7 commands with bridges", () => {
  const a = createSearchIntentsTool();
  const b = createSearchIntentsTool();
  assert.equal(a.description, b.description, "description byte-stable across creations");
  assert.equal(a.promptSnippet, b.promptSnippet);
  assert.deepEqual(a.promptGuidelines, b.promptGuidelines);
  assert.equal(a.description, SEARCH_INTENTS_DESCRIPTION);
  assert.equal(a.promptSnippet, SEARCH_INTENTS_PROMPT_SNIPPET);
  assert.deepEqual(a.promptGuidelines, [...SEARCH_INTENTS_PROMPT_GUIDELINES]);

  const surface = [a.description, a.promptSnippet, ...(a.promptGuidelines ?? [])].join("\n");
  assert.equal(surface.includes("search_intents"), false, "advertised surface names search, not search_intents");
  assert.match(surface, /search\(\{query:"X", command:"grep"\}\)/, "single-command bridge on search");
  assert.match(surface, /command:\["symbols", "tests", "impact"\]/, "array bridge example");
  assert.match(surface, /grep -rn X/, "bash bridge origin named");
  assert.match(surface, /omit.*command.*auto/i, "omitted/auto explained");
  assert.match(surface, /direct/, "direct-callers caveat");
  assert.match(surface, /static/, "static-tests caveat");
  for (const cmd of SEARCH_INTENT_COMMANDS) {
    assert.ok(SEARCH_INTENTS_DESCRIPTION.includes(cmd), `description names ${cmd}`);
    assert.ok(SEARCH_INTENTS_PROMPT_SNIPPET.includes(cmd), `snippet names ${cmd}`);
  }
});

test("extension registers exactly one tool named search", () => {
  const registered: Array<{ name?: string }> = [];
  searchIntentsExtension({ registerTool: (t: { name?: string }) => registered.push(t) } as never);
  assert.equal(registered.length, 1);
  assert.equal(registered[0]?.name, "search");
});

test("SI arm wiring: S base, {features:{search:false}} layer, real search name, own list, selectable arch+workflow", () => {
  const si = armById("SI");
  const s = armById("S");
  assert.deepEqual(featureLayerForArm(si), { features: { search: false } }, "SI suppresses only production search registration");
  assert.deepEqual(si.features, s.features);
  assert.deepEqual(si.integration, s.integration);
  assert.deepEqual(si.cellEnv, s.cellEnv);
  assert.deepEqual(si.tools, s.tools, "SI keeps the real search tool name on the S surface");
  assert.ok(si.tools.includes("search"));
  assert.equal(si.tools.includes("search_intents"), false);
  assert.deepEqual(si.backendTools, ["search"]);
  assert.ok(si.extensions.includes("benchmarks/agents/extensions/search-intents.ts"));
  assert.deepEqual(SEARCH_ADOPTION_ARMS.map((a) => a.id), ["SB", "SG", "SX", "SI"]);
  for (const suiteName of ["arch", "workflow"] as const) {
    assert.ok((SUITES[suiteName].selectableArms ?? []).some((a) => a.id === "SI"), `${suiteName} selects SI`);
  }
  const archPlan = buildPlan({ tasks: SUITES.arch.tasks, arms: SUITES.arch.arms, model: MODEL, suite: "arch" });
  assert.equal(archPlan.cells.length, 24);
  const workflowPlan = buildPlan({ tasks: SUITES.workflow.tasks, arms: SUITES.workflow.arms, model: MODEL, suite: "workflow" });
  assert.equal(workflowPlan.cells.length, 8);
});

test("dry-run A,S,SB,SG,SX,SI on arch plans 48 cells and launches nothing; README documents the real search name", async () => {
  const { launch, launches } = createFakeLauncher({
    prompt: () => [{ type: "agent_settled", aborted: false }],
    stats: () => ({ type: "response", command: "get_session_stats", success: true, data: {} }),
  });
  const deps: PilotDependencies = {
    now: () => 1_000,
    hostVersion: () => "1.10.0-test",
    prepare: async () => { throw new Error("dry run must not prepare"); },
    indexPrep: async () => ({ ms: 0 }),
    launch,
    verify: async (task) => ({ passed: true, probe: task.verifier.probe, exitCode: 0, failures: [], output: "" }),
  };
  const lines: string[] = [];
  const exitCode = await main(
    ["--dry-run", "--suite", "arch", "--arms", "A,S,SB,SG,SX,SI", "--repetitions", "1", "--max-attempts", "48", "--budget-usd", "5", "--model", MODEL],
    { env: {}, deps, write: (line) => lines.push(line), writeError: (line) => lines.push(line) },
  );
  const printed = lines.join("\n");
  assert.equal(exitCode, 0, printed);
  assert.ok(printed.includes("8 tasks x 6 arms = 48 cells"), printed);
  assert.ok(printed.includes("arm SI ("), printed);
  assert.equal(launches.length, 0);

  const workflowLines: string[] = [];
  const workflowExit = await main(
    ["--dry-run", "--suite", "workflow", "--arms", "A,S,SB,SG,SX,SI", "--model", MODEL],
    { env: {}, deps, write: (line) => workflowLines.push(line), writeError: (line) => workflowLines.push(line) },
  );
  assert.equal(workflowExit, 0, workflowLines.join("\n"));
  assert.ok(workflowLines.join("\n").includes("4 tasks x 6 arms = 24 cells"), workflowLines.join("\n"));

  const readme = readFileSync(resolve(PACKAGE_ROOT, "benchmarks/agents/README.md"), "utf8");
  assert.ok(readme.includes("--arms A,S,SB,SG,SX,SI"), "README screening command includes SI");
  assert.ok(readme.includes('search({query:"X", command:"grep"})'), "README bridge on the real search name");
  assert.ok(readme.includes("{features:{search:false}}") || readme.includes("{features: {search: false}}"), "README documents the suppression layer");
  for (const cmd of SEARCH_INTENT_COMMANDS) {
    assert.ok(readme.includes(`"${cmd}"`) || readme.includes(`\`${cmd}\``), `README names ${cmd}`);
  }
  assert.equal(readme.includes("search_intents"), false, "README carries no stale search_intents name anywhere");
});
