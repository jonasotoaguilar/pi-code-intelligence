import assert from "node:assert/strict";
import { describe, test } from "node:test";

import type { BlobWriteInput, BlobWriteResult, ToolResultRecord } from "../../../../contracts/ports.ts";
import { createRecallIdAllocator } from "../../../../lib/context/recall/ids.ts";
import { createRecallService } from "../../../../lib/context/recall/service.ts";
import { registerBashResultHook } from "../../../../lib/pi/hooks/bash-result.ts";
import {
  createFakeBlobs,
  createFakeToolResults,
  createMemoryLabels,
  type FakeBlobs,
  type FakeToolResults,
} from "../../context/recall/support.ts";
import { fixture } from "../../output/support.ts";
import { createFakeHost, emit } from "../support.ts";

/**
 * What the bash hook stores for a result it shaped: the raw bytes, the normalized record and the
 * rendered text, with the real recall service behind it. The recording double in `../support.ts`
 * never runs the snapshot producer, so these cases drive the store the way the host does.
 */

const FAILING = fixture("vitest/failing-5-of-100.txt");
const PASSING = fixture("vitest/passing.txt");

const SCOPE = { workspaceId: "ws-alpha", sessionId: "session-a" };
const fixedRandom = (seed: number) => () => Uint8Array.of(seed, seed + 1, seed + 2, seed + 3);

interface Harness {
  host: ReturnType<typeof createFakeHost>;
  service: ReturnType<typeof createRecallService>;
  toolResults: FakeToolResults;
  blobs: FakeBlobs;
  rows(): ToolResultRecord[];
}

function harness(options: { refuse?: (payload: string) => boolean } = {}): Harness {
  const toolResults = createFakeToolResults();
  const blobs = createFakeBlobs();
  if (options.refuse !== undefined) {
    const put = blobs.put.bind(blobs);
    const refuse = options.refuse;
    blobs.put = (scope, input: BlobWriteInput): BlobWriteResult =>
      refuse(Buffer.from(input.bytes).toString("utf8"))
        ? { status: "rejected", reason: "budget-exceeded" }
        : put(scope, input);
  }
  const service = createRecallService({
    scope: SCOPE,
    storage: toolResults.repository,
    blobs,
    labels: createMemoryLabels(),
    ids: createRecallIdAllocator({ random: fixedRandom(21) }),
  });
  const host = createFakeHost();
  registerBashResultHook(host.pi as never, {
    features: () => ({ outputShaping: true, recall: true }),
    recallService: () => service,
    scope: () => ({ ...SCOPE, branchId: "branch-1" }),
  });
  return { host, service, toolResults, blobs, rows: () => [...toolResults.rows.values()] };
}

function bashEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const text = (overrides["contentText"] as string | undefined) ?? "visible text\n";
  const event: Record<string, unknown> = {
    type: "tool_result",
    toolName: "bash",
    toolCallId: (overrides["toolCallId"] as string | undefined) ?? "call-1",
    input: { command: (overrides["command"] as string | undefined) ?? "npx vitest run" },
    content: [{ type: "text", text }],
    isError: (overrides["isError"] as boolean | undefined) ?? false,
  };
  const structured = "structuredContent" in overrides
    ? overrides["structuredContent"]
    : { output: text, truncated: false, exit_code: 0 };
  if (structured !== undefined) {
    event["structuredContent"] = structured;
  }
  return event;
}

function deliveredText(patch: Record<string, unknown>): string {
  return (patch["content"] as Array<{ text: string }>)[0]?.text ?? "";
}

/** The stored bytes of one level, as text; `undefined` when nothing was stored for it. */
function storedText(blobs: FakeBlobs, contentHash: string | undefined): string | undefined {
  if (contentHash === undefined) return undefined;
  const blob = blobs.get(SCOPE, contentHash);
  return blob.status === "found" ? Buffer.from(blob.value.bytes).toString("utf8") : undefined;
}

describe("bash hook: normalized and rendered snapshots", () => {
  test("stores the normalized record and the rendered text it delivered", async () => {
    const { host, service, blobs, rows } = harness();
    const event = bashEvent({
      contentText: FAILING,
      isError: true,
      structuredContent: { output: FAILING, truncated: false, exit_code: 1 },
    });

    const patch = (await emit(host, "tool_result", event)) as Record<string, unknown>;
    const text = deliveredText(patch);
    const row = rows()[0];
    assert.ok(row);

    // The rendered snapshot is the exact text the model received, recall line included.
    assert.equal(storedText(blobs, row.renderedBlobId), text);
    assert.match(text, new RegExp(`Recall: ${row.id} for the exact captured output\\.`));

    // The normalized snapshot is the structured record the adapter produced.
    const normalized = JSON.parse(storedText(blobs, row.normalizedBlobId) ?? "null") as
      | { kind?: string; failures?: unknown[]; tests?: { total?: number } }
      | null;
    assert.equal(normalized?.kind, "vitest");
    assert.equal(normalized?.tests?.total, 100);
    assert.equal(normalized?.failures?.length, 5);

    // The raw bytes stay the exact capture, and recall still serves them first.
    assert.equal(storedText(blobs, row.rawBlobId), FAILING);
    const recalled = service.recall({ id: row.id });
    assert.equal(recalled.status, "found");
    assert.equal(recalled.servedLevel, "raw");
  });

  test("a rendering that was refused keeps the normalized form only", async () => {
    const { host, blobs, rows } = harness();
    const event = bashEvent({
      contentText: PASSING,
      structuredContent: { output: PASSING, truncated: false, exit_code: 0 },
    });

    // An all-passing report is already compact, so no rendering is delivered.
    assert.equal(await emit(host, "tool_result", event), undefined);
    const row = rows()[0];
    assert.ok(row);
    assert.notEqual(row.normalizedBlobId, undefined);
    assert.equal(row.renderedBlobId, undefined);
    assert.match(storedText(blobs, row.normalizedBlobId) ?? "", /"kind":"vitest"/);
  });

  test("an interrupted result stores only the bytes the host delivered", async () => {
    const { host, service, blobs, rows } = harness();
    const event = bashEvent({
      command: "sleep 5",
      contentText: "Command aborted\n",
      isError: true,
      structuredContent: undefined,
    });

    assert.equal(await emit(host, "tool_result", event), undefined);
    const row = rows()[0];
    assert.ok(row);
    assert.equal(row.captureLevel, "partial");
    assert.equal(row.completeness, "partial");
    assert.equal(row.normalizedBlobId, undefined);
    assert.equal(row.renderedBlobId, undefined);
    assert.equal(storedText(blobs, row.rawBlobId), "Command aborted\n");

    const recalled = service.recall({ id: row.id });
    assert.equal(recalled.status, "partial");
    assert.equal(recalled.servedLevel, "raw");
  });

  test("a truncated capture is stored as the partial levels it really has", async () => {
    const { host, service, blobs, rows } = harness();
    const event = bashEvent({
      contentText: FAILING,
      isError: true,
      structuredContent: { output: FAILING, truncated: true, exit_code: 1 },
    });

    await emit(host, "tool_result", event);
    const row = rows()[0];
    assert.ok(row);
    assert.equal(row.completeness, "partial");
    // Every level the record names is a payload the store really holds.
    for (const blobId of [row.rawBlobId, row.normalizedBlobId, row.renderedBlobId]) {
      if (blobId === undefined) continue;
      assert.notEqual(storedText(blobs, blobId), undefined, blobId);
    }
    assert.equal(service.recall({ id: row.id }).status, "partial");
  });

  test("storing the snapshots never changes the result the host receives", async () => {
    const storing = harness();
    const refusing = harness({ refuse: (payload) => payload !== FAILING });
    const makeEvent = () =>
      bashEvent({
        contentText: FAILING,
        isError: true,
        structuredContent: { output: FAILING, truncated: false, exit_code: 1 },
      });

    const storedEvent = makeEvent();
    const stored = (await emit(storing.host, "tool_result", storedEvent)) as Record<string, unknown>;
    const refusedEvent = makeEvent();
    const refused = (await emit(refusing.host, "tool_result", refusedEvent)) as Record<string, unknown>;

    // The refused store recorded the raw bytes only, yet the delivered text is byte-identical.
    const refusedRow = refusing.rows()[0];
    assert.ok(refusedRow);
    assert.equal(refusedRow.normalizedBlobId, undefined);
    assert.equal(refusedRow.renderedBlobId, undefined);
    assert.equal(deliveredText(stored), deliveredText(refused));
    assert.equal(refused["structuredContent"], refusedEvent["structuredContent"]);
    assert.equal("isError" in refused, false);
  });
});
