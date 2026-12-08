/**
 * SPIKE-04, questions (a)-(c): what a request-time extension can observe about the outgoing
 * context on Pi 1.8.0, how additive system sections behave beside another extension, and what
 * survives a forced prompt and a task-level custom message.
 *
 * Every case runs one real `pi --mode rpc` host with an isolated agent directory and a scripted
 * in-process provider that records the exact transcript it receives per model request. The
 * assertions state observed host behavior, not intended behavior; `docs/adrs/0010-context-visibility.md`
 * records the same facts with the Pi source lines behind them.
 */

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { NEIGHBOR_FORCE_PROMPT_ENV, NEIGHBOR_SECTION_ENV } from "./neighbor-extension.ts";
import {
  CUSTOM_MESSAGE_ENV,
  FORCE_PROMPT_ENV,
  ON_PAYLOAD_ENV,
  REWRITE_PAYLOAD_ENV,
  SECTION_ENV,
} from "./probe-extension.ts";
import {
  events,
  findHost,
  NEIGHBOR_EXTENSION,
  keepsPrefix,
  makeScratch,
  recordsForRequest,
  requestAt,
  providerRequests,
  SKIP_HOST,
  startHost,
  toolCallIds,
  type HostBinary,
  type HostSession,
  type Scratch,
} from "./support.ts";

const SKIP = SKIP_HOST;
const READ_ALPHA = { calls: [{ tool: "read", args: { path: "alpha.txt" }, callId: "call-alpha" }] };

let host: HostBinary | undefined;
const scratches: Scratch[] = [];

before(() => {
  host = findHost();
});

after(() => {
  for (const scratch of scratches) scratch.dispose();
});

interface CaseInput {
  readonly plan: Parameters<typeof startHost>[0]["plan"];
  readonly neighbors?: readonly string[];
  readonly probeFirst?: boolean;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly files?: Readonly<Record<string, string>>;
}

/** Starts one isolated host inside its own scratch root. */
async function open(input: CaseInput): Promise<HostSession> {
  if (host === undefined) {
    throw new Error("host case started without a host");
  }
  const scratch = makeScratch("pi-visibility-");
  scratches.push(scratch);
  return await startHost({
    host,
    scratch,
    plan: input.plan,
    ...(input.neighbors === undefined ? {} : { neighbors: input.neighbors }),
    ...(input.probeFirst === undefined ? {} : { probeFirst: input.probeFirst }),
    ...(input.env === undefined ? {} : { env: input.env }),
    files: { "alpha.txt": "ALPHA_MARKER\n", "beta.txt": "BETA_MARKER\n", ...(input.files ?? {}) },
  });
}

/** Message hashes in order, the comparable form of a recorded message list. */
function hashes(record: { messages?: readonly { hash: string }[] } | undefined): string[] {
  return (record?.messages ?? []).map((message) => message.hash);
}

function roles(record: { messages?: readonly { role: string }[] } | undefined): string[] {
  return (record?.messages ?? []).map((message) => message.role);
}

describe("(a) what an extension can read about the outgoing context", () => {
  test("the request-time events show the transcript the transport receives, including tool results", async (t) => {
    if (host === undefined) {
      t.skip(SKIP);
      return;
    }
    const session = await open({
      plan: { responses: [READ_ALPHA, { text: "done" }] },
    });
    try {
      await session.prompt("first task");
    } finally {
      await session.close();
    }
    const records = session.observations();
    const requests = providerRequests(records);
    assert.equal(requests.length, 2, "one run with a tool call is two model requests");

    // `context` shows the conversation only: Pi keeps the prompt and tool state itself.
    const contextOne = recordsForRequest(records, 1, "context")[0];
    assert.deepEqual(roles(contextOne), ["user"]);
    assert.equal(contextOne?.messages?.[0]?.text, "first task");

    // `context_with_system` shows the full transcript, leading system message first.
    const fullOne = recordsForRequest(records, 1, "context_with_system")[0];
    assert.deepEqual(roles(fullOne), ["system", "user"]);
    assert.ok(fullOne?.messages?.[0]?.sections?.includes("preamble"));
    assert.deepEqual(fullOne?.messages?.[0]?.tools, ["read"]);

    // The transport received exactly the message list `context_with_system` was shown.
    assert.deepEqual(hashes(requestAt(records, 1)), hashes(fullOne));

    // The tool result is delivered as an event, and is in the next request only.
    const toolResult = events(records, "tool_result")[0];
    assert.equal(toolResult?.toolName, "read");
    assert.equal(toolResult?.toolCallId, "call-alpha");
    assert.equal(toolResult?.isError, false);
    assert.match(toolResult?.text ?? "", /ALPHA_MARKER/);
    assert.deepEqual(toolCallIds(requestAt(records, 1)), []);
    const contextTwo = recordsForRequest(records, 2, "context")[0];
    assert.deepEqual(roles(contextTwo), ["user", "assistant", "toolResult"]);
    assert.deepEqual(toolCallIds(contextTwo), ["call-alpha"]);
    assert.deepEqual(toolCallIds(requestAt(records, 2)), ["call-alpha"]);
    assert.ok(
      (toolResult?.seq ?? Number.MAX_SAFE_INTEGER) < (contextTwo?.seq ?? 0),
      "the result is only visible in a request that starts after the tool_result event",
    );

    // Nothing about the prompt changed between the two requests.
    assert.equal(requestAt(records, 1).systemPromptHash, requestAt(records, 2).systemPromptHash);
    assert.ok(keepsPrefix(requestAt(records, 1), requestAt(records, 2)));
  });

  test("before_provider_request fires only when the transport calls onPayload, and a rewrite is applied", async (t) => {
    if (host === undefined) {
      t.skip(SKIP);
      return;
    }
    const calling = await open({
      plan: { responses: [{ text: "done" }] },
      env: { [REWRITE_PAYLOAD_ENV]: "1" },
    });
    try {
      await calling.prompt("payload observation");
    } finally {
      await calling.close();
    }
    const callingRecords = calling.observations();
    const observed = recordsForRequest(callingRecords, 1, "before_provider_request")[0];
    assert.ok(observed !== undefined, "the event fires for a transport that calls onPayload");
    assert.deepEqual(observed.payloadKeys, ["model", "context", "probe"]);
    assert.equal(observed.payloadReplacementReturned, true);
    assert.equal(observed.payloadReplacementObserved, true, "the transport receives the replaced payload");

    // A transport that never calls onPayload, as Pi's own test faux transport does, produces no
    // such event: the signal belongs to the transport implementation, not to the host.
    const silent = await open({
      plan: { responses: [{ text: "done" }] },
      env: { [ON_PAYLOAD_ENV]: "0" },
    });
    try {
      await silent.prompt("payload observation");
    } finally {
      await silent.close();
    }
    assert.equal(events(silent.observations(), "before_provider_request").length, 0);
    assert.equal(providerRequests(silent.observations()).length, 1, "the request itself still happened");
  });
});

describe("(b) additive system sections beside another extension", () => {
  test("two extensions add independent sections, and the request prefix stays identical across turns", async (t) => {
    if (host === undefined) {
      t.skip(SKIP);
      return;
    }
    const session = await open({
      plan: { responses: [READ_ALPHA, { text: "done" }, { text: "second" }] },
      neighbors: [NEIGHBOR_EXTENSION],
      env: {
        [SECTION_ENV]: "pi_code_intelligence=PROBE_SECTION_TEXT",
        [NEIGHBOR_SECTION_ENV]: "neighbor_plugin=NEIGHBOR_SECTION_TEXT",
      },
    });
    try {
      await session.prompt("first task");
      await session.prompt("second task");
    } finally {
      await session.close();
    }
    const records = session.observations();
    assert.equal(providerRequests(records).length, 3);

    for (const request of providerRequests(records)) {
      const prompt = request.systemPrompt ?? "";
      assert.match(prompt, /<pi_code_intelligence>\nPROBE_SECTION_TEXT\n<\/pi_code_intelligence>/);
      assert.match(prompt, /<neighbor_plugin>\nNEIGHBOR_SECTION_TEXT\n<\/neighbor_plugin>/);
      assert.ok(
        prompt.indexOf("<pi_code_intelligence>") < prompt.indexOf("<neighbor_plugin>"),
        "sections keep the order the extensions were loaded in",
      );
      assert.equal(request.messages?.[0]?.role, "system");
      assert.equal(request.messages?.[0]?.sections?.[0], "preamble");
    }

    // The host patches only the sections that changed: the second request of the first turn and
    // the first request of the second turn carry one system message and an identical prefix.
    const second = requestAt(records, 2);
    const third = requestAt(records, 3);
    assert.equal(second.systemPromptHash, third.systemPromptHash);
    assert.ok(keepsPrefix(second, third));
    const thirdFull = recordsForRequest(records, 3, "context_with_system")[0];
    assert.equal(
      (thirdFull?.messages ?? []).filter((message) => message.role === "system").length,
      1,
      "an unchanged prompt appends no system patch message",
    );

    // Every run restarts from the base prompt options: the sections a previous run added are not
    // carried over, so each extension adds its own section once per run and nothing drifts.
    const runs = events(records, "before_agent_start");
    assert.deepEqual(runs.map((run) => run.sectionNames), [[], []]);
  });
});

describe("(c) forced prompt and task-level custom message", () => {
  test("a forced prompt set by an extension loaded first is visible and skips the section", async (t) => {
    if (host === undefined) {
      t.skip(SKIP);
      return;
    }
    const forcedText = "FORCED_PROMPT_TEXT";
    const session = await open({
      plan: { responses: [{ text: "done" }] },
      neighbors: [NEIGHBOR_EXTENSION],
      probeFirst: false,
      env: {
        [SECTION_ENV]: "pi_code_intelligence=PROBE_SECTION_TEXT",
        [NEIGHBOR_FORCE_PROMPT_ENV]: forcedText,
      },
    });
    try {
      await session.prompt("forced prompt task");
    } finally {
      await session.close();
    }
    const records = session.observations();

    const run = events(records, "before_agent_start")[0];
    assert.equal(run?.forcedPrompt, true, "an earlier handler's override is visible in forceSystemPrompt");
    assert.equal(run?.sectionSkipped, true, "the extension leaves the forced prompt alone");
    assert.deepEqual(run?.sectionNames, []);

    const request = requestAt(records, 1);
    assert.equal(request.systemPrompt, forcedText, "the model sees the forced text and nothing else");
    assert.equal(request.messages?.[0]?.sections, undefined, "the forced head carries no sections");
    assert.doesNotMatch(JSON.stringify(request.messages), /PROBE_SECTION_TEXT/);
    const full = recordsForRequest(records, 1, "context_with_system")[0];
    assert.equal(full?.messages?.[0]?.sections?.includes("pi_code_intelligence"), false);
  });

  test("a forced prompt set by an extension loaded last erases the section the model never sees", async (t) => {
    if (host === undefined) {
      t.skip(SKIP);
      return;
    }
    const forcedText = "LATE_FORCED_PROMPT";
    const session = await open({
      plan: { responses: [{ text: "done" }] },
      neighbors: [NEIGHBOR_EXTENSION],
      env: {
        [SECTION_ENV]: "pi_code_intelligence=PROBE_SECTION_TEXT",
        [NEIGHBOR_FORCE_PROMPT_ENV]: forcedText,
      },
    });
    try {
      await session.prompt("forced prompt task");
    } finally {
      await session.close();
    }
    const records = session.observations();

    // The section is added: a later handler forces the prompt afterwards, so the extension has no
    // signal to skip. Handler order decides, and a registry cannot observe it.
    const run = events(records, "before_agent_start")[0];
    assert.equal(run?.forcedPrompt, false);
    assert.equal(run?.sectionSkipped, false);

    const request = requestAt(records, 1);
    assert.equal(request.systemPrompt, forcedText);
    assert.equal(request.messages?.[0]?.sections, undefined);
    assert.doesNotMatch(JSON.stringify(request.messages), /PROBE_SECTION_TEXT/);

    // The transcript still carries the structured sections, so the extension events disagree
    // with what the model received on that turn.
    const full = recordsForRequest(records, 1, "context_with_system")[0];
    assert.ok(full?.messages?.[0]?.sections?.includes("pi_code_intelligence"));
  });

  test("this extension's own forced prompt is the only text the model sees", async (t) => {
    if (host === undefined) {
      t.skip(SKIP);
      return;
    }
    const session = await open({
      plan: { responses: [{ text: "done" }] },
      env: {
        [SECTION_ENV]: "pi_code_intelligence=PROBE_SECTION_TEXT",
        [FORCE_PROMPT_ENV]: "SELF_FORCED_PROMPT",
      },
    });
    try {
      await session.prompt("self forced prompt");
    } finally {
      await session.close();
    }
    const request = requestAt(session.observations(), 1);
    assert.equal(request.systemPrompt, "SELF_FORCED_PROMPT");
  });

  test("a task-level custom message survives into the request as one user message", async (t) => {
    if (host === undefined) {
      t.skip(SKIP);
      return;
    }
    const evidence = "EVIDENCE_MARKER: current bytes verified";
    const session = await open({
      plan: { responses: [READ_ALPHA, { text: "done" }] },
      env: { [CUSTOM_MESSAGE_ENV]: evidence },
    });
    try {
      await session.prompt("task with prefetched evidence");
    } finally {
      await session.close();
    }
    const records = session.observations();

    // The extension sees the injected message under its own role...
    const contextOne = recordsForRequest(records, 1, "context")[0];
    assert.deepEqual(roles(contextOne), ["user", "custom"]);
    assert.equal(events(records, "before_agent_start")[0]?.messageType, "user");

    // ...and the transport receives it converted to a user message, after the prompt.
    const first = requestAt(records, 1);
    assert.deepEqual(roles(first), ["system", "user", "user"]);
    assert.equal(first.messages?.[1]?.text, "task with prefetched evidence");
    assert.match(first.messages?.[2]?.text ?? "", /EVIDENCE_MARKER/);

    for (const request of providerRequests(records)) {
      const messages = request.messages ?? [];
      assert.equal(
        messages.filter((message) => (message.text ?? "").includes("EVIDENCE_MARKER")).length,
        1,
        "injected evidence appears once, not once per internal model turn",
      );
      assert.doesNotMatch(request.systemPrompt ?? "", /EVIDENCE_MARKER/);
    }
  });
});
