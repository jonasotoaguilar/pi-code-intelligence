import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { after, describe, test } from "node:test";

import { registerCodeIntelligence, structuralProviders } from "../../../lib/pi/index.ts";
import { resolveConfig } from "../../../contracts/config.ts";
import { CODEGRAPH_STORE_ENV } from "../../../lib/workspace/codegraph-store.ts";
import type { CodegraphProxyTransport } from "../../../lib/providers/codegraph-mcp-client.ts";
import { LATEST_SCHEMA_VERSION } from "../../../lib/storage/sqlite/migrations.ts";
import { PROMPT_SECTION_ID } from "../../../lib/policy/compose.ts";
import type { PromptHookDiagnostics } from "../../../lib/pi/prompts/index.ts";
import type { CieIndexManager } from "../../../lib/code-intelligence/indexer.ts";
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

async function harness(baseline = false): Promise<Harness> {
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
      isProjectTrusted: () => false,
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

  test("search initializes a missing index on the safe session root (bounded) and falls back honestly when init fails", async () => {
    const { agentDir, cwd, host, ctx } = await harness(true);
    // Explicit codegraph pin: this test proves CodeGraph index maintenance, which the CIE
    // default (fallback on terminal outcomes only) must not trigger on a `.txt` answer path.
    await mkdir(join(agentDir, "code-intelligence"), { recursive: true });
    await writeFile(join(agentDir, "code-intelligence", "config.json"), JSON.stringify({ providers: { structural: "codegraph" } }), "utf8");
    const random = await mkdtemp(join(tmpdir(), "pi-ci-search-bin-"));
    roots.push(random);
    const calls = join(random, "calls.log");
    const binary = join(random, "codegraph");
    await writeFile(
      binary,
      `#!/bin/sh\nprintf '%s\\n' "$*" >> '${calls}'\nif [ "$1" = "status" ]; then\n  printf '{"initialized":false,"version":"1.6.7","projectPath":"%s","lastIndexed":null}\\n' "$3"\n  exit 0\nfi\nexit 1\n`,
      { mode: 0o755 },
    );
    const previousPath = process.env["PATH"];
    const previousStoreEnv = process.env[CODEGRAPH_STORE_ENV];
    process.env["PATH"] = `${random}:${previousPath ?? ""}`;
    process.env[CODEGRAPH_STORE_ENV] = join(random, "store");
    try {
      await writeFile(join(cwd, "seed.txt"), "refreshSession\n", "utf8");
      await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
      const tool = tools(host).find((candidate) => candidate.name === "search");
      assert.ok(tool, "the search tool was registered");
      const outcome = await tool.execute("call-1", { query: "refreshSession" }, undefined, undefined, ctx);
      // Owner contract (always initialized): on the safe session root the search call
      // makes one bounded init attempt under the lease/store lock. This fake CLI
      // refuses it, so the call falls back to text instead of failing — never stale.
      assert.notEqual(outcome["isError"], true, "a refused init falls back instead of failing the call");
      const log = await readFile(calls, "utf8");
      assert.match(log, /^status /m, "the provider inspected the unindexed workspace");
      assert.equal((log.match(/^init /gm) ?? []).length, 1, "exactly one bounded init attempt for the safe session root");
      const entries = await readdir(cwd);
      assert.ok(entries.includes(".codegraph"), "the guarded init bound the managed index link before running the CLI");
    } finally {
      if (previousPath === undefined) delete process.env["PATH"];
      else process.env["PATH"] = previousPath;
      if (previousStoreEnv === undefined) delete process.env[CODEGRAPH_STORE_ENV];
      else process.env[CODEGRAPH_STORE_ENV] = previousStoreEnv;
    }
  });

  test("search on an initialized reindex-recommended index performs no maintenance and answers with a truthful limit", async () => {
    const { agentDir, cwd, host, ctx } = await harness(true);
    // Explicit codegraph pin: proves the CodeGraph provider's search maintenance contract.
    await mkdir(join(agentDir, "code-intelligence"), { recursive: true });
    await writeFile(join(agentDir, "code-intelligence", "config.json"), JSON.stringify({ providers: { structural: "codegraph" } }), "utf8");
    const random = await mkdtemp(join(tmpdir(), "pi-ci-search-reindex-bin-"));
    roots.push(random);
    const calls = join(random, "calls.log");
    const binary = join(random, "codegraph");
    const queryNode =
      '[{"node":{"id":"function:refreshSession","kind":"function","name":"refreshSession","qualifiedName":"refreshSession","filePath":"seed.txt","language":"typescript","startLine":1,"endLine":1,"startColumn":1,"endColumn":16,"signature":"(): void","isExported":true},"score":1}]';
    await writeFile(
      binary,
      `#!/bin/sh\nprintf '%s\\n' "$*" >> '${calls}'\ncase "$1" in\n  status) printf '{"initialized":true,"version":"1.6.7","projectPath":"%s","lastIndexed":"2026-01-01T00:00:00.000Z","fileCount":1,"nodeCount":1,"edgeCount":0,"languages":["typescript"],"pendingChanges":{"added":0,"modified":0,"removed":0},"rebuildInProgress":false,"index":{"builtWithVersion":"1.6.5","state":"complete","reindexRecommended":true,"filesWithParseErrors":0,"filesNeedingReindex":0}}\\n' "$3" ;;\n  query) printf '%s\\n' '${queryNode}' ;;\n  init|sync|index) printf 'MUTATED' >> "$PWD/.codegraph/codegraph.db"; printf 'MUTATED' >> "$PWD/.codegraph/codegraph.db-wal"; printf 'MUTATED' >> "$PWD/.codegraph/codegraph.db-shm" ;;\n  *) exit 1 ;;\nesac\n`,
      { mode: 0o755 },
    );
    const previousPath = process.env["PATH"];
    process.env["PATH"] = `${random}:${previousPath ?? ""}`;
    try {
      await mkdir(join(cwd, ".codegraph"), { recursive: true });
      const indexFiles = {
        db: join(cwd, ".codegraph", "codegraph.db"),
        wal: join(cwd, ".codegraph", "codegraph.db-wal"),
        shm: join(cwd, ".codegraph", "codegraph.db-shm"),
      };
      await writeFile(indexFiles.db, "OLD-DB", "utf8");
      await writeFile(indexFiles.wal, "OLD-WAL", "utf8");
      await writeFile(indexFiles.shm, "OLD-SHM", "utf8");
      await writeFile(join(cwd, "seed.txt"), "refreshSession\n", "utf8");
      await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
      const tool = tools(host).find((candidate) => candidate.name === "search");
      assert.ok(tool, "the search tool was registered");
      const outcome = await tool.execute("call-1", { query: "refreshSession" }, undefined, undefined, ctx);
      assert.notEqual(outcome["isError"], true, "a stale index degrades the answer instead of failing the call");
      const log = await readFile(calls, "utf8");
      assert.match(log, /^status /m, "the provider inspected the initialized workspace");
      assert.doesNotMatch(log, /^(init|sync|index) /m, "search must not maintain an existing index inside the call");
      assert.equal(await readFile(indexFiles.db, "utf8"), "OLD-DB", "the database bytes are unchanged");
      assert.equal(await readFile(indexFiles.wal, "utf8"), "OLD-WAL", "the WAL bytes are unchanged");
      assert.equal(await readFile(indexFiles.shm, "utf8"), "OLD-SHM", "the SHM bytes are unchanged");
      const indexEntries = await readdir(join(cwd, ".codegraph"));
      assert.ok(
        !indexEntries.some((name) => name.startsWith("rebuild-backup-")),
        "no rebuild backup was created",
      );
      const structured = outcome["structuredContent"] as { coverage: { limits: string[] } };
      assert.ok(
        structured.coverage.limits.includes("reindex-recommended"),
        `the truthful limit is reported: ${JSON.stringify(structured.coverage.limits)}`,
      );
      const text = (outcome["content"] as Array<{ text?: unknown }>).map((block) => String(block.text ?? "")).join("\n");
      assert.match(text, /refreshSession/, "the limited structural evidence still answers");
    } finally {
      if (previousPath === undefined) delete process.env["PATH"];
      else process.env["PATH"] = previousPath;
    }
  });

  test("explore on an initialized reindex-recommended index still rebuilds it", async () => {
    const { agentDir, cwd, host, ctx } = await harness();
    // Explicit codegraph pin (explore on): proves explore's bounded CodeGraph rebuild path.
    await configure(agentDir, { providers: { structural: "codegraph" }, features: { explore: true } });
    const random = await mkdtemp(join(tmpdir(), "pi-ci-explore-reindex-bin-"));
    roots.push(random);
    const calls = join(random, "calls.log");
    const rebuilt = join(random, "rebuilt");
    const binary = join(random, "codegraph");
    const queryNode =
      '[{"node":{"id":"function:refreshSession","kind":"function","name":"refreshSession","qualifiedName":"refreshSession","filePath":"seed.txt","language":"typescript","startLine":1,"endLine":1,"startColumn":1,"endColumn":16,"signature":"(): void","isExported":true},"score":1}]';
    await writeFile(
      binary,
      `#!/bin/sh\nprintf '%s\\n' "$*" >> '${calls}'\ncase "$1" in\n  status) if [ -e '${rebuilt}' ]; then rec=false; else rec=true; fi; printf '{"initialized":true,"version":"1.6.7","projectPath":"%s","lastIndexed":"2026-01-01T00:00:00.000Z","fileCount":1,"nodeCount":1,"edgeCount":0,"languages":["typescript"],"pendingChanges":{"added":0,"modified":0,"removed":0},"rebuildInProgress":false,"index":{"builtWithVersion":"1.6.5","state":"complete","reindexRecommended":%s,"filesWithParseErrors":0,"filesNeedingReindex":0}}\\n' "$3" "$rec" ;;\n  query) printf '%s\\n' '${queryNode}' ;;\n  index) printf 'REBUILT' >> "$PWD/.codegraph/codegraph.db"; : > '${rebuilt}' ;;\n  *) exit 1 ;;\nesac\n`,
      { mode: 0o755 },
    );
    const previousPath = process.env["PATH"];
    process.env["PATH"] = `${random}:${previousPath ?? ""}`;
    try {
      await mkdir(join(cwd, ".codegraph"), { recursive: true });
      const db = join(cwd, ".codegraph", "codegraph.db");
      await writeFile(db, "OLD-DB", "utf8");
      await writeFile(join(cwd, "seed.txt"), "refreshSession\n", "utf8");
      await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
      const tool = tools(host).find((candidate) => candidate.name === "explore");
      assert.ok(tool, "the explore tool was registered");
      const outcome = await tool.execute("call-1", { query: "refreshSession" }, undefined, undefined, ctx);
      assert.notEqual(outcome["isError"], true, "explore answers after rebuilding");
      const log = await readFile(calls, "utf8");
      assert.match(log, /^index /m, "explore keeps its bounded maintenance rebuild");
      assert.equal(await readFile(db, "utf8"), "OLD-DBREBUILT", "the rebuild ran in place");
      const structured = outcome["structuredContent"] as { coverage: { limits: string[] } };
      assert.ok(
        !structured.coverage.limits.includes("reindex-recommended"),
        `a rebuilt index no longer reports the limit: ${JSON.stringify(structured.coverage.limits)}`,
      );
    } finally {
      if (previousPath === undefined) delete process.env["PATH"];
      else process.env["PATH"] = previousPath;
    }
  });

  test("a read symbol on an initialized reindex-recommended index keeps its previous maintenance", async () => {
    const { agentDir, cwd, host, ctx } = await harness(true);
    // Explicit codegraph pin: proves the read-symbol CodeGraph maintenance path directly,
    // instead of reaching it only through CIE's terminal-outcome fallback.
    await mkdir(join(agentDir, "code-intelligence"), { recursive: true });
    await writeFile(join(agentDir, "code-intelligence", "config.json"), JSON.stringify({ providers: { structural: "codegraph" } }), "utf8");
    const random = await mkdtemp(join(tmpdir(), "pi-ci-read-reindex-bin-"));
    roots.push(random);
    const calls = join(random, "calls.log");
    const rebuilt = join(random, "rebuilt");
    const binary = join(random, "codegraph");
    const queryNode =
      '[{"node":{"id":"function:refreshSession","kind":"function","name":"refreshSession","qualifiedName":"refreshSession","filePath":"seed.txt","language":"typescript","startLine":1,"endLine":1,"startColumn":1,"endColumn":16,"signature":"(): void","isExported":true},"score":1}]';
    await writeFile(
      binary,
      `#!/bin/sh\nprintf '%s\\n' "$*" >> '${calls}'\ncase "$1" in\n  status) if [ -e '${rebuilt}' ]; then rec=false; else rec=true; fi; printf '{"initialized":true,"version":"1.6.7","projectPath":"%s","lastIndexed":"2026-01-01T00:00:00.000Z","fileCount":1,"nodeCount":1,"edgeCount":0,"languages":["typescript"],"pendingChanges":{"added":0,"modified":0,"removed":0},"rebuildInProgress":false,"index":{"builtWithVersion":"1.6.5","state":"complete","reindexRecommended":%s,"filesWithParseErrors":0,"filesNeedingReindex":0}}\\n' "$3" "$rec" ;;\n  query) printf '%s\\n' '${queryNode}' ;;\n  index) printf 'REBUILT' >> "$PWD/.codegraph/codegraph.db"; : > '${rebuilt}' ;;\n  *) exit 1 ;;\nesac\n`,
      { mode: 0o755 },
    );
    const previousPath = process.env["PATH"];
    process.env["PATH"] = `${random}:${previousPath ?? ""}`;
    try {
      await mkdir(join(cwd, ".codegraph"), { recursive: true });
      const db = join(cwd, ".codegraph", "codegraph.db");
      await writeFile(db, "OLD-DB", "utf8");
      await writeFile(join(cwd, "seed.txt"), "refreshSession\n", "utf8");
      await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
      const tool = tools(host).find((candidate) => candidate.name === "read");
      assert.ok(tool, "the read replacement was registered");
      const outcome = await tool.execute(
        "call-1",
        { path: "seed.txt", symbol: "refreshSession" },
        undefined,
        undefined,
        ctx,
      );
      assert.notEqual(outcome["isError"], true, "the symbol read resolves after the previous maintenance");
      const log = await readFile(calls, "utf8");
      assert.match(log, /^index /m, "only search is read-only; the read symbol keeps rebuilding a stale index");
      assert.equal(await readFile(db, "utf8"), "OLD-DBREBUILT", "the rebuild ran in place");
    } finally {
      if (previousPath === undefined) delete process.env["PATH"];
      else process.env["PATH"] = previousPath;
    }
  });

  test("structuralProviders selects cie/codegraph/none by config, spawning nothing", async () => {
    const stateFor = (structural: "cie" | "codegraph" | "none") =>
      ({
        config: resolveConfig({ projectTrusted: true, global: { providers: { structural } } }).config,
      }) as unknown as Parameters<typeof structuralProviders>[0];
    const cie = structuralProviders(stateFor("cie"));
    assert.ok(cie, "providers.structural=cie composes a provider");
    // The CIE primary declares exactly its JS/TS languages before any probe or spawn;
    // the CodeGraph provider declares none until a status probe observes an index.
    assert.deepEqual([...cie.capabilities().languages].sort(), ["javascript", "typescript"]);
    assert.equal(cie.capabilities().consistentSnapshot, false);
    assert.equal(cie.providerName, "cie", "the cie composition reports itself as cie, not codegraph");
    assert.equal(cie.fallbackProviderName, "codegraph", "the cie composition wires its fallback label");
    await cie.close();
    const codegraph = structuralProviders(stateFor("codegraph"));
    assert.ok(codegraph, "explicit codegraph composition unchanged");
    assert.equal(codegraph.providerName, "codegraph");
    assert.equal(codegraph.fallbackProviderName, undefined);
    assert.deepEqual([...codegraph.capabilities().languages], []);
    await codegraph.close();
    assert.equal(structuralProviders(stateFor("none")), undefined, "none composes no structural provider");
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

  test("codegraph and none compositions create no CIE manager or store", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-ci-cie-none-"));
    roots.push(root);
    const storePath = join(root, "cie-index.db");
    const previousCieStore = process.env["PI_CIE_INDEX_STORE"];
    process.env["PI_CIE_INDEX_STORE"] = storePath;
    type SeamState = Parameters<typeof structuralProviders>[0] & { cieIndexManager?: CieIndexManager };
    const stateFor = (structural: "codegraph" | "none"): SeamState =>
      ({
        config: resolveConfig({ projectTrusted: true, global: { providers: { structural } } }).config,
        cwd: root,
      }) as unknown as SeamState;
    try {
      const codegraphState = stateFor("codegraph");
      const codegraph = structuralProviders(codegraphState);
      assert.ok(codegraph);
      assert.deepEqual([...codegraph.capabilities().languages], [], "codegraph composition unchanged");
      assert.equal(codegraphState.cieIndexManager, undefined, "no CIE manager for the codegraph branch");
      await codegraph.close();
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

describe("codegraph keeper wiring (T1)", () => {
  test("first touched resolution attaches one fake proxy for the session root; shutdown closes only that child", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-ci-keeper-"));
    roots.push(root);
    const cwd = join(root, "project");
    await mkdir(join(cwd, ".codegraph"), { recursive: true });
    await writeFile(join(cwd, "seed.ts"), "export const keeperSeed = 1;\n", "utf8");
    const binDir = join(root, "bin");
    await mkdir(binDir, { recursive: true });
    await writeFile(
      join(binDir, "codegraph"),
      `#!/bin/sh
if [ "$1" = "status" ]; then
  printf '{"initialized":true,"version":"1.6.7","projectPath":"%s","lastIndexed":"2026-01-01T00:00:00.000Z","fileCount":1,"nodeCount":1,"edgeCount":0,"languages":["typescript"],"pendingChanges":{"added":0,"modified":0,"removed":0},"rebuildInProgress":false,"index":{"builtWithVersion":"1.6.7","state":"complete","reindexRecommended":false,"filesWithParseErrors":0}}\n' "$3"
  exit 0
fi
exit 1
`,
      { mode: 0o755 },
    );
    const transports: Array<CodegraphProxyTransport & { closeCalls: number }> = [];
    let nextPid = 60_000;
    const spawner = (_request: { root: string; binary: string }): CodegraphProxyTransport => {
      const lines: string[] = [];
      const lineCallbacks: Array<(line: string) => void> = [];
      const exitCallbacks: Array<(code: number | null) => void> = [];
      const transport = {
        pid: nextPid++,
        lines,
        closeCalls: 0,
        exited: false,
        write(line: string): void {
          lines.push(line);
          const message = JSON.parse(line) as { id?: number; method?: string };
          if (message.method === "ping") {
            queueMicrotask(() => {
              const reply = JSON.stringify({ jsonrpc: "2.0", id: message.id, result: {} });
              for (const cb of lineCallbacks) cb(reply);
            });
          }
          if (message.method === "initialize") {
            queueMicrotask(() => {
              const reply = JSON.stringify({
                jsonrpc: "2.0",
                id: message.id,
                result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "codegraph", version: "1.6.7" } },
              });
              for (const cb of lineCallbacks) cb(reply);
            });
          }
        },
        onLine(cb: (line: string) => void): void { lineCallbacks.push(cb); },
        onExit(cb: (code: number | null) => void): void { exitCallbacks.push(cb); },
        async close(_graceMs: number): Promise<void> {
          transport.closeCalls += 1;
          transport.exited = true;
          for (const cb of exitCallbacks) cb(0);
        },
      };
      transports.push(transport);
      return transport;
    };
    const agentDir = join(root, "agent");
    await mkdir(join(agentDir, "code-intelligence"), { recursive: true });
    // Explicit codegraph pin: the keeper pre-warm is codegraph-only by design (under the CIE
    // default no `.codegraph` daemon is touched), while shipped defaults keep search on.
    await writeFile(
      join(agentDir, "code-intelligence", "config.json"),
      JSON.stringify({ providers: { structural: "codegraph" } }),
      "utf8",
    );
    const host = createFakeHost();
    (host.pi as unknown as { getActiveTools: () => string[] }).getActiveTools = () => ["read", "grep", "bash", "edit", "write", "find", "ls", "explore", "search", "recall", "rewrite"];
    const previousPath = process.env["PATH"];
    process.env["PATH"] = `${binDir}:${previousPath ?? ""}`;
    try {
      registerCodeIntelligence(host.pi as never, { agentDir: () => agentDir, codegraphKeeperSpawner: spawner });
      const ctx = {
        cwd,
        model: { provider: "example", id: "model-default" },
        sessionManager: { getSessionId: () => "session-keeper", getLeafId: () => "leaf-1" },
        isProjectTrusted: () => false,
        ui: { notify: () => undefined },
      };
      await emit(host, "session_start", { type: "session_start", reason: "startup" }, ctx);
      assert.equal(transports.length, 0, "session_start alone spawns nothing and probes no CLI");
      const tool = (host.tools as unknown as Array<{ name: string; execute: Function }>).find((c) => c.name === "search");
      assert.ok(tool, "the search tool was registered");
      await tool.execute("call-1", { query: "keeperSeed" }, undefined, undefined, ctx);
      // The touched resolution attaches exactly one proxy for the session root.
      const deadline = Date.now() + 5_000;
      while (transports.length === 0 && Date.now() < deadline) {
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 10));
      }
      assert.equal(transports.length, 1, "session_start attached one keeper proxy");
      await emit(host, "session_shutdown", { type: "session_shutdown" }, ctx);
      assert.equal(transports[0]?.closeCalls, 1, "shutdown closed only this session's proxy child");
    } finally {
      if (previousPath === undefined) delete process.env["PATH"];
      else process.env["PATH"] = previousPath;
    }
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

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}
