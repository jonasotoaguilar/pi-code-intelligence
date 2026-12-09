import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, test } from "node:test";

import { registerCodeIntelligence } from "../../../lib/pi/index.ts";
import { PROMPT_SECTION_ID, type PromptDiagnostics } from "../../../lib/policy/compose.ts";
import { fixture } from "../output/support.ts";
import { createFakeHost, emit } from "./support.ts";

const roots: string[] = [];

interface Harness {
  agentDir: string;
  cwd: string;
  host: ReturnType<typeof createFakeHost>;
  notifications: string[];
  diagnostics: PromptDiagnostics[];
  ctx: Record<string, unknown>;
}

async function harness(): Promise<Harness> {
  const root = await mkdtemp(join(tmpdir(), "pi-ci-wiring-"));
  roots.push(root);
  const agentDir = join(root, "agent");
  const cwd = join(root, "project");
  await mkdir(cwd, { recursive: true });
  const host = createFakeHost();
  // The host exposes the active tool set; the fake adds it here so prompt tests can read it.
  (host.pi as unknown as { getActiveTools: () => string[] }).getActiveTools = () => [
    "read",
    "grep",
    "bash",
    "edit",
    "write",
    "explore",
    "recall",
  ];
  const notifications: string[] = [];
  const diagnostics: PromptDiagnostics[] = [];
  registerCodeIntelligence(host.pi as never, {
    agentDir: () => agentDir,
    onPromptDiagnostics: (value) => diagnostics.push(value),
  });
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
  await writeFile(path, JSON.stringify({ features: { recall: true, outputShaping: true } }), "utf8");
}

async function enableExplore(agentDir: string): Promise<void> {
  const path = join(agentDir, "code-intelligence", "config.json");
  await mkdir(join(agentDir, "code-intelligence"), { recursive: true });
  await writeFile(path, JSON.stringify({ features: { explore: true } }), "utf8");
}

/** Writes one user configuration layer, the way the host would find it under its agent home. */
async function configure(agentDir: string, layer: unknown): Promise<void> {
  const path = join(agentDir, "code-intelligence", "config.json");
  await mkdir(join(agentDir, "code-intelligence"), { recursive: true });
  await writeFile(path, JSON.stringify(layer), "utf8");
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

describe("extension wiring", () => {
  test("registers the doctor command, both session events and one result hook", async () => {
    const { host } = await harness();
    assert.deepEqual(host.commands, ["code-intelligence"]);
    assert.equal(host.handlers.get("session_start")?.length, 1);
    assert.equal(host.handlers.get("session_shutdown")?.length, 1);
    assert.equal(host.handlers.get("tool_result")?.length, 1);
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

  const openingCombinations: Array<{
    name: string;
    features: Record<string, boolean>;
    tools: string[];
    recall: boolean;
  }> = [
    { name: "explore only", features: { explore: true }, tools: ["explore"], recall: false },
    { name: "outputShaping only", features: { outputShaping: true }, tools: [], recall: false },
    { name: "recall only", features: { recall: true }, tools: ["recall"], recall: true },
    {
      name: "all three",
      features: { explore: true, recall: true, outputShaping: true },
      tools: ["explore", "recall"],
      recall: true,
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
      assert.equal(await storedBlobCount(agentDir), combination.recall ? 1 : 0);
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
});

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
