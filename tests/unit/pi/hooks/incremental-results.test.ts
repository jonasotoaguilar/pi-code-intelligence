import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { DEFAULT_CONFIG, type Config } from "../../../../contracts/config.ts";
import type { BlobWriteInput, BlobWriteResult, ToolResultRecord } from "../../../../contracts/ports.ts";
import type { OutputRecord } from "../../../../lib/output/adapters/records.ts";
import { createRecallIdAllocator } from "../../../../lib/context/recall/ids.ts";
import { createRecallService } from "../../../../lib/context/recall/service.ts";
import { registerBashResultHook } from "../../../../lib/pi/hooks/bash-result.ts";
import {
  createIncrementalResults,
  MAX_TRACKED_OPERATIONS,
  type IncrementalSettings,
} from "../../../../lib/pi/hooks/incremental-results.ts";
import {
  createFakeBlobs,
  createFakeToolResults,
  createMemoryLabels,
  type FakeBlobs,
  type FakeToolResults,
} from "../../context/recall/support.ts";
import { emit, createFakeHost, type FakeHost } from "../support.ts";
import { fixture } from "../../output/support.ts";

/**
 * The incremental arm as the host drives it (O06): behind `features.incrementalResults`, with a
 * stored baseline for the same operation fingerprint, and with explicit full recovery that never
 * depends on the arm, the output profile or the comparison outcome.
 *
 * The real recall service sits behind the hook, so "the complete stored form is one call away" is
 * asserted through the store and not through a double.
 */

const LOG_8 = fixture("git/log-oneline-8.txt").trimEnd();
const FAILING = fixture("vitest/failing-5-of-100.txt");
/** The same capture with one diagnostic changed: one modified failure, four unchanged. */
const FAILING_CHANGED = FAILING.replace(
  "AssertionError: expected 200 to be 401 // Object.is equality",
  "AssertionError: expected 200 to be 403 // Object.is equality",
);

const SCOPE = { workspaceId: "ws-alpha", sessionId: "session-a" };
const COMMAND = "git log --oneline -8";

const fixedRandom = (seed: number) => () => Uint8Array.of(seed, seed + 1, seed + 2, seed + 3);

interface Harness {
  host: FakeHost;
  service: ReturnType<typeof createRecallService>;
  toolResults: FakeToolResults;
  blobs: FakeBlobs;
  rows(): ToolResultRecord[];
}

interface HarnessOptions {
  incremental?: boolean;
  recall?: boolean;
  outputShaping?: boolean;
  workspace?: { root: string; cwd: string } | undefined;
  output?: Config["output"];
  refuse?: (payload: string) => boolean;
}

function harness(options: HarnessOptions = {}): Harness {
  const toolResults = createFakeToolResults();
  const blobs = createFakeBlobs();
  if (options.refuse !== undefined) {
    const put = blobs.put.bind(blobs);
    const refuse = options.refuse;
    blobs.put = (scope, input: BlobWriteInput): BlobWriteResult =>
      refuse(Buffer.from(input.bytes).toString("utf8")) ? { status: "rejected", reason: "budget-exceeded" } : put(scope, input);
  }
  const service = createRecallService({
    scope: SCOPE,
    storage: toolResults.repository,
    blobs,
    labels: createMemoryLabels(),
    ids: createRecallIdAllocator({ random: fixedRandom(21) }),
  });
  const host = createFakeHost();
  const features = {
    outputShaping: options.outputShaping ?? true,
    recall: options.recall ?? true,
    incrementalResults: options.incremental ?? false,
  };
  const output = options.output ?? DEFAULT_CONFIG.output;
  const workspace = "workspace" in options ? options.workspace : { root: "/workspace", cwd: "/workspace" };
  registerBashResultHook(host.pi as never, {
    features: () => features,
    recallService: () => (features.recall ? service : undefined),
    scope: () => ({ ...SCOPE, branchId: "branch-1" }),
    ...(workspace === undefined ? {} : { workspace: () => workspace }),
    output: () => output,
  });
  return { host, service, toolResults, blobs, rows: () => [...toolResults.rows.values()] };
}

let callCounter = 0;
function bashEvent(options: { text: string; exitCode?: number; truncated?: boolean; command?: string; parent?: string } ): Record<string, unknown> {
  callCounter += 1;
  const event: Record<string, unknown> = {
    type: "tool_result",
    toolName: "bash",
    toolCallId: `call-${callCounter}`,
    input: { command: options.command ?? COMMAND },
    content: [{ type: "text", text: options.text }],
    isError: (options.exitCode ?? 0) !== 0,
    structuredContent: {
      output: options.text,
      truncated: options.truncated ?? false,
      exit_code: options.exitCode ?? 0,
    },
  };
  if (options.parent !== undefined) {
    event["parentToolCallId"] = options.parent;
  }
  return event;
}

/** The text the model receives: the patch the hook returned, else the capture the host keeps. */
async function deliver(host: FakeHost, event: Record<string, unknown>): Promise<string> {
  const patch = (await emit(host, "tool_result", event)) as Record<string, unknown> | undefined;
  const content = (patch?.["content"] ?? event["content"]) as Array<{ text?: string }> | undefined;
  return (content ?? []).map((block) => block.text ?? "").join("\n");
}

/** Lines of a recall answer, as one text; the complete stored form. */
function recallText(service: Harness["service"], id: string): string {
  const result = service.recall({ id });
  assert.ok(
    result.status === "found" || result.status === "partial",
    `expected a stored result for "${id}", got ${JSON.stringify(result).slice(0, 200)}`,
  );
  return (result.lines ?? []).map((line) => line.text).join("\n");
}

describe("incremental arm: the flag decides", () => {
  test("with the flag off the first delivery is byte-identical to the flag-on first delivery", async () => {
    const off = harness({ incremental: false });
    const on = harness({ incremental: true });
    const capture = () => bashEvent({ text: FAILING, command: "npx vitest run", exitCode: 1 });
    const offText = await deliver(off.host, capture());
    const onText = await deliver(on.host, capture());
    // The flag never changes what is delivered when no baseline exists for the operation.
    assert.equal(offText, onText);
    assert.match(offText, /Result: FULL — vitest 5\.1\.2 report recognized/u);
    assert.doesNotMatch(offText, /Result: (UNCHANGED|CHANGED)/u);
    assert.doesNotMatch(offText, /Not omitted: /u);
  });

  test("with the flag off a repeated capture is still delivered in full", async () => {
    const { host } = harness({ incremental: false });
    const capture = () => bashEvent({ text: FAILING, command: "npx vitest run", exitCode: 1 });
    const first = await deliver(host, capture());
    const second = await deliver(host, capture());
    // Both are full renders; only their own recovery references differ.
    assert.match(first, /Result: FULL — vitest/u);
    assert.match(second, /Result: FULL — vitest/u);
    assert.doesNotMatch(second, /Result: (UNCHANGED|CHANGED)/u);
  });

  test("with the flag on the first capture has no baseline and stays full", async () => {
    const { host } = harness({ incremental: true });
    const text = await deliver(host, bashEvent({ text: FAILING, command: "npx vitest run", exitCode: 1 }));
    assert.match(text, /Result: FULL — vitest 5\.1\.2 report recognized/u);
  });

  test("with the flag on the same fingerprint renders what changed", async () => {
    const { host, rows, service } = harness({ incremental: true });
    await deliver(host, bashEvent({ text: FAILING, command: "npx vitest run", exitCode: 1 }));
    const text = await deliver(host, bashEvent({ text: FAILING_CHANGED, command: "npx vitest run", exitCode: 1 }));

    assert.match(text, /^Execution: FAILED \(exit 1\)$/mu);
    assert.match(text, /Result: CHANGED compared with \S+/u);
    assert.match(text, /capture complete/u);
    assert.match(text, /new failures: 0, fixed failures: 0, modified failures: 1, unchanged failures: 4/u);
    assert.match(text, /Modified failures \(1\):\nsrc\/suite-1\.test\.ts > case 1-07 rejects expired sessions/u);
    assert.match(text, /Not omitted: 4 items are unchanged and not repeated above/u);

    // The recovery reference is this capture, and one recall call returns the complete form.
    const id = rows()[1]?.id;
    assert.ok(id !== undefined);
    assert.match(text, new RegExp(`Recall: ${id} for the exact captured output\\.`, "u"));
    assert.equal(recallText(service, id), FAILING_CHANGED.replace(/\n$/u, ""));
  });

  test("an identical rerun states unchanged and omits nothing", async () => {
    const { host } = harness({ incremental: true });
    await deliver(host, bashEvent({ text: FAILING, command: "npx vitest run", exitCode: 1 }));
    const text = await deliver(host, bashEvent({ text: FAILING, command: "npx vitest run", exitCode: 1 }));
    assert.match(text, /Result: UNCHANGED — the command ran again; identical to \S+/u);
    assert.match(text, /capture complete/u);
    assert.match(text, /Not omitted: 5 items are unchanged and not repeated above/u);
    assert.doesNotMatch(text, /Result: FULL/u);
  });
});

describe("incremental arm: repetition hints", () => {
  test("a proven repetition is stated once, without hiding the recovery path", async () => {
    const { host } = harness({ incremental: true });
    for (let run = 0; run < 3; run += 1) {
      await deliver(host, bashEvent({ text: FAILING, command: "npx vitest run", exitCode: 1 }));
    }
    const third = await deliver(host, bashEvent({ text: FAILING, command: "npx vitest run", exitCode: 1 }));
    assert.equal(third.match(/Repetition: /gu)?.length, 1);
    assert.match(third, /Repetition: this operation has been rendered 3 times before in this session\./u);
  });

  test("a single earlier render is stated in the singular", async () => {
    const { host } = harness({ incremental: true });
    await deliver(host, bashEvent({ text: FAILING, command: "npx vitest run", exitCode: 1 }));
    const second = await deliver(host, bashEvent({ text: FAILING, command: "npx vitest run", exitCode: 1 }));
    assert.match(second, /rendered 1 time before in this session/u);
  });
});

describe("incremental arm: never a delta it cannot prove", () => {
  test("a truncated capture stays full, partial and without totals", async () => {
    const { host } = harness({ incremental: true });
    await deliver(host, bashEvent({ text: FAILING, command: "npx vitest run", exitCode: 1 }));
    const text = await deliver(
      host,
      bashEvent({ text: FAILING, command: "npx vitest run", exitCode: 1, truncated: true }),
    );
    assert.doesNotMatch(text, /Result: (UNCHANGED|CHANGED)/u);
    assert.match(text, /Partial: capture is partial; totals are not exhaustive\./u);
    assert.doesNotMatch(text, /Current: /u);
  });

  test("a different command is a different operation and has no baseline", async () => {
    const { host } = harness({ incremental: true });
    await deliver(host, bashEvent({ text: FAILING, command: "npx vitest run", exitCode: 1 }));
    const text = await deliver(host, bashEvent({ text: FAILING, command: "npx vitest run --reporter=verbose", exitCode: 1 }));
    assert.match(text, /Result: FULL — vitest 5\.1\.2 report recognized/u);
  });

  test("without a workspace identity no fingerprint exists and the render stays full", async () => {
    const { host } = harness({ incremental: true, workspace: undefined });
    await deliver(host, bashEvent({ text: FAILING, command: "npx vitest run", exitCode: 1 }));
    const text = await deliver(host, bashEvent({ text: FAILING, command: "npx vitest run", exitCode: 1 }));
    assert.match(text, /Result: FULL — vitest 5\.1\.2 report recognized/u);
  });

  test("raw output mode refuses a delta", async () => {
    const { host } = harness({ incremental: true, output: { ...DEFAULT_CONFIG.output, mode: "raw" } });
    await deliver(host, bashEvent({ text: FAILING, command: "npx vitest run", exitCode: 1 }));
    const text = await deliver(host, bashEvent({ text: FAILING, command: "npx vitest run", exitCode: 1 }));
    assert.match(text, /Result: FULL — vitest 5\.1\.2 report recognized/u);
  });

  test("the configured chain bound forces a full refresh", async () => {
    const { host } = harness({ incremental: true, output: { ...DEFAULT_CONFIG.output, maxDeltaChain: 1 } });
    const capture = () => bashEvent({ text: FAILING, command: "npx vitest run", exitCode: 1 });
    const first = await deliver(host, capture());
    const second = await deliver(host, capture());
    const third = await deliver(host, capture());
    assert.match(first, /Result: FULL/u);
    assert.match(second, /Result: UNCHANGED/u);
    assert.match(third, /Result: FULL/u);
  });

  test("no recall store means no recovery reference, so no delta", async () => {
    const { host } = harness({ incremental: true, recall: false });
    await deliver(host, bashEvent({ text: FAILING, command: "npx vitest run", exitCode: 1 }));
    const text = await deliver(host, bashEvent({ text: FAILING, command: "npx vitest run", exitCode: 1 }));
    assert.match(text, /Result: FULL — vitest 5\.1\.2 report recognized/u);
  });

  test("a nested call is never rendered incrementally", async () => {
    const { host } = harness({ incremental: true });
    await deliver(host, bashEvent({ text: FAILING, command: "npx vitest run", exitCode: 1 }));
    const nested = await deliver(host, bashEvent({ text: FAILING, command: "npx vitest run", exitCode: 1, parent: "parent-1" }));
    assert.equal(nested, FAILING);
  });
});

describe("incremental arm: explicit full recovery", () => {
  test("the complete stored form is one recall call away in every flag state", async () => {
    for (const incremental of [false, true]) {
      for (const mode of ["safe", "adaptive"] as const) {
        const { host, rows, service } = harness({
          incremental,
          output: { ...DEFAULT_CONFIG.output, mode },
        });
        await deliver(host, bashEvent({ text: FAILING, command: "npx vitest run", exitCode: 1 }));
        const delivered = await deliver(host, bashEvent({ text: FAILING, command: "npx vitest run", exitCode: 1 }));
        const id = rows()[1]?.id;
        assert.ok(id !== undefined);
        assert.match(delivered, new RegExp(`Recall: ${id} for the exact captured output\\.`, "u"));
        // The stored form is complete: every captured line, whatever the delivered presentation was.
        assert.equal(recallText(service, id), FAILING.replace(/\n$/u, ""));
      }
    }
  });

  test("full recovery works when the comparison could not be made", async () => {
    const { host, rows, service } = harness({ incremental: true });
    await deliver(host, bashEvent({ text: FAILING, command: "npx vitest run", exitCode: 1 }));
    const text = await deliver(
      host,
      bashEvent({ text: FAILING, command: "npx vitest run", exitCode: 1, truncated: true }),
    );
    assert.doesNotMatch(text, /Result: (UNCHANGED|CHANGED)/u);
    const id = rows()[1]?.id;
    assert.ok(id !== undefined);
    assert.equal(recallText(service, id), FAILING.replace(/\n$/u, ""));
  });

  test("the stored rendered snapshot stays the complete rendering, never a delta", async () => {
    const { host, rows, blobs } = harness({ incremental: true });
    await deliver(host, bashEvent({ text: FAILING, command: "npx vitest run", exitCode: 1 }));
    const delivered = await deliver(host, bashEvent({ text: FAILING, command: "npx vitest run", exitCode: 1 }));
    assert.match(delivered, /Result: UNCHANGED/u);
    const row = rows()[1];
    assert.ok(row?.renderedBlobId !== undefined);
    const stored = blobs.get(SCOPE, row.renderedBlobId);
    assert.equal(stored.status, "found");
    assert.ok(stored.status === "found");
    const rendered = Buffer.from(stored.value.bytes).toString("utf8");
    assert.match(rendered, /Result: FULL — vitest 5\.1\.2 report recognized/u);
    // The model read the delta, but the stored complete form is the full rendering.
    assert.notEqual(rendered, delivered);
  });

  test("a delta that cannot beat the delivered bytes leaves the capture byte-identical", async () => {
    // Eight commit lines are already cheaper than any rendering of them, so nothing is emitted.
    const { host } = harness({ incremental: true });
    const first = await deliver(host, bashEvent({ text: LOG_8 }));
    const second = await deliver(host, bashEvent({ text: LOG_8 }));
    assert.equal(first, LOG_8);
    assert.equal(second, LOG_8);
  });
});

describe("incremental arm: the session record refuses what it cannot prove", () => {
  const RECORD: OutputRecord = {
    kind: "git-log",
    commits: [{ id: "c92a31b", subject: "Fix expired tokens" }],
    windowSize: 8,
  };
  const REQUEST = {
    command: "git log --oneline -8",
    record: RECORD,
    execution: { executed: true, status: "success", exitCode: 0 } as const,
    completeness: "complete" as const,
    exhaustive: true,
    fullText: "the full form of the same capture\n",
    recall: { id: "R000001-001" },
  };

  function session(overrides: Partial<IncrementalSettings> = {}) {
    return createIncrementalResults({
      enabled: () => true,
      workspace: () => ({ root: "/workspace", cwd: "/workspace" }),
      profile: () => DEFAULT_CONFIG.output,
      scope: () => ({ ...SCOPE, branchId: "branch-1" }),
      ...overrides,
    });
  }

  test("the flag, the workspace and the profile are each required", () => {
    assert.equal(session({ enabled: () => false }).render(REQUEST).refusal, "disabled");
    assert.equal(session({ workspace: () => undefined }).render(REQUEST).refusal, "no-workspace");
    assert.equal(session({ profile: () => undefined }).render(REQUEST).refusal, "no-profile");
  });

  test("raw mode and a zero chain bound refuse at the hook boundary too", () => {
    const raw = session({ profile: () => ({ ...DEFAULT_CONFIG.output, mode: "raw" }) }).render(REQUEST);
    assert.equal(raw.refusal, "mode:raw");
    assert.equal(raw.text, undefined);
    const zero = session({ profile: () => ({ ...DEFAULT_CONFIG.output, maxDeltaChain: 0 }) }).render(REQUEST);
    assert.equal(zero.refusal, "delta-chain:0");
  });

  test("the first render has no baseline and the second compares against it", () => {
    const incremental = session();
    const first = incremental.render(REQUEST);
    assert.equal(first.refusal, "no-baseline");
    assert.equal(first.comparison, "none");
    // A two-commit capture is cheaper as its own bytes, so the second render is refused for cost.
    const second = incremental.render({ ...REQUEST, recall: { id: "R000001-002" } });
    assert.equal(second.refusal, "not-smaller-than-full");
    assert.equal(incremental.holdings().deltas, 0);
    assert.equal(incremental.holdings().fulls, 2);
  });

  test("the comparison reads the record without advancing it", () => {
    const incremental = session();
    // Nothing recorded yet: the failure arm has no baseline and must not invent one.
    assert.equal(incremental.comparison(REQUEST), undefined);

    incremental.remember(REQUEST);
    const before = incremental.comparison({ ...REQUEST, record: { ...RECORD, commits: [] } });
    assert.ok(before, "the recorded capture is the baseline of the next comparison");
    assert.equal(before.delta.added, 0);
    assert.equal(before.delta.removed, 1);
    // Reading twice gives the same answer: `comparison` never advances the record.
    assert.deepEqual(
      incremental.comparison({ ...REQUEST, record: { ...RECORD, commits: [] } }),
      before,
    );

    // Recording the same capture again keeps one entry and its counters: `remember` is idempotent
    // with the render that already recorded it.
    incremental.remember(REQUEST);
    assert.equal(incremental.holdings().operations, 1);
  });

  test("a baseline recorded without a recovery reference is never cited by a delta", () => {
    const incremental = session();
    const { fullText, recall, ...capture } = REQUEST;
    assert.ok(fullText.length > 0 && recall.id.length > 0);
    // The failure arm records a capture of a call that had no recall reference.
    incremental.remember(capture);
    assert.equal(incremental.comparison({ ...capture, record: { ...RECORD, commits: [] } })?.delta.removed, 1);

    // The incremental arm cannot name such a baseline, so it renders in full instead of citing "".
    const rendered = incremental.render({ ...REQUEST, recall: { id: "R000001-009" } });
    assert.equal(rendered.refusal, "no-baseline");
    assert.equal(rendered.comparison, "none");
  });

  test("the operation record is bounded and drops the oldest operation", () => {
    const incremental = session();
    for (let index = 0; index < MAX_TRACKED_OPERATIONS + 8; index += 1) {
      incremental.render({ ...REQUEST, command: `git log --oneline -${index + 1}` });
    }
    assert.equal(incremental.holdings().operations, MAX_TRACKED_OPERATIONS);
  });
});
