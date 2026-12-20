import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  RETRY_NUDGE_CUSTOM_TYPE,
  RETRY_NUDGE_TEXT,
  RETRY_NUDGE_THRESHOLD,
  createRetryNudgeState,
  registerRetryNudgeHook,
} from "../../../../lib/pi/hooks/retry-nudge.ts";
import { createFakeHost, emit, type FakeHost } from "../support.ts";

/** One direct bash result; `exitCode` omitted means the host reported no exit status. */
function bashEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const command = typeof overrides["command"] === "string" ? (overrides["command"] as string) : "make frobnicate";
  const exitCode = typeof overrides["exitCode"] === "number" ? (overrides["exitCode"] as number) : 1;
  const rest = { ...overrides };
  delete rest["command"];
  delete rest["exitCode"];
  return {
    type: "tool_result",
    toolName: "bash",
    toolCallId: `bash-${Math.random()}`,
    input: { command },
    content: [{ type: "text", text: "boom\n" }],
    isError: exitCode !== 0,
    structuredContent: { output: "boom\n", truncated: false, exit_code: exitCode },
    ...rest,
  };
}

/** A bash result with no reported exit status (timeout/abort shape). */
function bashNoExitEvent(command = "make frobnicate"): Record<string, unknown> {
  return {
    type: "tool_result",
    toolName: "bash",
    toolCallId: `bash-noexit-${Math.random()}`,
    input: { command },
    content: [{ type: "text", text: "Command timed out\n" }],
    isError: true,
  };
}

function mutationEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: "tool_result",
    toolName: "edit",
    toolCallId: "edit-1",
    input: { path: "src/a.ts" },
    content: [{ type: "text", text: "ok" }],
    isError: false,
    details: { path: "src/a.ts", patch: "@@ -1 +1 @@\n-a\n+b\n" },
    ...overrides,
  };
}

function turnEndEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: "turn_end",
    turnIndex: 3,
    outcome: "completed",
    toolResults: [],
    entries: [],
    continue: false,
    message: { role: "assistant", content: [{ type: "text", text: "done" }] },
    messageEntryId: "entry-1",
    toolResultEntryIds: [],
    context: {},
    ...overrides,
  };
}

interface TurnEndResult {
  entries: Array<Record<string, unknown>>;
  continue?: boolean;
}

function setup(enabled = true): { host: FakeHost; state: ReturnType<typeof createRetryNudgeState> } {
  const host = createFakeHost();
  const state = createRetryNudgeState();
  registerRetryNudgeHook(host.pi as never, state, () => enabled);
  return { host, state };
}

async function fail(host: FakeHost, command = "make frobnicate"): Promise<void> {
  await emit(host, "tool_result", bashEvent({ command, exitCode: 1 }));
}

async function finishCompleted(host: FakeHost, overrides: Record<string, unknown> = {}): Promise<TurnEndResult | undefined> {
  return (await emit(host, "turn_end", turnEndEvent(overrides))) as TurnEndResult | undefined;
}

describe("retry nudge streak", () => {
  test("three identical consecutive failures arm one hidden hint at a completed no-tool turn_end", async () => {
    const { host } = setup();
    await fail(host);
    await fail(host);
    assert.equal(await finishCompleted(host), undefined, "two failures do not arm");
    await fail(host);
    const result = await finishCompleted(host);
    assert.ok(result);
    assert.equal(result.continue, true);
    assert.equal(result.entries.length, 1);
    const entry = result.entries[0] ?? {};
    assert.equal(entry["type"], "custom_message");
    assert.equal(entry["customType"], RETRY_NUDGE_CUSTOM_TYPE);
    assert.equal(entry["display"], false);
    assert.equal(entry["content"], RETRY_NUDGE_TEXT);
    assert.ok(String(entry["content"]).length <= 400, "bounded text");
    assert.equal(String(entry["content"]).includes("make frobnicate"), false, "the command is never quoted");
    assert.equal(await finishCompleted(host), undefined, "a fired hint does not repeat on the next completed turn");
  });

  test("threshold is three identical failures of the trimmed command", async () => {
    assert.equal(RETRY_NUDGE_THRESHOLD, 3);
    const { host } = setup();
    await fail(host, "  make frobnicate  ");
    await fail(host, "make frobnicate");
    await fail(host, "make frobnicate ");
    assert.equal((await finishCompleted(host))?.continue, true, "trimmed commands are the same command");
  });

  test("alternating commands reset the streak: only consecutive identical failures count", async () => {
    const { host } = setup();
    await fail(host, "cmd-a");
    await fail(host, "cmd-a");
    await fail(host, "cmd-b");
    await fail(host, "cmd-a");
    await fail(host, "cmd-a");
    assert.equal(await finishCompleted(host), undefined, "the interruption broke the streak");
    await fail(host, "cmd-a");
    assert.equal((await finishCompleted(host))?.continue, true);
  });

  test("unknown, aborted/timed-out, nested, malformed and unrelated results never count", async () => {
    const { host } = setup();
    const ignored: Array<Record<string, unknown>> = [
      bashNoExitEvent(),
      bashNoExitEvent(),
      bashNoExitEvent(),
      bashEvent({ parentToolCallId: "outer/1" }),
      bashEvent({ parentToolCallId: "outer/1" }),
      bashEvent({ parentToolCallId: "outer/1" }),
      mutationEvent({ toolName: "read" }),
      { toolName: "bash", toolCallId: "x", input: { command: "make frobnicate" }, content: "text", isError: true },
      null as unknown as Record<string, unknown>,
      "junk" as unknown as Record<string, unknown>,
      bashEvent({ command: "   " }),
    ];
    for (const event of ignored) {
      await emit(host, "tool_result", event);
    }
    assert.equal(await finishCompleted(host), undefined);
  });

  test("a timed-out result neither counts nor breaks an otherwise consecutive streak", async () => {
    const { host } = setup();
    await fail(host);
    await emit(host, "tool_result", bashNoExitEvent());
    await fail(host);
    await fail(host);
    assert.equal((await finishCompleted(host))?.continue, true);
  });

  test("the same command succeeding resets the streak and lets a later streak fire again", async () => {
    const { host } = setup();
    await fail(host);
    await fail(host);
    await emit(host, "tool_result", bashEvent({ command: "make frobnicate", exitCode: 0 }));
    await fail(host);
    await fail(host);
    assert.equal(await finishCompleted(host), undefined, "the success reset the count");
    await fail(host);
    assert.equal((await finishCompleted(host))?.continue, true);
    // After firing, a same-command success clears the episode: a fresh streak may fire again.
    await emit(host, "tool_result", bashEvent({ command: "make frobnicate", exitCode: 0 }));
    await fail(host);
    await fail(host);
    await fail(host);
    assert.equal((await finishCompleted(host))?.continue, true);
  });

  test("a different command succeeding does not reset the streak", async () => {
    const { host } = setup();
    await fail(host, "cmd-a");
    await fail(host, "cmd-a");
    await emit(host, "tool_result", bashEvent({ command: "cmd-b", exitCode: 0 }));
    await fail(host, "cmd-a");
    assert.equal((await finishCompleted(host))?.continue, true);
  });

  test("any successful direct mutation resets the streak and a spent episode", async () => {
    for (const mutation of [
      mutationEvent(),
      mutationEvent({ toolName: "write", toolCallId: "w-1", details: { path: "src/a.ts" } }),
      mutationEvent({ toolName: "rewrite", toolCallId: "r-1" }),
      mutationEvent({
        isError: true,
        details: { files: [{ path: "src/a.ts", status: "edited" }, { path: "src/b.ts", status: "error" }] },
      }),
    ]) {
      const { host } = setup();
      await fail(host);
      await fail(host);
      await emit(host, "tool_result", mutation);
      await fail(host);
      await fail(host);
      assert.equal(await finishCompleted(host), undefined, JSON.stringify(mutation));
      await fail(host);
      assert.equal((await finishCompleted(host))?.continue, true);
    }
    // A failed or nested mutation resets nothing.
    const { host } = setup();
    await fail(host);
    await fail(host);
    await emit(host, "tool_result", mutationEvent({ isError: true, toolCallId: "bad-1" }));
    await emit(host, "tool_result", mutationEvent({ parentToolCallId: "outer/1", toolCallId: "n-1" }));
    await fail(host);
    assert.equal((await finishCompleted(host))?.continue, true);
  });

  test("before_agent_start, agent_start and the explicit session reset clear streak and episode", async () => {
    for (const resetEvent of ["before_agent_start", "agent_start"]) {
      const { host } = setup();
      await fail(host);
      await fail(host);
      await fail(host);
      await emit(host, resetEvent, { type: resetEvent });
      assert.equal(await finishCompleted(host), undefined, resetEvent);
      // The episode is spent-free again: a fresh streak fires.
      await fail(host);
      await fail(host);
      await fail(host);
      assert.equal((await finishCompleted(host))?.continue, true, `${resetEvent} re-arms`);
    }
    const { host, state } = setup();
    await fail(host);
    await fail(host);
    await fail(host);
    state.reset();
    assert.equal(await finishCompleted(host), undefined, "session_start/compact reset seam");
    assert.equal(host.handlers.get("session_start"), undefined, "no session_start handler is registered by the hook");
    assert.equal(host.handlers.get("session_compact"), undefined);
    assert.equal(host.handlers.get("session_shutdown"), undefined);
  });

  test("ignored results neither advance nor break a normalized retry streak", async () => {
    const { host } = setup();
    // Verifier case: trimmed fail, nested fail, no-exit fail, plain fail — only the two
    // direct reported failures count, and the ignored results do not break the streak.
    await emit(host, "tool_result", bashEvent({ command: "  make frobnicate  ", exitCode: 1 }));
    await emit(host, "tool_result", bashEvent({ command: "make frobnicate", exitCode: 1, parentToolCallId: "outer/1" }));
    await emit(host, "tool_result", bashNoExitEvent("make frobnicate"));
    await fail(host);
    assert.equal(await finishCompleted(host), undefined, "two counted failures do not arm");
    // A third whitespace variant reaches the normalized threshold and fires.
    await emit(host, "tool_result", bashEvent({ command: "make frobnicate ", exitCode: 1 }));
    assert.equal((await finishCompleted(host))?.continue, true);
    // Three failures of another command start a new streak but never a second hint.
    await fail(host, "other fixture command");
    await fail(host, "other fixture command");
    await fail(host, "other fixture command");
    assert.equal(await finishCompleted(host), undefined, "no second hint in the spent episode");
  });

  test("further identical failures after firing do not re-fire until a reset condition", async () => {
    const { host } = setup();
    await fail(host);
    await fail(host);
    await fail(host);
    assert.equal((await finishCompleted(host))?.continue, true);
    await fail(host);
    await fail(host);
    await fail(host);
    assert.equal(await finishCompleted(host), undefined, "the same episode never loops");
    assert.equal(await finishCompleted(host), undefined);
  });
});

describe("retry nudge boundary gating", () => {
  test("only completed turns with no tool results deliver; other turns do not consume the attempt", async () => {
    const { host } = setup();
    await fail(host);
    await fail(host);
    await fail(host);
    assert.equal(await finishCompleted(host, { toolResults: [{ toolCallId: "b" }] }), undefined);
    assert.equal(await finishCompleted(host, { outcome: "aborted" }), undefined);
    assert.equal(await finishCompleted(host, { outcome: "error" }), undefined);
    assert.equal((await finishCompleted(host))?.continue, true, "the episode survives non-delivering turns");
    assert.equal(await finishCompleted(host), undefined, "and is spent after delivery");
  });

  test("chained boundary entries are preserved exactly and the original array is not mutated", async () => {
    const { host } = setup();
    await fail(host);
    await fail(host);
    await fail(host);
    const prior = { type: "custom", customType: "other-hook", data: { seen: true } };
    const entries = [prior, { type: "context_edit", targetId: "entry-0", replacement: null }];
    const result = await finishCompleted(host, { entries, continue: true });
    assert.ok(result);
    assert.equal(result.entries.length, 3);
    assert.equal(result.entries[0], prior);
    assert.deepEqual(result.entries[1], entries[1]);
    assert.equal((result.entries[2] ?? {})["customType"], RETRY_NUDGE_CUSTOM_TYPE);
    assert.equal(result.continue, true);
    assert.equal(entries.length, 2, "the host proposal array was not mutated in place");
  });

  test("an entries proposal that already carries this hint is not duplicated and spends the episode", async () => {
    const { host } = setup();
    await fail(host);
    await fail(host);
    await fail(host);
    const result = await finishCompleted(host, {
      entries: [{ type: "custom_message", customType: RETRY_NUDGE_CUSTOM_TYPE, content: "x", display: false }],
    });
    assert.equal(result, undefined);
    assert.equal(await finishCompleted(host), undefined, "no second delivery for the same episode");
  });

  test("malformed turn_end events are ignored without consuming the attempt", async () => {
    const { host } = setup();
    await fail(host);
    await fail(host);
    await fail(host);
    for (const event of [
      turnEndEvent({ entries: undefined }),
      turnEndEvent({ toolResults: undefined }),
      turnEndEvent({ outcome: 42 }),
      turnEndEvent({ outcome: "mystery" }),
      null,
    ]) {
      assert.equal(await emit(host, "turn_end", event), undefined, JSON.stringify(event));
    }
    assert.equal((await finishCompleted(host))?.continue, true);
  });

  test("tool results are never modified: the observer returns undefined for every result", async () => {
    const { host } = setup();
    assert.equal(await emit(host, "tool_result", bashEvent({ exitCode: 1 })), undefined);
    assert.equal(await emit(host, "tool_result", bashEvent({ exitCode: 0 })), undefined);
    assert.equal(await emit(host, "tool_result", mutationEvent()), undefined);
  });

  test("registration adds handlers only for the armed hook and stays inert while disabled", async () => {
    let enabled = false;
    const host = createFakeHost();
    const state = createRetryNudgeState();
    registerRetryNudgeHook(host.pi as never, state, () => enabled);
    assert.deepEqual([...host.handlers.keys()].sort(), ["agent_start", "before_agent_start", "tool_result", "turn_end"]);
    await fail(host);
    await fail(host);
    await fail(host);
    assert.equal(await emit(host, "turn_end", turnEndEvent()), undefined, "inert while disabled");
    enabled = true;
    await fail(host);
    await fail(host);
    await fail(host);
    assert.equal(((await emit(host, "turn_end", turnEndEvent())) as TurnEndResult | undefined)?.continue, true);
    // Reload-off: an armed episode delivers nothing.
    const host2 = createFakeHost();
    let enabled2 = true;
    const state2 = createRetryNudgeState();
    registerRetryNudgeHook(host2.pi as never, state2, () => enabled2);
    await fail(host2);
    await fail(host2);
    await fail(host2);
    enabled2 = false;
    assert.equal(await emit(host2, "turn_end", turnEndEvent()), undefined, "live reload-off is inert");
  });

  test("the hint text is tool-agnostic, bounded, echoes no command and suggests inspecting and changing approach", () => {
    assert.ok(RETRY_NUDGE_TEXT.length <= 400);
    assert.match(RETRY_NUDGE_TEXT, /first failure/);
    assert.match(RETRY_NUDGE_TEXT, /change your approach/);
    assert.doesNotMatch(RETRY_NUDGE_TEXT, /`(?:edit|write|bash|explore|search|grep|read)`/);
    assert.equal(RETRY_NUDGE_TEXT.includes("make frobnicate"), false);
  });
});
