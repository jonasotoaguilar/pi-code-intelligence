import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DRIFT_NUDGE_CUSTOM_TYPE,
  DRIFT_NUDGE_TEXT,
  DRIFT_THRESHOLD,
  driftNudgeExtension,
} from "../../../../benchmarks/agents/extensions/drift-nudge.ts";

/**
 * Arm N's drift nudge: a conversation-only reminder injected through `tool_result` when discovery
 * drifts to repeated shell discovery or repeated reads without a `search` call. It never changes
 * the system prompt, never fires before the threshold, fires at most once per drift episode, and
 * resets after a `search` call.
 */

interface ToolResultEvent {
  readonly type: "tool_result";
  readonly toolName: string;
  readonly toolCallId: string;
  readonly input: Record<string, unknown>;
}

interface SentMessage {
  readonly message: {
    readonly customType?: string;
    readonly content?: unknown;
    readonly display?: boolean;
  };
  readonly options?: unknown;
}

function host(): {
  readonly pi: {
    on(name: string, handler: (event: unknown) => unknown): () => void;
    sendMessage(message: SentMessage["message"], options?: unknown): void;
  };
  readonly handlers: Map<string, Array<(event: unknown) => unknown>>;
  readonly sent: SentMessage[];
} {
  const handlers = new Map<string, Array<(event: unknown) => unknown>>();
  const sent: SentMessage[] = [];
  return {
    handlers,
    sent,
    pi: {
      on(name: string, handler: (event: unknown) => unknown): () => void {
        const list = handlers.get(name) ?? [];
        list.push(handler);
        handlers.set(name, list);
        return () => undefined;
      },
      sendMessage(message: SentMessage["message"], options?: unknown): void {
        sent.push({ message, ...(options === undefined ? {} : { options }) });
      },
    },
  };
}

function result(toolName: string, input: Record<string, unknown> = {}): ToolResultEvent {
  return { type: "tool_result", toolName, toolCallId: `call-${toolName}`, input };
}

function bash(command: string): ToolResultEvent {
  return result("bash", { command });
}

function emit(fake: ReturnType<typeof host>, event: ToolResultEvent): void {
  for (const handler of fake.handlers.get("tool_result") ?? []) {
    handler(event);
  }
}

function setup(): { readonly fake: ReturnType<typeof host>; readonly emit: (event: ToolResultEvent) => void } {
  const fake = host();
  driftNudgeExtension(fake.pi as never);
  return { fake, emit: (event) => emit(fake, event) };
}

test("no nudge before the threshold, for non-discovery tools, or when search is used", () => {
  const { fake, emit: send } = setup();

  send(bash("grep -rn refreshSession src"));
  send(bash("npm test"));
  assert.equal(fake.sent.length, 0, "one discovery call is not drift yet");

  send(result("search", { mode: "text", pattern: "refreshSession" }));
  send(bash("cat src/session.ts"));
  assert.equal(fake.sent.length, 0, "a search call resets the drift count before the threshold");

  send(result("search", { mode: "symbol", query: "refreshSession" }));
  send(bash("grep refreshSession src/session.ts"));
  send(result("search", { mode: "text", pattern: "refreshSession" }));
  send(result("read", { path: "src/session.ts" }));
  assert.equal(fake.sent.length, 0, "search between discovery calls prevents a nudge");
});

test("exactly one nudge is sent after the threshold and never repeated in the same episode", () => {
  const { fake, emit: send } = setup();
  assert.equal(DRIFT_THRESHOLD, 2);

  send(bash("rg refreshSession src"));
  assert.equal(fake.sent.length, 0);
  send(result("read", { path: "src/session.ts" }));
  assert.equal(fake.sent.length, 1, "the second discovery call crosses the threshold");

  const [first] = fake.sent;
  assert.equal(first?.message.customType, DRIFT_NUDGE_CUSTOM_TYPE);
  assert.equal(first?.message.content, DRIFT_NUDGE_TEXT);
  assert.equal(first?.message.display, false);
  assert.match(DRIFT_NUDGE_TEXT, /search/i);
  assert.match(DRIFT_NUDGE_TEXT, /mode/i);
  assert.deepEqual(first?.options, { deliverAs: "steer" });

  send(result("read", { path: "src/other.ts" }));
  send(bash("cat src/third.ts"));
  send(result("grep", { pattern: "refreshSession" }));
  assert.equal(fake.sent.length, 1, "extra discovery calls in the same episode add no reminder");
});

test("a search call resets the episode so a later drift can be nudged once more", () => {
  const { fake, emit: send } = setup();

  send(bash("sed -n '1,20p' src/session.ts"));
  send(result("read", { path: "src/session.ts" }));
  assert.equal(fake.sent.length, 1);

  send(result("search", { mode: "callers", query: "refreshSession" }));
  send(bash("awk 'NR<5' src/session.ts"));
  assert.equal(fake.sent.length, 1, "after reset one discovery call is below the threshold");
  send(result("read", { path: "src/other.ts" }));
  assert.equal(fake.sent.length, 2, "a new episode after search nudges once");
  send(result("read", { path: "src/third.ts" }));
  assert.equal(fake.sent.length, 2, "still at most one nudge in the new episode");
});

test("every shell discovery command counts, while build/test commands do not", () => {
  for (const command of [
    "grep -rn x src",
    "rg x src",
    "cat src/a.ts",
    "find src -name '*.ts'",
    "sed -n '1,5p' src/a.ts",
    "awk 'NR==1' src/a.ts",
  ]) {
    const { fake, emit: send } = setup();
    send(result("search", { mode: "symbol", query: "x" }));
    send(bash(command));
    send(result("read", { path: "src/a.ts" }));
    assert.equal(fake.sent.length, 1, `${command} is discovery-class`);
  }
  for (const command of ["npm test", "git status", "node scripts/build.ts", "echo cat"]) {
    const { fake, emit: send } = setup();
    send(bash(command));
    send(result("read", { path: "src/a.ts" }));
    assert.equal(fake.sent.length, 0, `${command} is not discovery-class`);
  }
});

test("the extension never changes the system prompt", () => {
  const { fake } = setup();
  const payload = {
    type: "before_agent_start",
    systemPrompt: "base system prompt",
    systemPromptOptions: {
      sections: { stable: "keep this exactly" },
      selectedTools: ["read", "bash", "search"],
      promptGuidelines: [],
    },
  };
  const before = JSON.stringify(payload);
  for (const handler of fake.handlers.get("before_agent_start") ?? []) {
    handler(payload);
  }
  assert.equal(JSON.stringify(payload), before, "no before_agent_start handler touches the prompt");
  assert.equal(fake.sent.length, 0);
  assert.equal(fake.handlers.has("context") || fake.handlers.has("context_with_system"), false);
});
