import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  VERIFICATION_NUDGE_CUSTOM_TYPE,
  VERIFICATION_NUDGE_TEXT,
  createVerificationNudgeState,
  isVerificationBashCommand,
  registerVerificationNudgeHook,
} from "../../../../lib/pi/hooks/verification-nudge.ts";
import { createFakeHost, emit, type FakeHost } from "../support.ts";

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

function bashEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const command = typeof overrides["command"] === "string" ? (overrides["command"] as string) : "npm test";
  const exitCode = typeof overrides["exitCode"] === "number" ? (overrides["exitCode"] as number) : 0;
  const rest = { ...overrides };
  delete rest["command"];
  delete rest["exitCode"];
  return {
    type: "tool_result",
    toolName: "bash",
    toolCallId: "bash-1",
    input: { command },
    content: [{ type: "text", text: "output\n" }],
    isError: exitCode !== 0,
    structuredContent: { output: "output\n", truncated: false, exit_code: exitCode },
    ...rest,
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

function setup(enabled = true): { host: FakeHost; state: ReturnType<typeof createVerificationNudgeState> } {
  const host = createFakeHost();
  const state = createVerificationNudgeState();
  registerVerificationNudgeHook(host.pi as never, state, () => enabled);
  return { host, state };
}

async function finishCompleted(host: FakeHost, overrides: Record<string, unknown> = {}): Promise<TurnEndResult | undefined> {
  return (await emit(host, "turn_end", turnEndEvent(overrides))) as TurnEndResult | undefined;
}

describe("verification command recognition", () => {
  test("recognizes project test/build/lint/typecheck commands", () => {
    for (const command of [
      "npm test",
      "npm run build",
      "npm run lint",
      "yarn test",
      "yarn build",
      "pnpm typecheck",
      "bun test",
      "npx vitest run",
      "npx jest src/a.test.ts",
      "npx tsc --noEmit",
      "./node_modules/.bin/tsc --noEmit",
      "vitest run",
      "jest",
      "node --test",
      "cargo test",
      "cargo build",
      "cargo clippy",
      "go test ./...",
      "go vet ./...",
      "make test",
      "make build",
      "python3 -m pytest -q",
      "python -m unittest discover",
      "pytest -q",
      "deno test",
      "deno check main.ts",
      "npm run check:boundaries",
      "npm run lint:fix",
      "npm run check:api",
      "npm run typecheck",
      "yarn run test:unit",
      "pnpm run build:prod",
      "npm --silent test",
      "npm run --silent test",
      "npm --loglevel=error test",
      "npm --prefix . test",
      "node --no-warnings --test",
      "eslint src",
      "tsc -p tsconfig.json",
      "mvn test",
      "./gradlew test",
    ]) {
      assert.equal(isVerificationBashCommand(command), true, command);
    }
  });

  test("refuses git, status and other shell commands", () => {
    for (const command of [
      "git status",
      "git diff",
      "git log --oneline -3",
      "echo test",
      "ls -la",
      "cat package.json",
      "npm run dev",
      "npm run latest",
      "npm run pretest",
      "npm run serve",
      "npm --silent dev",
      "node app.js --test",
      "node tools/run.ts --test",
      "npm install",
      "cargo run",
      "make clean",
      "node server.js",
      "npx cowsay hi",
      "seq 1 3",
      "npm test && echo done",
      "npm test | tail -5",
      "sh -c 'npm test'",
      "",
    ]) {
      assert.equal(isVerificationBashCommand(command), false, command);
    }
  });
});

describe("verification nudge state and boundary", () => {
  test("mutation then a completed no-tool turn nudges once with continue, never twice", async () => {
    const { host } = setup();
    assert.equal(await emit(host, "tool_result", mutationEvent()), undefined, "tool results are never modified");
    const result = await finishCompleted(host);
    assert.ok(result);
    assert.equal(result.continue, true);
    assert.equal(result.entries.length, 1);
    const entry = result.entries[0] ?? {};
    assert.equal(entry["type"], "custom_message");
    assert.equal(entry["customType"], VERIFICATION_NUDGE_CUSTOM_TYPE);
    assert.equal(entry["display"], false);
    assert.equal(entry["content"], VERIFICATION_NUDGE_TEXT);
    assert.match(String(entry["content"]), /verification was unavailable or skipped/);
    assert.ok(String(entry["content"]).length <= 400, "bounded text");
    assert.equal(await finishCompleted(host), undefined, "second finish in the same episode does not nudge again");
  });

  test("no mutation and no pending episode means no nudge", async () => {
    const { host } = setup();
    assert.equal(await finishCompleted(host), undefined);
  });

  test("a turn that still has tool results does not nudge, and the pending episode survives", async () => {
    const { host } = setup();
    await emit(host, "tool_result", mutationEvent());
    assert.equal(await finishCompleted(host, { toolResults: [{ toolCallId: "edit-1" }] }), undefined);
    const result = await finishCompleted(host);
    assert.equal(result?.continue, true);
  });

  test("aborted and error outcomes do not nudge and do not consume the attempt", async () => {
    const { host } = setup();
    await emit(host, "tool_result", mutationEvent());
    assert.equal(await finishCompleted(host, { outcome: "aborted" }), undefined);
    assert.equal(await finishCompleted(host, { outcome: "error" }), undefined);
    assert.equal((await finishCompleted(host))?.continue, true);
  });

  test("recognized verification evidence clears the episode, including a failing check", async () => {
    for (const [command, exitCode] of [
      ["npm test", 0],
      ["npm run build", 1],
      ["npx tsc --noEmit", 1],
    ] as const) {
      const { host } = setup();
      await emit(host, "tool_result", mutationEvent());
      await emit(host, "tool_result", bashEvent({ command, exitCode }));
      assert.equal(await finishCompleted(host), undefined, `${command} exit ${exitCode}`);
    }
  });

  test("a project script check (npm run check:boundaries) clears the episode", async () => {
    const { host } = setup();
    await emit(host, "tool_result", mutationEvent());
    await emit(host, "tool_result", bashEvent({ command: "npm run check:boundaries" }));
    assert.equal(await finishCompleted(host), undefined);
  });

  test("git and unrelated shell do not clear; a timed-out check without an exit status does not clear", async () => {
    for (const event of [
      bashEvent({ command: "git status" }),
      bashEvent({ command: "echo verified" }),
      bashEvent({ command: "npm run dev" }),
      {
        type: "tool_result",
        toolName: "bash",
        toolCallId: "bash-timeout",
        input: { command: "npm test" },
        content: [{ type: "text", text: "Command timed out\n" }],
        isError: true,
      },
    ]) {
      const { host } = setup();
      await emit(host, "tool_result", mutationEvent());
      await emit(host, "tool_result", event);
      assert.equal((await finishCompleted(host))?.continue, true, JSON.stringify(event["input"]));
    }
  });

  test("nested, failed no-op and malformed mutations are ignored; a partial edited batch counts", async () => {
    const ignored: Array<Record<string, unknown>> = [
      mutationEvent({ parentToolCallId: "outer/1" }),
      mutationEvent({ isError: true }),
      mutationEvent({ details: { path: "src/a.ts", changed: false } }),
      mutationEvent({ details: { path: "src/a.ts", patch: "  " } }),
      mutationEvent({ toolName: "read" }),
      { toolName: "edit" },
      null as unknown as Record<string, unknown>,
      "junk" as unknown as Record<string, unknown>,
    ];
    for (const event of ignored) {
      const { host } = setup();
      await emit(host, "tool_result", event);
      assert.equal(await finishCompleted(host), undefined, JSON.stringify(event));
    }
    const { host } = setup();
    await emit(
      host,
      "tool_result",
      mutationEvent({
        isError: true,
        details: { files: [{ path: "src/a.ts", status: "edited" }, { path: "src/b.ts", status: "error" }] },
      }),
    );
    assert.equal((await finishCompleted(host))?.continue, true, "edited file of a partial batch is a mutation");
  });

  test("nested and malformed verification evidence is ignored", async () => {
    for (const event of [
      bashEvent({ parentToolCallId: "outer/1" }),
      { toolName: "bash", toolCallId: "x", input: { command: "npm test" }, content: "text", isError: false },
    ]) {
      const { host } = setup();
      await emit(host, "tool_result", mutationEvent());
      await emit(host, "tool_result", event);
      assert.equal((await finishCompleted(host))?.continue, true, JSON.stringify(event));
    }
  });

  test("verification observed before a mutation does not cover that mutation", async () => {
    const { host } = setup();
    await emit(host, "tool_result", bashEvent({ command: "npm test" }));
    await emit(host, "tool_result", mutationEvent());
    assert.equal((await finishCompleted(host))?.continue, true);
  });

  test("a new mutation after verification opens a new episode that may nudge once", async () => {
    const { host } = setup();
    await emit(host, "tool_result", mutationEvent());
    await emit(host, "tool_result", bashEvent({ command: "npm test" }));
    await emit(host, "tool_result", mutationEvent({ toolCallId: "edit-2" }));
    assert.equal((await finishCompleted(host))?.continue, true);
    assert.equal(await finishCompleted(host), undefined);
  });

  test("a new mutation after the nudge but before verification does not re-arm the episode", async () => {
    const { host } = setup();
    await emit(host, "tool_result", mutationEvent());
    assert.equal((await finishCompleted(host))?.continue, true);
    await emit(host, "tool_result", mutationEvent({ toolCallId: "edit-2" }));
    assert.equal(await finishCompleted(host), undefined, "still one nudge for the unverified episode");
  });

  test("a new user prompt and agent start reset the episode; session reset is explicit state", async () => {
    for (const resetEvent of ["before_agent_start", "agent_start"]) {
      const { host } = setup();
      await emit(host, "tool_result", mutationEvent());
      await emit(host, resetEvent, { type: resetEvent });
      assert.equal(await finishCompleted(host), undefined, resetEvent);
    }
    const { host, state } = setup();
    await emit(host, "tool_result", mutationEvent());
    state.reset();
    assert.equal(await finishCompleted(host), undefined, "session_start reset seam");
    assert.equal(host.handlers.get("session_start"), undefined, "no session_start handler is registered");
  });

  test("chained boundary entries are preserved exactly and the original array is not mutated", async () => {
    const { host } = setup();
    await emit(host, "tool_result", mutationEvent());
    const prior = { type: "custom", customType: "other-hook", data: { seen: true } };
    const entries = [prior, { type: "context_edit", targetId: "entry-0", replacement: null }];
    const result = await finishCompleted(host, { entries, continue: true });
    assert.ok(result);
    assert.equal(result.entries.length, 3);
    assert.equal(result.entries[0], prior, "original entry object preserved");
    assert.deepEqual(result.entries[1], entries[1]);
    assert.equal((result.entries[2] ?? {})["customType"], VERIFICATION_NUDGE_CUSTOM_TYPE);
    assert.equal(result.continue, true);
    assert.equal(entries.length, 2, "the host proposal array was not mutated in place");
  });

  test("an entries proposal that already carries this nudge is not duplicated", async () => {
    const { host } = setup();
    await emit(host, "tool_result", mutationEvent());
    const result = await finishCompleted(host, {
      entries: [{ type: "custom_message", customType: VERIFICATION_NUDGE_CUSTOM_TYPE, content: "x", display: false }],
    });
    assert.equal(result, undefined);
  });

  test("malformed turn_end events are ignored without consuming the attempt", async () => {
    const { host } = setup();
    await emit(host, "tool_result", mutationEvent());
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

  test("registration adds no hooks while disabled in effect and stays inert until enabled", async () => {
    let enabled = false;
    const host = createFakeHost();
    const state = createVerificationNudgeState();
    registerVerificationNudgeHook(host.pi as never, state, () => enabled);
    await emit(host, "tool_result", mutationEvent());
    assert.equal(await emit(host, "turn_end", turnEndEvent()), undefined);
    enabled = true;
    await emit(host, "tool_result", mutationEvent({ toolCallId: "edit-2" }));
    assert.equal(((await emit(host, "turn_end", turnEndEvent())) as TurnEndResult | undefined)?.continue, true);
  });

  test("the nudge text names no tool and asks for verification or an explicit skip statement", () => {
    assert.doesNotMatch(VERIFICATION_NUDGE_TEXT, /`(?:edit|write|bash|explore|search|grep|read)` tool/);
    assert.match(VERIFICATION_NUDGE_TEXT, /run the project's relevant verification/);
    assert.match(VERIFICATION_NUDGE_TEXT, /explicitly that verification was unavailable or skipped/);
  });
});
