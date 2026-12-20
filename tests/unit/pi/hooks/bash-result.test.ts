import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  RECALL_OMITTED_LABEL,
  processBashResult,
  readBashFacts,
  registerBashResultHook,
  type BashResultRegistration,
} from "../../../../lib/pi/hooks/bash-result.ts";
import {
  createGuidanceLatch,
  rearmLatchForResultEvent,
  rearmLanesForTool,
  successfulDirectToolName,
} from "../../../../lib/pi/hooks/guidance-latch.ts";
import type { ExplorePlan } from "../../../../lib/pi/tools/explore.ts";
import { fixture } from "../../output/support.ts";
import { createFakeHost, createRecordingRecallService, emit, type FakeHost } from "../support.ts";

const FAILING_VITEST = fixture("vitest/failing-5-of-100.txt");

interface HookSetup {
  host: FakeHost;
  recall: ReturnType<typeof createRecordingRecallService>;
  features: { outputShaping: boolean; recall: boolean; augmentation?: boolean };
  /** Set to undefined to simulate a store that could not be opened. */
  service?: ReturnType<typeof createRecordingRecallService>;
  registration: BashResultRegistration;
}

function setup(
  options: {
    outputShaping?: boolean;
    recall?: boolean;
    storeUnavailable?: boolean;
    augmentation?: boolean;
    authorization?: () => ExplorePlan;
  } = {},
): HookSetup {
  const host = createFakeHost();
  const recall = createRecordingRecallService();
  const features = {
    outputShaping: options.outputShaping ?? true,
    recall: options.recall ?? true,
    ...(options.augmentation === undefined ? {} : { augmentation: options.augmentation }),
  };
  const state = { host, recall, features } as HookSetup;
  if (options.storeUnavailable !== true) {
    state.service = recall;
  }
  state.registration = registerBashResultHook(host.pi as never, {
    features: () => state.features,
    recallService: () => state.service,
    scope: () => ({ workspaceId: "ws-alpha", sessionId: "session-a", branchId: "branch-1" }),
    ...(options.authorization === undefined ? {} : { authorization: options.authorization }),
  });
  return state;
}

interface EventOverrides {
  toolCallId?: string;
  toolName?: string;
  parentToolCallId?: string;
  command?: string;
  contentText?: string;
  details?: Record<string, unknown> | undefined;
  structuredContent?: Record<string, unknown> | undefined;
  isError?: boolean;
}

function bashEvent(overrides: EventOverrides = {}): Record<string, unknown> {
  const text = overrides.contentText ?? "visible text\n";
  const structured =
    "structuredContent" in overrides
      ? overrides.structuredContent
      : { output: text, truncated: false, exit_code: 0, wall_time_seconds: 0.2 };
  const event: Record<string, unknown> = {
    type: "tool_result",
    toolName: overrides.toolName ?? "bash",
    toolCallId: overrides.toolCallId ?? "call-1",
    input: { command: overrides.command ?? "git log --oneline -8" },
    content: [{ type: "text", text }],
    isError: overrides.isError ?? false,
  };
  if (structured !== undefined) {
    event["structuredContent"] = structured;
  }
  if (overrides.details !== undefined) {
    event["details"] = overrides.details;
  }
  if (overrides.parentToolCallId !== undefined) {
    event["parentToolCallId"] = overrides.parentToolCallId;
  }
  return event;
}

const DISPLAY_TRUNCATION = {
  truncation: { truncated: true, truncatedBy: "lines", totalLines: 2500, totalBytes: 12_000, outputLines: 2000, outputBytes: 10_000 },
  fullOutputPath: "/tmp/pi-bash-deadbeef.log",
};

describe("bash capture facts", () => {
  test("reads the complete structured output with a known exit code", () => {
    const facts = readBashFacts(bashEvent({ structuredContent: { output: "a\nb\n", truncated: false, exit_code: 1 } }));
    assert.ok(facts);
    assert.equal(facts.capturedText, "a\nb\n");
    assert.equal(facts.visibleText, "visible text\n");
    assert.equal(facts.exitCode, 1);
    assert.equal(facts.captureLevel, "host-received");
    assert.equal(facts.completeness, "complete");
    assert.equal(facts.displayOmitted, undefined);
  });

  test("a truncated structured payload is partial, never complete", () => {
    const facts = readBashFacts(
      bashEvent({ structuredContent: { output: "first\n[... 900 bytes omitted ...]\nlast\n", truncated: true, exit_code: 0 } }),
    );
    assert.ok(facts);
    assert.equal(facts.completeness, "partial");
    assert.equal(facts.captureLevel, "partial");
  });

  test("a spill failure is partial even when the payload itself is not truncated", () => {
    for (const event of [
      bashEvent({ structuredContent: { output: "out\n", truncated: false, exit_code: 0, full_output_error: "ENOSPC" } }),
      bashEvent({ details: { fullOutputError: "ENOSPC" } }),
    ]) {
      const facts = readBashFacts(event);
      assert.ok(facts);
      assert.equal(facts.completeness, "partial", JSON.stringify(event));
    }
  });

  test("an interrupted call has no exit status and falls back to the visible text", () => {
    const facts = readBashFacts(
      bashEvent({ contentText: "partial output\nCommand timed out after 1 seconds\n", structuredContent: undefined, isError: true }),
    );
    assert.ok(facts);
    assert.equal(facts.exitCode, undefined);
    assert.equal(facts.capturedText, "partial output\nCommand timed out after 1 seconds\n");
    assert.equal(facts.completeness, "partial");
    assert.equal(facts.captureLevel, "partial");
  });

  test("an exit code that is not a number is not reported", () => {
    const facts = readBashFacts(bashEvent({ structuredContent: { output: "out\n", truncated: false, exit_code: "0" } }));
    assert.ok(facts);
    assert.equal(facts.exitCode, undefined);
  });

  test("display truncation is reported as omitted lines and bytes, not as data loss", () => {
    const facts = readBashFacts(bashEvent({ details: DISPLAY_TRUNCATION }));
    assert.ok(facts);
    assert.deepEqual(facts.displayOmitted, {
      lines: 500,
      bytes: 2_000,
      totalLines: 2500,
      totalBytes: 12_000,
    });
    assert.equal(facts.completeness, "complete");
  });

  test("a malformed event is rejected instead of throwing", () => {
    for (const event of [
      undefined,
      null,
      42,
      {},
      { toolName: "bash" },
      { toolName: "bash", toolCallId: "x", input: {}, content: "text", isError: false },
      { toolName: "read", toolCallId: "x", input: {}, content: [], isError: false },
    ]) {
      assert.equal(readBashFacts(event), undefined, JSON.stringify(event));
    }
  });
});

describe("the bash result hook", () => {
  test("does nothing at all while both gate arms are off", async () => {
    const state = setup({ outputShaping: false, recall: false });
    const event = bashEvent({ command: "npx vitest run", contentText: FAILING_VITEST, isError: true });

    assert.equal(await emit(state.host, "tool_result", event), undefined);
    assert.equal(state.recall.captures.length, 0);
  });

  test("registers exactly one tool_result handler", () => {
    const state = setup();
    assert.equal(state.host.handlers.get("tool_result")?.length, 1);
  });

  test("stores the complete output and replaces the text with the shaped result", async () => {
    const state = setup({ outputShaping: true, recall: true });
    const event = bashEvent({
      command: "npx vitest run",
      contentText: FAILING_VITEST,
      isError: true,
      structuredContent: { output: FAILING_VITEST, truncated: false, exit_code: 1 },
    });

    const patch = (await emit(state.host, "tool_result", event)) as Record<string, unknown>;

    assert.equal(state.recall.captures.length, 1);
    const capture = state.recall.captures[0];
    assert.equal(capture?.command, "npx vitest run");
    assert.equal(capture?.outputText, FAILING_VITEST);
    assert.equal(capture?.exitCode, 1);
    assert.equal(capture?.captureLevel, "host-received");
    assert.equal(capture?.completeness, "complete");
    assert.equal(capture?.callId, "call-1");
    assert.equal(capture?.branchId, "branch-1");

    assert.ok(patch);
    const blocks = patch["content"] as Array<{ type: string; text: string }>;
    assert.equal(blocks.length, 1);
    assert.match(blocks[0]?.text ?? "", /^Execution: FAILED \(exit 1\)$/m);
    assert.match(blocks[0]?.text ?? "", /Recall: Rabc123-001 for the exact captured output\./);
    // The host drops the structured payload unless the hook returns it unchanged.
    assert.equal(patch["structuredContent"], event["structuredContent"]);
    assert.equal("isError" in patch, false);
    assert.equal(patch["details"], undefined);
  });

  test("keeps the host details unchanged when it returns a new content", async () => {
    const state = setup({ outputShaping: true, recall: true });
    const details = { truncation: { truncated: false } };
    const event = bashEvent({ command: "npx vitest run", contentText: FAILING_VITEST, details });

    const patch = (await emit(state.host, "tool_result", event)) as Record<string, unknown>;

    assert.equal(patch["details"], details);
  });

  test("appends one factual line when the display was cut and the complete output is stored", async () => {
    const state = setup({ outputShaping: false, recall: true });
    const event = bashEvent({
      command: "seq 1 2500",
      contentText: "1\n2\n[... 2300 lines truncated ...]\n2500\n",
      details: DISPLAY_TRUNCATION,
      structuredContent: { output: "1\n2\n", truncated: false, exit_code: 0 },
    });

    const patch = (await emit(state.host, "tool_result", event)) as Record<string, unknown>;
    const blocks = patch["content"] as Array<{ type: string; text: string }>;
    const text = blocks[0]?.text ?? "";

    assert.ok(text.startsWith("1\n2\n[..."));
    const appended = text.split("\n").filter((line) => line.startsWith(RECALL_OMITTED_LABEL));
    assert.equal(appended.length, 1);
    assert.match(appended[0] ?? "", /Rabc123-001/);
    assert.match(appended[0] ?? "", /500 of 2500 lines/);
    assert.match(appended[0] ?? "", /2000 of 12000 bytes/);
    assert.match(appended[0] ?? "", /recall tool with id "Rabc123-001"/);
    assert.equal(patch["structuredContent"], event["structuredContent"]);
  });

  test("never appends a recall line when the capture is not complete", async () => {
    const state = setup({ outputShaping: false, recall: true });
    const event = bashEvent({
      details: DISPLAY_TRUNCATION,
      structuredContent: { output: "first\nlast\n", truncated: true, exit_code: 0 },
    });

    assert.equal(await emit(state.host, "tool_result", event), undefined);
    assert.equal(state.recall.captures.length, 1);
    assert.equal(state.recall.captures[0]?.completeness, "partial");
  });

  test("never appends a recall line when the display was not truncated", async () => {
    const state = setup({ outputShaping: false, recall: true });
    const event = bashEvent({ structuredContent: { output: "small\n", truncated: false, exit_code: 0 } });
    assert.equal(await emit(state.host, "tool_result", event), undefined);
  });

  test("stores an interrupted result as partial and says nothing in the content", async () => {
    const state = setup({ outputShaping: true, recall: true });
    const event = bashEvent({
      command: "sleep 5",
      contentText: "Command aborted\n",
      isError: true,
      structuredContent: undefined,
    });

    assert.equal(await emit(state.host, "tool_result", event), undefined);
    assert.equal(state.recall.captures.length, 1);
    assert.equal(state.recall.captures[0]?.completeness, "partial");
    assert.equal(state.recall.captures[0]?.captureLevel, "partial");
    assert.equal(state.recall.captures[0]?.exitCode, undefined);
  });

  test("a nested call is stored but never modified", async () => {
    const state = setup({ outputShaping: true, recall: true });
    const event = bashEvent({
      parentToolCallId: "outer/1",
      command: "npx vitest run",
      contentText: FAILING_VITEST,
      structuredContent: { output: FAILING_VITEST, truncated: false, exit_code: 1 },
      isError: true,
    });

    assert.equal(await emit(state.host, "tool_result", event), undefined);
    assert.equal(state.recall.captures.length, 1);
    assert.equal(state.recall.captures[0]?.callId, "call-1");
  });

  test("a nested call is not stored either when recall is off", async () => {
    const state = setup({ outputShaping: true, recall: false });
    const event = bashEvent({ parentToolCallId: "outer/1", command: "npx vitest run", contentText: FAILING_VITEST });
    assert.equal(await emit(state.host, "tool_result", event), undefined);
    assert.equal(state.recall.captures.length, 0);
  });

  test("processes each tool call id once", async () => {
    const state = setup({ outputShaping: true, recall: true });
    const event = bashEvent({ command: "npx vitest run", contentText: FAILING_VITEST });
    const first = await emit(state.host, "tool_result", event);
    const second = await emit(state.host, "tool_result", event);

    assert.ok(first);
    assert.equal(second, undefined);
    assert.equal(state.recall.captures.length, 1);
  });

  test("shapes without a recall reference when only output shaping is on", async () => {
    const state = setup({ outputShaping: true, recall: false });
    const event = bashEvent({ command: "npx vitest run", contentText: FAILING_VITEST, isError: true });
    const patch = (await emit(state.host, "tool_result", event)) as Record<string, unknown>;
    const text = (patch["content"] as Array<{ text: string }>)[0]?.text ?? "";

    assert.equal(state.recall.captures.length, 0);
    assert.match(text, /Recall: none \(captured output not stored\)\./);
  });

  test("passes the result through unchanged when only recall is on and the display was not cut", async () => {
    const state = setup({ outputShaping: false, recall: true });
    const event = bashEvent({ command: "npx vitest run", contentText: FAILING_VITEST, isError: true });
    assert.equal(await emit(state.host, "tool_result", event), undefined);
    assert.equal(state.recall.captures.length, 1);
  });

  test("passes everything through when the store could not be opened", async () => {
    const state = setup({ outputShaping: true, recall: true, storeUnavailable: true });
    const event = bashEvent({
      command: "npx vitest run",
      contentText: FAILING_VITEST,
      details: DISPLAY_TRUNCATION,
      isError: true,
    });

    assert.equal(await emit(state.host, "tool_result", event), undefined);
  });

  test("passes everything through when the capture write fails", async () => {
    const state = setup({ outputShaping: true, recall: true });
    assert.ok(state.recall);
    state.recall.captureOutcome = { status: "unavailable", reason: "budget-exceeded" };
    const event = bashEvent({
      command: "npx vitest run",
      contentText: FAILING_VITEST,
      details: DISPLAY_TRUNCATION,
      isError: true,
    });

    assert.equal(await emit(state.host, "tool_result", event), undefined);
  });

  test("never throws into the host when the store throws", async () => {
    const state = setup({ outputShaping: true, recall: true });
    assert.ok(state.recall);
    state.recall.captureThrows = true;
    const event = bashEvent({ command: "npx vitest run", contentText: FAILING_VITEST, isError: true });

    assert.equal(await emit(state.host, "tool_result", event), undefined);
  });

  test("never throws into the host when the feature lookup throws", async () => {
    const host = createFakeHost();
    registerBashResultHook(host.pi as never, {
      features: () => {
        throw new Error("no config");
      },
      recallService: () => undefined,
      scope: () => ({ workspaceId: "ws", sessionId: "s", branchId: "b" }),
    });
    const handler = host.handlers.get("tool_result")?.[0];
    assert.ok(handler);
    assert.equal(await processBashResult(bashEvent(), undefined, new Set()), undefined);
  });

  test("ignores every non-bash tool result", async () => {
    const state = setup({ outputShaping: true, recall: true });
    for (const toolName of ["read", "grep", "edit", "codemode"]) {
      assert.equal(await emit(state.host, "tool_result", bashEvent({ toolName })), undefined);
    }
    assert.equal(state.recall.captures.length, 0);
  });

  test("passes through when the output shaping engine keeps the original text", async () => {
    const state = setup({ outputShaping: true, recall: false });
    const event = bashEvent({ command: "seq 1 3", contentText: "1\n2\n3\n", structuredContent: { output: "1\n2\n3\n", truncated: false, exit_code: 0 } });
    assert.equal(await emit(state.host, "tool_result", event), undefined);
  });
});

/* -------------------------------------------------------------------------- */
/* One-shot guidance latch (T1): a literal capture is annotated once per lane */
/* -------------------------------------------------------------------------- */

const ANNOTATION_OPEN = "[pi-code-intelligence annotation]";
let guidanceSeq = 0;

function guidanceSetup(options: {
  authorization?: () => ExplorePlan;
} = {}): HookSetup {
  return setup({ outputShaping: false, recall: false, augmentation: true, ...options });
}

/** Delivered text of one literal bash capture, or undefined when the hook passed it through. */
async function bashCapture(
  state: HookSetup,
  command: string,
  options: { parentToolCallId?: string } = {},
): Promise<string | undefined> {
  guidanceSeq += 1;
  const patch = (await emit(
    state.host,
    "tool_result",
    bashEvent({ toolCallId: `guide-${guidanceSeq}`, command, parentToolCallId: options.parentToolCallId }),
  )) as Record<string, unknown> | undefined;
  return (patch?.["content"] as Array<{ text: string }> | undefined)?.[0]?.text;
}

function annotated(text: string | undefined): boolean {
  return text !== undefined && text.includes(ANNOTATION_OPEN);
}

/** One direct-or-nested structured result of another tool, as the host reports it. */
async function toolResult(
  state: HookSetup,
  toolName: string,
  options: { isError?: boolean; parentToolCallId?: string } = {},
): Promise<void> {
  guidanceSeq += 1;
  await emit(state.host, "tool_result", {
    type: "tool_result",
    toolName,
    toolCallId: `${toolName}-${guidanceSeq}`,
    input: {},
    content: [{ type: "text", text: "ok\n" }],
    isError: options.isError ?? false,
    structuredContent: { output: "ok\n" },
    ...(options.parentToolCallId === undefined ? {} : { parentToolCallId: options.parentToolCallId }),
  });
}

describe("the literal-capture annotation is one-shot per lane", () => {
  test("the first qualifying capture is annotated and an identical second capture is not", async () => {
    const state = guidanceSetup();
    const first = await bashCapture(state, "grep -rn timeout lib");
    assert.equal(annotated(first), true, `first capture annotated: ${String(first)}`);
    assert.equal(first?.startsWith("visible text\n"), true, "host bytes stay an exact prefix");
    assert.equal(await bashCapture(state, "grep -rn timeout lib"), undefined, "second capture gets no annotation");
    assert.equal(await bashCapture(state, "grep -rn timeout lib"), undefined, "repeated captures do not rearm");
  });

  test("lanes are independent: latching search does not latch read or path-search", async () => {
    const state = guidanceSetup();
    assert.equal(annotated(await bashCapture(state, "grep -rn timeout lib")), true);
    assert.equal(annotated(await bashCapture(state, "cat src/a.ts")), true, "read lane still open");
    assert.equal(annotated(await bashCapture(state, "find src -name a.ts")), true, "path-search lane still open");
    assert.equal(await bashCapture(state, "grep -rn timeout lib"), undefined, "search stays latched");
    assert.equal(await bashCapture(state, "cat src/a.ts"), undefined, "read stays latched");
  });

  test("a successful direct search result re-arms search; failed, nested and unrelated results do not", async () => {
    const state = guidanceSetup();
    assert.equal(annotated(await bashCapture(state, "grep -rn timeout lib")), true);
    await toolResult(state, "search", { isError: true });
    assert.equal(await bashCapture(state, "grep -rn timeout lib"), undefined, "a failed search does not rearm");
    await toolResult(state, "search", { parentToolCallId: "outer/1" });
    assert.equal(await bashCapture(state, "grep -rn timeout lib"), undefined, "a nested search does not rearm");
    await toolResult(state, "edit");
    await toolResult(state, "write");
    assert.equal(await bashCapture(state, "grep -rn timeout lib"), undefined, "edit/write do not rearm");
    await toolResult(state, "search");
    assert.equal(annotated(await bashCapture(state, "grep -rn timeout lib")), true, "a direct successful search re-arms");
    assert.equal(await bashCapture(state, "grep -rn timeout lib"), undefined, "and latches again at once");
  });

  test("a successful read re-arms both read lanes, and ls/find re-arm path-search", async () => {
    const state = guidanceSetup();
    assert.equal(annotated(await bashCapture(state, "cat src/a.ts")), true);
    assert.equal(annotated(await bashCapture(state, "sed -n 1,3p src/a.ts")), true);
    assert.equal(annotated(await bashCapture(state, "find src -name a.ts")), true);
    await toolResult(state, "read");
    assert.equal(annotated(await bashCapture(state, "cat src/a.ts")), true, "read re-armed");
    assert.equal(annotated(await bashCapture(state, "sed -n 1,3p src/a.ts")), true, "ranged-read re-armed by read");
    assert.equal(await bashCapture(state, "find src -name a.ts"), undefined, "read does not rearm path-search");
    await toolResult(state, "ls");
    assert.equal(annotated(await bashCapture(state, "find src -name a.ts")), true, "ls re-arms path-search");
  });

  test("a new user prompt (before_agent_start) clears every latch once the turn reset is enabled", async () => {
    const state = guidanceSetup();
    assert.equal(annotated(await bashCapture(state, "grep -rn timeout lib")), true);
    assert.equal(await bashCapture(state, "grep -rn timeout lib"), undefined);
    state.registration.enableTurnReset();
    await emit(state.host, "before_agent_start", {});
    assert.equal(annotated(await bashCapture(state, "grep -rn timeout lib")), true, "the new prompt re-arms");
  });

  test("resetGuidance() clears every latch (the composition calls it from session_start)", async () => {
    const state = guidanceSetup();
    assert.equal(annotated(await bashCapture(state, "cat src/a.ts")), true);
    assert.equal(await bashCapture(state, "cat src/a.ts"), undefined);
    state.registration.resetGuidance();
    assert.equal(annotated(await bashCapture(state, "cat src/a.ts")), true, "the reset re-arms");
  });

  test("registration adds no lifecycle handler and the turn reset enables lazily, exactly once", async () => {
    const state = guidanceSetup();
    assert.equal(state.host.handlers.get("session_start"), undefined, "no session_start handler at load");
    assert.equal(state.host.handlers.get("before_agent_start"), undefined, "no before_agent_start handler at load");
    assert.deepEqual(state.registration.enableTurnReset(), { registered: true });
    assert.equal(state.host.handlers.get("before_agent_start")?.length, 1);
    assert.deepEqual(state.registration.enableTurnReset(), { registered: false });
    assert.equal(state.host.handlers.get("before_agent_start")?.length, 1, "a second enable registers nothing");
    assert.equal(state.host.handlers.get("session_start"), undefined, "still no session_start handler");
  });

  test("no latch is set unless an annotation is actually appended", async () => {
    const state = guidanceSetup();
    assert.equal(await bashCapture(state, "git log --oneline -8"), undefined, "a non-literal command gets nothing");
    assert.equal(
      await bashCapture(state, "grep -rn timeout lib", { parentToolCallId: "outer/1" }),
      undefined,
      "a nested capture is never annotated",
    );
    state.features.augmentation = false;
    assert.equal(await bashCapture(state, "grep -rn timeout lib"), undefined, "arm off: nothing appended");
    state.features.augmentation = true;
    assert.equal(annotated(await bashCapture(state, "grep -rn timeout lib")), true, "none of the above latched search");
  });
});

describe("the annotation publishes unconditional base-tool guidance", () => {
  test("a search capture names the published grep alternative and no optional tool", async () => {
    const state = guidanceSetup();
    const text = await bashCapture(state, "grep -rn timeout lib");
    assert.equal(annotated(text), true, `annotated: ${String(text)}`);
    assert.match(text ?? "", /`grep` tool/);
    for (const optional of ["explore", "recall", "codemode"]) {
      assert.doesNotMatch(text ?? "", new RegExp("`" + optional + "`"), `${optional} is optional and never advertised`);
    }
  });

  test("a read capture names the read tool", async () => {
    const state = guidanceSetup();
    const text = await bashCapture(state, "cat src/a.ts");
    assert.equal(annotated(text), true, `annotated: ${String(text)}`);
    assert.match(text ?? "", /`read` tool/);
  });

  test("a complete base surface does not advertise disabled explore", async () => {
    const state = guidanceSetup({
      authorization: () => ({
        status: "authorized",
        tools: ["read", "edit", "write", "bash", "search", "grep", "find", "ls"],
        providers: { lazyIndex: false },
        defaults: { role: "default", modelProfile: "universal" },
      }),
    });
    for (const command of ["grep -rn token src", "find src -name a.ts"]) {
      const text = await bashCapture(state, command);
      assert.ok(text && annotated(text));
      assert.doesNotMatch(text, /`explore`/);
    }
  });

  test("an authorization plan does not strip the published alternatives", async () => {
    const state = guidanceSetup({
      authorization: () => ({
        status: "authorized",
        tools: ["read"],
        providers: {},
        defaults: { role: "default", modelProfile: "universal" },
      }),
    });
    const text = await bashCapture(state, "grep -rn timeout lib");
    assert.equal(annotated(text), true);
    assert.match(text ?? "", /`grep` tool/);
    assert.doesNotMatch(text ?? "", /`explore`/, "optional explore is never advertised");
  });
});

describe("the guidance latch itself", () => {
  test("lanes latch and release independently, and reset clears all", () => {
    const latch = createGuidanceLatch();
    assert.equal(latch.isLatched("search"), false);
    latch.acquire("search");
    latch.acquire("read");
    assert.equal(latch.isLatched("search"), true);
    latch.release("search");
    assert.equal(latch.isLatched("search"), false);
    assert.equal(latch.isLatched("read"), true, "releasing one lane leaves the others");
    latch.reset();
    assert.equal(latch.isLatched("read"), false);
  });

  test("only the lane's own direct successful tools re-arm it", () => {
    assert.deepEqual(rearmLanesForTool("search"), ["search"]);
    assert.deepEqual(rearmLanesForTool("find"), ["path-search"]);
    assert.deepEqual(rearmLanesForTool("read"), ["read", "ranged-read"]);
    for (const tool of ["bash", "edit", "write", "explore", "codemode"]) {
      assert.deepEqual(rearmLanesForTool(tool), [], `${tool} re-arms nothing`);
    }
    const latch = createGuidanceLatch();
    latch.acquire("search");
    const cleared = rearmLatchForResultEvent(latch, {
      toolName: "edit",
      toolCallId: "x-1",
      isError: false,
    });
    assert.deepEqual(cleared, []);
    assert.equal(latch.isLatched("search"), true);
  });

  test("a failed, cancelled-shape or nested result is not a successful direct result", () => {
    assert.equal(successfulDirectToolName({ toolName: "search", toolCallId: "x", isError: false }), "search");
    assert.equal(successfulDirectToolName({ toolName: "search", toolCallId: "x", isError: true }), undefined);
    assert.equal(
      successfulDirectToolName({ toolName: "search", toolCallId: "x", isError: false, parentToolCallId: "outer" }),
      undefined,
    );
    assert.equal(successfulDirectToolName({ toolName: "search", isError: false }), undefined);
    assert.equal(successfulDirectToolName(null), undefined);
  });
});
