import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { Value } from "typebox/value";

import type { WorkspaceIdentity } from "../../../../contracts/workspace.ts";
import { SEARCH_ADOPTION_ARMS, armById, featureLayerForArm } from "../../../../benchmarks/agents/arms.ts";
import {
  SEARCH_INTENT_COMMANDS,
  SEARCH_INTENTS_DESCRIPTION,
  SEARCH_INTENTS_TOOL_NAME,
  createSearchIntentsTool,
  normalizeSearchIntentCommands,
  searchIntentsExtension,
} from "../../../../benchmarks/agents/extensions/search-intents.ts";
import { SUITES, buildPlan } from "../../../../benchmarks/agents/plan.ts";
import { main, type PilotDependencies } from "../../../../benchmarks/agents/runner.ts";
import { createFakeLauncher } from "./support/fake-rpc.ts";

/**
 * Arm SI: benchmark-only multi-valued `command` experiment over the bench unified-search factory.
 * `command` is optional, single or an array (deduped, <=5, nonempty); unknown/empty/malformed are
 * refused by name; omitted keeps auto behaviour. Multiple commands combine evidence intents with
 * per-command coverage/reservations — never silently ignored, never claimed complete.
 * Confounds vs production search are documented in the extension/README (bench implementation,
 * `tests`→related bundle, tool name `search_intents`).
 */

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const MODEL = "example/model";
const roots: string[] = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function workspaceRoot(): WorkspaceIdentity {
  const root = mkdtempSync(join(tmpdir(), "search-intents-"));
  roots.push(root);
  return { id: "workspace-test", root };
}

interface FakeResult {
  readonly text: string;
  readonly isError?: boolean;
  readonly details?: { commands?: readonly string[]; mode?: string; statuses?: unknown };
}

async function call(tool: ReturnType<typeof createSearchIntentsTool>, params: unknown, cwd: string): Promise<FakeResult> {
  const result = (await tool.execute("call-1", params as never, undefined, undefined, {
    cwd,
  } as ExtensionToolContext)) as unknown as {
    content: readonly { text?: string }[];
    isError?: boolean;
    details?: FakeResult["details"];
  };
  return {
    text: result.content.map((b) => b.text ?? "").join(""),
    isError: result.isError,
    details: result.details,
  };
}

function foundResult(query: string) {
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
            relativePath: "src/session.ts",
            startLine: 4,
            endLine: 8,
            kind: "symbol",
            symbol: "refreshSession",
            provenance: { provider: "codegraph", operation: "query --json" },
            confidence: "verified",
            freshness: "current",
          },
        ],
      },
      {
        group: "caller",
        label: "Caller",
        items: [
          {
            group: "caller",
            relativePath: "src/caller.ts",
            startLine: 9,
            endLine: 11,
            kind: "relation",
            symbol: "caller",
            relatedSymbol: "refreshSession",
            provenance: { provider: "codegraph", operation: "query --json" },
            confidence: "verified",
            freshness: "current",
          },
        ],
      },
      {
        group: "test",
        label: "Test candidate",
        items: [
          {
            group: "test",
            relativePath: "tests/session.test.ts",
            startLine: 3,
            endLine: 5,
            kind: "source",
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
}

test("schema: query required; command optional single/array, empty and unknown refused by schema", () => {
  const tool = createSearchIntentsTool();
  assert.equal(tool.name, SEARCH_INTENTS_TOOL_NAME);
  assert.equal(Value.Check(tool.parameters, { query: "refreshSession" }), true, "omitted command = auto");
  assert.equal(Value.Check(tool.parameters, { query: "refreshSession", command: "grep" }), true);
  assert.equal(
    Value.Check(tool.parameters, { query: "refreshSession", command: ["grep", "symbols"] }),
    true,
  );
  assert.equal(Value.Check(tool.parameters, { command: "grep" }), false, "query is required");
  assert.equal(Value.Check(tool.parameters, { query: "" }), false, "query nonempty");
  assert.equal(Value.Check(tool.parameters, { query: "x", command: [] }), false, "array nonempty");
  assert.equal(Value.Check(tool.parameters, { query: "x", command: "bogus" }), false, "unknown refused");
  assert.equal(Value.Check(tool.parameters, { query: "x", command: ["grep", "bogus"] }), false);
  assert.equal(Value.Check(tool.parameters, { query: "x", command: 3 }), false);
  const props = Object.keys(
    (tool.parameters as unknown as { properties: Record<string, unknown> }).properties,
  ).sort();
  assert.deepEqual(props, ["command", "query"], "schema is exactly {query, command}");
  assert.deepEqual([...SEARCH_INTENT_COMMANDS], ["grep", "symbols", "tests", "impact", "context"]);
});

test("normalize: single/array dedupe preserving order; malformed refused by name", () => {
  assert.deepEqual(normalizeSearchIntentCommands(undefined), { commands: undefined });
  assert.deepEqual(normalizeSearchIntentCommands("grep"), { commands: ["grep"] });
  assert.deepEqual(normalizeSearchIntentCommands(["symbols", "grep", "symbols"]), {
    commands: ["symbols", "grep"],
  });
  for (const [input, needle] of [
    ["bogus", "bogus"],
    ["", "empty"],
    [[], "empty"],
    [["grep", "nope"], "nope"],
    [3, "3"],
    [null, "null"],
  ] as const) {
    const result = normalizeSearchIntentCommands(input);
    assert.equal(result.commands, undefined, `${JSON.stringify(input)} refused`);
    assert.match(result.error ?? "", new RegExp(String(needle).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.match(result.error ?? "", /grep.*symbols.*tests.*impact.*context/s, "refusal names the valid set");
  }
});

test("execute validation: missing query and bad command are errors by name and reach no backend", async () => {
  const workspace = workspaceRoot();
  let retrievals = 0;
  let texts = 0;
  const tool = createSearchIntentsTool({
    resolveWorkspace: async () => ({ status: "resolved", workspace }),
    retrieve: async (request: { query: string }) => {
      retrievals += 1;
      return foundResult(request.query);
    },
    runText: async () => {
      texts += 1;
      return "hit";
    },
    runPath: async () => "src/a.ts",
  });

  for (const [params, needle] of [
    [{}, "query"],
    [{ query: "  " }, "query"],
    [{ query: "x", command: "bogus" }, "bogus"],
    [{ query: "x", command: [] }, "command"],
    [{ query: "x", command: ["grep", 7] }, "7"],
    [{ query: "x", command: 42 }, "42"],
  ] as const) {
    const response = await call(tool, params, workspace.root);
    assert.equal(response.isError, true, JSON.stringify(params));
    assert.match(response.text, new RegExp(String(needle)));
    assert.match(response.text, /search_intents:/);
  }
  assert.equal(retrievals, 0, "refused calls reach no structural backend");
  assert.equal(texts, 0, "refused calls reach no text backend");
});

test("omitted command keeps auto behaviour: question routes structurally and reports auto", async () => {
  const workspace = workspaceRoot();
  const queries: string[] = [];
  const tool = createSearchIntentsTool({
    resolveWorkspace: async () => ({ status: "resolved", workspace }),
    retrieve: async (request: { query: string }) => {
      queries.push(request.query);
      return foundResult(request.query);
    },
    runText: async () => "unused",
    runPath: async () => "unused",
  });
  const response = await call(tool, { query: "who calls refreshSession?" }, workspace.root);
  assert.equal(response.isError, undefined);
  assert.ok(queries.some((q) => /who calls refreshSession/i.test(q)), `auto caller query: ${queries.join(" | ")}`);
  assert.match(response.text, /commands=auto/);
  assert.match(response.text, /src\/session\.ts:4-8/);
  assert.deepEqual(response.details?.commands, ["auto"]);
});

test("multi-command combines evidence in requested order with per-command reservations and coverage", async () => {
  const workspace = workspaceRoot();
  const tool = createSearchIntentsTool({
    resolveWorkspace: async () => ({ status: "resolved", workspace }),
    retrieve: async (request: { query: string }) => foundResult(request.query),
    runText: async (request: { pattern: string }) => `src/config.ts:12:${request.pattern}`,
    runPath: async () => "unused",
  });
  const response = await call(
    tool,
    { query: "refreshSession", command: ["grep", "symbols", "impact", "context"] },
    workspace.root,
  );
  assert.equal(response.isError, undefined, response.text);
  assert.match(response.text, /commands=grep,symbols,impact,context/);
  const order = ["## grep", "## symbols", "## impact", "## context"].map((h) => response.text.indexOf(h));
  assert.ok(order.every((i) => i >= 0), `every requested command has a section:\n${response.text}`);
  assert.deepEqual(order, [...order].sort((a, b) => a - b), "sections follow requested order");
  assert.match(response.text, /reservations:/i, "per-command reservations stated");
  for (const cmd of ["grep", "symbols", "impact", "context"]) {
    assert.match(response.text, new RegExp(`${cmd}=answered`), `${cmd} reservation answered`);
  }
  assert.match(response.text, /never claimed complete|not claimed complete/i, "completeness never claimed");
  assert.match(response.text, /src\/config\.ts:12:refreshSession/, "grep adds text evidence");
  assert.deepEqual(response.details?.commands, ["grep", "symbols", "impact", "context"]);
});

test("tests and context share the related bundle section; duplicates dedupe by command and by line", async () => {
  const workspace = workspaceRoot();
  let symbolRetrievals = 0;
  const tool = createSearchIntentsTool({
    resolveWorkspace: async () => ({ status: "resolved", workspace }),
    retrieve: async (request: { query: string }) => {
      if (/^refreshSession$/.test(request.query)) symbolRetrievals += 1;
      return foundResult(request.query);
    },
    runText: async () => "dup-line\ndup-line\nunique-line",
    runPath: async () => "unused",
  });
  const both = await call(tool, { query: "refreshSession", command: ["tests", "context"] }, workspace.root);
  assert.match(both.text, /## tests\+context/, "tests+context present one shared related section");
  assert.match(both.text, /tests=answered/);
  assert.match(both.text, /context=answered/);

  symbolRetrievals = 0;
  const dup = await call(
    tool,
    { query: "refreshSession", command: ["symbols", "grep", "symbols"] },
    workspace.root,
  );
  assert.match(dup.text, /commands=symbols,grep/, "duplicate command deduped in header");
  assert.equal((dup.text.match(/## symbols/g) ?? []).length, 1, "symbols section once");
  assert.equal(symbolRetrievals, 1, "duplicate symbols command executes once");
  assert.equal((dup.text.match(/dup-line/g) ?? []).length, 1, "duplicate evidence lines deduped");
  assert.match(dup.text, /duplicates removed: [1-9]/i, "dedupe count reported");
});

test("fallback is partial and empty evidence is unresolved — never silently complete", async () => {
  const workspace = workspaceRoot();
  const unavailable = (query: string) =>
    ({
      outcome: "empty",
      query,
      intent: { shape: "identifier", mode: "structural" },
      groups: [],
      coverage: {
        completeness: "partial",
        unresolved: [],
        limits: [],
        providers: [
          { name: "codegraph", role: "structural", status: "unavailable", detail: "missing" },
          { name: "ripgrep", role: "textual", status: "no-matches", detail: "none" },
        ],
        estimatedTokens: 8,
        truncated: false,
        deadlineMs: 30_000,
      },
      message: "no matching evidence was found",
    }) as never;
  let textCalls = 0;
  const tool = createSearchIntentsTool({
    resolveWorkspace: async () => ({ status: "resolved", workspace }),
    retrieve: async (request: { query: string }) => unavailable(request.query),
    // First text call is the symbols fallback; the explicit grep call after it returns empty.
    runText: async () => {
      textCalls += 1;
      return textCalls === 1 ? "src/fallback.ts:7: refreshSession()" : "";
    },
    runPath: async () => "unused",
  });
  const response = await call(
    tool,
    { query: "refreshSession", command: ["symbols", "grep"] },
    workspace.root,
  );
  assert.equal(response.isError, undefined);
  assert.match(response.text, /symbols=partial\(fallback\)/, "structural fallback marked partial");
  assert.match(response.text, /grep=unresolved/, "empty grep evidence marked unresolved");
  assert.match(response.text, /unresolved: grep/i, "unresolved named in coverage footer");
  assert.equal(/complete-within-scope/.test(response.text.split("Coverage:")[1] ?? ""), false);
});

test("description explains single/array command with bridge examples and caveats; prompt surface is stable", () => {
  const a = createSearchIntentsTool();
  const b = createSearchIntentsTool();
  assert.equal(a.description, b.description, "description byte-stable across creations");
  assert.equal(a.promptSnippet, b.promptSnippet);
  assert.deepEqual(a.promptGuidelines, b.promptGuidelines);
  assert.equal(a.description, SEARCH_INTENTS_DESCRIPTION);
  assert.match(SEARCH_INTENTS_DESCRIPTION, /command:\s*"grep"/, "single-command bridge example");
  assert.match(SEARCH_INTENTS_DESCRIPTION, /command:\s*\["symbols",\s*"tests",\s*"impact"\]/, "array bridge example");
  assert.match(SEARCH_INTENTS_DESCRIPTION, /omit.*command.*auto/i, "omitted/auto explained");
  assert.match(SEARCH_INTENTS_DESCRIPTION, /direct/, "direct-callers caveat");
  assert.match(SEARCH_INTENTS_DESCRIPTION, /static/, "static-tests caveat");
  for (const cmd of SEARCH_INTENT_COMMANDS) {
    assert.ok(SEARCH_INTENTS_DESCRIPTION.includes(cmd), `description names ${cmd}`);
  }

  const registered: Array<{ name?: string }> = [];
  searchIntentsExtension({ registerTool: (t: { name?: string }) => registered.push(t) } as never);
  assert.equal(registered.length, 1);
  assert.equal(registered[0]?.name, "search_intents");
});

test("SI arm wiring: S base, {} layer, search_intents tools/backend, own list, selectable arch+workflow", () => {
  const si = armById("SI");
  const s = armById("S");
  assert.deepEqual(featureLayerForArm(si), {}, "SI gets production defaults like S/Q/SX");
  assert.deepEqual(si.features, s.features);
  assert.deepEqual(si.integration, s.integration);
  assert.deepEqual(si.cellEnv, s.cellEnv);
  assert.deepEqual(si.tools, [...s.tools.filter((n) => n !== "search"), "search_intents"]);
  assert.deepEqual(si.backendTools, ["search_intents"]);
  assert.ok(si.extensions.includes("benchmarks/agents/extensions/search-intents.ts"));
  assert.ok(SEARCH_ADOPTION_ARMS.some((a) => a.id === "SI"), "SI in SEARCH_ADOPTION_ARMS");
  assert.deepEqual(
    SEARCH_ADOPTION_ARMS.map((a) => a.id),
    ["SB", "SG", "SX", "SI"],
  );
  for (const suiteName of ["arch", "workflow"] as const) {
    assert.ok(
      (SUITES[suiteName].selectableArms ?? []).some((a) => a.id === "SI"),
      `${suiteName} selects SI`,
    );
  }
  // Default plans unchanged.
  const archPlan = buildPlan({ tasks: SUITES.arch.tasks, arms: SUITES.arch.arms, model: MODEL, suite: "arch" });
  assert.equal(archPlan.cells.length, 24);
  const workflowPlan = buildPlan({
    tasks: SUITES.workflow.tasks,
    arms: SUITES.workflow.arms,
    model: MODEL,
    suite: "workflow",
  });
  assert.equal(workflowPlan.cells.length, 8);
});

test("dry-run A,S,SB,SG,SX,SI on arch plans 48 cells and launches nothing; README carries the command", async () => {
  const { launch, launches } = createFakeLauncher({
    prompt: () => [{ type: "agent_settled", aborted: false }],
    stats: () => ({ type: "response", command: "get_session_stats", success: true, data: {} }),
  });
  const deps: PilotDependencies = {
    now: () => 1_000,
    hostVersion: () => "1.10.0-test",
    prepare: async () => {
      throw new Error("dry run must not prepare");
    },
    indexPrep: async () => ({ ms: 0 }),
    launch,
    verify: async (task) => ({ passed: true, probe: task.verifier.probe, exitCode: 0, failures: [], output: "" }),
  };
  const lines: string[] = [];
  const exitCode = await main(
    [
      "--dry-run",
      "--suite",
      "arch",
      "--arms",
      "A,S,SB,SG,SX,SI",
      "--repetitions",
      "1",
      "--max-attempts",
      "48",
      "--budget-usd",
      "5",
      "--model",
      MODEL,
    ],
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

  const { readFileSync } = await import("node:fs");
  const readme = readFileSync(resolve(PACKAGE_ROOT, "benchmarks/agents/README.md"), "utf8");
  assert.ok(readme.includes("--arms A,S,SB,SG,SX,SI"), "README screening command includes SI");
  assert.ok(readme.includes("search_intents"), "README documents SI tool");
  assert.ok(readme.includes('command:"grep"') || readme.includes('command: "grep"'), "README bridge example");
});
