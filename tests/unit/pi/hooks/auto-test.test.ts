import assert from "node:assert/strict";
import { describe, test } from "node:test";

import type { CommandRunner } from "../../../../contracts/ports.ts";
import { createNodeTestAdapter } from "../../../../lib/autotest/adapters/node.ts";
import { createAutoTestController, registerWriteAutoTestHook } from "../../../../lib/pi/hooks/auto-test.ts";
import { createCommandRunner } from "../../../../lib/providers/exec.ts";
import { createEditReplacementTool } from "../../../../lib/pi/tools/edit.ts";
import { createTestWorkspace, writeWorkspaceFile } from "../../autotest/graph-support.ts";
import { createFakeHost, emit } from "../support.ts";

function writeNodeFixture(root: string): void {
  writeWorkspaceFile(root, "package.json", JSON.stringify({ name: "hook-demo", scripts: { test: "node --test" } }));
  writeWorkspaceFile(root, "src/math.mjs", "export function add(a, b) {\n  return a + b;\n}\n");
  writeWorkspaceFile(
    root,
    "tests/math.test.mjs",
    `import test from "node:test";
import assert from "node:assert/strict";
import { add } from "../src/math.mjs";
test("adds", () => { assert.equal(add(1, 2), 3); });
`,
  );
}

interface RegisteredEdit {
  execute: (
    id: string,
    params: unknown,
    signal: unknown,
    onUpdate: unknown,
    ctx: unknown,
  ) => Promise<Record<string, unknown>>;
}

function textOf(result: Record<string, unknown> | undefined): string {
  const content = result?.["content"];
  if (!Array.isArray(content)) return "";
  return content.map((block) => String((block as { text?: unknown }).text ?? "")).join("\n");
}

describe("auto-test controller and owned edit replacement", () => {
  test("an owned single edit appends one summary while preserving the host content and details", async (t) => {
    const temp = createTestWorkspace(t, "pi-autotest-edit-");
    writeNodeFixture(temp.root);
    const controller = createAutoTestController({
      enabled: () => true,
      trusted: () => true,
      store: () => temp.store,
      cwd: () => temp.root,
      adapters: [createNodeTestAdapter()],
      runner: createCommandRunner(),
      timeoutMs: 15_000,
    });
    const tool = createEditReplacementTool({
      autoTest: async (request) => (await controller.runMutation(request)).summary,
    }) as unknown as RegisteredEdit;

    const result = await tool.execute(
      "edit-1",
      { path: "src/math.mjs", edits: [{ oldText: "return a + b;", newText: "return a + b + 0;" }] },
      undefined,
      undefined,
      { cwd: temp.root },
    );
    const text = textOf(result);
    const lines = text.split("\n");
    assert.equal(lines[0], "Successfully replaced 1 block(s) in src/math.mjs.");
    assert.match(lines[1] ?? "", /^Transitive tests 1\/1 PASSED, detail in AT-[1-9][0-9]*$/);
    const details = result["details"] as { patch?: string; diff?: string };
    assert.match(details.patch ?? "", /return a \+ b \+ 0/);
    assert.match(details.diff ?? "", /return a \+ b/);
    assert.equal(result["isError"], undefined);
  });

  test("a batch edit reports every edited file and still preserves its details", async (t) => {
    const temp = createTestWorkspace(t, "pi-autotest-batch-");
    writeNodeFixture(temp.root);
    writeWorkspaceFile(temp.root, "src/other.mjs", "export const other = 1;\n");
    const controller = createAutoTestController({
      enabled: () => true,
      trusted: () => true,
      store: () => temp.store,
      cwd: () => temp.root,
      adapters: [createNodeTestAdapter()],
      runner: createCommandRunner(),
      timeoutMs: 15_000,
    });
    const tool = createEditReplacementTool({
      autoTest: async (request) => (await controller.runMutation(request)).summary,
    }) as unknown as RegisteredEdit;
    const result = await tool.execute(
      "batch-1",
      {
        files: [
          { path: "src/math.mjs", edits: [{ oldText: "return a + b;", newText: "return a + b + 0;" }] },
          { path: "src/other.mjs", edits: [{ oldText: "export const other = 1;", newText: "export const other = 2;" }] },
        ],
      },
      undefined,
      undefined,
      { cwd: temp.root },
    );
    const details = result["details"] as { edited: number; failed: number; files: unknown[] };
    assert.equal(details.edited, 2);
    assert.equal(details.failed, 0);
    assert.equal(details.files.length, 2);
    assert.match(textOf(result), /Transitive tests 1\/1 PASSED, detail in AT-/);
  });

  test("a multi-file test selection appends one deterministic summary and stores per-file results", async (t) => {
    const temp = createTestWorkspace(t, "pi-autotest-multifile-");
    writeWorkspaceFile(temp.root, "package.json", JSON.stringify({ name: "hook-multi", scripts: { test: "node --test" } }));
    writeWorkspaceFile(temp.root, "src/shared.mjs", "export const shared = 1;\n");
    writeWorkspaceFile(
      temp.root,
      "tests/a.test.mjs",
      `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { shared } from "../src/shared.mjs";\ntest("a uses shared", () => { assert.equal(shared, 1); });\n`,
    );
    writeWorkspaceFile(
      temp.root,
      "tests/b.test.mjs",
      `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { shared } from "../src/shared.mjs";\ntest("b uses shared", () => { assert.equal(shared, 1); });\n`,
    );
    const controller = createAutoTestController({
      enabled: () => true,
      trusted: () => true,
      store: () => temp.store,
      cwd: () => temp.root,
      adapters: [createNodeTestAdapter()],
      runner: createCommandRunner(),
      timeoutMs: 15_000,
    });
    const tool = createEditReplacementTool({
      autoTest: async (request) => (await controller.runMutation(request)).summary,
    }) as unknown as RegisteredEdit;
    const result = await tool.execute(
      "edit-multi-1",
      { path: "src/shared.mjs", edits: [{ oldText: "export const shared = 1;", newText: "export const shared = 1;\n" }] },
      undefined,
      undefined,
      { cwd: temp.root },
    );
    const lines = textOf(result).split("\n");
    assert.equal(lines[0], "Successfully replaced 1 block(s) in src/shared.mjs.");
    assert.match(lines[1] ?? "", /^Transitive tests 2\/2 PASSED, detail in AT-[1-9][0-9]*$/);
    const workspaceId = controller.workspaceId() ?? "";
    const recent = temp.store.listRecentResults({ workspaceId, limit: 20 });
    assert.equal(recent.status, "found");
    if (recent.status !== "found") return;
    const files = new Set(recent.value.map((row) => row.file));
    assert.deepEqual([...files].sort(), ["tests/a.test.mjs", "tests/b.test.mjs"]);
    assert.ok(recent.value.every((row) => row.outcome === "pass" && row.filtered === true && row.complete === false));
  });

  test("feature off and a no-op edit keep the replacement result byte-identical", async (t) => {
    const offRoot = createTestWorkspace(t, "pi-autotest-off-");
    writeNodeFixture(offRoot.root);
    const onRoot = createTestWorkspace(t, "pi-autotest-on-");
    writeNodeFixture(onRoot.root);
    const controller = createAutoTestController({
      enabled: () => true,
      trusted: () => true,
      store: () => onRoot.store,
      cwd: () => onRoot.root,
      adapters: [createNodeTestAdapter()],
      runner: createCommandRunner(),
      timeoutMs: 15_000,
    });
    const params = { path: "src/math.mjs", edits: [{ oldText: "return a + b;", newText: "return a + b + 0;" }] };
    const nativeResult = await (createEditReplacementTool({}) as unknown as RegisteredEdit).execute(
      "call-1",
      params,
      undefined,
      undefined,
      { cwd: offRoot.root },
    );
    const disabled = createAutoTestController({
      enabled: () => false,
      trusted: () => true,
      store: () => onRoot.store,
      cwd: () => onRoot.root,
      adapters: [createNodeTestAdapter()],
      runner: createCommandRunner(),
      timeoutMs: 15_000,
    });
    const offResult = await (
      createEditReplacementTool({
        autoTest: async (request) => (await disabled.runMutation(request)).summary,
      }) as unknown as RegisteredEdit
    ).execute("call-1", params, undefined, undefined, { cwd: onRoot.root });
    assert.deepEqual(offResult, nativeResult);

    writeNodeFixture(offRoot.root);
    writeNodeFixture(onRoot.root);
    const noop = { path: "src/math.mjs", edits: [{ oldText: "return a + b;", newText: "return a + b;" }] };
    const rejectionOf = async (tool: RegisteredEdit, cwd: string): Promise<string> => {
      try {
        const result = await tool.execute("call-2", noop, undefined, undefined, { cwd });
        return `returned:${JSON.stringify(result)}`;
      } catch (error) {
        return `threw:${error instanceof Error ? error.message : String(error)}`;
      }
    };
    const noopNative = await rejectionOf(createEditReplacementTool({}) as unknown as RegisteredEdit, offRoot.root);
    const noopOn = await rejectionOf(
      createEditReplacementTool({
        autoTest: async (request) => (await controller.runMutation(request)).summary,
      }) as unknown as RegisteredEdit,
      onRoot.root,
    );
    assert.equal(noopOn, noopNative);
    assert.match(noopOn, /No changes made/);
  });


  test("concurrent edits are serialized safely and record distinct runs", async (t) => {
    const temp = createTestWorkspace(t, "pi-autotest-concurrent-");
    writeNodeFixture(temp.root);
    const controller = createAutoTestController({
      enabled: () => true,
      trusted: () => true,
      store: () => temp.store,
      cwd: () => temp.root,
      adapters: [createNodeTestAdapter()],
      runner: createCommandRunner(),
      timeoutMs: 15_000,
    });
    const [first, second] = await Promise.all([
      controller.runMutation({ changedFiles: ["src/math.mjs"], trigger: "edit", toolCallId: "concurrent-1" }),
      controller.runMutation({ changedFiles: ["src/math.mjs"], trigger: "edit", toolCallId: "concurrent-2" }),
    ]);
    assert.ok(first.summary);
    assert.ok(second.summary);
    assert.notEqual(first.summary, second.summary, "each run has its own deterministic ref");
    assert.match(first.summary, /Transitive tests 1\/1 PASSED, detail in AT-[1-9][0-9]*/);
    assert.match(second.summary, /Transitive tests 1\/1 PASSED, detail in AT-[1-9][0-9]*/);
    if (first.outcome.status === "completed" && second.outcome.status === "completed") {
      assert.notEqual(first.outcome.runId, second.outcome.runId);
      for (const runId of [first.outcome.runId, second.outcome.runId]) {
        const detail = temp.store.readRunDetail({
          workspaceId: controller.workspaceId() ?? "",
          runId,
        });
        assert.equal(detail.status, "found");
      }
    }
  });

  test("disabled, untrusted and hanging runs fail open to the original edit result", async (t) => {
    const temp = createTestWorkspace(t, "pi-autotest-failopen-");
    writeNodeFixture(temp.root);
    const params = { path: "src/math.mjs", edits: [{ oldText: "return a + b;", newText: "return a + b + 1;" }] };
    const base = await (createEditReplacementTool({}) as unknown as RegisteredEdit).execute(
      "base",
      params,
      undefined,
      undefined,
      { cwd: temp.root },
    );
    writeNodeFixture(temp.root);
    const baseText = textOf(base);

    for (const controller of [
      createAutoTestController({
        enabled: () => false,
        trusted: () => true,
        store: () => temp.store,
        cwd: () => temp.root,
        adapters: [createNodeTestAdapter()],
        runner: createCommandRunner(),
      }),
      createAutoTestController({
        enabled: () => true,
        trusted: () => false,
        store: () => temp.store,
        cwd: () => temp.root,
        adapters: [createNodeTestAdapter()],
        runner: createCommandRunner(),
      }),
    ]) {
      writeNodeFixture(temp.root);
      const result = await (
        createEditReplacementTool({
          autoTest: async (request) => (await controller.runMutation(request)).summary,
        }) as unknown as RegisteredEdit
      ).execute("call", params, undefined, undefined, { cwd: temp.root });
      assert.equal(textOf(result), baseText);
    }

    const hanging: CommandRunner = {
      run() {
        return new Promise(() => {});
      },
    };
    const timeoutController = createAutoTestController({
      enabled: () => true,
      trusted: () => true,
      store: () => temp.store,
      cwd: () => temp.root,
      adapters: [createNodeTestAdapter()],
      runner: hanging,
      timeoutMs: 60,
    });
    writeNodeFixture(temp.root);
    const started = Date.now();
    const outcome = await timeoutController.runMutation({
      changedFiles: ["src/math.mjs"],
      trigger: "edit",
      toolCallId: "timeout-1",
    });
    assert.ok(Date.now() - started < 1_000);
    assert.equal(outcome.summary, undefined);
    assert.equal(outcome.outcome.status, "unchanged");
    if (outcome.outcome.status === "unchanged") assert.equal(outcome.outcome.reason, "timeout");
  });
});

describe("write observation hook", () => {
  test("observes a successful native write, appends one summary and preserves details/structuredContent", async (t) => {
    const temp = createTestWorkspace(t, "pi-autotest-write-");
    writeNodeFixture(temp.root);
    const controller = createAutoTestController({
      enabled: () => true,
      trusted: () => true,
      store: () => temp.store,
      cwd: () => temp.root,
      adapters: [createNodeTestAdapter()],
      runner: createCommandRunner(),
      timeoutMs: 15_000,
    });
    const host = createFakeHost();
    registerWriteAutoTestHook(host.pi as never, controller);
    const content = [{ type: "text", text: "Wrote tests/math.test.mjs" }];
    const details = { path: "tests/math.test.mjs", changed: true };
    const structured = { written: true, bytes: 12 };
    const event = {
      type: "tool_result",
      toolName: "write",
      toolCallId: "write-1",
      input: { path: "tests/math.test.mjs", content: "ignored by fixture" },
      content,
      details,
      structuredContent: structured,
      isError: false,
    };
    writeWorkspaceFile(
      temp.root,
      "tests/math.test.mjs",
      `import test from "node:test";
import assert from "node:assert/strict";
import { add } from "../src/math.mjs";
test("adds", () => { assert.equal(add(1, 2), 3); });
`,
    );
    const before = JSON.stringify(event);
    const patch = (await emit(host, "tool_result", event, {})) as Record<string, unknown>;
    assert.ok(patch, "the hook returns a result patch with the summary");
    assert.equal(JSON.stringify(event), before, "the event is not mutated");
    assert.equal(patch["details"], details, "details preserved exactly");
    assert.equal(patch["structuredContent"], structured, "structuredContent preserved exactly");
    assert.equal(patch["isError"], false);
    const text = textOf(patch);
    assert.ok(text.startsWith("Wrote tests/math.test.mjs\n"));
    assert.match(text, /^Test changed 1\/1 PASSED, detail in AT-[1-9][0-9]*$/m);

    // A replayed event for the same call id is not executed or summarized twice.
    assert.equal(await emit(host, "tool_result", event, {}), undefined);
  });

  test("failed, unchanged and pathless writes leave the result untouched", async (t) => {
    const temp = createTestWorkspace(t, "pi-autotest-write-off-");
    writeNodeFixture(temp.root);
    const controller = createAutoTestController({
      enabled: () => true,
      trusted: () => true,
      store: () => temp.store,
      cwd: () => temp.root,
      adapters: [createNodeTestAdapter()],
      runner: createCommandRunner(),
      timeoutMs: 15_000,
    });
    const host = createFakeHost();
    registerWriteAutoTestHook(host.pi as never, controller);
    for (const event of [
      {
        type: "tool_result",
        toolName: "write",
        toolCallId: "write-failed",
        input: { path: "src/math.mjs", content: "x" },
        content: [{ type: "text", text: "failed" }],
        isError: true,
      },
      {
        type: "tool_result",
        toolName: "write",
        toolCallId: "write-unchanged",
        input: { path: "src/math.mjs", content: "x" },
        content: [{ type: "text", text: "unchanged" }],
        details: { changed: false },
        isError: false,
      },
      {
        type: "tool_result",
        toolName: "write",
        toolCallId: "write-nopath",
        input: {},
        content: [{ type: "text", text: "?" }],
        isError: false,
      },
      {
        type: "tool_result",
        toolName: "edit",
        toolCallId: "edit-1",
        input: { path: "src/math.mjs" },
        content: [{ type: "text", text: "edited" }],
        isError: false,
      },
    ]) {
      const before = JSON.stringify(event);
      assert.equal(await emit(host, "tool_result", event, {}), undefined);
      assert.equal(JSON.stringify(event), before);
    }
  });

  test("the write hook stays off when the feature or trust is off and never runs the edit path twice", async (t) => {
    const temp = createTestWorkspace(t, "pi-autotest-write-gate-");
    writeNodeFixture(temp.root);
    const disabled = createAutoTestController({
      enabled: () => false,
      trusted: () => true,
      store: () => temp.store,
      cwd: () => temp.root,
      adapters: [createNodeTestAdapter()],
      runner: createCommandRunner(),
    });
    const host = createFakeHost();
    registerWriteAutoTestHook(host.pi as never, disabled);
    const event = {
      type: "tool_result",
      toolName: "write",
      toolCallId: "write-off",
      input: { path: "src/math.mjs", content: "x" },
      content: [{ type: "text", text: "Wrote src/math.mjs" }],
      isError: false,
    };
    assert.equal(await emit(host, "tool_result", event, {}), undefined);

    const noopEvent = {
      ...event,
      toolCallId: "write-noop",
      details: { path: "src/math.mjs", changed: false },
    };
    const enabledHost = createFakeHost();
    registerWriteAutoTestHook(
      enabledHost.pi as never,
      createAutoTestController({
        enabled: () => true,
        trusted: () => true,
        store: () => temp.store,
        cwd: () => temp.root,
        adapters: [createNodeTestAdapter()],
        runner: createCommandRunner(),
      }),
    );
    assert.equal(await emit(host, "tool_result", noopEvent, {}), undefined);
    assert.equal(await emit(enabledHost, "tool_result", noopEvent, {}), undefined);

    const untrustedHost = createFakeHost();
    registerWriteAutoTestHook(
      untrustedHost.pi as never,
      createAutoTestController({
        enabled: () => true,
        trusted: () => false,
        store: () => temp.store,
        cwd: () => temp.root,
        adapters: [createNodeTestAdapter()],
        runner: createCommandRunner(),
      }),
    );
    const writeEvent = {
      ...event,
      toolCallId: "write-untrusted",
      details: { path: "src/math.mjs", changed: true },
    };
    assert.equal(await emit(untrustedHost, "tool_result", writeEvent, {}), undefined);
  });
});

const EXPECTED_NO_RERUN_GUIDANCE =
  "When the auto-test summary reports the tests for edited files, do not re-run the same tests unless the summary is FAILED or scope changed.";

function guidanceEvent(sections: Record<string, string> = {}): Record<string, unknown> {
  return {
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
      sections,
      contextFiles: [],
      skills: [],
      cwd: "/repo",
    },
  };
}

describe("no-rerun guidance hook", () => {
  test("emits the exact compact fixed bytes idempotently only when enabled", async () => {
    const mod = (await import("../../../../lib/pi/hooks/auto-test.ts")) as Record<string, unknown>;
    const register = mod["registerAutoTestGuidanceHook"] as
      | ((pi: unknown, options: { enabled(): boolean }) => { registered: boolean })
      | undefined;
    assert.equal(typeof register, "function");
    assert.equal(mod["AUTOTEST_NO_RERUN_GUIDANCE"], EXPECTED_NO_RERUN_GUIDANCE);
    const sectionId = mod["AUTOTEST_GUIDANCE_SECTION_ID"];
    assert.equal(typeof sectionId, "string");
    assert.ok(Buffer.byteLength(EXPECTED_NO_RERUN_GUIDANCE, "utf8") <= 200);

    let enabled = true;
    const host = createFakeHost();
    assert.equal(register?.(host.pi as never, { enabled: () => enabled }).registered, true);

    const event = guidanceEvent({ pi_code_intelligence: "existing prompt", other: "keep" });
    assert.equal(await emit(host, "before_agent_start", event, {}), undefined);
    const first = JSON.stringify(event);
    const sections = (event.systemPromptOptions as { sections: Record<string, string> }).sections;
    assert.equal(sections[sectionId as string], EXPECTED_NO_RERUN_GUIDANCE);
    assert.equal(sections["pi_code_intelligence"], "existing prompt");
    assert.equal(sections["other"], "keep");
    assert.ok(Buffer.byteLength(sections[sectionId as string] ?? "", "utf8") <= 200);

    assert.equal(await emit(host, "before_agent_start", event, {}), undefined);
    assert.equal(JSON.stringify(event), first, "the second emit is byte-identical");

    const fresh = guidanceEvent();
    await emit(host, "before_agent_start", fresh, {});
    const freshSections = (fresh.systemPromptOptions as { sections: Record<string, string> }).sections;
    assert.equal(freshSections[sectionId as string], EXPECTED_NO_RERUN_GUIDANCE);

    const forced = guidanceEvent();
    (forced.systemPromptOptions as Record<string, unknown>)["forceSystemPrompt"] = "opaque forced prompt";
    const forcedBefore = JSON.stringify(forced);
    await emit(host, "before_agent_start", forced, {});
    assert.equal(JSON.stringify(forced), forcedBefore, "an opaque forced prompt is never edited");

    enabled = false;
    const offEvent = guidanceEvent({});
    const offBefore = JSON.stringify(offEvent);
    await emit(host, "before_agent_start", offEvent, {});
    assert.equal(JSON.stringify(offEvent), offBefore, "disabled guidance leaves the event byte-identical");
  });

  test("controller policy skips excluded triggers and honors maxHookMs", async (t) => {
    const temp = createTestWorkspace(t, "pi-autotest-policy-");
    writeNodeFixture(temp.root);
    writeWorkspaceFile(temp.root, "README.md", "# demo\n");
    const controller = createAutoTestController({
      enabled: () => true,
      trusted: () => true,
      store: () => temp.store,
      cwd: () => temp.root,
      adapters: [createNodeTestAdapter()],
      runner: createCommandRunner(),
      policy: () => ({ trigger: "code-and-tests-only" }),
    });
    const skipped = await controller.runMutation({
      changedFiles: ["README.md"],
      trigger: "edit",
      toolCallId: "controller-skip",
    });
    assert.equal(skipped.summary, undefined);
    assert.equal(skipped.outcome.status, "unchanged");
    if (skipped.outcome.status === "unchanged") assert.equal(skipped.outcome.reason, "trigger-skipped");

    const hanging: CommandRunner = {
      run() {
        return new Promise(() => {});
      },
    };
    const timed = createAutoTestController({
      enabled: () => true,
      trusted: () => true,
      store: () => temp.store,
      cwd: () => temp.root,
      adapters: [createNodeTestAdapter()],
      runner: hanging,
      policy: () => ({ maxHookMs: 90 }),
    });
    const started = Date.now();
    const outcome = await timed.runMutation({
      changedFiles: ["src/math.mjs"],
      trigger: "edit",
      toolCallId: "controller-budget",
    });
    assert.ok(Date.now() - started < 1_000);
    assert.equal(outcome.summary, undefined);
    assert.equal(outcome.outcome.status, "unchanged");
    if (outcome.outcome.status === "unchanged") assert.equal(outcome.outcome.reason, "timeout");
  });
});
