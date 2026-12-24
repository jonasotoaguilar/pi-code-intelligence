import assert from "node:assert/strict";
import { test } from "node:test";

import {
  bashDiscoveryGuardExtension,
  isDiscoveryBashCommand,
} from "../../../../benchmarks/agents/extensions/bash-discovery-guard.ts";

/**
 * Arm SG: S base plus a Pi 1.10 `tool_call` mechanical guard. It blocks only the FIRST
 * top-level discovery-class bash command per session, resets on `session_start`, skips nested
 * calls, never touches builds/tests/git, and treats a pipe filter after a build/test command as
 * an output filter rather than discovery.
 */

interface ToolCallLike {
  readonly type: "tool_call";
  readonly toolCallId: string;
  readonly parentToolCallId?: string;
  readonly toolName: string;
  readonly input?: unknown;
}

type Handler = (event: ToolCallLike) => unknown;

function host(): {
  readonly pi: { on(name: string, handler: (event: never) => unknown): void };
  readonly toolCall: Handler;
  readonly sessionStart: () => void;
} {
  const handlers = new Map<string, Array<(event: never) => unknown>>();
  const pi = {
    on(name: string, handler: (event: never) => unknown): void {
      const list = handlers.get(name) ?? [];
      list.push(handler);
      handlers.set(name, list);
    },
  };
  return {
    pi: pi as never,
    toolCall: (event) => {
      const list = handlers.get("tool_call") ?? [];
      return list.length === 1 ? list[0]?.(event as never) : list.map((h) => h(event as never));
    },
    sessionStart: () => {
      for (const h of handlers.get("session_start") ?? []) h({ type: "session_start" } as never);
    },
  };
}

function setup(): ReturnType<typeof host> {
  const fake = host();
  bashDiscoveryGuardExtension(fake.pi as never);
  return fake;
}

function bash(command: unknown, extra: Partial<ToolCallLike> = {}): ToolCallLike {
  return { type: "tool_call", toolCallId: "call-1", toolName: "bash", input: { command }, ...extra };
}

test("blocks the first discovery bash with a search/outline reason, then allows the next", () => {
  const fake = setup();
  const first = fake.toolCall(bash("grep -rn refreshSession src")) as { block?: boolean; reason?: string };
  assert.equal(first.block, true);
  assert.match(first.reason ?? "", /search\(\{query:/, "reason names the search equivalent");
  assert.match(first.reason ?? "", /outline/, "reason names the outline equivalent");
  assert.match(first.reason ?? "", /retry|next/i, "reason gives a short next step");

  const second = fake.toolCall(bash("grep -rn other src")) as { block?: boolean } | undefined;
  assert.equal(second?.block, undefined, "one block per session avoids loops; subsequent bash is allowed");
});

test("every discovery-class top-level command is blocked first; builds/tests/git are untouched", () => {
  for (const command of [
    "cat src/a.ts",
    "rg refreshSession src",
    "sed -n '1,20p' src/a.ts",
    "find src -name '*.ts'",
    "ls src",
    "awk 'NR<5' src/a.ts",
    "cd src && grep -rn X .",
    "cat src/a.ts | head -n 20",
    "FOO=1 grep -rn X src",
  ]) {
    assert.equal(isDiscoveryBashCommand(command), true, `${command} is discovery-class`);
    const fake = setup();
    const result = fake.toolCall(bash(command)) as { block?: boolean };
    assert.equal(result.block, true, `${command} blocked once`);
  }
  for (const command of [
    "npm test",
    "npm run build",
    "git status",
    "git log --oneline -5",
    "npm test | grep -E 'pass|fail'",
    "node scripts/build.ts",
    "echo cat src/a.ts",
    "make test",
  ]) {
    assert.equal(isDiscoveryBashCommand(command), false, `${command} is not discovery-class`);
    const fake = setup();
    const result = fake.toolCall(bash(command)) as { block?: boolean } | undefined;
    assert.equal(result?.block, undefined, `${command} allowed`);
    // An allowed build/test command must not consume the one block.
    const after = fake.toolCall(bash("grep -rn X src")) as { block?: boolean };
    assert.equal(after.block, true, `${command} did not consume the guard`);
  }
});

test("session_start resets the guard so a new session blocks once again", () => {
  const fake = setup();
  assert.equal((fake.toolCall(bash("grep -rn X src")) as { block?: boolean }).block, true);
  assert.equal((fake.toolCall(bash("grep -rn X src")) as { block?: boolean } | undefined)?.block, undefined);
  fake.sessionStart();
  assert.equal((fake.toolCall(bash("cat src/a.ts")) as { block?: boolean }).block, true, "blocks again after reset");
});

test("nested calls are skipped and do not consume the one block", () => {
  const fake = setup();
  const nested = fake.toolCall(bash("grep -rn X src", { parentToolCallId: "parent-1" })) as
    | { block?: boolean }
    | undefined;
  assert.equal(nested?.block, undefined, "parentToolCallId marks a nested call");
  const slashed = fake.toolCall(bash("cat src/a.ts", { toolCallId: "parent-1/0" })) as
    | { block?: boolean }
    | undefined;
  assert.equal(slashed?.block, undefined, "nested <parent>/<n> id is skipped");
  assert.equal(
    (fake.toolCall(bash("grep -rn X src")) as { block?: boolean }).block,
    true,
    "the first top-level discovery command still blocks",
  );
});

test("malformed args and non-bash tools are safe and allowed", () => {
  const fake = setup();
  for (const event of [
    bash(undefined),
    bash(42),
    bash(null),
    { type: "tool_call", toolCallId: "c", toolName: "bash", input: undefined } as ToolCallLike,
    { type: "tool_call", toolCallId: "c", toolName: "read", input: { path: "src/a.ts" } } as ToolCallLike,
    { type: "tool_call", toolCallId: "c", toolName: "grep", input: { pattern: "X" } } as ToolCallLike,
  ]) {
    const result = fake.toolCall(event) as { block?: boolean } | undefined;
    assert.equal(result?.block, undefined, JSON.stringify(event));
  }
  assert.equal(
    (fake.toolCall(bash("grep -rn X src")) as { block?: boolean }).block,
    true,
    "malformed calls did not consume the guard",
  );
});
