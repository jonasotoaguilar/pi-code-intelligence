import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";

import { registerCodeIntelligence } from "../../../lib/pi/index.ts";
import { createEditReplacementTool, type EditReplacementInput } from "../../../lib/pi/tools/edit.ts";
import { createFakeHost, emit, type FakeHost } from "./support.ts";

const roots: string[] = [];

after(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
});

interface Harness {
  root: string;
  agentDir: string;
  cwd: string;
  host: FakeHost;
  ctx: Record<string, unknown>;
  config: (layer: unknown) => void;
}

function harness(options: { config?: unknown; setup?: (cwd: string) => void } = {}): Harness {
  const root = mkdtempSync(join(tmpdir(), "pi-ci-autotest-"));
  roots.push(root);
  const agentDir = join(root, "agent");
  const cwd = join(root, "project");
  mkdirSync(cwd, { recursive: true });
  options.setup?.(cwd);
  if (options.config !== undefined) {
    mkdirSync(join(agentDir, "code-intelligence"), { recursive: true });
    writeFileSync(join(agentDir, "code-intelligence", "config.json"), JSON.stringify(options.config), "utf8");
  }
  const host = createFakeHost();
  (host.pi as unknown as { getActiveTools: () => string[] }).getActiveTools = () => [
    "read",
    "grep",
    "bash",
    "edit",
    "write",
    "test_evidence",
  ];
  return {
    root,
    agentDir,
    cwd,
    host,
    ctx: {
      cwd,
      model: { provider: "example", id: "model-default" },
      sessionManager: { getSessionId: () => "session-autotest", getLeafId: () => "leaf-1" },
      isProjectTrusted: () => true,
    },
    config: (layer: unknown) => {
      mkdirSync(join(agentDir, "code-intelligence"), { recursive: true });
      writeFileSync(join(agentDir, "code-intelligence", "config.json"), JSON.stringify(layer), "utf8");
    },
  };
}

function writeNodeFixture(root: string): void {
  const write = (path: string, content: string): void => {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), content, "utf8");
  };
  write("package.json", JSON.stringify({ name: "wiring-demo", scripts: { test: "node --test" } }));
  write("src/math.mjs", "export function add(a, b) {\n  return a + b;\n}\n");
  write(
    "tests/math.test.mjs",
    `import test from "node:test";
import assert from "node:assert/strict";
import { add } from "../src/math.mjs";
test("adds", () => { assert.equal(add(1, 2), 3); });
`,
  );
}

function textOf(result: Record<string, unknown> | undefined): string {
  const content = result?.["content"];
  if (!Array.isArray(content)) return "";
  return content.map((block) => String((block as { text?: unknown }).text ?? "")).join("\n");
}

interface RegisteredTool {
  name: string;
  execute: (id: string, params: unknown, signal: unknown, onUpdate: unknown, ctx: unknown) => Promise<Record<string, unknown>>;
}

const tools = (host: FakeHost) => host.tools as unknown as RegisteredTool[];

describe("auto-test composition wiring", () => {
  test("feature off registers no auto-test hook or tool and leaves write results untouched", async () => {
    const h = harness({ setup: writeNodeFixture });
    registerCodeIntelligence(h.host.pi as never, { agentDir: () => h.agentDir });
    assert.equal(h.host.handlers.get("tool_result")?.length, 3);
    await emit(h.host, "session_start", { type: "session_start", reason: "startup" }, h.ctx);
    assert.equal(h.host.handlers.get("tool_result")?.length, 3);
    assert.equal(tools(h.host).some((tool) => tool.name === "test_evidence"), false);

    const event = {
      type: "tool_result",
      toolName: "write",
      toolCallId: "write-1",
      input: { path: "src/math.mjs", content: "x" },
      content: [{ type: "text", text: "Wrote src/math.mjs" }],
      details: { path: "src/math.mjs", changed: true },
      structuredContent: { written: true },
      isError: false,
    };
    const before = JSON.stringify(event);
    assert.equal(await emit(h.host, "tool_result", event, h.ctx), undefined);
    assert.equal(JSON.stringify(event), before);
    const { existsSync } = await import("node:fs");
    assert.equal(existsSync(join(h.agentDir, "code-intelligence", "autotest")), false);
    await emit(h.host, "session_shutdown", { type: "session_shutdown", reason: "quit" }, h.ctx);
  });

  test("with autoTest on the write observer appends a summary and test_evidence retrieves the detail", async () => {
    const h = harness({ config: { features: { autoTest: true } }, setup: writeNodeFixture });
    registerCodeIntelligence(h.host.pi as never, { agentDir: () => h.agentDir });
    await emit(h.host, "session_start", { type: "session_start", reason: "startup" }, h.ctx);
    assert.equal(h.host.handlers.get("tool_result")?.length, 4);
    assert.equal(tools(h.host).filter((tool) => tool.name === "test_evidence").length, 1);

    const event = {
      type: "tool_result",
      toolName: "write",
      toolCallId: "write-1",
      input: { path: "src/math.mjs", content: "export function add(a, b) { return a + b + 0; }\n" },
      content: [{ type: "text", text: "Wrote src/math.mjs" }],
      details: { path: "src/math.mjs", changed: true },
      structuredContent: { written: true, bytes: 44 },
      isError: false,
    };
    // The write already happened in the fixture before the hook ran.
    writeNodeFixture(h.cwd);
    const patch = (await emit(h.host, "tool_result", event, h.ctx)) as Record<string, unknown>;
    assert.ok(patch, "write hook returns a summary patch");
    assert.equal(patch["structuredContent"], event.structuredContent);
    assert.equal(patch["details"], event.details);
    const summaryText = textOf(patch);
    assert.match(summaryText, /Transitive tests 1\/1 PASSED, detail in AT-[1-9][0-9]*/);
    const ref = /detail in (AT-[1-9][0-9]*)/.exec(summaryText)?.[1];
    assert.ok(ref);

    const retrieval = tools(h.host).find((tool) => tool.name === "test_evidence");
    assert.ok(retrieval);
    const detail = await retrieval.execute("evidence-1", { ref }, undefined, undefined, h.ctx);
    const detailText = textOf(detail);
    assert.match(detailText, new RegExp(`^Test evidence: ${ref}$`, "m"));
    assert.match(detailText, /TAP version 13/);
    assert.match(detailText, /adds/);
    assert.equal(detail["isError"], undefined);
    await emit(h.host, "session_shutdown", { type: "session_shutdown", reason: "quit" }, h.ctx);
  });

  test("feature off keeps the owned edit result byte-identical while feature on appends a summary", async () => {
    const previousQuiet = process.env["GENTLE_PI_QUIET_TOOLS"];
    process.env["GENTLE_PI_QUIET_TOOLS"] = "0";
    try {
      const config = (autoTest: boolean) => ({
        integration: { mode: "replacement", replaceTools: ["edit"] },
        features: { autoTest },
      });
      const off = harness({ config: config(false), setup: writeNodeFixture });
      registerCodeIntelligence(off.host.pi as never, { agentDir: () => off.agentDir });
      await emit(off.host, "session_start", { type: "session_start", reason: "startup" }, off.ctx);
      const offEdit = tools(off.host).find((tool) => tool.name === "edit");
      assert.ok(offEdit);
      const params: EditReplacementInput = {
        path: "src/math.mjs",
        edits: [{ oldText: "return a + b;", newText: "return a + b + 0;" }],
      };
      const offResult = await offEdit.execute("edit-off", params, undefined, undefined, { cwd: off.cwd });
      writeNodeFixture(off.cwd);
      const nativeResult = await (createEditReplacementTool({}) as unknown as RegisteredTool).execute(
        "edit-off",
        params,
        undefined,
        undefined,
        { cwd: off.cwd },
      );
      assert.deepEqual(offResult, nativeResult);
      assert.doesNotMatch(textOf(offResult), /Transitive tests|Test changed/);
      await emit(off.host, "session_shutdown", { type: "session_shutdown", reason: "quit" }, off.ctx);

      const on = harness({ config: config(true), setup: writeNodeFixture });
      registerCodeIntelligence(on.host.pi as never, { agentDir: () => on.agentDir });
      await emit(on.host, "session_start", { type: "session_start", reason: "startup" }, on.ctx);
      const onEdit = tools(on.host).find((tool) => tool.name === "edit");
      assert.ok(onEdit);
      const onResult = await onEdit.execute(
        "edit-on",
        {
          path: "src/math.mjs",
          edits: [{ oldText: "return a + b;", newText: "return a + b + 0;" }],
        },
        undefined,
        undefined,
        { cwd: on.cwd },
      );
      assert.equal(textOf(onResult).split("\n")[0], "Successfully replaced 1 block(s) in src/math.mjs.");
      assert.match(textOf(onResult), /Transitive tests 1\/1 PASSED, detail in AT-[1-9][0-9]*/);
      await emit(on.host, "session_shutdown", { type: "session_shutdown", reason: "quit" }, on.ctx);
    } finally {
      if (previousQuiet === undefined) delete process.env["GENTLE_PI_QUIET_TOOLS"];
      else process.env["GENTLE_PI_QUIET_TOOLS"] = previousQuiet;
    }
  });

  test("noRerunGuidance registers only with autoTest enabled and emits fixed section bytes", async () => {
    const expected =
      "When the auto-test summary reports the tests for edited files, do not re-run the same tests unless the summary is FAILED or scope changed.";
    const event = () => ({
      type: "before_agent_start",
      messageType: "user",
      prompt: "implement the task",
      systemPromptOptions: {
        selectedTools: ["read", "grep", "bash", "edit", "write", "test_evidence"],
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
    });

    const off = harness({
      config: { autotest: { noRerunGuidance: true } },
      setup: writeNodeFixture,
    });
    registerCodeIntelligence(off.host.pi as never, { agentDir: () => off.agentDir });
    await emit(off.host, "session_start", { type: "session_start", reason: "startup" }, off.ctx);
    const offEvent = event();
    const offBefore = JSON.stringify(offEvent);
    await emit(off.host, "before_agent_start", offEvent, off.ctx);
    assert.equal(JSON.stringify(offEvent), offBefore);
    assert.equal(off.host.handlers.get("before_agent_start")?.length ?? 0, 0);
    await emit(off.host, "session_shutdown", { type: "session_shutdown", reason: "quit" }, off.ctx);

    const noFlag = harness({ config: { features: { autoTest: true } }, setup: writeNodeFixture });
    registerCodeIntelligence(noFlag.host.pi as never, { agentDir: () => noFlag.agentDir });
    await emit(noFlag.host, "session_start", { type: "session_start", reason: "startup" }, noFlag.ctx);
    const noFlagEvent = event();
    const noFlagBefore = JSON.stringify(noFlagEvent);
    await emit(noFlag.host, "before_agent_start", noFlagEvent, noFlag.ctx);
    assert.equal(JSON.stringify(noFlagEvent), noFlagBefore);
    assert.equal(noFlag.host.handlers.get("before_agent_start")?.length ?? 0, 0);
    await emit(noFlag.host, "session_shutdown", { type: "session_shutdown", reason: "quit" }, noFlag.ctx);

    const on = harness({
      config: { features: { autoTest: true }, autotest: { noRerunGuidance: true } },
      setup: writeNodeFixture,
    });
    registerCodeIntelligence(on.host.pi as never, { agentDir: () => on.agentDir });
    await emit(on.host, "session_start", { type: "session_start", reason: "startup" }, on.ctx);
    const onEvent = event();
    await emit(on.host, "before_agent_start", onEvent, on.ctx);
    const sections = (onEvent.systemPromptOptions as { sections: Record<string, string> }).sections;
    assert.equal(sections["pi_code_intelligence_autotest"], expected);
    assert.ok(Buffer.byteLength(expected, "utf8") <= 200);
    assert.equal(await emit(on.host, "before_agent_start", onEvent, on.ctx), undefined);
    assert.deepEqual((onEvent.systemPromptOptions as { sections: Record<string, string> }).sections, sections);
    await emit(on.host, "session_shutdown", { type: "session_shutdown", reason: "quit" }, on.ctx);
  });
});
