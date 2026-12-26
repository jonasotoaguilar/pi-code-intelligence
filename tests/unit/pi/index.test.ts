import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { after, describe, test } from "node:test";

import { registerCodeIntelligence, structuralProviders, type RegisterOptions } from "../../../lib/pi/index.ts";
import type { ContextEngineCallInfo } from "../../../lib/intelligence/context/engine.ts";
import { resolveConfig } from "../../../contracts/config.ts";
import { EditStructuredResultSchema, ReadStructuredResultSchema } from "../../../contracts/tools.ts";
import { LATEST_SCHEMA_VERSION } from "../../../lib/storage/sqlite/migrations.ts";
import { PROMPT_SECTION_ID } from "../../../lib/policy/compose.ts";
import type { PromptHookDiagnostics } from "../../../lib/pi/prompts/index.ts";
import type { CieIndexManager } from "../../../lib/code-intelligence/indexer.ts";
import type { CommandResult, CommandRunner } from "../../../contracts/ports.ts";
import { createHandoffBundle } from "../../../lib/intelligence/context/handoff.ts";
import { createCodeIntelligenceProvider } from "../../../lib/providers/code-intelligence.ts";
import type { StructuredActivityProvider } from "../../../lib/intelligence/activity/index.ts";
import { createSampleGitRunner } from "../intelligence/activity/support.ts";
import { gitFingerprintDetailed } from "../../../lib/intelligence/context/project-wiring.ts";
import { sha256Hex } from "../../../lib/storage/hash.ts";
import { workspaceIdFor } from "../../../lib/workspace/identity.ts";
import { fixture } from "../output/support.ts";
import { contextFor } from "../workspace/support.ts";
import { createFakeHost, emit } from "./support.ts";

const roots: string[] = [];

interface Harness {
  agentDir: string;
  cwd: string;
  host: ReturnType<typeof createFakeHost>;
  notifications: string[];
  diagnostics: PromptHookDiagnostics[];
  ctx: Record<string, unknown>;
}

/**
 * The historical surface these wiring tests were written against, pinned explicitly: the shipped
 * baseline now defaults `search` and `rewrite` on and requests `bash` replacement, so a test that
 * asserts the old tool lists says so in its configuration instead of depending on the new defaults.
 * The rewrite tests that prove the shipped default use the unpinned harness instead.
 */
const LEGACY_SURFACE_PIN = {
  integration: { mode: "augmented", replaceTools: [] as string[] },
  features: { search: false, rewrite: false },
};

async function harness(baseline = false, extraOptions: Partial<RegisterOptions> & { projectTrusted?: boolean } = {}): Promise<Harness> {
  const { projectTrusted: trustedProject = false, ...registerOptions } = extraOptions;
  const root = await mkdtemp(join(tmpdir(), "pi-ci-wiring-"));
  roots.push(root);
  const agentDir = join(root, "agent");
  const cwd = join(root, "project");
  await mkdir(cwd, { recursive: true });
  if (!baseline) {
    await mkdir(join(agentDir, "code-intelligence"), { recursive: true });
    await writeFile(
      join(agentDir, "code-intelligence", "config.json"),
      JSON.stringify(LEGACY_SURFACE_PIN),
      "utf8",
    );
  }
  const host = createFakeHost();
  // The host exposes the active tool set; the fake adds it here so prompt tests can read it.
  (host.pi as unknown as { getActiveTools: () => string[] }).getActiveTools = () => [
    "read",
    "grep",
    "bash",
    "edit",
    "write",
    "find",
    "ls",
    "explore",
    "search",
    "recall",
    // The rewrite routes below execute on a session whose host lists it active; tests that pin
    // the membership gate replace this fixture for their own call instead of weakening it.
    "rewrite",
  ];
  const notifications: string[] = [];
  const diagnostics: PromptHookDiagnostics[] = [];
  // The pre-registration gate reads the environment at load, and the shipped default requests
  // `bash` replacement: settle it the way a user does (quiet tools explicitly disabled) so the
  // registration this harness observes does not depend on the machine running the suite.
  const previousEnv = new Map<string, string | undefined>();
  for (const name of ["PI_PROGRAM_STATUS_APP", "GENTLE_PI_QUIET_TOOLS"]) {
    previousEnv.set(name, process.env[name]);
  }
  delete process.env["PI_PROGRAM_STATUS_APP"];
  process.env["GENTLE_PI_QUIET_TOOLS"] = "0";
  try {
    registerCodeIntelligence(host.pi as never, {
      agentDir: () => agentDir,
      onPromptDiagnostics: (value) => diagnostics.push(value),
      ...registerOptions,
    });
  } finally {
    for (const [name, value] of previousEnv) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  }
  return {
    agentDir,
    cwd,
    host,
    notifications,
    diagnostics,
    ctx: {
      cwd,
      model: { provider: "example", id: "model-default" },
      sessionManager: { getSessionId: () => "session-wiring", getLeafId: () => "leaf-1" },
      isProjectTrusted: () => trustedProject,
      ui: { notify: (message: string) => notifications.push(message) },
    },
  };
}

async function enableGateArms(agentDir: string): Promise<void> {
  const path = join(agentDir, "code-intelligence", "config.json");
  await mkdir(join(agentDir, "code-intelligence"), { recursive: true });
  await writeFile(
    path,
    JSON.stringify({ ...LEGACY_SURFACE_PIN, features: { search: false, rewrite: false, recall: true, outputShaping: true } }),
    "utf8",
  );
}

async function enableExplore(agentDir: string): Promise<void> {
  const path = join(agentDir, "code-intelligence", "config.json");
  await mkdir(join(agentDir, "code-intelligence"), { recursive: true });
  await writeFile(
    path,
    JSON.stringify({ ...LEGACY_SURFACE_PIN, features: { search: false, rewrite: false, explore: true } }),
    "utf8",
  );
}

/**
 * Writes one user configuration layer, the way the host would find it under its agent home. The
 * historical surface stays pinned underneath unless the layer itself names `search` or
 * `integration` (the search tests below do, through their own unpinned harness).
 */
async function configure(agentDir: string, layer: unknown): Promise<void> {
  const path = join(agentDir, "code-intelligence", "config.json");
  await mkdir(join(agentDir, "code-intelligence"), { recursive: true });
  const record = (layer ?? {}) as Record<string, Record<string, unknown>>;
  const merged = {
    integration: { ...LEGACY_SURFACE_PIN.integration, ...(record["integration"] ?? {}) },
    features: { ...LEGACY_SURFACE_PIN.features, ...(record["features"] ?? {}) },
    ...Object.fromEntries(Object.entries(record).filter(([key]) => key !== "integration" && key !== "features")),
  };
  await writeFile(path, JSON.stringify(merged), "utf8");
}

/** Provider statuses the answer recorded, in the order the pipeline reports them. */
function providerStatuses(outcome: unknown): string[] {
  const structured = (outcome as Record<string, unknown>)["structuredContent"] as {
    coverage: { providers: Array<{ status: string }> };
  };
  return structured.coverage.providers.map((provider) => provider.status);
}

const storeRoot = (agentDir: string): string => join(agentDir, "code-intelligence", "recall");

/** Rows in one store table; the database exists whenever the session store opened. */
function storeCount(agentDir: string, sql: string): number {
  const db = new DatabaseSync(join(storeRoot(agentDir), "recall.db"), { readOnly: true });
  try {
    const row = db.prepare(sql).get() as { total: number } | undefined;
    return row?.total ?? 0;
  } finally {
    db.close();
  }
}

function toolResultCount(agentDir: string): number {
  return storeCount(agentDir, "SELECT COUNT(*) AS total FROM tool_results");
}

async function filesUnder(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  const files: string[] = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await filesUnder(path)));
    } else if (entry.isFile()) {
      files.push(path);
    }
  }
  return files;
}

/** Captured output bytes, one per stored call; a telemetry-only store holds none. */
async function storedBlobCount(agentDir: string): Promise<number> {
  const files = await filesUnder(join(storeRoot(agentDir), "sessions"));
  return files.filter((path) => path.endsWith(".blob")).length;
}

const FAILING_VITEST = fixture("vitest/failing-5-of-100.txt");

/** A complete but display-truncated result: shaping and recall are both observable on it. */
function vitestEvent(details?: Record<string, unknown>): Record<string, unknown> {
  return {
    type: "tool_result",
    toolName: "bash",
    toolCallId: "call-1",
    input: { command: "npx vitest run" },
    content: [{ type: "text", text: FAILING_VITEST }],
    isError: true,
    ...(details === undefined ? {} : { details }),
    structuredContent: { output: FAILING_VITEST, truncated: false, exit_code: 1 },
  };
}

function resultText(patch: unknown): string {
  const content = (patch as Record<string, unknown> | undefined)?.["content"];
  if (!Array.isArray(content)) {
    return "";
  }
  return content.map((block) => String((block as { text?: unknown }).text ?? "")).join("\n");
}

/** Recall ids carry a random per-session token; it is the only output that may differ between runs. */
function withoutRecallIds(value: unknown): string {
  return (JSON.stringify(value) ?? "undefined").replace(/R[a-z0-9]{6}-[0-9]{3,9}/g, "Rxxxxxx-001");
}

/** Reads the local telemetry rows the session wrote; the table is created on open. */
function telemetryRows(agentDir: string): Array<{ event: string; event_count: number }> {
  const db = new DatabaseSync(join(agentDir, "code-intelligence", "recall", "recall.db"), { readOnly: true });
  try {
    return db
      .prepare("SELECT event, event_count FROM telemetry_events ORDER BY id")
      .all() as Array<{ event: string; event_count: number }>;
  } finally {
    db.close();
  }
}

function bashResultEvent(command: string, text: string): Record<string, unknown> {
  return {
    type: "tool_result",
    toolName: "bash",
    toolCallId: "call-1",
    input: { command },
    content: [{ type: "text", text }],
    isError: false,
    structuredContent: { output: text, truncated: false, exit_code: 0 },
  };
}

function promptEvent(): Record<string, unknown> {
  return {
    type: "before_agent_start",
    messageType: "user",
    prompt: "implement the task",
    systemPromptOptions: {
      selectedTools: ["read", "explore"],
      hiddenTools: [],
      toolSnippets: {},
      toolGuidelines: {},
      promptGuidelines: [],
      appendSystemPrompt: "",
      sections: {},
      contextFiles: [],
      skills: [],
      cwd: "/repo",
    },
  };
}

interface RegisteredTool {
  name: string;
  exposure?: string;
  execute: (id: string, params: unknown, signal: unknown, onUpdate: unknown, ctx: unknown) => Promise<Record<string, unknown>>;
}

const tools = (host: Harness["host"]) => host.tools as unknown as RegisteredTool[];

after(async () => {
  for (const root of roots) {
    await rm(root, { recursive: true, force: true });
  }
});

/** One message list with a user turn and the named tool results, as a request transcript carries them. */
function requestMessages(...callIds: string[]): Array<Record<string, unknown>> {
  return [
    { role: "user", content: "run it" },
    ...callIds.map((callId) => ({
      role: "toolResult",
      toolCallId: callId,
      content: [{ type: "text", text: "1\n2\n3\n" }],
    })),
  ];
}

describe("extension wiring", () => {
  test("registers the doctor command, both session events and the three result observers", async () => {
    const { host } = await harness();
    assert.deepEqual(host.commands, ["code-intelligence"]);
    // The composition root's own lifecycle step, plus the visibility observer's session invalidation.
    assert.equal(host.handlers.get("session_start")?.length, 2);
    assert.equal(host.handlers.get("session_shutdown")?.length, 1);
    // Three observers in one chain: the Bash result hook, the mutation observer and the visibility
    // observer; none replaces another's result.
    assert.equal(host.handlers.get("tool_result")?.length, 3);
  });

  test("a mutating tool result is observed, passed through unchanged and never captured", async () => {
    const { agentDir, host, ctx } = await harness();
    await enableGateArms(agentDir);
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);

    const event = {
      type: "tool_result",
      toolName: "edit",
      toolCallId: "edit-1",
      input: { path: "src/a.ts", edits: [{ oldText: "const value = 0;", newText: "const value = 1;" }] },
      content: [{ type: "text", text: "Successfully replaced 1 block(s) in src/a.ts." }],
      isError: false,
      details: { diff: "1 -const value = 0;\n1 +const value = 1;", patch: "@@ -1 +1 @@\n-const value = 0;\n+const value = 1;", firstChangedLine: 1 },
    };
    const before = JSON.stringify(event);

    assert.equal(await emit(host, "tool_result", event, ctx), undefined);
    assert.equal(JSON.stringify(event), before);
    // Recall captures Bash output only: a mutation stores nothing.
    assert.equal(toolResultCount(agentDir), 0);
  });

  test("with the gate arms off, nothing is stored, no tool appears and results are untouched", async () => {
    const { host, ctx, notifications, cwd } = await harness();
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);

    assert.equal(tools(host).length, 0);
    const event = {
      type: "tool_result",
      toolName: "bash",
      toolCallId: "call-1",
      input: { command: "seq 1 3" },
      content: [{ type: "text", text: "1\n2\n3\n" }],
      isError: false,
      structuredContent: { output: "1\n2\n3\n", truncated: false, exit_code: 0 },
    };
    assert.equal(await emit(host, "tool_result", event, ctx), undefined);

    await emitCommand(host, ctx);
    assert.match(notifications.at(-1) ?? "", /^recall store: not opened \(recall is off, nothing was stored\)$/m);
    assert.match(notifications.at(-1) ?? "", /^  recall: off$/m);
    assert.equal(await exists(join(cwd, "code-intelligence")), false);
  });

  test("with the explore arm off no explore tool appears", async () => {
    const { host, ctx } = await harness();
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    assert.deepEqual(
      tools(host).map((tool) => tool.name),
      [],
    );
  });

  test("with no configuration the search tool is registered by default, once", async () => {
    const { host, ctx } = await harness(true);
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    assert.equal(tools(host).filter((candidate) => candidate.name === "search").length, 1);
    // A second session start must not register the tool twice.
    await emit(host, "session_start", { type: "session_start", reason: "reload" }, ctx);
    assert.equal(tools(host).filter((candidate) => candidate.name === "search").length, 1);
  });

  test("with features.search off no search tool appears", async () => {
    const { agentDir, host, ctx } = await harness(true);
    await configure(agentDir, { features: { search: false } });
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    assert.equal(tools(host).filter((candidate) => candidate.name === "search").length, 0);
  });

  test("features.searchOperations swaps the registered search surface; default stays query-first", async () => {
    const plain = await harness(true);
    await emit(plain.host, "session_start", { type: "session_start", reason: "startup" }, plain.ctx);
    const plainSearch = tools(plain.host).find((candidate) => candidate.name === "search");
    assert.ok(plainSearch);
    const plainParams = (plainSearch as unknown as { parameters: { properties: Record<string, unknown> } }).parameters;
    assert.ok("query" in plainParams.properties, "gate off publishes query");
    assert.equal("queries" in plainParams.properties, false, "gate off publishes no queries surface");

    const gated = await harness(true);
    await configure(gated.agentDir, { features: { search: true, searchOperations: true } });
    await emit(gated.host, "session_start", { type: "session_start", reason: "startup" }, gated.ctx);
    const gatedSearch = tools(gated.host).find((candidate) => candidate.name === "search");
    assert.ok(gatedSearch);
    const gatedParams = (gatedSearch as unknown as { parameters: { properties: Record<string, unknown>; required?: string[] } }).parameters;
    assert.ok("queries" in gatedParams.properties, "gate on publishes the operations surface");
    assert.equal("query" in gatedParams.properties, false, "gate on publishes no query-first field");
    assert.deepEqual(gatedParams.required, ["queries"]);
  });

  test("features.structuredToolOutputs swaps read/edit output schemas at the composition; default stays native", async () => {
    const plain = await harness(true);
    await emit(plain.host, "session_start", { type: "session_start", reason: "startup" }, plain.ctx);
    const plainRead = tools(plain.host).find((c) => c.name === "read") as unknown as { outputSchema?: unknown } | undefined;
    const plainEdit = tools(plain.host).find((c) => c.name === "edit") as unknown as { outputSchema?: unknown } | undefined;
    assert.ok(plainRead, "read replacement registered");
    assert.notEqual(plainRead.outputSchema, ReadStructuredResultSchema, "gate off keeps the host read outputSchema");
    assert.notEqual(plainEdit?.outputSchema, EditStructuredResultSchema, "gate off keeps the host edit outputSchema");

    const gated = await harness(true);
    await configure(gated.agentDir, { features: { structuredToolOutputs: true } });
    await writeFile(join(gated.cwd, "sample.txt"), "ALPHA\nBETA\n", "utf8");
    await emit(gated.host, "session_start", { type: "session_start", reason: "startup" }, gated.ctx);
    const gatedRead = tools(gated.host).find((c) => c.name === "read") as unknown as {
      outputSchema?: unknown;
      execute(id: string, params: unknown, signal?: unknown, onUpdate?: unknown, ctx?: unknown): Promise<Record<string, unknown>>;
    } | undefined;
    const gatedEdit = tools(gated.host).find((c) => c.name === "edit") as unknown as { outputSchema?: unknown } | undefined;
    assert.equal(gatedRead?.outputSchema, ReadStructuredResultSchema, "gate on declares the canonical read schema");
    assert.equal(gatedEdit?.outputSchema, EditStructuredResultSchema, "gate on declares the canonical edit schema");
    const result = await gatedRead!.execute("call-structured", { path: "sample.txt" }, undefined, undefined, gated.ctx);
    const sc = result["structuredContent"] as Record<string, unknown> | undefined;
    assert.equal(sc?.["schemaVersion"], "read-structured.v1");
    assert.match(JSON.stringify(result["content"]), /ALPHA/, "direct text is kept beside the object");
  });

  test("the removed Codemode batch companion is never registered, and search still registers and answers", async () => {
    const { host, ctx } = await harness(true);
    (host.pi as unknown as { getAllTools: () => unknown }).getAllTools = () => [
      { name: "search", exposure: "direct" },
    ];
    const removedName = ["search", "many"].join("_");
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    assert.equal(tools(host).filter((candidate) => candidate.name === removedName).length, 0, "the batch companion no longer exists");
    assert.equal(tools(host).filter((candidate) => candidate.name === "search").length, 1, "direct search still registers");
    const search = tools(host).find((candidate) => candidate.name === "search");
    assert.ok(search);
    const outcome = await search.execute("call-removed-batch", { query: '"BETA_MARKER"' }, undefined, undefined, ctx);
    assert.equal(outcome["isError"], undefined, JSON.stringify(outcome));
    await emit(host, "session_start", { type: "session_start", reason: "reload" }, ctx);
    assert.equal(tools(host).filter((candidate) => candidate.name === removedName).length, 0, "still absent after a reload");
    assert.equal(tools(host).filter((candidate) => candidate.name === "search").length, 1, "search registered once");
  });

  test("rewrite is registered by default, once, with no configuration and no project trust", async () => {
    // The unpinned harness: no config layer at all, and the host reports the project untrusted.
    // Pi trust gates project-local settings/extensions, never tool access, so neither matters.
    const { host, ctx } = await harness(true);
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    await emit(host, "session_start", { type: "session_start", reason: "reload" }, ctx);
    assert.equal(tools(host).filter((candidate) => candidate.name === "rewrite").length, 1);
  });

  test("with features.rewrite explicitly off no rewrite tool appears", async () => {
    const { agentDir, host, ctx } = await harness(true);
    await configure(agentDir, { features: { rewrite: false } });
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    assert.equal(tools(host).filter((candidate) => candidate.name === "rewrite").length, 0);
  });

  test("by default rewrite registers once and previews then applies exactly", async () => {
    const { cwd, host, ctx } = await harness(true);
    await writeFile(join(cwd, "a.txt"), "OLD here\nOLD\n", "utf8");
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    await emit(host, "session_start", { type: "session_start", reason: "reload" }, ctx);
    assert.equal(tools(host).filter((candidate) => candidate.name === "rewrite").length, 1);
    const tool = tools(host).find((candidate) => candidate.name === "rewrite");
    assert.ok(tool);
    const preview = await tool.execute("call-1", { scope: ".", oldText: "OLD", newText: "NEW" }, undefined, undefined, ctx);
    const planned = preview["structuredContent"] as { outcome: string; planRef?: string };
    assert.equal(planned.outcome, "preview");
    assert.equal(typeof planned.planRef, "string");
    assert.equal(preview["isError"], undefined);
    assert.equal(await readFile(join(cwd, "a.txt"), "utf8"), "OLD here\nOLD\n", "preview writes nothing");
    const applied = await tool.execute("call-2", { planRef: planned.planRef }, undefined, undefined, ctx);
    assert.equal((applied["structuredContent"] as { outcome: string }).outcome, "applied");
    assert.equal(await readFile(join(cwd, "a.txt"), "utf8"), "NEW here\nNEW\n");
  });

  test("tree navigation clears a pending rewrite plan", async () => {
    const { agentDir, cwd, host, ctx } = await harness();
    await configure(agentDir, { features: { rewrite: true } });
    await writeFile(join(cwd, "a.txt"), "OLD\n", "utf8");
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    const tool = tools(host).find((candidate) => candidate.name === "rewrite");
    assert.ok(tool);
    const preview = await tool.execute("call-1", { scope: ".", oldText: "OLD", newText: "NEW" }, undefined, undefined, ctx);
    const planRef = (preview["structuredContent"] as { planRef?: string }).planRef;
    assert.ok(planRef);
    await emit(host, "session_tree", { type: "session_tree" }, ctx);
    const applied = await tool.execute("call-2", { planRef }, undefined, undefined, ctx);
    assert.equal((applied["structuredContent"] as { outcome: string }).outcome, "denied");
    assert.equal(applied["isError"], true);
    assert.equal(await readFile(join(cwd, "a.txt"), "utf8"), "OLD\n");
  });

  test("hideTools registers hidden same-name grep/find/ls under the gate, and nothing when it declines", async () => {
    async function registerWith(env: Record<string, string | undefined>): Promise<Array<RegisteredTool>> {
      const root = await mkdtemp(join(tmpdir(), "pi-ci-hide-tools-"));
      roots.push(root);
      const agentDir = join(root, "agent");
      const cwd = join(root, "project");
      await mkdir(join(agentDir, "code-intelligence"), { recursive: true });
      await mkdir(cwd, { recursive: true });
      await writeFile(
        join(agentDir, "code-intelligence", "config.json"),
        JSON.stringify({
          integration: { mode: "replacement", replaceTools: ["read"], hideTools: ["grep", "find", "ls"] },
          features: { search: false, rewrite: false },
        }),
        "utf8",
      );
      const host = createFakeHost();
      const previous = new Map<string, string | undefined>();
      for (const name of ["PI_PROGRAM_STATUS_APP", "GENTLE_PI_QUIET_TOOLS"]) {
        previous.set(name, process.env[name]);
        if (env[name] === undefined) delete process.env[name];
        else process.env[name] = env[name];
      }
      try {
        registerCodeIntelligence(host.pi as never, { agentDir: () => agentDir });
      } finally {
        for (const [name, value] of previous) {
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
        }
      }
      return tools(host);
    }
    const allowed = await registerWith({ GENTLE_PI_QUIET_TOOLS: "0" });
    for (const name of ["grep", "find", "ls"]) {
      const tool = allowed.filter((c) => c.name === name);
      assert.equal(tool.length, 1, `${name} registered once`);
      assert.equal(tool[0]?.exposure, "hidden", `${name} is hidden`);
    }
    const declined = await registerWith({ PI_PROGRAM_STATUS_APP: "gentle-shell" });
    for (const name of ["grep", "find", "ls"]) {
      assert.equal(declined.some((c) => c.name === name), false, `${name} stays native when the gate declines`);
    }
  });

  test("tree navigation and compaction clear context-reuse evidence so a re-read delivers in full", async () => {
    // Bespoke registration (the replacement read is decided at load, not session start):
    // the config names the replacement and the gate before the extension registers.
    const root = await mkdtemp(join(tmpdir(), "pi-ci-reuse-tree-"));
    roots.push(root);
    const agentDir = join(root, "agent");
    const cwd = join(root, "project");
    await mkdir(join(agentDir, "code-intelligence"), { recursive: true });
    await mkdir(cwd, { recursive: true });
    await writeFile(
      join(agentDir, "code-intelligence", "config.json"),
      JSON.stringify({
        integration: { mode: "replacement", replaceTools: ["read"] },
        features: { contextReuse: true },
      }),
      "utf8",
    );
    await writeFile(join(cwd, "a.txt"), "alpha\nbeta\n", "utf8");
    const host = createFakeHost();
    (host.pi as unknown as { getActiveTools: () => string[] }).getActiveTools = () => ["read"];
    const previousEnv = new Map<string, string | undefined>();
    for (const name of ["PI_PROGRAM_STATUS_APP", "GENTLE_PI_QUIET_TOOLS"]) {
      previousEnv.set(name, process.env[name]);
      delete process.env[name];
    }
    process.env["GENTLE_PI_QUIET_TOOLS"] = "0";
    try {
      registerCodeIntelligence(host.pi as never, { agentDir: () => agentDir });
    } finally {
      for (const [name, value] of previousEnv) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
    const ctx = {
      cwd,
      sessionManager: { getSessionId: () => "session-tree", getLeafId: () => "leaf-1" },
      isProjectTrusted: () => false,
    };
    const textOfTool = (outcome: Record<string, unknown>): string =>
      ((outcome["content"] as Array<{ text?: unknown }> | undefined) ?? [])
        .map((block) => (typeof block.text === "string" ? block.text : ""))
        .join("");
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    const read = tools(host).find((candidate) => candidate.name === "read");
    assert.ok(read !== undefined, "the owned read is declared");
    const readOnce = async (id: string): Promise<string> =>
      textOfTool(await read.execute(id, { path: "a.txt" }, undefined, undefined, ctx));

    assert.equal(await readOnce("r1"), "alpha\nbeta\n", "first read delivers the file");
    const reused = await readOnce("r2");
    assert.match(reused, /unchanged since delivered by read/, "gate-on read-to-read reuse elides the repeat");
    assert.doesNotMatch(reused, /alpha/);

    await emit(host, "session_tree", { type: "session_tree" }, ctx);
    assert.equal(await readOnce("r3"), "alpha\nbeta\n", "tree navigation cleared the evidence");

    assert.match(await readOnce("r4"), /delivered by read/, "evidence re-records after navigation");
    await emit(host, "session_compact", { type: "session_compact" }, ctx);
    assert.equal(await readOnce("r5"), "alpha\nbeta\n", "compaction cleared the evidence");
  });

  test("features.contextReuse adds the constant clause to the prompt section; off leaves shipped bytes", async () => {
    const on = await harness();
    await configure(on.agentDir, { prompts: { enabled: true }, features: { contextReuse: true, explore: true, recall: true } });
    await emit(on.host, "session_start", { type: "session_start", reason: "startup" }, on.ctx);
    const onEvent = promptEvent();
    await emit(on.host, "before_agent_start", onEvent, on.ctx);
    const onText = (onEvent.systemPromptOptions as { sections: Record<string, string> }).sections[PROMPT_SECTION_ID] ?? "";
    assert.match(onText, /answer from evidence already visible in this conversation when it is current and sufficient/);
    assert.equal(onText.split("answer from evidence already visible").length - 1, 1, "the clause appears exactly once");

    const off = await harness();
    await configure(off.agentDir, { prompts: { enabled: true }, features: { explore: true, recall: true } });
    await emit(off.host, "session_start", { type: "session_start", reason: "startup" }, off.ctx);
    const offEvent = promptEvent();
    await emit(off.host, "before_agent_start", offEvent, off.ctx);
    const offText = (offEvent.systemPromptOptions as { sections: Record<string, string> }).sections[PROMPT_SECTION_ID] ?? "";
    assert.doesNotMatch(offText, /answer from evidence already visible/);
  });

  test("session shutdown clears a pending rewrite plan", async () => {
    const { agentDir, cwd, host, ctx } = await harness();
    await configure(agentDir, { features: { rewrite: true } });
    await writeFile(join(cwd, "a.txt"), "OLD\n", "utf8");
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    const tool = tools(host).find((candidate) => candidate.name === "rewrite");
    assert.ok(tool);
    const preview = await tool.execute("call-1", { scope: ".", oldText: "OLD", newText: "NEW" }, undefined, undefined, ctx);
    const planRef = (preview["structuredContent"] as { planRef?: string }).planRef;
    assert.ok(planRef);
    await emit(host, "session_shutdown", { type: "session_shutdown", reason: "quit" }, ctx);
    const applied = await tool.execute("call-2", { planRef }, undefined, undefined, ctx);
    assert.equal((applied["structuredContent"] as { outcome: string }).outcome, "denied");
    assert.equal(await readFile(join(cwd, "a.txt"), "utf8"), "OLD\n");
  });

  test("rewrite denies a call cwd outside the current workspace", async () => {
    const { agentDir, cwd, host, ctx } = await harness();
    await configure(agentDir, { features: { rewrite: true } });
    const other = await mkdtemp(join(tmpdir(), "pi-ci-rewrite-other-"));
    roots.push(other);
    await writeFile(join(other, "a.txt"), "OLD\n", "utf8");
    await writeFile(join(cwd, "a.txt"), "OLD\n", "utf8");
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    const tool = tools(host).find((candidate) => candidate.name === "rewrite");
    assert.ok(tool);
    const outcome = await tool.execute(
      "call-1",
      { scope: ".", oldText: "OLD", newText: "NEW" },
      undefined,
      undefined,
      { ...ctx, cwd: other },
    );
    assert.equal((outcome["structuredContent"] as { outcome: string }).outcome, "denied");
    assert.equal(outcome["isError"], true);
    assert.equal(await readFile(join(other, "a.txt"), "utf8"), "OLD\n");
    assert.equal(await readFile(join(cwd, "a.txt"), "utf8"), "OLD\n");
  });

  test("rewrite denies execute when the host active tool set is unknown", async () => {
    const { agentDir, cwd, host, ctx } = await harness();
    await configure(agentDir, { features: { rewrite: true } });
    await writeFile(join(cwd, "a.txt"), "OLD\n", "utf8");
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    const tool = tools(host).find((candidate) => candidate.name === "rewrite");
    assert.ok(tool);
    delete (host.pi as unknown as Record<string, unknown>)["getActiveTools"];
    const outcome = await tool.execute("call-1", { scope: ".", oldText: "OLD", newText: "NEW" }, undefined, undefined, ctx);
    assert.equal((outcome["structuredContent"] as { outcome: string }).outcome, "denied");
    assert.equal(outcome["isError"], true);
    assert.equal(await readFile(join(cwd, "a.txt"), "utf8"), "OLD\n");
  });

  test("rewrite registers before it is listed, but execute requires it to be an active tool", async () => {
    const { agentDir, cwd, host, ctx } = await harness();
    await configure(agentDir, { features: { rewrite: true } });
    await writeFile(join(cwd, "a.txt"), "OLD\n", "utf8");
    // Registration happens while the host's known active set does not name rewrite yet: listing
    // is the host's answer to a registration, never a precondition for making one.
    const withoutRewrite = ["read", "grep", "bash", "edit", "write", "find", "ls", "explore", "search", "recall"];
    const setActive = (names: string[]) => {
      (host.pi as unknown as { getActiveTools: () => string[] }).getActiveTools = () => names;
    };
    setActive(withoutRewrite);
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    assert.equal(tools(host).filter((candidate) => candidate.name === "rewrite").length, 1, "registration must not require listing");
    const tool = tools(host).find((candidate) => candidate.name === "rewrite");
    assert.ok(tool);

    // Known-but-not-listed denies execute before any file is touched.
    const deniedPreview = await tool.execute("call-1", { scope: ".", oldText: "OLD", newText: "NEW" }, undefined, undefined, ctx);
    assert.equal((deniedPreview["structuredContent"] as { outcome: string }).outcome, "denied");
    assert.equal(deniedPreview["isError"], true);
    assert.equal(await readFile(join(cwd, "a.txt"), "utf8"), "OLD\n");

    // Listed, the same call previews and issues its plan.
    setActive([...withoutRewrite, "rewrite"]);
    const preview = await tool.execute("call-2", { scope: ".", oldText: "OLD", newText: "NEW" }, undefined, undefined, ctx);
    const planRef = (preview["structuredContent"] as { planRef?: string }).planRef;
    assert.ok(planRef);
    assert.equal(await readFile(join(cwd, "a.txt"), "utf8"), "OLD\n", "preview writes nothing");

    // Unlisted again, apply is denied before any write, and the consumed ref stays consumed.
    setActive(withoutRewrite);
    const deniedApply = await tool.execute("call-3", { planRef }, undefined, undefined, ctx);
    assert.equal((deniedApply["structuredContent"] as { outcome: string }).outcome, "denied");
    assert.equal(deniedApply["isError"], true);
    assert.equal(await readFile(join(cwd, "a.txt"), "utf8"), "OLD\n");
    setActive([...withoutRewrite, "rewrite"]);
    const retry = await tool.execute("call-4", { planRef }, undefined, undefined, ctx);
    assert.equal((retry["structuredContent"] as { outcome: string }).outcome, "denied");
    assert.equal(await readFile(join(cwd, "a.txt"), "utf8"), "OLD\n");
  });

  test("a rewrite preview that resolves after its session ended is denied, not authorized by the captured state", async () => {
    const { agentDir, cwd, host, ctx } = await harness();
    await configure(agentDir, { features: { rewrite: true } });
    await writeFile(join(cwd, "a.txt"), "OLD\n", "utf8");
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    const tool = tools(host).find((candidate) => candidate.name === "rewrite");
    assert.ok(tool);
    // The call's admission awaits the canonical resolver; ending the session while it is in
    // flight replaces the session state, so the captured authority must not survive it.
    const inFlight = tool.execute("call-1", { scope: ".", oldText: "OLD", newText: "NEW" }, undefined, undefined, ctx);
    await emit(host, "session_shutdown", { type: "session_shutdown", reason: "quit" }, ctx);
    const outcome = await inFlight;
    assert.equal((outcome["structuredContent"] as { outcome: string }).outcome, "denied");
    assert.equal(outcome["isError"], true);
    assert.equal(await readFile(join(cwd, "a.txt"), "utf8"), "OLD\n");
  });

  test("with features.rewrite off on reload the registered tool denies every call", async () => {
    const { agentDir, cwd, host, ctx } = await harness();
    await configure(agentDir, { features: { rewrite: true } });
    await writeFile(join(cwd, "a.txt"), "OLD\n", "utf8");
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    const tool = tools(host).find((candidate) => candidate.name === "rewrite");
    assert.ok(tool);
    await configure(agentDir, { features: { rewrite: false } });
    await emit(host, "session_start", { type: "session_start", reason: "reload" }, ctx);
    const outcome = await tool.execute("call-1", { scope: ".", oldText: "OLD", newText: "NEW" }, undefined, undefined, ctx);
    assert.equal((outcome["structuredContent"] as { outcome: string }).outcome, "denied");
    assert.equal(await readFile(join(cwd, "a.txt"), "utf8"), "OLD\n");
  });

  test("a config with the removed structural value warns, stays byte-identical, is discarded whole, and search still answers via cie", async () => {
    const { agentDir, cwd, host, ctx, notifications } = await harness(true);
    await mkdir(join(agentDir, "code-intelligence"), { recursive: true });
    const configBytes = JSON.stringify({ providers: { structural: "codegraph" } });
    await writeFile(join(agentDir, "code-intelligence", "config.json"), configBytes, "utf8");
    await mkdir(join(cwd, "src"), { recursive: true });
    await writeFile(join(cwd, "package.json"), JSON.stringify({ name: "demo", type: "module" }), "utf8");
    await writeFile(join(cwd, "src", "display.ts"), "export function refreshSession(): string { return \"refreshed\"; }\n", "utf8");
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    const tool = tools(host).find((candidate) => candidate.name === "search");
    assert.ok(tool, "the search tool was registered");
    const outcome = await tool.execute("call-1", { query: "refreshSession" }, undefined, undefined, ctx);
    assert.notEqual(outcome["isError"], true, resultText(outcome).slice(0, 400));
    assert.match(resultText(outcome), /cie \(structural\) answered/, resultText(outcome));
    assert.equal(await exists(join(cwd, ".codegraph")), false, "no external index may be created");
    const warning = notifications.find((n) => /config/i.test(n) && /providers\.structural/.test(n)) ?? "";
    assert.match(warning, /providers\.structural/, `expected a config warning naming the field, got: ${notifications.join(" | ")}`);
    assert.doesNotMatch(warning, /codegraph/i, "the warning must not echo the removed provider name");
    assert.equal(await readFile(join(agentDir, "code-intelligence", "config.json"), "utf8"), configBytes, "the invalid config file stays byte-identical");
    await emitCommand(host, ctx);
    const doctorReport = notifications.at(-1) ?? "";
    assert.match(doctorReport, /^config source: defaults$/m, doctorReport);
    assert.match(doctorReport, /^config discarded: global config providers\.structural \(invalid\)$/m, doctorReport);
    assert.doesNotMatch(doctorReport, /codegraph/i, "doctor must not echo the removed provider value");
    await emit(host, "session_shutdown", { type: "session_shutdown", reason: "quit" }, ctx);
  });

  test("a config with any other invalid structural value warns the same way, and explicit cie/none stay silent", async () => {
    const bad = await harness(true);
    await mkdir(join(bad.agentDir, "code-intelligence"), { recursive: true });
    const badBytes = JSON.stringify({ providers: { structural: "bogus-provider" } });
    await writeFile(join(bad.agentDir, "code-intelligence", "config.json"), badBytes, "utf8");
    await emit(bad.host, "session_start", { type: "session_start", reason: "startup" }, bad.ctx);
    assert.ok(bad.notifications.some((n) => /providers\.structural/.test(n)), bad.notifications.join(" | "));
    assert.equal(await readFile(join(bad.agentDir, "code-intelligence", "config.json"), "utf8"), badBytes);
    await emit(bad.host, "session_shutdown", { type: "session_shutdown", reason: "quit" }, bad.ctx);
    for (const value of ["cie", "none"] as const) {
      const good = await harness(true);
      await mkdir(join(good.agentDir, "code-intelligence"), { recursive: true });
      await writeFile(join(good.agentDir, "code-intelligence", "config.json"), JSON.stringify({ providers: { structural: value } }), "utf8");
      await emit(good.host, "session_start", { type: "session_start", reason: "startup" }, good.ctx);
      assert.equal(good.notifications.some((n) => /providers\.structural/.test(n)), false, `${value} must resolve without a warning`);
      await emit(good.host, "session_shutdown", { type: "session_shutdown", reason: "quit" }, good.ctx);
    }
  });

  test("production search runs through the Context Engine adapter over CIE (plan + verification hook fires, output stays CIE)", async () => {
    const calls: ContextEngineCallInfo[] = [];
    const { agentDir, cwd, host, ctx } = await harness(true, { onContextEngineCall: (info) => calls.push(info) });
    const storeRootDir = await mkdtemp(join(tmpdir(), "pi-ci-context-engine-"));
    roots.push(storeRootDir);
    const previousCieStore = process.env["PI_CIE_INDEX_STORE"];
    process.env["PI_CIE_INDEX_STORE"] = join(storeRootDir, "cie-index.db");
    try {
      await configure(agentDir, { features: { search: true }, providers: { structural: "cie" } });
      await mkdir(join(cwd, "src"), { recursive: true });
      await writeFile(join(cwd, "package.json"), JSON.stringify({ name: "demo", type: "module" }), "utf8");
      await writeFile(join(cwd, "src", "display.ts"), "export function refreshSession(): string { return \"refreshed\"; }\n", "utf8");
      await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
      const tool = tools(host).find((candidate) => candidate.name === "search");
      assert.ok(tool, "the search tool was registered");
      const outcome = await tool.execute("call-context-engine", { query: "refreshSession" }, undefined, undefined, ctx);
      assert.notEqual(outcome["isError"], true, resultText(outcome).slice(0, 400));
      assert.match(resultText(outcome), /cie \(structural\) answered/, resultText(outcome));
      assert.ok(calls.length >= 1, "production search must reach the Context Engine adapter");
      assert.ok(calls.some((call) => call.operation === "search" && call.query === "refreshSession"), JSON.stringify(calls));
      assert.ok(calls.some((call) => (call.verification?.supported ?? 0) >= 1), JSON.stringify(calls));
      await emit(host, "session_shutdown", { type: "session_shutdown", reason: "quit" }, ctx);
    } finally {
      if (previousCieStore === undefined) delete process.env["PI_CIE_INDEX_STORE"];
      else process.env["PI_CIE_INDEX_STORE"] = previousCieStore;
    }
  });

  test("structuralProviders selects cie/none by config, with no fallback provider, spawning nothing", async () => {
    const stateFor = (structural: "cie" | "none") =>
      ({
        config: resolveConfig({ projectTrusted: true, global: { providers: { structural } } }).config,
      }) as unknown as Parameters<typeof structuralProviders>[0];
    const cie = structuralProviders(stateFor("cie"));
    assert.ok(cie, "providers.structural=cie composes a provider");
    assert.deepEqual([...cie.capabilities().languages].sort(), ["javascript", "typescript"]);
    assert.equal(cie.capabilities().consistentSnapshot, false);
    assert.equal(cie.providerName, "cie", "the cie composition reports itself as cie");
    assert.equal(cie.fallbackProviderName, undefined, "no fallback structural provider is injected");
    await cie.close();
    assert.equal(structuralProviders(stateFor("none")), undefined, "none composes no structural provider");
    // The runtime composition imports no dormant structural provider module.
    const indexSource = await readFile(new URL("../../../lib/pi/index.ts", import.meta.url), "utf8");
    assert.doesNotMatch(indexSource, /codegraph/i, "lib/pi/index.ts must not reference the dormant provider");
    assert.doesNotMatch(indexSource, /keeper/i, "lib/pi/index.ts must not wire a keeper");
  });

  test("fieldedLexical gate: composition passes the flag to the CIE provider (off byte-identical to absent, on routes explanatory prose to inferred candidates)", async () => {
    const tree = await mkdtemp(join(tmpdir(), "pi-ci-fielded-"));
    roots.push(tree);
    const storeDir = await mkdtemp(join(tmpdir(), "pi-ci-fielded-store-"));
    roots.push(storeDir);
    const previousCieStore = process.env["PI_CIE_INDEX_STORE"];
    process.env["PI_CIE_INDEX_STORE"] = join(storeDir, "cie-index.db");
    try {
      await mkdir(join(tree, "src"), { recursive: true });
      await writeFile(join(tree, "package.json"), JSON.stringify({ name: "demo", type: "module" }), "utf8");
      await writeFile(
        join(tree, "src", "auth.ts"),
        [
          "/**",
          " * Validates session tokens before refresh and checks expiry.",
          " */",
          "export function validateSessionToken(token: string): boolean {",
          "  return token.length > 0;",
          "}",
          "",
        ].join("\n"),
        "utf8",
      );
      const stateFor = (fieldedLexical: boolean) =>
        ({
          config: resolveConfig({ projectTrusted: true, session: { features: { fieldedLexical } } }).config,
        }) as unknown as Parameters<typeof structuralProviders>[0];
      const ctx = contextFor(tree);
      const off = structuralProviders(stateFor(false));
      assert.ok(off);
      const on = structuralProviders(stateFor(true));
      assert.ok(on);
      const direct = createCodeIntelligenceProvider();
      try {
        // Gate off in composition is byte-identical to the provider with no option at all.
        const composedOff = await off.search(ctx, { term: "validateSessionToken" });
        const absent = await direct.search(ctx, { term: "validateSessionToken" });
        assert.equal(JSON.stringify(composedOff), JSON.stringify(absent));
        assert.equal(JSON.stringify(await off.search(ctx, { term: "session token expiry before refresh" })), JSON.stringify(await direct.search(ctx, { term: "session token expiry before refresh" })));
        // Gate on: code-shaped answers unchanged, explanatory prose reaches inferred fielded candidates.
        assert.equal(JSON.stringify(await on.search(ctx, { term: "validateSessionToken" })), JSON.stringify(absent));
        const prose = await on.search(ctx, { term: "validates session tokens before refresh expiry" });
        assert.ok("value" in prose, JSON.stringify(prose).slice(0, 400));
        const hit = prose.value.items.find((i) => "name" in i && i.name === "validateSessionToken");
        assert.ok(hit, `expected inferred validateSessionToken hit, got ${JSON.stringify(prose.value.items).slice(0, 600)}`);
        assert.equal(hit.confidence, "inferred");
      } finally {
        await off.close();
        await on.close();
        await direct.close();
      }
    } finally {
      if (previousCieStore === undefined) delete process.env["PI_CIE_INDEX_STORE"];
      else process.env["PI_CIE_INDEX_STORE"] = previousCieStore;
    }
  });

  test("search with providers.structural=cie answers from the CIE provider without creating a .codegraph index", async () => {
    const { agentDir, cwd, host, ctx } = await harness(true);
    const storeRootDir = await mkdtemp(join(tmpdir(), "pi-ci-cie-store-"));
    roots.push(storeRootDir);
    const storePath = join(storeRootDir, "cie-index.db");
    const previousCieStore = process.env["PI_CIE_INDEX_STORE"];
    process.env["PI_CIE_INDEX_STORE"] = storePath;
    try {
      await configure(agentDir, { features: { search: true }, providers: { structural: "cie" } });
      await mkdir(join(cwd, "src"), { recursive: true });
      await writeFile(join(cwd, "package.json"), JSON.stringify({ name: "demo", type: "module" }), "utf8");
      await writeFile(
        join(cwd, "src", "display.ts"),
        "export function refreshSession(): string { return \"refreshed\"; }\n",
        "utf8",
      );
      await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
      const tool = tools(host).find((candidate) => candidate.name === "search");
      assert.ok(tool, "the search tool was registered");
      const outcome = await tool.execute("call-1", { query: "refreshSession" }, undefined, undefined, ctx);
      assert.notEqual(outcome["isError"], true, resultText(outcome).slice(0, 400));
      assert.match(resultText(outcome), /refreshSession/);
      assert.match(resultText(outcome), /src\/display\.ts/);
      assert.match(resultText(outcome), /cie \(structural\) answered/, resultText(outcome));
      assert.doesNotMatch(resultText(outcome), /codegraph \(structural\)/, resultText(outcome));
      assert.equal(await exists(join(cwd, ".codegraph")), false, "the CIE answer must not initialize a CodeGraph index");
      assert.equal(await exists(storePath), true, "the CIE answer went through the env-isolated index store");
      await emit(host, "session_shutdown", { type: "session_shutdown", reason: "quit" }, ctx);
    } finally {
      if (previousCieStore === undefined) delete process.env["PI_CIE_INDEX_STORE"];
      else process.env["PI_CIE_INDEX_STORE"] = previousCieStore;
    }
  });

  test("search with providers.structural=cie stays complete-within-scope despite unsupported-file noise in the workspace", async () => {
    const { agentDir, cwd, host, ctx } = await harness(true);
    const storeRootDir = await mkdtemp(join(tmpdir(), "pi-ci-cie-complete-"));
    roots.push(storeRootDir);
    const storePath = join(storeRootDir, "cie-index.db");
    const previousCieStore = process.env["PI_CIE_INDEX_STORE"];
    process.env["PI_CIE_INDEX_STORE"] = storePath;
    try {
      await configure(agentDir, { features: { search: true }, providers: { structural: "cie" } });
      await mkdir(join(cwd, "src"), { recursive: true });
      await writeFile(join(cwd, "package.json"), JSON.stringify({ name: "demo", type: "module" }), "utf8");
      await writeFile(join(cwd, "README.md"), "# demo\n", "utf8");
      await writeFile(join(cwd, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true } }), "utf8");
      await writeFile(
        join(cwd, "src", "display.ts"),
        "export function refreshSession(): string { return \"refreshed\"; }\n",
        "utf8",
      );
      await writeFile(
        join(cwd, "src", "user.ts"),
        'import { refreshSession } from "./display.ts";\nexport function useIt(): string { return refreshSession(); }\n',
        "utf8",
      );
      await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
      const tool = tools(host).find((candidate) => candidate.name === "search");
      assert.ok(tool, "the search tool was registered");
      const outcome = await tool.execute("call-complete", { query: "refreshSession" }, undefined, undefined, ctx);
      assert.notEqual(outcome["isError"], true, resultText(outcome).slice(0, 400));
      const text = resultText(outcome);
      assert.match(text, /refreshSession/);
      assert.match(text, /Coverage: complete-within-scope/, text);
      assert.doesNotMatch(text, /Limitations:/, text);
      assert.doesNotMatch(text, /index-degraded/, text);
      const callers = await tool.execute("call-complete-2", { query: "who calls refreshSession?" }, undefined, undefined, ctx);
      assert.match(resultText(callers), /Coverage: complete-within-scope/, resultText(callers));
      assert.equal(await exists(join(cwd, ".codegraph")), false);
      await emit(host, "session_shutdown", { type: "session_shutdown", reason: "quit" }, ctx);
    } finally {
      if (previousCieStore === undefined) delete process.env["PI_CIE_INDEX_STORE"];
      else process.env["PI_CIE_INDEX_STORE"] = previousCieStore;
    }
  });

  test("search with providers.structural=cie answers multilang (python) callers natively without creating a .codegraph index", async () => {
    const { agentDir, cwd, host, ctx } = await harness(true);
    const storeRootDir = await mkdtemp(join(tmpdir(), "pi-ci-cie-multilang-"));
    roots.push(storeRootDir);
    const storePath = join(storeRootDir, "cie-index.db");
    const previousCieStore = process.env["PI_CIE_INDEX_STORE"];
    process.env["PI_CIE_INDEX_STORE"] = storePath;
    try {
      await configure(agentDir, { features: { search: true }, providers: { structural: "cie" } });
      await mkdir(join(cwd, "src"), { recursive: true });
      await writeFile(join(cwd, "package.json"), JSON.stringify({ name: "demo", type: "module" }), "utf8");
      await writeFile(join(cwd, "src", "payload.py"), "def build_payload(item):\n    return str(item)\n", "utf8");
      await writeFile(join(cwd, "src", "caller.py"), "from payload import build_payload\n\ndef use_payload():\n    return build_payload({})\n", "utf8");
      await writeFile(join(cwd, "src", "decoy.py"), "def build_payload(item):\n    return None\n", "utf8");
      await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
      const tool = tools(host).find((candidate) => candidate.name === "search");
      assert.ok(tool, "the search tool was registered");
      const callers = await tool.execute("call-py-1", { query: "who calls build_payload?" }, undefined, undefined, ctx);
      assert.notEqual(callers["isError"], true, resultText(callers).slice(0, 400));
      const text = resultText(callers);
      assert.match(text, /Caller: src\/caller\.py/, text);
      assert.doesNotMatch(text, /Caller: src\/decoy\.py/, text);
      assert.match(text, /cie \(structural\) answered/, text);
      assert.doesNotMatch(text, /cie\+codegraph-fallback/, text);
      assert.doesNotMatch(text, /codegraph \(structural\)/, text);
      assert.equal(await exists(join(cwd, ".codegraph")), false, "the CIE multilang answer must not initialize a CodeGraph index");
      assert.equal(await exists(storePath), true, "the CIE answer went through the env-isolated index store");
      await emit(host, "session_shutdown", { type: "session_shutdown", reason: "quit" }, ctx);
    } finally {
      if (previousCieStore === undefined) delete process.env["PI_CIE_INDEX_STORE"];
      else process.env["PI_CIE_INDEX_STORE"] = previousCieStore;
    }
  });

  test("cie composition injects a lazy session-scoped index manager reused across providers, shared across workspaces, and closed with the provider", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-ci-cie-manager-"));
    roots.push(root);
    const storePath = join(root, "cie-store", "cie-index.db");
    const ws = join(root, "project");
    const ws2 = join(root, "other-project");
    for (const dir of [ws, ws2]) {
      await mkdir(join(dir, "src"), { recursive: true });
      await writeFile(join(dir, "package.json"), JSON.stringify({ name: "demo", type: "module" }), "utf8");
    }
    await writeFile(join(ws, "src", "display.ts"), "export function refreshSession(): string { return \"refreshed\"; }\n", "utf8");
    await writeFile(join(ws2, "src", "other.ts"), "export function otherWorkspaceSymbol(): string { return \"other\"; }\n", "utf8");
    const previousCieStore = process.env["PI_CIE_INDEX_STORE"];
    process.env["PI_CIE_INDEX_STORE"] = storePath;
    type SeamState = Parameters<typeof structuralProviders>[0] & { cieIndexManager?: CieIndexManager };
    const state = {
      config: resolveConfig({ projectTrusted: true, global: { providers: { structural: "cie" } } }).config,
      cwd: ws,
    } as unknown as SeamState;
    const first = structuralProviders(state);
    const second = structuralProviders(state);
    try {
      assert.ok(first && second, "cie composition yields providers");
      assert.notEqual(first, second, "each composition is its own provider instance");
      const manager = state.cieIndexManager;
      assert.ok(manager, "the session owns a CIE index manager after cie composition");
      assert.equal(state.cieIndexManager, manager);
      assert.equal(manager.storePath, storePath, "the manager uses the isolated env store path");
      assert.equal(manager.status().storeOpened, false, "composition is lazy: no store opened yet");
      assert.equal(manager.status().closed, false);
      assert.equal(await exists(storePath), false, "composition created no store file");

      const found = await first.search(contextFor(ws), { term: "refreshSession" });
      assert.ok(found.status === "ok" || found.status === "partial", `search answered through the manager: ${found.status}`);
      assert.match(JSON.stringify(found), /refreshSession/);
      assert.equal(await exists(storePath), true, "the first search opened the isolated store");
      assert.equal(manager.status().storeOpened, true);
      assert.equal(manager.status().workspaces[0]?.watching, true, "production composition enables manager filesystem watching (T2)");

      // A second workspace shares the one store (distinct manifest keys) through the same manager.
      const other = await second.search(contextFor(ws2), { term: "otherWorkspaceSymbol" });
      assert.ok(other.status === "ok" || other.status === "partial", `second workspace answered: ${other.status}`);
      assert.match(JSON.stringify(other), /otherWorkspaceSymbol/);
      assert.equal(manager.status().workspaces.length, 2, "both workspaces registered on the session manager");

      // The second provider instance synchronizes through the same manager/store after an edit.
      await writeFile(join(ws, "src", "display.ts"), "export function refreshSessionV2(): string { return \"v2\"; }\n", "utf8");
      const synced = await second.synchronize(contextFor(ws));
      assert.equal(synced.status, "ok", "synchronize reuses the manager refresh");
      const afterEdit = await second.search(contextFor(ws), { term: "refreshSessionV2" });
      assert.match(JSON.stringify(afterEdit), /refreshSessionV2/);

      // Explicit provider close closes only that session manager (the seam has no other owner),
      // and the next composition lazily recreates a fresh manager over the persisted store.
      await first.close();
      assert.equal(manager.status().closed, true, "provider close closed its own index manager");
      const third = structuralProviders(state);
      assert.ok(third);
      try {
        assert.notEqual(state.cieIndexManager, manager, "a closed manager is replaced, never reused");
        assert.equal(state.cieIndexManager?.status().closed, false);
        const reused = await third.search(contextFor(ws), { term: "refreshSessionV2" });
        assert.ok(reused.status === "ok" || reused.status === "partial", `recreated manager answers from the persisted store: ${reused.status}`);
        assert.match(JSON.stringify(reused), /refreshSessionV2/);
      } finally {
        await third.close();
      }
      assert.equal(state.cieIndexManager?.status().closed, true, "the recreated manager closed with its provider");
    } finally {
      await second?.close().catch(() => undefined);
      if (previousCieStore === undefined) delete process.env["PI_CIE_INDEX_STORE"];
      else process.env["PI_CIE_INDEX_STORE"] = previousCieStore;
    }
  });

  test("none composition creates no CIE manager or store", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-ci-cie-none-"));
    roots.push(root);
    const storePath = join(root, "cie-index.db");
    const previousCieStore = process.env["PI_CIE_INDEX_STORE"];
    process.env["PI_CIE_INDEX_STORE"] = storePath;
    type SeamState = Parameters<typeof structuralProviders>[0] & { cieIndexManager?: CieIndexManager };
    const stateFor = (structural: "none"): SeamState =>
      ({
        config: resolveConfig({ projectTrusted: true, global: { providers: { structural } } }).config,
        cwd: root,
      }) as unknown as SeamState;
    try {
      const noneState = stateFor("none");
      assert.equal(structuralProviders(noneState), undefined, "none composes no structural provider");
      assert.equal(noneState.cieIndexManager, undefined, "no CIE manager for the none branch");
      assert.equal(await exists(storePath), false, "no CIE store was created");
    } finally {
      if (previousCieStore === undefined) delete process.env["PI_CIE_INDEX_STORE"];
      else process.env["PI_CIE_INDEX_STORE"] = previousCieStore;
    }
  });

  test("a cie session opens no store at load or session start, closes its manager on shutdown/reload, and persists the store for the next session", async () => {
    const storeRootDir = await mkdtemp(join(tmpdir(), "pi-ci-cie-session-store-"));
    roots.push(storeRootDir);
    const storePath = join(storeRootDir, "cie-index.db");
    const previousCieStore = process.env["PI_CIE_INDEX_STORE"];
    process.env["PI_CIE_INDEX_STORE"] = storePath;
    const { agentDir, cwd, host, ctx } = await harness(true);
    try {
      assert.equal(await exists(storePath), false, "extension load opened no CIE store");
      await configure(agentDir, { features: { search: true }, providers: { structural: "cie" } });
      await mkdir(join(cwd, "src"), { recursive: true });
      await writeFile(join(cwd, "package.json"), JSON.stringify({ name: "demo", type: "module" }), "utf8");
      await writeFile(join(cwd, "src", "display.ts"), "export function ciePersistedSymbol(): string { return \"persisted\"; }\n", "utf8");
      await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
      assert.equal(await exists(storePath), false, "session start alone opened no CIE store (lazy)");
      const tool = tools(host).find((candidate) => candidate.name === "search");
      assert.ok(tool, "the search tool was registered");
      const first = await tool.execute("call-1", { query: "ciePersistedSymbol" }, undefined, undefined, ctx);
      assert.notEqual(first["isError"], true, resultText(first).slice(0, 400));
      assert.match(resultText(first), /ciePersistedSymbol/);
      assert.equal(await exists(storePath), true, "the search opened the isolated store");
      assert.equal(await exists(join(cwd, ".codegraph")), false);

      // Shutdown releases the session manager; the store file persists for the next session.
      await emit(host, "session_shutdown", { type: "session_shutdown", reason: "quit" }, ctx);
      assert.equal(await exists(storePath), true, "the store persists after shutdown");
      await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
      const second = await tool.execute("call-2", { query: "ciePersistedSymbol" }, undefined, undefined, ctx);
      assert.notEqual(second["isError"], true, resultText(second).slice(0, 400));
      assert.match(resultText(second), /ciePersistedSymbol/, "a fresh session manager answers from the persisted store");

      // Reload (start without a preceding shutdown) also releases the previous manager first.
      await emit(host, "session_start", { type: "session_start", reason: "reload" }, ctx);
      const third = await tool.execute("call-3", { query: "ciePersistedSymbol" }, undefined, undefined, ctx);
      assert.notEqual(third["isError"], true, resultText(third).slice(0, 400));
      assert.match(resultText(third), /ciePersistedSymbol/);
      await emit(host, "session_shutdown", { type: "session_shutdown", reason: "quit" }, ctx);
    } finally {
      if (previousCieStore === undefined) delete process.env["PI_CIE_INDEX_STORE"];
      else process.env["PI_CIE_INDEX_STORE"] = previousCieStore;
    }
  });

  test("T2: a successful edit result invalidates the CIE manager so the next search serves new bytes without synchronize", async () => {
    const storeRootDir = await mkdtemp(join(tmpdir(), "pi-ci-cie-mutation-"));
    roots.push(storeRootDir);
    const storePath = join(storeRootDir, "cie-index.db");
    const previousCieStore = process.env["PI_CIE_INDEX_STORE"];
    process.env["PI_CIE_INDEX_STORE"] = storePath;
    const { agentDir, cwd, host, ctx } = await harness(true);
    try {
      await configure(agentDir, { features: { search: true }, providers: { structural: "cie" } });
      await mkdir(join(cwd, "src"), { recursive: true });
      await writeFile(join(cwd, "package.json"), JSON.stringify({ name: "demo", type: "module" }), "utf8");
      await writeFile(join(cwd, "src", "display.ts"), "export function cieBeforeEdit(): string { return \"before\"; }\n", "utf8");
      await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
      const tool = tools(host).find((candidate) => candidate.name === "search");
      assert.ok(tool, "the search tool was registered");
      const first = await tool.execute("call-1", { query: "cieBeforeEdit" }, undefined, undefined, ctx);
      assert.match(resultText(first), /cieBeforeEdit/);

      await writeFile(join(cwd, "src", "display.ts"), "export function cieAfterEdit(): string { return \"after\"; }\n", "utf8");
      const mutation = {
        type: "tool_result",
        toolName: "edit",
        toolCallId: "edit-1",
        input: { path: join(cwd, "src", "display.ts") },
        content: [{ type: "text", text: "edited" }],
        isError: false,
        details: { path: join(cwd, "src", "display.ts"), patch: "@@\n-cieBeforeEdit\n+cieAfterEdit\n" },
      };
      assert.equal(await emit(host, "tool_result", mutation, ctx), undefined, "mutation observer leaves the result untouched");

      const second = await tool.execute("call-2", { query: "cieAfterEdit" }, undefined, undefined, ctx);
      assert.notEqual(second["isError"], true, resultText(second).slice(0, 400));
      assert.match(resultText(second), /cieAfterEdit/, "the search after the edit result sees the new bytes");
      await emit(host, "session_shutdown", { type: "session_shutdown", reason: "quit" }, ctx);
    } finally {
      if (previousCieStore === undefined) delete process.env["PI_CIE_INDEX_STORE"];
      else process.env["PI_CIE_INDEX_STORE"] = previousCieStore;
    }
  });

  test("an unknown host authorization denies the search backend call", async () => {
    const { host, ctx } = await harness(true);
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    const tool = tools(host).find((candidate) => candidate.name === "search");
    assert.ok(tool, "the search tool was registered");
    // A host that does not expose the active tool set cannot say what the call may do.
    delete (host.pi as unknown as Record<string, unknown>)["getActiveTools"];
    const outcome = await tool.execute("call-1", { query: "refreshSession" }, undefined, undefined, ctx);
    const structured = outcome["structuredContent"] as { outcome: string; coverage: { limits: string[]; providers: unknown[] } };
    assert.equal(structured.outcome, "denied");
    assert.equal(outcome["isError"], true);
    assert.deepEqual(structured.coverage.providers, []);
    assert.deepEqual(structured.coverage.limits, ["policy-guard:authorization-unknown"]);
  });

  test("with features.search off on reload the registered search tool makes no backend call", async () => {
    const { agentDir, host, ctx } = await harness(true);
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    const tool = tools(host).find((candidate) => candidate.name === "search");
    assert.ok(tool, "the search tool was registered");

    await configure(agentDir, { features: { search: false } });
    await emit(host, "session_start", { type: "session_start", reason: "reload" }, ctx);
    assert.equal(tools(host).filter((candidate) => candidate.name === "search").length, 1);

    const outcome = await tool.execute("call-1", { query: "refreshSession" }, undefined, undefined, ctx);
    const structured = outcome["structuredContent"] as { outcome: string; coverage: { limits: string[]; providers: unknown[] } };
    assert.equal(structured.outcome, "denied");
    assert.equal(outcome["isError"], true);
    assert.deepEqual(structured.coverage.providers, []);
    assert.deepEqual(structured.coverage.limits, ["policy-guard:feature-off"]);
  });

  test("with the explore arm on the explore tool is registered once, read-only and gated", async () => {
    const { agentDir, host, ctx } = await harness();
    await enableExplore(agentDir);
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    assert.deepEqual(
      tools(host).map((tool) => tool.name),
      ["explore"],
    );

    const tool = tools(host)[0];
    assert.ok(tool);
    assert.match(String((tool as unknown as { description: string }).description), /Find code implementations/);
    const parameters = (tool as unknown as { parameters: { required?: string[]; properties?: Record<string, unknown> } }).parameters;
    assert.deepEqual(parameters.required, ["query"]);
    assert.deepEqual(Object.keys(parameters.properties ?? {}).sort(), ["query", "scope"]);

    // A second session start must not register the tool twice.
    await emit(host, "session_start", { type: "session_start", reason: "reload" }, ctx);
    assert.equal(tools(host).filter((candidate) => candidate.name === "explore").length, 1);
  });

  test("doctor states the explore flag without probing when explore is off", async () => {
    const { host, ctx, notifications } = await harness();
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    await emitCommand(host, ctx);
    assert.match(notifications.at(-1) ?? "", /^  explore: off$/m);
    assert.match(notifications.at(-1) ?? "", /^explore: off \(flag off; provider not probed\)$/m);
  });

  test("doctor reports an unknown integration mode when the host cannot list its tools", async () => {
    const { host, ctx, notifications } = await harness();
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    await emitCommand(host, ctx);

    const report = notifications.at(-1) ?? "";
    assert.match(
      report,
      /^tool ownership: unknown \(the host did not report its tool inventory \(getAllTools is absent\)\)$/m,
    );
    assert.match(report, /^compat: .+ host, (top-level|delegated child) session, overlay: (present|absent|unknown)/m);
    assert.match(report, /^role mapping: default -> default$/m);
    assert.match(report, /^model profile mapping: default -> universal$/m);
  });

  test("doctor reports the mode the host actually shows in its tool inventory", async () => {
    const { host, ctx, notifications } = await harness();
    const native = ["read", "grep", "bash", "edit", "write", "find", "ls"];
    (host.pi as unknown as { getAllTools: () => unknown }).getAllTools = () =>
      native.map((name) => ({ name, sourceInfo: { path: `builtin:${name}` } }));

    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    await emitCommand(host, ctx);

    assert.match(
      notifications.at(-1) ?? "",
      /^tool ownership: augmented \(package adds: search, explore, recall; host keeps: read, grep, bash, edit, write, find, ls\)$/m,
    );
  });

  test("with recall on, a truncated display gains one recall line and the tool returns the stored lines", async () => {
    const { agentDir, host, ctx } = await harness();
    await enableGateArms(agentDir);
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    assert.deepEqual(
      tools(host).map((tool) => tool.name),
      ["recall"],
    );

    const completeOutput = Array.from({ length: 2500 }, (_unused, index) => String(index + 1)).join("\n") + "\n";
    const visible = "1\n2\n3\n[... 2497 lines truncated ...]\n2499\n2500\n";
    const event = {
      type: "tool_result",
      toolName: "bash",
      toolCallId: "call-1",
      input: { command: "seq 1 2500" },
      content: [{ type: "text", text: visible }],
      isError: false,
      details: {
        truncation: { truncated: true, truncatedBy: "lines", totalLines: 2500, totalBytes: 11_393, outputLines: 2000, outputBytes: 9_000 },
      },
      structuredContent: { output: completeOutput, truncated: false, exit_code: 0 },
    };

    const patch = (await emit(host, "tool_result", event, ctx)) as Record<string, unknown>;
    const text = (patch["content"] as Array<{ text: string }>)[0]?.text ?? "";
    const recallLine = text.split("\n").find((line) => line.startsWith("Recall: "));
    assert.ok(recallLine, text.slice(-400));
    const id = /Recall: (R[a-z0-9]{6}-[0-9]{3,9})/.exec(recallLine)?.[1];
    assert.ok(id, recallLine);
    assert.match(recallLine ?? "", /display omitted 500 of 2500 lines/);

    const tool = tools(host)[0];
    assert.ok(tool);
    const outcome = await tool.execute("call-2", { id, offset: 1, limit: 5 }, undefined, undefined, ctx);
    const recallText = (outcome["content"] as Array<{ text: string }>)[0]?.text ?? "";
    assert.match(recallText, /^Recall: /m);
    assert.match(recallText, /^Command: seq 1 2500$/m);
    assert.match(recallText, /^  1 \| 1$/m);
    assert.match(recallText, /^  5 \| 5$/m);
    assert.match(recallText, /^Execution: SUCCESS \(exit 0\)$/m);

    const structured = outcome["structuredContent"] as { status: string; record: { completeness: string } };
    assert.equal(structured.status, "found");
    assert.equal(structured.record.completeness, "complete");
  });

  test("shutdown purges the session bytes and the tool then answers unavailable", async () => {
    const { agentDir, host, ctx } = await harness();
    await enableGateArms(agentDir);
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);

    const event = {
      type: "tool_result",
      toolName: "bash",
      toolCallId: "call-1",
      input: { command: "echo hi" },
      content: [{ type: "text", text: "hi\n" }],
      isError: false,
      details: { truncation: { truncated: true, totalLines: 10, totalBytes: 40, outputLines: 9, outputBytes: 30 } },
      structuredContent: { output: "hi\n", truncated: false, exit_code: 0 },
    };
    const patch = (await emit(host, "tool_result", event, ctx)) as Record<string, unknown>;
    const text = (patch["content"] as Array<{ text: string }>)[0]?.text ?? "";
    const id = /Recall: (R[a-z0-9]{6}-[0-9]{3,9})/.exec(text)?.[1];
    assert.ok(id);

    await emit(host, "session_shutdown", { type: "session_shutdown", reason: "quit" }, ctx);

    const tool = tools(host)[0];
    assert.ok(tool);
    const outcome = await tool.execute("call-2", { id }, undefined, undefined, ctx);
    assert.equal(outcome["isError"], true);
    assert.match((outcome["content"] as Array<{ text: string }>)[0]?.text ?? "", /^Unavailable: /m);
  });

  test("a store that cannot open leaves every result untouched and is reported by doctor", async () => {
    const { agentDir, host, ctx, notifications } = await harness();
    await enableGateArms(agentDir);
    // A file where the store directory must go makes the store unavailable.
    await writeFile(join(agentDir, "code-intelligence", "recall"), "not a directory", "utf8");

    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);

    assert.equal(tools(host).length, 0);
    const event = {
      type: "tool_result",
      toolName: "bash",
      toolCallId: "call-1",
      input: { command: "seq 1 3" },
      content: [{ type: "text", text: "1\n2\n3\n" }],
      isError: false,
      details: { truncation: { truncated: true, totalLines: 10, totalBytes: 40, outputLines: 8, outputBytes: 30 } },
      structuredContent: { output: "1\n2\n3\n", truncated: false, exit_code: 0 },
    };
    assert.equal(await emit(host, "tool_result", event, ctx), undefined);

    await emitCommand(host, ctx);
    assert.match(notifications.at(-1) ?? "", /^recall store: unavailable \(/m);
  });

  test("telemetry on writes bounded local rows for a bash result", async () => {
    const { agentDir, host, ctx } = await harness();
    await enableGateArms(agentDir);
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);

    await emit(host, "tool_result", bashResultEvent("seq 1 3", "1\n2\n3\n"), ctx);

    const rows = telemetryRows(agentDir);
    assert.equal(rows.length > 0, true);
    assert.equal(
      rows.some((row) => row.event.startsWith("bash-shaping.")),
      true,
      JSON.stringify(rows),
    );
    assert.equal(
      rows.some((row) => row.event === "bash-shaping.command.seq"),
      true,
      JSON.stringify(rows),
    );
    for (const row of rows) {
      assert.match(row.event, /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/);
      assert.equal(row.event_count >= 0, true);
    }
  });

  test("the factory opens no store, registers no tool and asks the host nothing at load time", async () => {
    const { agentDir } = await harness();
    await configure(agentDir, {
      features: { explore: true, recall: true, outputShaping: true },
      prompts: { enabled: true },
    });

    // A fresh host registered while every arm is enabled: loading is registration and nothing else.
    const second = createFakeHost();
    let hostReads = 0;
    (second.pi as unknown as { getActiveTools: () => string[] }).getActiveTools = () => {
      hostReads += 1;
      return ["read", "grep"];
    };
    registerCodeIntelligence(second.pi as never, { agentDir: () => agentDir });

    assert.deepEqual(second.commands, ["code-intelligence"]);
    assert.deepEqual([...second.handlers.keys()].sort(), [
      "context",
      "context_with_system",
      "message_end",
      "message_start",
      "message_update",
      "session_compact",
      "session_shutdown",
      "session_start",
      "session_tree",
      "tool_execution_end",
      "tool_execution_start",
      "tool_result",
      "turn_start",
    ]);
    assert.deepEqual(second.tools, []);
    assert.equal(hostReads, 0);
    assert.equal(await exists(storeRoot(agentDir)), false);
  });

  test("an unknown host authorization denies the hidden explore backend call", async () => {
    const { agentDir, host, ctx } = await harness();
    await enableExplore(agentDir);
    // A host that does not expose the active tool set cannot say what the call may do.
    delete (host.pi as unknown as Record<string, unknown>)["getActiveTools"];
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    assert.deepEqual(
      tools(host).map((tool) => tool.name),
      ["explore"],
    );

    const tool = tools(host)[0];
    assert.ok(tool);
    const outcome = await tool.execute("call-1", { query: "refreshSession" }, undefined, undefined, ctx);
    const structured = outcome["structuredContent"] as { outcome: string; coverage: { limits: string[]; providers: unknown[] } };

    assert.equal(structured.outcome, "denied");
    assert.equal(outcome["isError"], true);
    assert.deepEqual(structured.coverage.providers, []);
    assert.deepEqual(structured.coverage.limits, ["policy-guard:authorization-unknown"]);
    assert.match((outcome["content"] as Array<{ text: string }>)[0]?.text ?? "", /^Denied: the host did not report/m);
  });

  test("with the explore arm off on reload the registered tool makes no backend call", async () => {
    const { agentDir, host, ctx } = await harness();
    await enableExplore(agentDir);
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    assert.deepEqual(
      tools(host).map((tool) => tool.name),
      ["explore"],
    );

    await configure(agentDir, { features: { explore: false } });
    await emit(host, "session_start", { type: "session_start", reason: "reload" }, ctx);
    assert.equal(tools(host).filter((tool) => tool.name === "explore").length, 1);

    const tool = tools(host)[0];
    assert.ok(tool);
    const outcome = await tool.execute("call-1", { query: "refreshSession" }, undefined, undefined, ctx);
    const structured = outcome["structuredContent"] as { outcome: string; coverage: { limits: string[]; providers: unknown[] } };

    assert.equal(structured.outcome, "denied");
    assert.equal(outcome["isError"], true);
    assert.deepEqual(structured.coverage.providers, []);
    assert.deepEqual(structured.coverage.limits, ["policy-guard:feature-off"]);
  });

  test("does not use a second, unvalidated host allowlist", async () => {
    const { host, ctx, agentDir } = await harness();
    await configure(agentDir, {
      features: { explore: true },
      providers: { structural: "none", textual: "none" },
    });
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);

    let reads = 0;
    // The first answer is the one the call must keep; the second must never be consulted.
    Object.assign(host.pi, { getActiveTools: () => (++reads === 1 ? ["explore"] : new Set(["read"])) });

    const tool = tools(host)[0];
    assert.ok(tool);
    const outcome = await tool.execute("probe", { query: "needle" }, undefined, undefined, ctx);

    assert.equal(reads, 1, "the host allowlist is read once per call");
    assert.notEqual((outcome["structuredContent"] as { outcome: string }).outcome, "denied");
  });

  test("a malformed host allowlist denies the call from that one read", async () => {
    const answers: unknown[] = [new Set(["read"]), "read", ["read", 7], {}];
    for (const answer of answers) {
      const { host, ctx, agentDir } = await harness();
      await configure(agentDir, {
        features: { explore: true },
        providers: { structural: "none", textual: "none" },
      });
      await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);

      let reads = 0;
      Object.assign(host.pi, {
        getActiveTools: () => {
          reads += 1;
          return answer;
        },
      });

      const tool = tools(host)[0];
      assert.ok(tool);
      const outcome = await tool.execute("probe", { query: "needle" }, undefined, undefined, ctx);
      const structured = outcome["structuredContent"] as {
        outcome: string;
        coverage: { limits: string[]; providers: unknown[] };
      };

      assert.equal(reads, 1, `answer ${String(answer)} must be read once`);
      assert.equal(structured.outcome, "denied", `answer ${String(answer)} must be denied`);
      assert.equal(outcome["isError"], true);
      assert.deepEqual(structured.coverage.providers, []);
      assert.deepEqual(structured.coverage.limits, ["policy-guard:authorization-unknown"]);
    }
  });

  test("a host allowlist read that throws denies the call", async () => {
    const { host, ctx, agentDir } = await harness();
    await configure(agentDir, {
      features: { explore: true },
      providers: { structural: "none", textual: "none" },
    });
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    Object.assign(host.pi, {
      getActiveTools: () => {
        throw new Error("the host refused to report its tools");
      },
    });

    const tool = tools(host)[0];
    assert.ok(tool);
    const outcome = await tool.execute("probe", { query: "needle" }, undefined, undefined, ctx);
    const structured = outcome["structuredContent"] as {
      outcome: string;
      coverage: { limits: string[]; providers: unknown[] };
    };

    assert.equal(structured.outcome, "denied");
    assert.equal(outcome["isError"], true);
    assert.deepEqual(structured.coverage.providers, []);
    assert.deepEqual(structured.coverage.limits, ["policy-guard:authorization-unknown"]);
  });

  test("an in-flight explore call keeps the providers of the session that authorized it", async () => {
    const { agentDir, host, ctx } = await harness();
    // Session 1: explore on, and no providers composed at all.
    await configure(agentDir, {
      features: { explore: true },
      providers: { structural: "none", textual: "none" },
    });
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    const tool = tools(host)[0];
    assert.ok(tool);

    // Warm the workspace cache: the next call's only await is its own resolution promise.
    const warm = await tool.execute("warm", { query: "needle" }, undefined, undefined, ctx);
    assert.deepEqual(providerStatuses(warm), ["skipped", "skipped"]);

    // The reload releases the box immediately and then waits on the store it opens.
    await configure(agentDir, {
      features: { explore: false, recall: true },
      providers: { structural: "none", textual: "none" },
    });
    const reload = emit(host, "session_start", { type: "session_start", reason: "reload" }, ctx);

    // Authorized by session 1, still in flight while the reload releases the box.
    const inFlight = await tool.execute("probe", { query: "needle" }, undefined, undefined, ctx);
    assert.deepEqual(
      providerStatuses(inFlight),
      ["skipped", "skipped"],
      "a reload must not swap the providers of a call already in flight",
    );
    assert.notEqual((inFlight["structuredContent"] as { outcome: string }).outcome, "denied");

    await reload;
    const next = await tool.execute("after", { query: "needle" }, undefined, undefined, ctx);
    const denied = next["structuredContent"] as { outcome: string; coverage: { limits: string[] } };
    assert.equal(denied.outcome, "denied");
    assert.deepEqual(denied.coverage.limits, ["policy-guard:feature-off"]);
  });

  test("a call that outlives its session writes no measurement into the released store", async () => {
    const { agentDir, host, ctx } = await harness();
    await configure(agentDir, {
      features: { explore: true },
      providers: { structural: "none", textual: "none" },
    });
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    const tool = tools(host)[0];
    assert.ok(tool);

    const run = StatementSync.prototype.run;
    let writes = 0;
    // Counts every write attempt, including the ones SQLite refuses on a closed database.
    (StatementSync.prototype as unknown as Record<string, unknown>)["run"] = function (
      this: StatementSync,
      ...args: unknown[]
    ): unknown {
      writes += 1;
      return (run as unknown as (...callArgs: unknown[]) => unknown).apply(this, args);
    };
    try {
      // Authorized by the live session; it awaits its workspace resolution while the shutdown runs.
      const call = tool.execute("probe", { query: "needle" }, undefined, undefined, ctx);
      await emit(host, "session_shutdown", { type: "session_shutdown", reason: "quit" }, ctx);
      // Whatever the shutdown wrote is done; the store is released from here on.
      writes = 0;

      const outcome = await call;

      assert.equal(writes, 0, "a released session must not receive a measurement");
      assert.notEqual((outcome["structuredContent"] as { outcome: string }).outcome, "denied");
    } finally {
      StatementSync.prototype.run = run;
    }
  });

  test("closes every store opened by overlapping starts", async () => {
    const { host, ctx, agentDir } = await harness();
    await enableGateArms(agentDir);

    const close = DatabaseSync.prototype.close;
    let closes = 0;
    DatabaseSync.prototype.close = function (this: DatabaseSync): void {
      closes += 1;
      close.call(this);
    };
    try {
      const start = () => emit(host, "session_start", { type: "session_start", reason: "reload" }, ctx);
      await Promise.all([start(), start()]);
      await emit(host, "session_shutdown", { type: "session_shutdown", reason: "quit" }, ctx);
      assert.equal(closes, 2, "every opened store is closed exactly once");
    } finally {
      DatabaseSync.prototype.close = close;
    }
  });

  test("a reload without a shutdown releases the previous session's store and its bytes", async () => {
    const { agentDir, host, ctx } = await harness();
    await enableGateArms(agentDir);
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);

    const event = {
      type: "tool_result",
      toolName: "bash",
      toolCallId: "call-1",
      input: { command: "seq 1 2500" },
      content: [{ type: "text", text: "1\n2\n3\n" }],
      isError: false,
      details: { truncation: { truncated: true, totalLines: 2500, totalBytes: 11_393, outputLines: 2000, outputBytes: 9_000 } },
      structuredContent: { output: "1\n2\n3\n", truncated: false, exit_code: 0 },
    };
    const patch = (await emit(host, "tool_result", event, ctx)) as Record<string, unknown>;
    const id = /Recall: (R[a-z0-9]{6}-[0-9]{3,9})/.exec(resultText(patch))?.[1];
    assert.ok(id, resultText(patch));
    assert.equal(toolResultCount(agentDir), 1);
    assert.equal(await storedBlobCount(agentDir), 1);

    await emit(host, "session_start", { type: "session_start", reason: "reload" }, ctx);

    // The previous store was closed: its ephemeral bytes are purged exactly as a shutdown purges them.
    assert.equal(toolResultCount(agentDir), 1);
    assert.equal(await storedBlobCount(agentDir), 0);
    const tool = tools(host)[0];
    assert.ok(tool);
    const outcome = await tool.execute("call-2", { id }, undefined, undefined, ctx);
    assert.equal(outcome["isError"], true);
    assert.equal((outcome["structuredContent"] as { status: string }).status, "expired");
  });

  test("two reloads in a row leave one registration per surface and one live store", async () => {
    const { agentDir, host, ctx } = await harness();
    await configure(agentDir, {
      features: { explore: true, recall: true, outputShaping: true },
      prompts: { enabled: true },
    });
    for (const reason of ["startup", "reload", "reload"]) {
      await emit(host, "session_start", { type: "session_start", reason }, ctx);
    }

    assert.equal(host.handlers.get("session_start")?.length, 2);
    assert.equal(host.handlers.get("session_shutdown")?.length, 1);
    // Three observers: the Bash result hook, the native-mutation hook and the visibility observer.
    assert.equal(host.handlers.get("tool_result")?.length, 3);
    assert.equal(host.handlers.get("before_agent_start")?.length, 1);
    assert.deepEqual(
      tools(host).map((tool) => tool.name).sort(),
      ["explore", "recall"],
    );

    // The tool reads the live box, so the one store opened by the last start answers.
    await emit(host, "tool_result", bashResultEvent("seq 1 3", "1\n2\n3\n"), ctx);
    assert.equal(toolResultCount(agentDir), 1);
  });

  test("a session with the visibility observer records a delivery and its request observation", async () => {
    const { host, ctx, notifications } = await harness();
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);

    // No gate arm is on: the observer records what the host already delivered, and changes nothing.
    assert.equal(await emit(host, "tool_result", bashResultEvent("seq 1 3", "1\n2\n3\n"), ctx), undefined);
    assert.equal(
      await emit(host, "context", { type: "context", messages: requestMessages("call-1") }, ctx),
      undefined,
    );
    assert.equal(
      await emit(
        host,
        "context_with_system",
        { type: "context_with_system", messages: requestMessages("call-1") },
        ctx,
      ),
      undefined,
    );

    // The same registry the observer writes is the one `doctor` reads.
    await emitCommand(host, ctx);

    assert.match(
      notifications.at(-1) ?? "",
      /^visibility: registry on \(1 delivered, 1 observations; newest claim: present at request 1 \(pre-request transcript only\)\)$/m,
    );
  });

  test("a session that delivered nothing yet reports no visibility claim", async () => {
    const { host, ctx, notifications } = await harness();
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);

    await emitCommand(host, ctx);

    assert.match(
      notifications.at(-1) ?? "",
      /^visibility: registry on \(0 delivered, 0 observations; newest claim: none yet\)$/m,
    );
  });

  test("a shutdown after a failed open returns to idle and a later start works again", async () => {
    const { agentDir, host, ctx, notifications } = await harness();
    await configure(agentDir, { features: { recall: true } });
    // A file where the store directory must go makes the store unavailable.
    await writeFile(storeRoot(agentDir), "not a directory", "utf8");

    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    assert.deepEqual(tools(host), []);

    await emit(host, "session_shutdown", { type: "session_shutdown", reason: "quit" }, ctx);
    await emitCommand(host, ctx);
    assert.match(notifications.at(-1) ?? "", /^recall store: not opened \(recall is off, nothing was stored\)$/m);

    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    await emitCommand(host, ctx);
    assert.match(notifications.at(-1) ?? "", /^recall store: unavailable \(/m);
    await emit(host, "session_shutdown", { type: "session_shutdown", reason: "quit" }, ctx);
    await emitCommand(host, ctx);
    assert.match(notifications.at(-1) ?? "", /^recall store: not opened \(recall is off, nothing was stored\)$/m);
  });

  const openingCombinations: Array<{
    name: string;
    features: Record<string, boolean>;
    tools: string[];
    recall: boolean;
    /** Captured snapshots the store holds: raw, plus normalized/rendered when shaping ran. */
    blobs: number;
  }> = [
    { name: "explore only", features: { explore: true }, tools: ["explore"], recall: false, blobs: 0 },
    { name: "outputShaping only", features: { outputShaping: true }, tools: [], recall: false, blobs: 0 },
    { name: "recall only", features: { recall: true }, tools: ["recall"], recall: true, blobs: 1 },
    {
      name: "all three",
      features: { explore: true, recall: true, outputShaping: true },
      tools: ["explore", "recall"],
      recall: true,
      blobs: 3,
    },
  ];

  for (const combination of openingCombinations) {
    test(`telemetry opens the session store when ${combination.name} is on`, async () => {
      const { agentDir, host, ctx } = await harness();
      await configure(agentDir, { features: combination.features });
      await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);

      assert.deepEqual(tools(host).map((tool) => tool.name).sort(), combination.tools);
      assert.equal(await exists(join(storeRoot(agentDir), "recall.db")), true);
      assert.equal(await exists(join(storeRoot(agentDir), "sessions")), true);
      assert.equal(((await stat(join(storeRoot(agentDir), "sessions"))).mode & 0o777), 0o700);

      await emit(host, "tool_result", vitestEvent(), ctx);

      const rows = telemetryRows(agentDir);
      assert.equal(
        rows.some((row) => row.event.startsWith("bash-shaping.")),
        true,
        JSON.stringify(rows),
      );
      // A telemetry-only store never receives a tool result row or captured bytes.
      assert.equal(toolResultCount(agentDir), combination.recall ? 1 : 0);
      assert.equal(await storedBlobCount(agentDir), combination.blobs);
    });
  }

  test("with every gate arm off no telemetry store or directory is created", async () => {
    const { agentDir, host, ctx } = await harness();
    await configure(agentDir, { features: {} });
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);

    assert.deepEqual(tools(host).map((tool) => tool.name), []);
    assert.equal(await exists(storeRoot(agentDir)), false);

    assert.equal(await emit(host, "tool_result", vitestEvent(), ctx), undefined);
    assert.equal(await exists(storeRoot(agentDir)), false);
  });

  test("telemetry off with emitting arms on opens no store and leaves shaping untouched", async () => {
    const { agentDir, host, ctx } = await harness();
    await configure(agentDir, {
      features: { explore: true, outputShaping: true },
      telemetry: { enabled: false },
    });
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);

    assert.deepEqual(tools(host).map((tool) => tool.name), ["explore"]);
    assert.equal(await exists(storeRoot(agentDir)), false);

    const patch = await emit(host, "tool_result", vitestEvent(), ctx);
    assert.ok(patch, "output shaping must still render with telemetry off");
    assert.doesNotMatch(resultText(patch), /^Recall: R[a-z0-9]{6}-/m);
    assert.equal(await exists(storeRoot(agentDir)), false);
  });

  test("an unavailable telemetry store is reported and explore and shaping keep working", async () => {
    const { agentDir, host, ctx, notifications } = await harness();
    await configure(agentDir, { features: { explore: true, outputShaping: true } });
    // A file where the store directory must go makes the store unavailable.
    await writeFile(storeRoot(agentDir), "not a directory", "utf8");

    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);

    assert.deepEqual(tools(host).map((tool) => tool.name), ["explore"]);
    const patch = await emit(host, "tool_result", vitestEvent(), ctx);
    assert.ok(patch, "output shaping must still render without a store");
    assert.doesNotMatch(resultText(patch), /^Recall: R[a-z0-9]{6}-/m);

    await emitCommand(host, ctx);
    assert.match(notifications.at(-1) ?? "", /^recall store: unavailable \(/m);
    assert.equal(await exists(join(storeRoot(agentDir), "recall.db")), false);
  });

  test("tool output stays byte-identical with telemetry on and off for every flag combination", async () => {
    const details = {
      truncation: {
        truncated: true,
        totalLines: 100,
        totalBytes: Buffer.byteLength(FAILING_VITEST),
        outputLines: 90,
        outputBytes: Buffer.byteLength(FAILING_VITEST) - 100,
      },
    };
    const combinations: Array<Record<string, boolean>> = [];
    for (const explore of [false, true]) {
      for (const recall of [false, true]) {
        for (const outputShaping of [false, true]) {
          combinations.push({ explore, recall, outputShaping });
        }
      }
    }

    for (const features of combinations) {
      const on = await harness();
      await configure(on.agentDir, { features, telemetry: { enabled: true } });
      await emit(on.host, "session_start", { type: "session_start", reason: "startup" }, on.ctx);
      const onPatch = await emit(on.host, "tool_result", vitestEvent(details), on.ctx);

      const off = await harness();
      await configure(off.agentDir, { features, telemetry: { enabled: false } });
      await emit(off.host, "session_start", { type: "session_start", reason: "startup" }, off.ctx);
      const offPatch = await emit(off.host, "tool_result", vitestEvent(details), off.ctx);

      assert.equal(
        withoutRecallIds(onPatch),
        withoutRecallIds(offPatch),
        `features ${JSON.stringify(features)} changed the tool output`,
      );
    }
  });

  test("telemetry off computes nothing and writes no rows", async () => {
    const { agentDir, host, ctx } = await harness();
    await mkdir(join(agentDir, "code-intelligence"), { recursive: true });
    await writeFile(
      join(agentDir, "code-intelligence", "config.json"),
      JSON.stringify({ features: { recall: true, outputShaping: true }, telemetry: { enabled: false } }),
      "utf8",
    );
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);

    await emit(host, "tool_result", bashResultEvent("seq 1 3", "1\n2\n3\n"), ctx);

    assert.deepEqual(telemetryRows(agentDir), []);
  });

  test("with prompts disabled no prompt handler is registered and the host event is byte-identical", async () => {
    const { host, ctx, diagnostics } = await harness();
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);

    assert.equal(host.handlers.get("before_agent_start"), undefined);
    const event = promptEvent();
    const before = JSON.stringify(event);
    assert.equal(await emit(host, "before_agent_start", event, ctx), undefined);
    assert.equal(JSON.stringify(event), before);
    assert.deepEqual(diagnostics, []);
  });

  test("with augmentation on the Bash turn reset registers lazily once and adds no session_start handler", async () => {
    const { agentDir, host, ctx } = await harness();
    await configure(agentDir, { features: { augmentation: true } });
    assert.equal(host.handlers.get("before_agent_start"), undefined, "nothing at factory load");
    assert.equal(host.handlers.get("turn_end"), undefined, "no verification nudge handler at factory load");
    assert.equal(host.handlers.get("agent_start"), undefined, "no agent_start handler at factory load");
    assert.equal(host.handlers.get("tool_result")?.length, 3, "no verification observer at factory load");
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    // The guidance turn reset plus the verification and retry nudges' own resets; prompts still off.
    assert.equal(host.handlers.get("before_agent_start")?.length, 3);
    // The verification and retry observers join the three load-time tool_result handlers, lazily.
    assert.equal(host.handlers.get("tool_result")?.length, 5);
    assert.equal(host.handlers.get("turn_end")?.length, 2, "one boundary handler per nudge");
    assert.equal(host.handlers.get("agent_start")?.length, 2, "one episode reset per nudge");
    assert.equal(host.handlers.get("session_start")?.length, 2, "the composition handler resets state and is the only new step");
    await emit(host, "session_start", { type: "session_start", reason: "reload" }, ctx);
    assert.equal(host.handlers.get("before_agent_start")?.length, 3, "a reload registers no second handler");
    assert.equal(host.handlers.get("tool_result")?.length, 5);
    assert.equal(host.handlers.get("turn_end")?.length, 2);
    assert.equal(host.handlers.get("session_start")?.length, 2);
  });

  test("with augmentation off no verification handler ever registers and counts stay exact", async () => {
    const { host, ctx } = await harness();
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    assert.equal(host.handlers.get("turn_end"), undefined);
    assert.equal(host.handlers.get("agent_start"), undefined);
    assert.equal(host.handlers.get("before_agent_start"), undefined);
    assert.equal(host.handlers.get("tool_result")?.length, 3);
    assert.equal(host.handlers.get("session_start")?.length, 2);
  });

  test("with augmentation on a mutation finishing without verification earns one hidden continuation", async () => {
    const { agentDir, host, ctx } = await harness();
    await configure(agentDir, { features: { augmentation: true } });
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);

    const mutation = {
      type: "tool_result",
      toolName: "write",
      toolCallId: "write-1",
      input: { path: "src/a.ts" },
      content: [{ type: "text", text: "wrote" }],
      isError: false,
      details: { path: "src/a.ts" },
    };
    assert.equal(await emit(host, "tool_result", mutation, ctx), undefined, "tool results stay untouched");

    const turnEnd = (entries: unknown[] = []) => ({
      type: "turn_end",
      turnIndex: 1,
      outcome: "completed",
      toolResults: [],
      entries,
      continue: false,
      message: { role: "assistant" },
      messageEntryId: "entry-1",
      toolResultEntryIds: [],
      context: {},
    });
    const prior = { type: "custom", customType: "other-hook" };
    const result = (await emit(host, "turn_end", turnEnd([prior]), ctx)) as {
      entries: Array<Record<string, unknown>>;
      continue?: boolean;
    };
    assert.equal(result.continue, true);
    assert.equal(result.entries.length, 2);
    assert.equal(result.entries[0], prior, "chained entries preserved exactly");
    assert.equal(result.entries[1]?.["type"], "custom_message");
    assert.equal(result.entries[1]?.["display"], false);
    assert.equal(result.entries[1]?.["customType"], "pi-code-intelligence-verification-nudge");
    assert.equal(await emit(host, "turn_end", turnEnd(), ctx), undefined, "no second nudge in the episode");
  });

  test("with augmentation on executed verification evidence leaves the finish untouched", async () => {
    const { agentDir, host, ctx } = await harness();
    await configure(agentDir, { features: { augmentation: true } });
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    await emit(
      host,
      "tool_result",
      {
        type: "tool_result",
        toolName: "edit",
        toolCallId: "edit-1",
        input: { path: "src/a.ts" },
        content: [{ type: "text", text: "ok" }],
        isError: false,
        details: { path: "src/a.ts", patch: "@@\n-a\n+b\n" },
      },
      ctx,
    );
    await emit(host, "tool_result", bashResultEvent("npm test", "pass\n"), ctx);
    assert.equal(
      await emit(
        host,
        "turn_end",
        {
          type: "turn_end",
          turnIndex: 1,
          outcome: "completed",
          toolResults: [],
          entries: [],
          continue: false,
          message: { role: "assistant" },
          messageEntryId: "entry-1",
          toolResultEntryIds: [],
          context: {},
        },
        ctx,
      ),
      undefined,
    );
  });

  test("a session start resets a pending verification episode", async () => {
    const { agentDir, host, ctx } = await harness();
    await configure(agentDir, { features: { augmentation: true } });
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    await emit(
      host,
      "tool_result",
      {
        type: "tool_result",
        toolName: "write",
        toolCallId: "write-1",
        input: { path: "src/a.ts" },
        content: [{ type: "text", text: "wrote" }],
        isError: false,
        details: { path: "src/a.ts" },
      },
      ctx,
    );
    await emit(host, "session_start", { type: "session_start", reason: "reload" }, ctx);
    assert.equal(
      await emit(
        host,
        "turn_end",
        {
          type: "turn_end",
          turnIndex: 1,
          outcome: "completed",
          toolResults: [],
          entries: [],
          continue: false,
          message: { role: "assistant" },
          messageEntryId: "entry-1",
          toolResultEntryIds: [],
          context: {},
        },
        ctx,
      ),
      undefined,
    );
  });

  test("with augmentation on three identical bash failures earn one hidden retry continuation, once", async () => {
    const { agentDir, host, ctx } = await harness();
    await configure(agentDir, { features: { augmentation: true } });
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    const failing = (id: string) => ({
      type: "tool_result",
      toolName: "bash",
      toolCallId: id,
      input: { command: "make frobnicate" },
      content: [{ type: "text", text: "boom\n" }],
      isError: true,
      structuredContent: { output: "boom\n", truncated: false, exit_code: 1 },
    });
    for (const id of ["retry-1", "retry-2", "retry-3"]) {
      assert.equal(await emit(host, "tool_result", failing(id), ctx), undefined, "tool results stay untouched");
    }
    const turnEnd = {
      type: "turn_end",
      turnIndex: 1,
      outcome: "completed",
      toolResults: [] as unknown[],
      entries: [] as unknown[],
      continue: false,
      message: { role: "assistant" },
      messageEntryId: "entry-1",
      toolResultEntryIds: [],
      context: {},
    };
    const handlers = host.handlers.get("turn_end") ?? [];
    const results: Array<{ entries: Array<Record<string, unknown>>; continue?: boolean }> = [];
    for (const handler of handlers) {
      const value = (await handler(turnEnd as never, ctx as never)) as
        | { entries: Array<Record<string, unknown>>; continue?: boolean }
        | undefined;
      if (value !== undefined) results.push(value);
    }
    assert.equal(results.length, 1, "exactly one boundary handler proposes");
    const result = results[0] as { entries: Array<Record<string, unknown>>; continue?: boolean };
    assert.equal(result.continue, true);
    assert.equal(result.entries.length, 1);
    assert.equal(result.entries[0]?.["type"], "custom_message");
    assert.equal(result.entries[0]?.["display"], false);
    assert.equal(result.entries[0]?.["customType"], "pi-code-intelligence-retry-nudge");
    assert.equal(String(result.entries[0]?.["content"]).includes("make frobnicate"), false, "the command is never quoted");
    // No second delivery for the same episode from any boundary handler.
    for (const handler of handlers) {
      assert.equal(await handler(turnEnd as never, ctx as never), undefined);
    }
  });

  test("session compact and shutdown reset a pending retry episode", async () => {
    const { agentDir, host, ctx } = await harness();
    await configure(agentDir, { features: { augmentation: true } });
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    const failing = (id: string) => ({
      type: "tool_result",
      toolName: "bash",
      toolCallId: id,
      input: { command: "make frobnicate" },
      content: [{ type: "text", text: "boom\n" }],
      isError: true,
      structuredContent: { output: "boom\n", truncated: false, exit_code: 1 },
    });
    const turnEnd = () => ({
      type: "turn_end",
      turnIndex: 1,
      outcome: "completed",
      toolResults: [],
      entries: [],
      continue: false,
      message: { role: "assistant" },
      messageEntryId: "entry-1",
      toolResultEntryIds: [],
      context: {},
    });
    const retryResult = async () => {
      for (const handler of host.handlers.get("turn_end") ?? []) {
        const value = (await handler(turnEnd() as never, ctx as never)) as
          | { entries: Array<Record<string, unknown>> }
          | undefined;
        if (value?.entries.some((entry) => entry["customType"] === "pi-code-intelligence-retry-nudge")) return value;
      }
      return undefined;
    };
    await emit(host, "tool_result", failing("c-1"), ctx);
    await emit(host, "tool_result", failing("c-2"), ctx);
    await emit(host, "tool_result", failing("c-3"), ctx);
    await emit(host, "session_compact", { type: "session_compact" }, ctx);
    assert.equal(await retryResult(), undefined, "compact cleared the armed streak");
    await emit(host, "tool_result", failing("s-1"), ctx);
    await emit(host, "tool_result", failing("s-2"), ctx);
    await emit(host, "tool_result", failing("s-3"), ctx);
    await emit(host, "session_shutdown", { type: "session_shutdown" }, ctx);
    assert.equal(await retryResult(), undefined, "shutdown cleared the armed streak");
  });

  test("with prompts enabled the hook is registered once and appends one namespaced section", async () => {
    const { agentDir, host, ctx, diagnostics } = await harness();
    await configure(agentDir, {
      prompts: { enabled: true },
      features: { explore: true, recall: true },
    });
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    await emit(host, "session_start", { type: "session_start", reason: "reload" }, ctx);

    assert.equal(host.handlers.get("before_agent_start")?.length, 1);
    const event = promptEvent();
    await emit(host, "before_agent_start", event, ctx);

    const sections = (event.systemPromptOptions as { sections: Record<string, string> }).sections;
    const text = sections[PROMPT_SECTION_ID] ?? "";
    assert.match(text, /Use explore to understand code structure/);
    assert.match(text, /Use the available tools according to the current task/);
    assert.doesNotMatch(text, /Read execution status/);
    assert.equal(diagnostics.at(-1)?.role.role, "default");
    assert.equal(diagnostics.at(-1)?.modelProfile.profile, "universal");
  });

  test("with features.prefetch off the arm is asked nothing and adds no block", async () => {
    const { agentDir, host, ctx, diagnostics } = await harness();
    await configure(agentDir, { prompts: { enabled: true }, features: { prefetch: false } });
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);

    const event = promptEvent();
    (event as { prompt?: string }).prompt = "Fix `refreshSession` in src/session.ts";
    await emit(host, "before_agent_start", event, ctx);

    const text = (event.systemPromptOptions as { sections: Record<string, string> }).sections[PROMPT_SECTION_ID] ?? "";
    assert.doesNotMatch(text, /Prefetched evidence/);
    const prefetch = diagnostics.at(-1)?.prefetch;
    assert.equal(prefetch?.decision.status, "skipped");
    assert.equal(prefetch?.decision.status === "skipped" ? prefetch.decision.reason : undefined, "feature-off");
    assert.equal(prefetch?.gathers, 0);
  });

  test("doctor reports the prefetch arm and its flag before any task reaches it", async () => {
    const enabled = await harness();
    await configure(enabled.agentDir, { prompts: { enabled: true }, features: { prefetch: true } });
    await emit(enabled.host, "session_start", { type: "session_start", reason: "startup" }, enabled.ctx);
    await emitCommand(enabled.host, enabled.ctx);
    assert.match(enabled.notifications.at(-1) ?? "", /^prefetch: on \(no task observed yet in this session\)$/m);

    const off = await harness();
    await configure(off.agentDir, { prompts: { enabled: true }, features: { prefetch: false } });
    await emit(off.host, "session_start", { type: "session_start", reason: "startup" }, off.ctx);
    await emitCommand(off.host, off.ctx);
    assert.match(
      off.notifications.at(-1) ?? "",
      /^prefetch: off \(features\.prefetch is off; the arm is not asked\)$/m,
    );

    const promptsOff = await harness();
    await emit(promptsOff.host, "session_start", { type: "session_start", reason: "startup" }, promptsOff.ctx);
    await emitCommand(promptsOff.host, promptsOff.ctx);
    assert.match(
      promptsOff.notifications.at(-1) ?? "",
      /^prefetch: off \(prompts\.enabled is off; no prompt hook is registered\)$/m,
    );
  });

  test("a prompts config change controls the already-registered handler without re-registering it", async () => {
    const { agentDir, host, ctx } = await harness();
    await configure(agentDir, { prompts: { enabled: true } });
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    assert.equal(host.handlers.get("before_agent_start")?.length, 1);

    await configure(agentDir, { prompts: { enabled: false } });
    await emit(host, "session_start", { type: "session_start", reason: "reload" }, ctx);
    const event = promptEvent();
    const before = JSON.stringify(event);
    await emit(host, "before_agent_start", event, ctx);
    assert.equal(JSON.stringify(event), before);
    assert.equal(host.handlers.get("before_agent_start")?.length, 1);
  });

  test("doctor reports the effective configuration source, tool ownership and store schema", async () => {
    const { agentDir, host, ctx, notifications } = await harness();
    await enableGateArms(agentDir);
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);

    await emitCommand(host, ctx);

    const report = notifications.at(-1) ?? "";
    assert.match(report, /^config source: global file$/m);
    assert.match(report, /^project config: ignored \(the project is not trusted\)$/m);
    assert.match(report, /^role mapping: default -> default$/m);
    assert.match(report, /^model profile mapping: default -> universal$/m);
    assert.match(
      report,
      /^tool ownership: unknown \(the host did not report its tool inventory \(getAllTools is absent\)\)$/m,
    );
    assert.match(
      report,
      /^output: safe \(max delta chain: 3, raw retention: off, retention days: 7, store MiB: 128\)$/m,
    );
    assert.match(report, new RegExp(`^store schema: version ${LATEST_SCHEMA_VERSION}, warnings: `, "m"));
  });

  test("doctor reports the settings a trusted project file supplied", async () => {
    // Unpinned: this report is about layer sources, and the legacy pin is itself a global layer.
    const { cwd, host, ctx, notifications } = await harness(true);
    (ctx as { isProjectTrusted: () => boolean }).isProjectTrusted = () => true;
    await mkdir(join(cwd, ".pi"), { recursive: true });
    await writeFile(
      join(cwd, ".pi", "code-intelligence.json"),
      JSON.stringify({ output: { mode: "adaptive" } }),
      "utf8",
    );
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);

    await emitCommand(host, ctx);

    const report = notifications.at(-1) ?? "";
    assert.match(report, /^config source: project file$/m);
    assert.match(report, /^project config: trusted$/m);
    assert.match(
      report,
      /^output: adaptive \(max delta chain: 3, raw retention: off, retention days: 7, store MiB: 128\)$/m,
    );
  });

  test("doctor reports the local metric counts this session recorded", async () => {
    const { agentDir, host, ctx, notifications } = await harness();
    await enableGateArms(agentDir);
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    assert.equal(await emit(host, "tool_result", bashResultEvent("seq 1 3", "1\n2\n3\n"), ctx), undefined);

    await emitCommand(host, ctx);

    const report = notifications.at(-1) ?? "";
    assert.match(report, /^telemetry: on \(events: [1-9]\d*, calls: [1-9]\d*, backend calls: 0, bytes: 6\)$/m);
    assert.match(report, /^  bash-shaping: calls: 1, bytes: 6$/m);
  });

  test("provider responses record real usage and TTFT once, with no content in doctor or rows", async () => {
    const probe = await responseHarness({ features: { outputShaping: true } });
    const { host, ctx, notifications, agentDir, setNow } = probe;
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);

    await emit(host, "turn_start", { type: "turn_start", turnIndex: 0, timestamp: 1_000_000 }, ctx);
    setNow(1_000_100);
    await emit(host, "message_start", {
      type: "message_start",
      message: assistantMessage({ timestamp: 1_000_100, content: [{ type: "text", text: "SECRET-COMPLETION" }] }),
    }, ctx);
    setNow(1_000_200);
    await emit(host, "message_update", {
      type: "message_update",
      message: assistantMessage({ timestamp: 1_000_100 }),
      assistantMessageEvent: { type: "start", partial: assistantMessage({ timestamp: 1_000_100 }) },
    }, ctx);
    setNow(1_000_350);
    await emit(host, "message_update", {
      type: "message_update",
      message: assistantMessage({ timestamp: 1_000_100 }),
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "SECRET-COMPLETION", partial: assistantMessage({ timestamp: 1_000_100 }) },
    }, ctx);
    setNow(1_000_900);
    const end = {
      type: "message_end",
      message: assistantMessage({
        timestamp: 1_000_100,
        stopReason: "stop",
        usage: {
          input: 120, output: 45, cacheRead: 30, cacheWrite: 10, totalTokens: 205,
          cost: { input: 0.001, output: 0.003, cacheRead: 0.0004, cacheWrite: 0.0002, total: 0.0046, totalFromProvider: true },
        },
      }),
    };
    await emit(host, "message_end", end, ctx);
    await emit(host, "message_end", end, ctx);

    await emitCommand(host, ctx);
    const report = notifications.at(-1) ?? "";
    assert.match(report, /^  provider responses: 1 \(1 reported, 0 unreported\)$/m);
    assert.match(report, /^  provider tokens: input 120, output 45, cache read 30, cache write 10, total 205$/m);
    assert.match(report, /^  provider cost \(provider-reported\): \$0\.0046 over 1 response\(s\)$/m);
    assert.match(report, /^  ttft: avg 350 ms over 1 response\(s\), max 350 ms$/m);
    assert.match(report, /^  turn duration: avg 900 ms over 1 response\(s\), max 900 ms$/m);
    assert.equal(report.includes("SECRET-COMPLETION"), false);

    const rows = telemetryRows(agentDir);
    assert.equal(rows.some((row) => row.event === "provider-response.tokens.input" && row.event_count === 120), true, JSON.stringify(rows));
    assert.equal(rows.some((row) => row.event === "provider-response.cost.provider-reported"), true, JSON.stringify(rows));
    assert.equal(JSON.stringify(rows).includes("SECRET-COMPLETION"), false);
  });

  test("an aborted response without usage is recorded once as unreported, never with invented numbers", async () => {
    const probe = await responseHarness({ features: { outputShaping: true } });
    const { host, ctx, notifications, setNow } = probe;
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    await emit(host, "turn_start", { type: "turn_start", turnIndex: 0, timestamp: 2_000_000 }, ctx);
    setNow(2_000_100);
    await emit(host, "message_start", { type: "message_start", message: assistantMessage({ timestamp: 2_000_100 }) }, ctx);
    setNow(2_000_400);
    await emit(host, "message_end", {
      type: "message_end",
      message: assistantMessage({ timestamp: 2_000_100, stopReason: "aborted", usage: undefined }),
    }, ctx);

    await emitCommand(host, ctx);
    const report = notifications.at(-1) ?? "";
    assert.match(report, /^  provider responses: 1 \(0 reported, 1 unreported\)$/m);
    assert.match(report, /^  provider cost: unknown for 1 response\(s\)$/m);
    assert.match(report, /^  ttft: unreported for 1 response\(s\)$/m);
    assert.doesNotMatch(report, /provider tokens:/);
    assert.doesNotMatch(report, /provider-reported/);
  });

  test("provider responses are measured in memory when every tool arm is off but telemetry is on", async () => {
    const probe = await responseHarness({ features: {} });
    const { host, ctx, notifications, agentDir, setNow } = probe;
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    await emit(host, "turn_start", { type: "turn_start", turnIndex: 0, timestamp: 3_000_000 }, ctx);
    setNow(3_000_050);
    await emit(host, "message_start", { type: "message_start", message: assistantMessage({ timestamp: 3_000_050 }) }, ctx);
    setNow(3_000_150);
    await emit(host, "message_update", {
      type: "message_update",
      message: assistantMessage({ timestamp: 3_000_050 }),
      assistantMessageEvent: { type: "toolcall_delta", contentIndex: 0, delta: "{\"command\":\"ls\"}", partial: assistantMessage({ timestamp: 3_000_050 }) },
    }, ctx);
    setNow(3_000_500);
    await emit(host, "message_end", {
      type: "message_end",
      message: assistantMessage({
        timestamp: 3_000_050,
        stopReason: "toolUse",
        usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      }),
    }, ctx);

    assert.equal(await exists(storeRoot(agentDir)), false, "no store opens for response measurement alone");
    await emitCommand(host, ctx);
    const report = notifications.at(-1) ?? "";
    assert.match(report, /^  provider responses: 1 \(1 reported, 0 unreported\)$/m);
    assert.match(report, /^  ttft: avg 150 ms over 1 response\(s\), max 150 ms$/m);
  });

  test("an empty text block followed by abort does not report TTFT", async () => {
    const { host, ctx, notifications, setNow } = await responseHarness({});
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    try {
      const message = assistantMessage({ timestamp: 1_000_000, usage: undefined });
      await emit(host, "message_start", { type: "message_start", message }, ctx);
      setNow(1_000_050);
      const partial = { ...message, content: [{ type: "text", text: "" }] };
      await emit(host, "message_update", {
        type: "message_update", message: partial,
        assistantMessageEvent: { type: "text_start", contentIndex: 0, partial },
      }, ctx);
      setNow(1_000_100);
      const end = { type: "message_end", message: { ...partial, stopReason: "aborted" } };
      await emit(host, "message_end", end, ctx);
      await emit(host, "message_end", end, ctx);
      await emitCommand(host, ctx);
      const report = notifications.at(-1) ?? "";
      assert.match(report, /provider responses: 1 \(0 reported, 1 unreported\)/);
      assert.doesNotMatch(report, /ttft: avg|turn duration:/);
    } finally {
      await emit(host, "session_shutdown", { type: "session_shutdown" }, ctx);
    }
  });

  test("a populated toolcall_start has actual tool content before a later toolcall_end", async () => {
    const { host, ctx, notifications, setNow } = await responseHarness({});
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    try {
      const message = assistantMessage({ timestamp: 1_000_000 });
      await emit(host, "message_start", { type: "message_start", message }, ctx);
      setNow(1_000_050);
      const toolCall = { type: "toolCall", id: "call-fixture", name: "read", arguments: { path: "fixture.txt" } };
      const partial = { ...message, content: [toolCall] };
      await emit(host, "message_update", {
        type: "message_update", message: partial,
        assistantMessageEvent: { type: "toolcall_start", contentIndex: 0, partial },
      }, ctx);
      setNow(1_000_100);
      await emit(host, "message_update", {
        type: "message_update", message: partial,
        assistantMessageEvent: { type: "toolcall_end", contentIndex: 0, partial, toolCall },
      }, ctx);
      setNow(1_000_150);
      await emit(host, "message_end", {
        type: "message_end",
        message: assistantMessage({ timestamp: 1_000_000, stopReason: "toolUse" }),
      }, ctx);
      await emitCommand(host, ctx);
      assert.match(notifications.at(-1) ?? "", /ttft: avg 50 ms over 1 response\(s\), max 50 ms/);
    } finally {
      await emit(host, "session_shutdown", { type: "session_shutdown" }, ctx);
    }
  });

  test("telemetry off records no provider response and no rows", async () => {
    const probe = await responseHarness({ features: { recall: true, outputShaping: true }, telemetry: { enabled: false } });
    const { host, ctx, notifications, agentDir } = probe;
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    await emit(host, "turn_start", { type: "turn_start", turnIndex: 0, timestamp: 4_000_000 }, ctx);
    await emit(host, "message_start", { type: "message_start", message: assistantMessage({ timestamp: 4_000_000 }) }, ctx);
    await emit(host, "message_end", {
      type: "message_end",
      message: assistantMessage({ timestamp: 4_000_000, stopReason: "stop", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { total: 0.001, totalFromProvider: true } } }),
    }, ctx);

    assert.deepEqual(telemetryRows(agentDir), []);
    await emitCommand(host, ctx);
    assert.match(notifications.at(-1) ?? "", /^telemetry: off/m);
  });

  test("session tree navigation abandons an unfinished response probe", async () => {
    const probe = await responseHarness({ features: { outputShaping: true } });
    const { host, ctx, notifications } = probe;
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    await emit(host, "turn_start", { type: "turn_start", turnIndex: 0, timestamp: 5_000_000 }, ctx);
    await emit(host, "message_start", { type: "message_start", message: assistantMessage({ timestamp: 5_000_000 }) }, ctx);
    await emit(host, "session_tree", { type: "session_tree", newLeafId: "leaf-2", oldLeafId: "leaf-1" }, ctx);
    await emit(host, "message_end", {
      type: "message_end",
      message: assistantMessage({ timestamp: 5_000_000, stopReason: "stop", usage: { input: 9, output: 9, cacheRead: 0, cacheWrite: 0, totalTokens: 18, cost: { total: 0.01 } } }),
    }, ctx);

    await emitCommand(host, ctx);
    assert.doesNotMatch(notifications.at(-1) ?? "", /provider responses:/);
  });

  test("cleanup deletes this package's stale temporary files and reports the count", async () => {
    const { agentDir, host, ctx, notifications } = await harness();
    await enableGateArms(agentDir);
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);

    const temp = join(storeRoot(agentDir), "blobs", "tmp");
    await mkdir(temp, { recursive: true });
    const stale = join(temp, "stale-write.blob");
    await writeFile(stale, "stale temporary file", "utf8");
    const anHourAgo = new Date(Date.now() - 3_600_000);
    await utimes(stale, anHourAgo, anHourAgo);

    const handler = host.commandHandlers.get("code-intelligence");
    assert.ok(handler, "code-intelligence command was not registered");
    await handler("cleanup", ctx as never);

    assert.equal(
      notifications.at(-1),
      "cleanup: deleted expired blobs: 0, orphan files: 0, stale temp files: 1",
    );
    assert.equal(await exists(stale), false);
  });

  test("cleanup refuses before a store exists and touches nothing", async () => {
    const { host, ctx, notifications } = await harness();
    const handler = host.commandHandlers.get("code-intelligence");
    assert.ok(handler, "code-intelligence command was not registered");

    await handler("cleanup", ctx as never);

    assert.equal(
      notifications.at(-1),
      "cleanup: refused (no store database at the recall store root; nothing was deleted)",
    );
  });
});

describe("workspace resolution spawns no keeper", () => {
  test("a search call resolves its workspace without creating an external index or keeper line", async () => {
    const { cwd, host, ctx, notifications } = await harness(true);
    await mkdir(join(cwd, "src"), { recursive: true });
    await writeFile(join(cwd, "package.json"), JSON.stringify({ name: "demo", type: "module" }), "utf8");
    await writeFile(join(cwd, "src", "seed.ts"), "export const keeperSeed = 1;\n", "utf8");
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
    const tool = tools(host).find((candidate) => candidate.name === "search");
    assert.ok(tool, "the search tool was registered");
    const outcome = await tool.execute("call-1", { query: "keeperSeed" }, undefined, undefined, ctx);
    assert.notEqual(outcome["isError"], true, resultText(outcome).slice(0, 400));
    assert.equal(await exists(join(cwd, ".codegraph")), false, "workspace resolution must not create an external index");
    await emitCommand(host, ctx);
    assert.doesNotMatch(notifications.at(-1) ?? "", /keeper/i, "doctor reports no keeper state");
    await emit(host, "session_shutdown", { type: "session_shutdown" }, ctx);
  });
});

interface ResponseHarness extends Harness {
  setNow(value: number): void;
}

/** A pinned-shape assistant message, as Pi 1.10 delivers it on message_* events. */
function assistantMessage(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    role: "assistant",
    content: [],
    api: "example-api",
    provider: "example",
    model: "model-default",
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "pending",
    timestamp: 1_000_000,
    ...overrides,
  };
}

/** Registration with a controllable clock, for exact TTFT/turn-duration probes. */
async function responseHarness(layer: unknown): Promise<ResponseHarness> {
  const root = await mkdtemp(join(tmpdir(), "pi-ci-response-"));
  roots.push(root);
  const agentDir = join(root, "agent");
  const cwd = join(root, "project");
  await mkdir(cwd, { recursive: true });
  const host = createFakeHost();
  (host.pi as unknown as { getActiveTools: () => string[] }).getActiveTools = () => ["read", "bash"];
  const notifications: string[] = [];
  let nowMs = 1_000_000;
  const previousEnv = new Map<string, string | undefined>();
  for (const name of ["PI_PROGRAM_STATUS_APP", "GENTLE_PI_QUIET_TOOLS"]) previousEnv.set(name, process.env[name]);
  delete process.env["PI_PROGRAM_STATUS_APP"];
  process.env["GENTLE_PI_QUIET_TOOLS"] = "0";
  try {
    registerCodeIntelligence(host.pi as never, {
      agentDir: () => agentDir,
      now: () => nowMs,
    });
  } finally {
    for (const [name, value] of previousEnv) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
  await configure(agentDir, layer);
  return {
    agentDir,
    cwd,
    host,
    notifications,
    diagnostics: [],
    setNow: (value: number) => {
      nowMs = value;
    },
    ctx: {
      cwd,
      model: { provider: "example", id: "model-default" },
      sessionManager: { getSessionId: () => "session-wiring", getLeafId: () => "leaf-1" },
      isProjectTrusted: () => false,
      ui: { notify: (message: string) => notifications.push(message) },
    },
  };
}

async function emitCommand(host: Harness["host"], ctx: Record<string, unknown>): Promise<void> {
  const handler = host.commandHandlers.get("code-intelligence");
  assert.ok(handler, "doctor command was not registered");
  await handler("doctor", ctx as never);
}

describe("context engine production prompt wiring (slices 2/3/6/7 blockers)", () => {
  interface FakeRunner extends CommandRunner { calls: Array<{ command: string; args: readonly string[] }>; }
  function fakeRunner(opts: { status?: string; lintStdout?: string; lintStderr?: string } = {}): FakeRunner {
    const calls: FakeRunner["calls"] = [];
    return {
      calls,
      async run(command, request) {
        calls.push({ command, args: request.args });
        const base: CommandResult = { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false, cancelled: false, truncated: false };
        if (command === "git" && request.args.includes("rev-parse")) return { ...base, stdout: "head-fixed\n" };
        if (command === "git" && request.args.includes("status")) return { ...base, stdout: opts.status ?? "" };
        if (command === "git" && request.args.includes("diff") && request.args.includes("--name-status")) return { ...base, stdout: "M\u0000src/app.py\u0000" };
        if (command === "git" && request.args.includes("diff")) return { ...base, stdout: "" };
        if (command === "git") return { ...base, exitCode: 1, stderr: "unexpected git call" };
        return { ...base, exitCode: 1, stdout: opts.lintStdout ?? "", stderr: opts.lintStderr ?? "" };
      },
    } as FakeRunner;
  }
  async function emitPrompt(host: Harness["host"], ctx: Record<string, unknown>): Promise<string> {
    const event = promptEvent();
    await emit(host, "before_agent_start", event, ctx);
    return (event.systemPromptOptions as { sections: Record<string, string> }).sections[PROMPT_SECTION_ID] ?? "";
  }
  async function start(host: Harness["host"], ctx: Record<string, unknown>): Promise<void> {
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
  }

  test("projectContext: second dirty AGENTS.md edit delivers fresh rules; ecosystem + textual diff are labelled in production", async () => {
    const runner = fakeRunner({ status: " M AGENTS.md\u0000 M src/app.py\u0000" });
    const { agentDir, cwd, host, ctx } = await harness(false, { projectTrusted: true, commandRunner: runner });
    await configure(agentDir, { features: { projectContext: true }, prompts: { enabled: false } });
    await mkdir(join(cwd, "src"), { recursive: true });
    await writeFile(join(cwd, "AGENTS.md"), "rule v1\n", "utf8");
    await writeFile(join(cwd, "src/app.py"), "print(1)\n", "utf8");
    await writeFile(join(cwd, "package.json"), JSON.stringify({ name: "demo" }), "utf8");
    await writeFile(join(cwd, "package-lock.json"), "{}", "utf8");
    await start(host, ctx);
    const first = await emitPrompt(host, ctx);
    assert.match(first, /rule v1/);
    assert.match(first, /js-ts|npm/, `ecosystem discovery delivered: ${first}`);
    assert.match(first, /src\/app\.py/, `changed file labelled: ${first}`);
    assert.match(first, /textual-fallback|textual/, `honest textual diff label: ${first}`);
    await writeFile(join(cwd, "AGENTS.md"), "rule v2 fresh\n", "utf8");
    const second = await emitPrompt(host, ctx);
    assert.match(second, /rule v2 fresh/, `second dirty edit must not serve stale cached rules: ${second}`);
    assert.doesNotMatch(second, /rule v1/);
  });

  test("projectContext reports the default nested-rule depth limit in the prompt", async () => {
    const { agentDir, cwd, host, ctx } = await harness(false, { projectTrusted: true, commandRunner: fakeRunner() });
    await configure(agentDir, { features: { projectContext: true }, prompts: { enabled: false } });
    await writeFile(join(cwd, "AGENTS.md"), "root rule");
    await mkdir(join(cwd, "a/b/c/d/e"), { recursive: true });
    await writeFile(join(cwd, "a/b/c/d/e/AGENTS.md"), "beyond depth marker");
    await start(host, ctx);
    const text = await emitPrompt(host, ctx);
    assert.match(text, /root rule/);
    assert.doesNotMatch(text, /beyond depth marker/);
    assert.match(text, /max-nested-rule-depth:4/);
  });

  test("staticAnalysis: detected lint command runs in production through the injected runner (banner stdout + diagnostic stderr)", async () => {
    const runner = fakeRunner({
      status: "",
      lintStdout: "$ npm run lint\nprogress...\n",
      lintStderr: "src/a.ts(1,1): error TS1000: broken\n",
    });
    const { agentDir, cwd, host, ctx } = await harness(false, { projectTrusted: true, commandRunner: runner });
    await configure(agentDir, { features: { projectContext: true, staticAnalysis: true }, prompts: { enabled: false } });
    await writeFile(join(cwd, "package.json"), JSON.stringify({ name: "demo", scripts: { lint: "eslint ." } }), "utf8");
    await writeFile(join(cwd, "package-lock.json"), "{}", "utf8");
    (ctx as { isProjectTrusted: () => boolean }).isProjectTrusted = () => true;
    await start(host, ctx);
    const text = await emitPrompt(host, ctx);
    assert.ok(runner.calls.some((c) => c.command === "npm" && c.args.includes("lint")), JSON.stringify(runner.calls));
    assert.match(text, /Static analysis/);
    assert.match(text, /TS1000/);
  });

  test("staticAnalysis: package-lock.json alone (no lint script in package.json) never invokes a lint command", async () => {
    const runner = fakeRunner({ status: "", lintStdout: "src/a.ts(1,1): error TS1000: broken\n" });
    const { agentDir, cwd, host, ctx } = await harness(false, { projectTrusted: true, commandRunner: runner });
    await configure(agentDir, { features: { projectContext: true, staticAnalysis: true }, prompts: { enabled: false } });
    await writeFile(join(cwd, "package.json"), JSON.stringify({ name: "demo" }), "utf8");
    await writeFile(join(cwd, "package-lock.json"), "{}", "utf8");
    (ctx as { isProjectTrusted: () => boolean }).isProjectTrusted = () => true;
    await start(host, ctx);
    const text = await emitPrompt(host, ctx);
    assert.ok(!runner.calls.some((c) => c.command === "npm"), `lockfile alone must not run npm: ${JSON.stringify(runner.calls)}`);
    assert.doesNotMatch(text, /TS1000/);
    assert.match(text, /lint command: unknown/, text);
  });

  test("projectContext: nested new/AGENTS.md edit delivers fresh nested rules in production (prompts disabled)", async () => {
    const runner = fakeRunner({ status: " M new/AGENTS.md\u0000" });
    const { agentDir, cwd, host, ctx } = await harness(false, { projectTrusted: true, commandRunner: runner });
    await configure(agentDir, { features: { projectContext: true }, prompts: { enabled: false } });
    await mkdir(join(cwd, "new"), { recursive: true });
    await writeFile(join(cwd, "new", "AGENTS.md"), "nested rule v1\n", "utf8");
    await start(host, ctx);
    const first = await emitPrompt(host, ctx);
    assert.match(first, /nested rule v1/, `nested rule must reach the production prompt: ${first}`);
    assert.doesNotMatch(first, /Project rules: unknown/);
    await writeFile(join(cwd, "new", "AGENTS.md"), "nested rule v2 fresh\n", "utf8");
    const second = await emitPrompt(host, ctx);
    assert.match(second, /nested rule v2 fresh/, `second nested edit must not serve stale/unknown rules: ${second}`);
    assert.doesNotMatch(second, /nested rule v1/);
  });

  test("staticAnalysis: lint script only in nested packages/ui/package.json runs bounded in that package dir, never at the root", async () => {
    const calls: Array<{ command: string; args: readonly string[]; cwd?: string }> = [];
    const runner = {
      calls,
      async run(command: string, request: { args: readonly string[]; cwd?: string }) {
        calls.push({ command, args: request.args, cwd: request.cwd });
        const base: CommandResult = { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false, cancelled: false, truncated: false };
        if (command === "git" && request.args.includes("rev-parse")) return { ...base, stdout: "head-fixed\n" };
        if (command === "git" && request.args.includes("status")) return { ...base, stdout: " M packages/ui/package.json\u0000" };
        if (command === "git" && request.args.includes("diff") && request.args.includes("--name-status")) return { ...base, stdout: "M\u0000packages/ui/package.json\u0000" };
        if (command === "git") return { ...base, stdout: "" };
        return { ...base, exitCode: 1, stdout: "", stderr: "src/bad.ts(1,1): error TS9999: nested lint diag\n" };
      },
    } as never;
    const { agentDir, cwd, host, ctx } = await harness(false, { projectTrusted: true, commandRunner: runner });
    await configure(agentDir, { features: { projectContext: true, staticAnalysis: true }, prompts: { enabled: false } });
    await mkdir(join(cwd, "packages", "ui"), { recursive: true });
    await writeFile(join(cwd, "packages", "ui", "package.json"), JSON.stringify({ name: "ui", scripts: { lint: "eslint ." } }), "utf8");
    await writeFile(join(cwd, "package-lock.json"), "{}", "utf8");
    (ctx as { isProjectTrusted: () => boolean }).isProjectTrusted = () => true;
    await start(host, ctx);
    const text = await emitPrompt(host, ctx);
    const npmCalls = calls.filter((c) => c.command === "npm");
    assert.ok(npmCalls.length >= 1, `nested lint must run: ${JSON.stringify(calls)}`);
    for (const call of npmCalls) {
      assert.ok(call.args.includes("lint"), JSON.stringify(call));
      assert.ok((call.cwd ?? "").endsWith(join("packages", "ui")), `lint must run in the package dir, not the root: ${JSON.stringify(call)} (workspace ${cwd})`);
    }
    assert.match(text, /TS9999/, text);
    assert.match(text, /packages\/ui\/package\.json/, `provenance names the nested manifest: ${text}`);
  });

  test("discovers lint in a clean nested package and runs it only there", async () => {
    const calls: Array<{ args: readonly string[]; cwd?: string }> = [];
    const clean = fakeRunner({ status: "" });
    const runner: CommandRunner = {
      async run(command, request) {
        if (command === "git") {
          if (request.args.includes("diff")) {
            return { ...(await clean.run(command, request)), stdout: "" };
          }
          return clean.run(command, request);
        }
        calls.push({ args: request.args, cwd: request.cwd });
        return {
          exitCode: 1, signal: null, stdout: "lint startup\n",
          stderr: "src/bad.ts(4,2): error TS9999: nested lint\n",
          durationMs: 1, timedOut: false, cancelled: false, truncated: false,
        };
      },
    };
    const { agentDir, cwd, host, ctx } = await harness(false, { projectTrusted: true, commandRunner: runner });
    await configure(agentDir, { features: { projectContext: true, staticAnalysis: true }, prompts: { enabled: false } });
    const packageDir = join(cwd, "packages", "ui");
    await mkdir(packageDir, { recursive: true });
    await writeFile(join(packageDir, "package.json"), '{"scripts":{"lint":"check"}}');
    await writeFile(join(cwd, "package-lock.json"), "{}");
    (ctx as { isProjectTrusted: () => boolean }).isProjectTrusted = () => true;
    await start(host, ctx);
    const text = await emitPrompt(host, ctx);
    assert.deepEqual(calls, [{ args: ["run", "lint"], cwd: packageDir }]);
    assert.match(text, /TS9999/);
  });

  test("does not silently report an uninspected ninth package script as absent", async () => {
    const runner = fakeRunner({ status: "", lintStderr: "a.ts(1,1): error TS9997: lint\n" });
    const { agentDir, cwd, host, ctx } = await harness(false, { projectTrusted: true, commandRunner: runner });
    await configure(agentDir, { features: { projectContext: true, staticAnalysis: true }, prompts: { enabled: false } });
    await writeFile(join(cwd, "package-lock.json"), "{}");
    for (let i = 1; i <= 9; i++) {
      const dir = join(cwd, `pkg${i}`);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "package.json"), JSON.stringify({ scripts: i === 9 ? { lint: "lint-fixture" } : {} }));
    }
    (ctx as { isProjectTrusted: () => boolean }).isProjectTrusted = () => true;
    await start(host, ctx);
    const text = await emitPrompt(host, ctx);
    const npm = runner.calls.filter(call => call.command === "npm");
    if (npm.length === 0) {
      assert.match(text, /(?:package|manifest)[^\n]*(?:incomplete|cap|limit)/i);
      assert.doesNotMatch(text, /no lint script in package\.json/);
    } else {
      assert.deepEqual(npm.map(call => call.args), [["run", "lint"]]);
      assert.match(text, /TS9997/);
    }
  });

  test("projectContext: incomplete nested-manifest walk never claims no lint script (blocker 1 production)", async () => {
    const runner = fakeRunner({ status: "" });
    const { agentDir, cwd, host, ctx } = await harness(false, { projectTrusted: true, commandRunner: runner });
    await configure(agentDir, { features: { projectContext: true, staticAnalysis: true }, prompts: { enabled: false } });
    await writeFile(join(cwd, "package.json"), JSON.stringify({ name: "demo" }), "utf8");
    await writeFile(join(cwd, "package-lock.json"), "{}", "utf8");
    const deep = join(cwd, "a/b/c/d/e/f/g");
    await mkdir(deep, { recursive: true });
    await writeFile(join(deep, "package.json"), JSON.stringify({ scripts: { lint: "eslint ." } }), "utf8");
    await writeFile(join(deep, "package-lock.json"), "{}", "utf8");
    (ctx as { isProjectTrusted: () => boolean }).isProjectTrusted = () => true;
    await start(host, ctx);
    const text = await emitPrompt(host, ctx);
    assert.match(text, /max-nested-manifest-depth:6/, text);
    assert.doesNotMatch(text, /no lint script in package\.json/, `incomplete walk must not claim lint absence: ${text}`);
    assert.match(text, /lint command: unknown[^\n]*incomplete/, text);
    assert.ok(!runner.calls.some((c) => c.command === "npm"), "undiscovered lint script must never run");
  });

  test("projectContext clean checkout: nested a/gradlew binds ./gradlew for a/build.gradle (blocker 2 production)", async () => {
    const runner = fakeRunner({ status: "" });
    const { agentDir, cwd, host, ctx } = await harness(false, { projectTrusted: true, commandRunner: runner });
    await configure(agentDir, { features: { projectContext: true }, prompts: { enabled: false } });
    await mkdir(join(cwd, "a"), { recursive: true });
    await writeFile(join(cwd, "a", "build.gradle"), "plugins {}\n", "utf8");
    await writeFile(join(cwd, "a", "gradlew"), "#!/bin/sh\n", "utf8");
    await start(host, ctx);
    const text = await emitPrompt(host, ctx);
    assert.match(text, /\.\/gradlew build/, text);
    assert.match(text, /\.\/gradlew test/, text);
    assert.match(text, /a\/gradlew/, `wrapper provenance named: ${text}`);
    assert.doesNotMatch(text, /Detected build command \(gradle[^)]*\): gradle build/, text);
  });

  test("projectContext: untrusted workspace docs are not injected as authoritative rules", async () => {
    const { agentDir, cwd, host, ctx } = await harness(false, { commandRunner: fakeRunner() });
    await configure(agentDir, { features: { projectContext: true }, prompts: { enabled: false } });
    await writeFile(join(cwd, "AGENTS.md"), "untrusted rule content\n", "utf8");
    await start(host, ctx);
    const prompt = await emitPrompt(host, ctx);
    assert.doesNotMatch(prompt, /untrusted rule content/);
    assert.match(prompt, /workspace is not trusted/);
  });

  test("memoryContext: title secrets never reach the prompt and whitespace-only output is omitted", async () => {
    const secretClient = {
      context: async () => [{ id: "1", title: "creds password=supersecretvalue", content: "ordinary note", project: "demo" }],
      search: async () => [],
      save: async () => ({ id: "w" }),
      update: async () => ({ id: "w" }),
      capabilities: () => ({ available: true, writesEnabled: false }),
    };
    const h1 = await harness(false, { memoryClient: secretClient as never });
    await configure(h1.agentDir, { features: { memoryContext: true }, prompts: { enabled: false } });
    await start(h1.host, h1.ctx);
    const text1 = await emitPrompt(h1.host, h1.ctx);
    assert.match(text1, /advisory/i);
    assert.ok(!text1.includes("supersecretvalue"), text1);

    const blankClient = {
      ...secretClient,
      context: async () => [{ id: "1", title: "Note", content: "  \n\t ", project: "demo" }],
    };
    const h2 = await harness(false, { memoryClient: blankClient as never });
    await configure(h2.agentDir, { features: { memoryContext: true }, prompts: { enabled: false } });
    await start(h2.host, h2.ctx);
    const text2 = await emitPrompt(h2.host, h2.ctx);
    assert.ok(!/advisory/i.test(text2), `whitespace-only memory must be omitted: ${text2}`);
    assert.equal(h2.diagnostics.at(-1)?.memory?.status, "omitted");
  });

  test("handoffContext: dirty mismatch re-retrieves fresh spans (sender spans withheld); cross-worktree rejected", async () => {
    const runner = fakeRunner({ status: " M src/app.py\u0000" });
    let bundle: ReturnType<typeof createHandoffBundle> | undefined;
    const { agentDir, cwd, host, ctx } = await harness(false, { commandRunner: runner, handoffBundle: () => bundle });
    await configure(agentDir, { features: { handoffContext: true }, prompts: { enabled: false } });
    await mkdir(join(cwd, "src"), { recursive: true });
    await writeFile(join(cwd, "src/app.py"), "def kept(): pass\ndef sender_v1(): pass\n", "utf8");
    bundle = createHandoffBundle({
      identity: { id: workspaceIdFor(cwd) },
      revision: { dirtyFingerprint: "sender-dirty-v1" },
      spans: [{ relativePath: "src/app.py", language: "python", tier: "textual-partial", contentHash: sha256Hex(new TextEncoder().encode("def kept(): pass\ndef sender_v1(): pass\n")), symbol: "kept", startLine: 1, endLine: 1 }],
    });
    await start(host, ctx);
    // Receiver worktree has since moved on: revision mismatch must re-retrieve.
    await writeFile(join(cwd, "src/app.py"), "def kept(): pass\ndef receiver_v2(): pass\n", "utf8");
    const text = await emitPrompt(host, ctx);
    assert.match(text, /re-retrieved/i, `mismatch re-retrieves instead of reusing sender spans: ${text}`);
    assert.match(text, /revision mismatch/, `a true revision mismatch keeps its wording: ${text}`);
    assert.match(text, /src\/app\.py/);
    assert.match(text, /textual-partial/, "labels preserved, never upgraded");
    assert.doesNotMatch(text, /verified worktree\+revision; labels preserved, never upgraded\)\n- src\/app\.py.*kept/);
    // Cross-worktree bundle: rejected outright, nothing delivered.
    bundle = createHandoffBundle({
      identity: { id: "some-other-worktree" },
      revision: { dirtyFingerprint: "sender-dirty-v1" },
      spans: [{ relativePath: "src/app.py", language: "python", tier: "textual-partial", symbol: "senderSym" }],
    });
    const rejected = await emitPrompt(host, ctx);
    assert.ok(!rejected.includes("senderSym") && !/Handoff/.test(rejected), `cross-worktree must deliver nothing: ${rejected}`);
  });

  test("hashless handoff re-retrieval does not claim a matching revision changed", async () => {
    const runner = fakeRunner({ status: "" });
    let bundle: ReturnType<typeof createHandoffBundle> | undefined;
    const { agentDir, cwd, host, ctx } = await harness(false, { commandRunner: runner, handoffBundle: () => bundle });
    await configure(agentDir, { features: { handoffContext: true }, prompts: { enabled: false } });
    await writeFile(join(cwd, "app.py"), "def kept(): pass\n");
    const { fingerprint } = await gitFingerprintDetailed(runner, { workspaceRoot: cwd });
    assert.ok(fingerprint);
    bundle = createHandoffBundle({
      identity: { id: workspaceIdFor(cwd) },
      revision: { dirtyFingerprint: fingerprint },
      spans: [{ relativePath: "app.py", symbol: "kept", startLine: 1, endLine: 1, language: "python", tier: "textual-partial" }],
    });
    await start(host, ctx);
    const text = await emitPrompt(host, ctx);
    assert.match(text, /Handoff \(re-retrieved/);
    assert.match(text, /app\.py:1-1 kept \(python, textual-partial\)/);
    assert.doesNotMatch(text, /revision mismatch/);
    assert.match(text, /could not be verified/, `hashless re-retrieval names its real reason: ${text}`);
  });

  test("T3: does not request a lint script from an untrusted workspace", async () => {
    const runner = fakeRunner({ status: "" });
    const { agentDir, cwd, host, ctx } = await harness(false, { commandRunner: runner });
    const dir = join(cwd, "apps", "ui");
    const manifest = JSON.stringify({ scripts: { lint: "node --version" } });
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "package.json"), manifest);
    await writeFile(join(dir, "package-lock.json"), "{}");
    await configure(agentDir, { features: { projectContext: true, staticAnalysis: true }, prompts: { enabled: false } });
    await start(host, ctx);
    await emitPrompt(host, ctx);
    assert.deepEqual(runner.calls.filter(({ command }) => command !== "git"), []);
    assert.equal(await readFile(join(dir, "package.json"), "utf8"), manifest);
  });

  test("T7: built-in reread withholds spans whose file resolves outside the workspace", async () => {
    const { symlink } = await import("node:fs/promises");
    let bundle: ReturnType<typeof createHandoffBundle> | undefined;
    const { agentDir, cwd, host, ctx } = await harness(false, { commandRunner: fakeRunner({ status: "" }), handoffBundle: () => bundle });
    const sibling = join(cwd, "..", "sibling.py");
    const bytes = "def sibling_marker(): pass\n";
    await writeFile(sibling, bytes);
    await symlink(sibling, join(cwd, "module.py"));
    bundle = createHandoffBundle({
      identity: { id: workspaceIdFor(cwd) },
      revision: { dirtyFingerprint: "sender-revision" },
      spans: [{ relativePath: "module.py", symbol: "sibling_marker", language: "python", tier: "textual-partial", startLine: 1, endLine: 1 }],
    });
    await configure(agentDir, { features: { handoffContext: true }, prompts: { enabled: false } });
    await start(host, ctx);
    assert.doesNotMatch(await emitPrompt(host, ctx), /sibling_marker/);
    assert.equal(await readFile(sibling, "utf8"), bytes);
  });

  test("handoffContext built-in reread: dirty Python edit deleting oldGo withholds the stale verified span", async () => {
    const runner = fakeRunner({ status: " M src/app.py\u0000" });
    let bundle: ReturnType<typeof createHandoffBundle> | undefined;
    const { agentDir, cwd, host, ctx } = await harness(false, { commandRunner: runner, handoffBundle: () => bundle });
    await configure(agentDir, { features: { handoffContext: true }, prompts: { enabled: false } });
    await mkdir(join(cwd, "src"), { recursive: true });
    await writeFile(join(cwd, "src/app.py"), "def oldGo():\n    return 1\n", "utf8");
    bundle = createHandoffBundle({
      identity: { id: workspaceIdFor(cwd) },
      revision: { dirtyFingerprint: "sender-dirty-v1" },
      spans: [{ relativePath: "src/app.py", language: "python", tier: "verified-syntax", contentHash: sha256Hex(new TextEncoder().encode("def oldGo():\n    return 1\n")), symbol: "oldGo", startLine: 1, endLine: 2 }],
    });
    await start(host, ctx);
    // Dirty receiver edit deletes oldGo; the built-in reread must not re-emit
    // the deleted symbol as verified — honest re-retrieve with nothing delivered.
    await writeFile(join(cwd, "src/app.py"), "def newGo():\n    return 2\n", "utf8");
    const text = await emitPrompt(host, ctx);
    assert.doesNotMatch(text, /oldGo/, `deleted symbol must never be re-emitted: ${text}`);
    assert.ok(!/Handoff/.test(text), `no handoff span may be delivered for a deleted symbol: ${text}`);
    // Cross-worktree rejection still holds on the same production path.
    bundle = createHandoffBundle({
      identity: { id: "some-other-worktree" },
      revision: { dirtyFingerprint: "sender-dirty-v1" },
      spans: [{ relativePath: "src/app.py", language: "python", tier: "verified-syntax", symbol: "oldGo", startLine: 1, endLine: 2 }],
    });
    const rejected = await emitPrompt(host, ctx);
    assert.ok(!/Handoff/.test(rejected) && !rejected.includes("oldGo"), `cross-worktree must deliver nothing: ${rejected}`);
  });

  test("projectContext T4: doc-search hits, resolved-rules hierarchy and textual change context join the bounded prompt", async () => {
    const runner = fakeRunner({ status: " M src/app.py\u0000" });
    const { agentDir, cwd, host, ctx } = await harness(false, { projectTrusted: true, commandRunner: runner });
    await configure(agentDir, { features: { projectContext: true }, prompts: { enabled: false } });
    await writeFile(join(cwd, "AGENTS.md"), "root rule for implement the task\n", "utf8");
    await mkdir(join(cwd, "docs"), { recursive: true });
    await writeFile(join(cwd, "docs", "guide.md"), "# Refresh tokens\n\nimplement the task: rotate refresh tokens before expiry so resumed sessions stay valid.\n", "utf8");
    await mkdir(join(cwd, "src"), { recursive: true });
    await writeFile(join(cwd, "src", "app.py"), "print(1)\n", "utf8");
    await start(host, ctx);
    const text = await emitPrompt(host, ctx);
    assert.match(text, /Project\/Change context additions/, text);
    assert.match(text, /Project docs search/, text);
    assert.match(text, /docs\/guide\.md/, text);
    assert.match(text, /Change context/, text);
    assert.match(text, /src\/app\.py/, text);
    assert.match(text, /Resolved project rules[^\n]*AGENTS\.md/, text);
    assert.equal(text.split("root rule for implement the task").length - 1, 1, `rule text must not be duplicated by the additions: ${text}`);
    assert.ok(text.length <= 8192, `prompt block stays within the project-rules cap: ${text.length}`);
    assert.equal(await emitPrompt(host, ctx), text, "second turn over the same fingerprint is deterministic");
  });

  test("projectContext off: prompts-on text carries no T4 additions, no discovered rules and no git calls", async () => {
    const runner = fakeRunner({ status: " M src/app.py\u0000" });
    const { agentDir, cwd, host, ctx } = await harness(false, { commandRunner: runner });
    await configure(agentDir, { prompts: { enabled: true } });
    await writeFile(join(cwd, "AGENTS.md"), "root rule for implement the task\n", "utf8");
    await mkdir(join(cwd, "docs"), { recursive: true });
    await writeFile(join(cwd, "docs", "guide.md"), "# Refresh tokens\n\nimplement the task: rotate refresh tokens before expiry.\n", "utf8");
    await start(host, ctx);
    const text = await emitPrompt(host, ctx);
    assert.doesNotMatch(text, /Project\/Change context additions|Project docs search/, text);
    assert.doesNotMatch(text, /root rule for implement the task/, text);
    assert.equal(runner.calls.filter((c) => c.command === "git").length, 0, JSON.stringify(runner.calls));
  });
});

describe("repositoryActivity production wiring", () => {
  async function startSession(host: Harness["host"], ctx: Record<string, unknown>): Promise<void> {
    await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
  }
  function activityTools(host: Harness["host"]) {
    return tools(host).filter((t) => t.name === "activity_search" || t.name === "activity_get");
  }

  test("gate off: no activity tools register and no runner/git call happens at session start or on the prompt path", async () => {
    const fake = createSampleGitRunner({});
    const { agentDir, host, ctx } = await harness(false, { commandRunner: fake.runner });
    await configure(agentDir, {});
    await startSession(host, ctx);
    assert.deepEqual(activityTools(host), []);
    assert.equal(fake.calls.length, 0, JSON.stringify(fake.calls));
  });

  test("gate on: both tools register and execute through the injected runner; a workdir outside the session root is denied without a runner call", async () => {
    const fake = createSampleGitRunner({});
    const { agentDir, cwd, host, ctx } = await harness(false, { commandRunner: fake.runner });
    await configure(agentDir, { features: { repositoryActivity: true } });
    await startSession(host, ctx);
    assert.deepEqual(activityTools(host).map((t) => t.name), ["activity_search", "activity_get"]);
    assert.equal(fake.calls.length, 0, "registration constructs no index and runs no git");
    const search = activityTools(host)[0];
    assert.ok(search);
    const outcome = await search.execute("call-1", { query: "refresh token", types: ["commit"], limit: 2 }, undefined, undefined, ctx);
    assert.equal(outcome["isError"], undefined, resultText(outcome).slice(0, 400));
    assert.match(resultText(outcome), /commit:/);
    assert.ok(fake.calls.length > 0 && fake.calls.every((c) => c.command === "git"), JSON.stringify(fake.calls));
    const callsAfterSearch = fake.calls.length;
    const denied = await search.execute(
      "call-2",
      { query: "refresh token", workdir: join(cwd, "..", "outside-activity") },
      undefined,
      undefined,
      ctx,
    );
    assert.equal(denied["isError"], true);
    assert.match(resultText(denied), /denied|outside the authorized scope/);
    assert.equal(fake.calls.length, callsAfterSearch, "a denied workdir never reaches the runner");
    // A reload that turns the gate off leaves the registered tools honest-unavailable, with no new runner calls.
    await configure(agentDir, {});
    await startSession(host, ctx);
    const afterOff = fake.calls.length;
    const unavailable = await search.execute("call-3", { query: "refresh token" }, undefined, undefined, ctx);
    assert.equal(unavailable["isError"], true);
    assert.match(resultText(unavailable), /unavailable/);
    assert.equal(fake.calls.length, afterOff);
  });

  test("host-injected structured provider and cutoff seams flow into the registered tools", async () => {
    const fake = createSampleGitRunner({});
    const structured: StructuredActivityProvider = {
      async search() {
        return {
          status: "ok" as const,
          items: [
            {
              id: "42",
              type: "issue" as const,
              title: "Refresh token rotation follow-up",
              body: "Rotate refresh tokens on use.",
              state: "open" as const,
              createdAt: "2024-06-01T00:00:00.000Z",
              updatedAt: "2024-06-02T00:00:00.000Z",
              labels: [],
              paths: [],
            },
          ],
        };
      },
      async get() {
        return {
          status: "ok" as const,
          item: {
            id: "42",
            type: "issue" as const,
            title: "Refresh token rotation follow-up",
            body: "Rotate refresh tokens on use.",
            state: "open" as const,
            createdAt: "2024-06-01T00:00:00.000Z",
            updatedAt: "2024-06-02T00:00:00.000Z",
            labels: [],
            paths: [],
          },
        };
      },
    };
    const { agentDir, host, ctx } = await harness(false, {
      commandRunner: fake.runner,
      activityStructuredProvider: structured,
      activityCutoff: { before: "2025-01-01T00:00:00.000Z" },
    });
    await configure(agentDir, { features: { repositoryActivity: true } });
    await startSession(host, ctx);
    const search = activityTools(host).find((t) => t.name === "activity_search");
    assert.ok(search);
    const outcome = await search.execute("call-1", { query: "refresh token" }, undefined, undefined, ctx);
    const text = resultText(outcome);
    assert.match(text, /issue:42/, text);
    assert.match(text, /host-adapter/, text);
    assert.match(text, /pre-task-cutoff-filtered/, text);
  });
});

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}
