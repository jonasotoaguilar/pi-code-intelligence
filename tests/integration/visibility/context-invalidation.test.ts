/**
 * SPIKE-04, question (d): can an extension tell that a tool result it saw delivered is no longer
 * in the next request? The cases cover parallel tool calls, compaction, branch navigation
 * (fork and switch) and pruning by another extension.
 *
 * The assertions state what Pi 1.8.0 does on this host, not what would be convenient.
 * `docs/adrs/0010-context-visibility.md` records the same facts with the Pi source lines.
 */

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { NEIGHBOR_PRUNE_ENV } from "./neighbor-extension.ts";
import {
  events,
  findHost,
  makeScratch,
  NEIGHBOR_EXTENSION,
  providerRequests,
  recordsForRequest,
  requestAt,
  SKIP_HOST,
  startHost,
  toolCallIds,
  type HostBinary,
  type HostSession,
  type ProbeRecord,
  type Scratch,
} from "./support.ts";

const SKIP = SKIP_HOST;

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
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly persisted?: boolean;
  readonly settings?: unknown;
}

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
    ...(input.env === undefined ? {} : { env: input.env }),
    ...(input.persisted === undefined ? {} : { persisted: input.persisted }),
    ...(input.settings === undefined ? {} : { settings: input.settings }),
    files: { "alpha.txt": "ALPHA_MARKER\n", "beta.txt": "BETA_MARKER\n" },
  });
}

function roles(record: ProbeRecord | undefined): string[] {
  return (record?.messages ?? []).map((message) => message.role);
}

function textsOf(record: ProbeRecord | undefined): string[] {
  return (record?.messages ?? []).map((message) => message.text ?? "");
}

/** The summarization requests Pi makes for a compaction, recognized by their own prompt. */
function summarizationRequests(records: readonly ProbeRecord[]): ProbeRecord[] {
  return providerRequests(records).filter((request) =>
    (request.systemPrompt ?? "").startsWith("You are a context summarization assistant."),
  );
}

describe("(d) visibility after parallel calls, compaction, branch changes and pruning", () => {
  test("parallel tool calls: every result of the batch is present in the next request and none before it", async (t) => {
    if (host === undefined) {
      t.skip(SKIP);
      return;
    }
    const session = await open({
      plan: {
        responses: [
          {
            calls: [
              { tool: "read", args: { path: "alpha.txt" }, callId: "call-alpha" },
              { tool: "read", args: { path: "beta.txt" }, callId: "call-beta" },
            ],
          },
          { text: "done" },
        ],
      },
    });
    try {
      await session.prompt("read both files");
    } finally {
      await session.close();
    }
    const records = session.observations();
    assert.equal(providerRequests(records).length, 2);

    const results = events(records, "tool_result");
    // These records arrive in Pi's completion order for the batch, not in call order: the parallel
    // executor emits each execution end as its own call finishes, so on a loaded machine the second
    // read can be announced first. The batch guarantees that both calls are delivered with their
    // own result, while the transcript keeps the call order (asserted below).
    assert.deepEqual(
      results.map((record) => record.toolCallId).sort(),
      ["call-alpha", "call-beta"],
      "both calls of the batch are executed and delivered",
    );
    const textById = new Map(results.map((record) => [record.toolCallId, record.text ?? ""]));
    assert.match(textById.get("call-alpha") ?? "", /ALPHA_MARKER/, "the alpha call carries the alpha result");
    assert.match(textById.get("call-beta") ?? "", /BETA_MARKER/, "the beta call carries the beta result");
    const second = recordsForRequest(records, 2, "context")[0];
    assert.deepEqual(roles(second), ["user", "assistant", "toolResult", "toolResult"]);
    assert.deepEqual(toolCallIds(requestAt(records, 2)), ["call-alpha", "call-beta"]);
    assert.deepEqual(toolCallIds(requestAt(records, 1)), []);
    for (const result of results) {
      assert.ok(
        (result.seq ?? Number.MAX_SAFE_INTEGER) < (second?.seq ?? 0),
        "a parallel result is only visible in the request that starts after the whole batch",
      );
    }
  });

  test("compaction removes delivered tool results from the next request, and its own requests bypass the events", async (t) => {
    if (host === undefined) {
      t.skip(SKIP);
      return;
    }
    const session = await open({
      persisted: true,
      settings: { compaction: { keepRecentTokens: 1, reserveTokens: 0 } },
      plan: {
        responses: [
          { calls: [{ tool: "read", args: { path: "alpha.txt" }, callId: "call-alpha" }] },
          { text: "first answer" },
          { calls: [{ tool: "read", args: { path: "beta.txt" }, callId: "call-beta" }] },
          { text: "second answer" },
          { text: "HISTORY_SUMMARY_MARKER" },
          { text: "PREFIX_SUMMARY_MARKER" },
          { text: "third answer" },
        ],
      },
    });
    let compact: Awaited<ReturnType<HostSession["command"]>>;
    try {
      await session.prompt("first task");
      await session.prompt("second task");
      compact = await session.command({ type: "compact" });
      await session.prompt("third task");
    } finally {
      await session.close();
    }
    const records = session.observations();

    assert.equal(compact["success"], true, "the manual compaction completed on this host");
    const compacted = events(records, "session_compact");
    assert.equal(compacted.length, 1);
    assert.equal(compacted[0]?.reason, "manual");

    // The summarization calls are model requests, but no request-time extension event fired for
    // them: an extension cannot see, or count, what the summarizer was sent.
    const summaries = summarizationRequests(records);
    assert.ok(summaries.length >= 1, "compaction called the model to summarize");
    for (const summary of summaries) {
      const requestIndex = summary.requestIndex ?? -1;
      assert.deepEqual(recordsForRequest(records, requestIndex, "context"), []);
      assert.deepEqual(recordsForRequest(records, requestIndex, "context_with_system"), []);
      assert.deepEqual(recordsForRequest(records, requestIndex, "before_provider_request"), []);
    }

    // The request after the compaction carries the summary and no longer the old tool results.
    const requests = providerRequests(records);
    const afterCompaction = requests[requests.length - 1];
    assert.ok(afterCompaction !== undefined);
    assert.deepEqual(toolCallIds(afterCompaction), [], "the compacted evidence is gone from the payload");
    assert.deepEqual(roles(afterCompaction), ["system", "user", "assistant", "user"]);
    assert.match(afterCompaction.messages?.[1]?.text ?? "", /HISTORY_SUMMARY_MARKER/);
    assert.ok(
      (compacted[0]?.seq ?? Number.MAX_SAFE_INTEGER) < (events(records, "context").slice(-1)[0]?.seq ?? 0),
      "the compaction event arrives before the request that reflects it",
    );

    // Session entries are not a visibility signal: the branch still stores the tool results the
    // request no longer carries.
    const lastFull = recordsForRequest(records, afterCompaction.requestIndex ?? -1, "context_with_system")[0];
    assert.deepEqual(lastFull?.branchToolCallIds, ["call-alpha", "call-beta"]);
    assert.deepEqual(lastFull?.storedToolCallIds, ["call-alpha", "call-beta"]);
  });

  test("a fork drops the other branch's evidence, and switching back restores it", async (t) => {
    if (host === undefined) {
      t.skip(SKIP);
      return;
    }
    const session = await open({
      persisted: true,
      plan: {
        responses: [
          { calls: [{ tool: "read", args: { path: "alpha.txt" }, callId: "call-alpha" }] },
          { text: "first answer" },
          { calls: [{ tool: "read", args: { path: "beta.txt" }, callId: "call-beta" }] },
          { text: "second answer" },
          { text: "after fork" },
          { text: "after switch" },
        ],
      },
    });
    const responses: Record<string, Record<string, unknown>> = {};
    let forkMessages: Array<{ entryId: string; text: string }> = [];
    try {
      await session.prompt("first task");
      await session.prompt("second task");
      const state = await session.command({ type: "get_state" });
      responses["state"] = state as Record<string, unknown>;
      const forkList = await session.command({ type: "get_fork_messages" });
      responses["forkMessages"] = forkList as Record<string, unknown>;
      forkMessages =
        (forkList["data"] as { messages?: Array<{ entryId: string; text: string }> } | undefined)?.messages ?? [];
      const secondEntry = forkMessages[1]?.entryId;
      assert.ok(secondEntry !== undefined, "the RPC protocol lists the user messages available for forking");
      responses["fork"] = (await session.command({ type: "fork", entryId: secondEntry })) as Record<string, unknown>;
      await session.prompt("third task");
      const sessionFile = (state["data"] as { sessionFile?: string } | undefined)?.sessionFile;
      assert.ok(sessionFile !== undefined);
      responses["switch"] = (await session.command({
        type: "switch_session",
        sessionPath: sessionFile,
      })) as Record<string, unknown>;
      await session.prompt("fourth task");
    } finally {
      await session.close();
    }
    const records = session.observations();

    assert.equal((responses["fork"]?.["data"] as { cancelled?: boolean } | undefined)?.cancelled, false);
    assert.equal((responses["switch"]?.["data"] as { cancelled?: boolean } | undefined)?.cancelled, false);

    const requests = providerRequests(records);
    const forkIndex = requests.findIndex((request) => roles(request).includes("user"));
    assert.ok(forkIndex >= 0);

    // Requests recorded after the fork: the fork starts a new session, so the extension runtime
    // was rebuilt and the request numbering restarted. Identify the branch by content instead.
    const forkRequests = requests.filter((request) => textsOf(request).includes("third task"));
    const afterFork = forkRequests[0];
    assert.ok(afterFork !== undefined, "the post-fork prompt reaches the model");
    assert.deepEqual(toolCallIds(afterFork), ["call-alpha"], "the other branch's result is gone");
    assert.equal(
      forkRequests.some((request) => (request.messages ?? []).some((message) => message.toolCallId === "call-beta")),
      false,
      "no post-fork request carries the dropped branch's result",
    );

    const afterSwitch = requests.filter((request) => textsOf(request).includes("fourth task"))[0];
    assert.ok(afterSwitch !== undefined);
    assert.deepEqual(
      toolCallIds(afterSwitch),
      ["call-alpha", "call-beta"],
      "switching back restores the evidence the other branch had dropped",
    );

    const lifecycle = records
      .filter((record) => record.event === "session_start" || record.event === "session_before_switch")
      .map((record) => `${record.event}:${record.reason ?? ""}`);
    assert.ok(lifecycle.includes("session_start:fork"));
    assert.ok(lifecycle.includes("session_before_switch:resume"));
    assert.ok(lifecycle.includes("session_start:resume"));
    assert.deepEqual(
      events(records, "session_before_fork").map((record) => record.reason),
      [forkMessages[1]?.entryId],
    );
  });

  test("a later extension prunes a delivered tool result, and an earlier one never learns", async (t) => {
    if (host === undefined) {
      t.skip(SKIP);
      return;
    }
    const session = await open({
      neighbors: [NEIGHBOR_EXTENSION],
      env: { [NEIGHBOR_PRUNE_ENV]: "call-alpha" },
      plan: {
        responses: [
          { calls: [{ tool: "read", args: { path: "alpha.txt" }, callId: "call-alpha" }] },
          { text: "first answer" },
          { text: "second answer" },
        ],
      },
    });
    try {
      await session.prompt("first task");
      await session.prompt("second task");
    } finally {
      await session.close();
    }
    const records = session.observations();

    // The result is executed and delivered, and the probe's own handlers keep seeing it...
    assert.equal(events(records, "tool_result")[0]?.toolCallId, "call-alpha");
    const seenByProbe = records
      .filter((record) => record.event === "context_with_system" || record.event === "context")
      .filter((record) => (record.messages ?? []).some((message) => message.toolCallId === "call-alpha"));
    assert.ok(seenByProbe.length >= 2, "every request-time view the probe records still contains the result");

    // ...while the transport never receives it, on any request, including later turns.
    const transportText = JSON.stringify(providerRequests(records).map((request) => request.messages));
    assert.equal(transportText.includes("call-alpha"), false, "the model never saw the pruned result");
    assert.equal(transportText.includes("ALPHA_MARKER"), false);
  });
});
