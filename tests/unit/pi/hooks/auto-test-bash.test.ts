import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createNodeTestAdapter } from "../../../../lib/autotest/adapters/node.ts";
import { createAutoTestController, registerWriteAutoTestHook } from "../../../../lib/pi/hooks/auto-test.ts";
import { createTestWorkspace, writeWorkspaceFile } from "../../autotest/graph-support.ts";
import { createFakeHost, emit } from "../support.ts";

function writeNodeFixture(root: string): void {
  writeWorkspaceFile(root, "package.json", JSON.stringify({ name: "hook-bash-demo", scripts: { test: "node --test" } }));
  writeWorkspaceFile(root, "tests/math.test.mjs", `import test from "node:test";\ntest("adds", () => {});\n`);
}

function nodeTap(root: string): string {
  return [
    "TAP version 13",
    "# Subtest: adds",
    "ok 1 - adds",
    "  ---",
    "  duration_ms: 1.0",
    "  type: 'test'",
    `  location: '${root}/tests/math.test.mjs:1:1'`,
    "  ...",
    "1..1",
    "# tests 1",
    "# suites 0",
    "# pass 1",
    "# fail 0",
    "# cancelled 0",
    "# skipped 0",
    "# todo 0",
    "",
  ].join("\n");
}

function bashEvent(command: string, output: string): Record<string, unknown> {
  return {
    type: "tool_result",
    toolName: "bash",
    toolCallId: "bash-call-1",
    input: { command },
    content: [{ type: "text", text: output }],
    details: { truncation: { truncated: false } },
    structuredContent: { output, exit_code: 0, truncated: false, wall_time_seconds: 0.2 },
    isError: false,
  };
}

describe("bash test-run observation hook", () => {
  test("observes a complete bash test run without changing the bash result bytes, details or structuredContent", async (t) => {
    const temp = createTestWorkspace(t, "pi-autotest-bash-observe-");
    writeNodeFixture(temp.root);
    const controller = createAutoTestController({
      enabled: () => true,
      trusted: () => true,
      store: () => temp.store,
      cwd: () => temp.root,
      adapters: [createNodeTestAdapter()],
    });
    const host = createFakeHost();
    registerWriteAutoTestHook(host.pi as never, controller);
    const event = bashEvent("node --test", nodeTap(temp.root));
    const before = JSON.stringify(event);

    const result = await emit(host, "tool_result", event, {});
    assert.equal(result, undefined, "observation never appends a summary or replaces the result");
    assert.equal(JSON.stringify(event), before, "the event, details and structuredContent are untouched");

    const recent = temp.store.listRecentResults({ workspaceId: controller.workspaceId() ?? "" });
    assert.equal(recent.status, "found");
    if (recent.status !== "found") return;
    assert.equal(recent.value.length, 1);
    assert.equal(recent.value[0]?.outcome, "pass");
    assert.equal(recent.value[0]?.complete, true);
    assert.equal(recent.value[0]?.filtered, false);
    assert.equal(recent.value[0]?.hermetic, true);
  });

  test("leaves bash results and the store untouched when the feature or trust is off", async (t) => {
    const temp = createTestWorkspace(t, "pi-autotest-bash-off-");
    writeNodeFixture(temp.root);
    for (const enabled of [false, true]) {
      const controller = createAutoTestController({
        enabled: () => enabled,
        trusted: () => enabled === false ? true : false,
        store: () => temp.store,
        cwd: () => temp.root,
        adapters: [createNodeTestAdapter()],
      });
      const host = createFakeHost();
      registerWriteAutoTestHook(host.pi as never, controller);
      const event = bashEvent("node --test", nodeTap(temp.root));
      const before = JSON.stringify(event);
      assert.equal(await emit(host, "tool_result", event, {}), undefined);
      assert.equal(JSON.stringify(event), before);
    }
    const recent = temp.store.listRecentResults({ workspaceId: "anything" });
    if (recent.status === "found") assert.equal(recent.value.length, 0);
  });
});
