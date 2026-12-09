import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { RECALL_ID_PATTERN, RECALL_NOTE } from "../../../../contracts/tools.ts";
import { createRecallIdAllocator, isRecallId } from "../../../../lib/context/recall/ids.ts";
import { sha256Hex } from "../../../../lib/context/recall/hash.ts";
import { formatRecallResult } from "../../../../lib/context/recall/render.ts";
import {
  createRecallService,
  DEFAULT_RECALL_LIMITS,
  type CaptureLevels,
  type CaptureOutcome,
  type CaptureRequest,
} from "../../../../lib/context/recall/service.ts";
import { createFakeBlobs, createFakeToolResults, createMemoryLabels, type FakeBlobs } from "./support.ts";

const SCOPE = { workspaceId: "ws-alpha", sessionId: "session-a" };
const OTHER_SCOPE = { workspaceId: "ws-alpha", sessionId: "session-b" };

const fixedRandom = (seed: number) => () => Uint8Array.of(seed, seed + 1, seed + 2, seed + 3);

function setup(options: { scope?: typeof SCOPE; seed?: number; limits?: Record<string, number> } = {}) {
  const toolResults = createFakeToolResults();
  const blobs = createFakeBlobs();
  const labels = createMemoryLabels();
  const service = createRecallService({
    scope: options.scope ?? SCOPE,
    storage: toolResults.repository,
    blobs,
    labels,
    ids: createRecallIdAllocator({ random: fixedRandom(options.seed ?? 7) }),
    ...(options.limits === undefined ? {} : { limits: options.limits }),
  });
  return { toolResults, blobs, labels, service };
}

function captureRequest(overrides: Partial<CaptureRequest> = {}): CaptureRequest {
  return {
    branchId: "branch-1",
    callId: "call-1",
    toolName: "bash",
    command: "seq 1 2500",
    outputText: seq(2500),
    exitCode: 0,
    captureLevel: "host-received",
    completeness: "complete",
    receivedAt: "2026-12-07T10:00:00.000Z",
    ...overrides,
  };
}

function captureOutcome(service: ReturnType<typeof createRecallService>, request: CaptureRequest) {
  const outcome = service.capture(request);
  assert.notEqual(outcome.status, "unavailable");
  return outcome as Exclude<CaptureOutcome, { status: "unavailable" }>;
}

function captureId(service: ReturnType<typeof createRecallService>, request: CaptureRequest): string {
  const outcome = captureOutcome(service, request);
  assert.equal(outcome.status, "captured", JSON.stringify(outcome));
  return outcome.id;
}

function seq(count: number): string {
  return Array.from({ length: count }, (_unused, index) => String(index + 1)).join("\n") + "\n";
}

describe("captureResult", () => {
  test("stores the full output as a blob and one scoped tool_results row", () => {
    const { toolResults, blobs, service } = setup();
    const outcome = service.capture(captureRequest());

    assert.equal(outcome.status, "captured");
    assert.ok(isRecallId(outcome.id), outcome.id);
    assert.match(outcome.id, new RegExp(RECALL_ID_PATTERN));

    assert.equal(blobs.puts, 1);
    assert.equal(toolResults.rows.size, 1);
    const row = [...toolResults.rows.values()][0];
    assert.ok(row);
    assert.deepEqual(row.scope, SCOPE);
    assert.equal(row.branchId, "branch-1");
    assert.equal(row.callId, "call-1");
    assert.equal(row.toolName, "bash");
    assert.equal(row.captureLevel, "host-received");
    assert.equal(row.completeness, "complete");
    assert.deepEqual(row.execution, { executed: true, status: "success", exitCode: 0 });
    assert.equal(row.rawBlobId, row.contentHash);
    assert.equal(blobs.entries.size, 1);
  });

  test("is idempotent per call id: a replay returns the stored result without a second write", () => {
    const { toolResults, blobs, service } = setup();
    const first = service.capture(captureRequest());
    const second = service.capture(captureRequest());

    assert.equal(first.status, "captured");
    assert.equal(second.status, "replayed");
    assert.equal(second.id, first.id);
    assert.equal(blobs.puts, 1);
    assert.equal(toolResults.rows.size, 1);
    assert.equal(toolResults.writes.length, 1);
  });

  test("an unknown exit status stays unknown instead of becoming success", () => {
    const { service } = setup();
    const outcome = service.capture(
      captureRequest({ exitCode: undefined, completeness: "partial", captureLevel: "partial", callId: "call-timeout" }),
    );
    assert.equal(outcome.status, "captured");
    assert.deepEqual(outcome.record.execution, { executed: true, status: "unknown" });
    assert.equal(outcome.record.completeness, "partial");
  });

  test("reports unavailable instead of throwing when the blob write fails", () => {
    const { toolResults, blobs, service } = setup();
    blobs.putFailure = { status: "rejected", reason: "budget-exceeded" };

    const outcome = service.capture(captureRequest());

    assert.deepEqual(outcome, { status: "unavailable", reason: "budget-exceeded" });
    assert.equal(toolResults.rows.size, 0);
  });

  test("reports unavailable and keeps no row when the row write fails", () => {
    const { toolResults, service } = setup();
    toolResults.failWith = { status: "unavailable", reason: "database-busy" };

    const outcome = service.capture(captureRequest());

    assert.deepEqual(outcome, { status: "unavailable", reason: "database-busy" });
    assert.equal(toolResults.rows.size, 0);
  });
});

describe("recall: a bounded first page", () => {
  test("returns the first page with exact lines, offsets and omitted ranges", () => {
    const { service } = setup();
    const captured = service.capture(captureRequest());
    assert.equal(captured.status, "captured");
    const result = service.recall({ id: captured.id });

    assert.equal(result.status, "found");
    if (result.status !== "found") return;

    assert.equal(result.page.mode, "lines");
    assert.equal(result.page.offset, 1);
    assert.equal(result.page.limit, DEFAULT_RECALL_LIMITS.defaultLines);
    assert.equal(result.page.returned, 200);
    assert.equal(result.page.totalLines, 2500);
    assert.equal(result.lines?.length, 200);
    assert.deepEqual(result.lines?.[0], { number: 1, text: "1" });
    assert.deepEqual(result.lines?.[199], { number: 200, text: "200" });
    assert.deepEqual(result.page.omittedAfter, { from: 201, to: 2500 });
    assert.equal(result.page.omittedBefore, undefined);
    assert.equal(result.page.omittedLines, 2300);

    const text = seq(2500);
    const returnedBytes = Array.from({ length: 200 }, (_unused, index) => `${index + 1}\n`).join("").length;
    assert.equal(result.page.totalBytes, Buffer.byteLength(text, "utf8"));
    assert.equal(result.page.omittedBytes, Buffer.byteLength(text, "utf8") - returnedBytes);

    assert.equal(result.record.command, "seq 1 2500");
    assert.equal(result.record.receivedAt, "2026-12-07T10:00:00.000Z");
    assert.deepEqual(result.record.execution, { executed: true, status: "success", exitCode: 0 });
    assert.equal(result.record.captureLevel, "host-received");
    assert.equal(result.record.completeness, "complete");
    assert.equal(result.note, RECALL_NOTE);
  });

  test("pages forward from a 1-based line offset and reports both omitted ranges", () => {
    const { service } = setup();
    const id = captureId(service, captureRequest());
    const result = service.recall({ id, offset: 2450, limit: 100 });

    assert.equal(result.status, "found");
    if (result.status !== "found") return;
    assert.equal(result.lines?.length, 51);
    assert.deepEqual(result.lines?.[0], { number: 2450, text: "2450" });
    assert.deepEqual(result.lines?.[50], { number: 2500, text: "2500" });
    assert.deepEqual(result.page.omittedBefore, { from: 1, to: 2449 });
    assert.equal(result.page.omittedAfter, undefined);
    assert.equal(result.page.omittedLines, 2449);
  });

  test("an offset past the end returns an empty page and says what exists", () => {
    const { service } = setup();
    const id = captureId(service, captureRequest());
    const result = service.recall({ id, offset: 99999 });

    assert.equal(result.status, "found");
    if (result.status !== "found") return;
    assert.deepEqual(result.lines, []);
    assert.equal(result.page.returned, 0);
    assert.deepEqual(result.page.omittedBefore, { from: 1, to: 2500 });
    assert.match(formatRecallResult(result), /no stored lines at that offset|Lines: none/);
  });

  test("caps the requested page size instead of trusting the caller", () => {
    const { service } = setup();
    const id = captureId(service, captureRequest());
    const result = service.recall({ id, limit: 100000 });

    assert.equal(result.status, "found");
    if (result.status !== "found") return;
    assert.equal(result.page.limit, DEFAULT_RECALL_LIMITS.maxLines);
    assert.equal(result.page.returned, DEFAULT_RECALL_LIMITS.maxLines);
  });

  test("stops a page at the response byte cap and labels the cut", () => {
    const { service } = setup({ limits: { maxBytes: 40, defaultLines: 200 } });
    const id = captureId(service, captureRequest());
    const result = service.recall({ id });

    assert.equal(result.status, "found");
    if (result.status !== "found") return;
    assert.equal(result.page.limitedByBytes, true);
    assert.ok((result.lines?.length ?? 0) < 200);
    assert.ok(result.page.omittedLines > 0);
  });
});

describe("recall: literal queries", () => {
  const output = ["build started", "ERROR: one", "  detail a", "  detail b", "ok", "ERROR: two", "unrelated"].join("\n");

  test("returns exact matching lines with 1-based offsets and context lines", () => {
    const { service } = setup();
    const id = captureId(service, captureRequest({ command: "make", outputText: output }));
    const result = service.recall({ id, query: "ERROR" });

    assert.equal(result.status, "found");
    if (result.status !== "found") return;
    assert.equal(result.page.mode, "matches");
    assert.equal(result.matches?.length, 2);
    assert.deepEqual(result.matches?.[0], {
      number: 2,
      text: "ERROR: one",
      before: [{ number: 1, text: "build started" }],
      after: [
        { number: 3, text: "  detail a" },
        { number: 4, text: "  detail b" },
        { number: 5, text: "ok" },
      ],
    });
    assert.deepEqual(result.matches?.[1]?.before.map((line) => line.number), [3, 4, 5]);
    assert.equal(result.page.totalLines, 7);
    assert.equal(result.lines, undefined);
  });

  test("context width is bounded by the configured cap", () => {
    const { service } = setup({ limits: { contextLines: 1 } });
    const id = captureId(service, captureRequest({ command: "make", outputText: output }));
    const result = service.recall({ id, query: "ERROR" });
    assert.equal(result.status, "found");
    if (result.status !== "found") return;
    assert.deepEqual(result.matches?.[0]?.after.map((line) => line.number), [3]);
  });

  test("the query is literal: regex metacharacters match nothing extra", () => {
    const { service } = setup();
    const id = captureId(
      service,
      captureRequest({ command: "make", outputText: ["abc", "a.c", "aXc"].join("\n") }),
    );
    const result = service.recall({ id, query: "a.c" });

    assert.equal(result.status, "found");
    if (result.status !== "found") return;
    assert.deepEqual(result.matches?.map((match) => match.text), ["a.c"]);
  });

  test("an empty match list is a successful read, not an error", () => {
    const { service } = setup();
    const id = captureId(service, captureRequest({ command: "make", outputText: output }));
    const result = service.recall({ id, query: "FATAL" });

    assert.equal(result.status, "found");
    if (result.status !== "found") return;
    assert.deepEqual(result.matches, []);
    assert.match(formatRecallResult(result), /matches: 0 of 0/);
  });

  test("the match list pages with offset and limit, 1-based on the match index", () => {
    const { service } = setup({ limits: { defaultMatches: 1 } });
    const id = captureId(service, captureRequest({ command: "make", outputText: output }));

    const first = service.recall({ id, query: "ERROR" });
    assert.equal(first.status, "found");
    if (first.status !== "found") return;
    assert.equal(first.matches?.length, 1);
    assert.equal(first.page.returned, 1);
    assert.equal(first.page.offset, 1);

    const second = service.recall({ id, query: "ERROR", offset: 2 });
    assert.equal(second.status, "found");
    if (second.status !== "found") return;
    assert.deepEqual(second.matches?.map((match) => match.number), [6]);
    assert.equal(second.page.offset, 2);
  });
});

describe("recall: explicit failure states", () => {
  test("an unknown but well-formed id is not-found", () => {
    const { service } = setup();
    const result = service.recall({ id: "Rzzzzzz-999" });
    assert.equal(result.status, "not-found");
    assert.match(result.message, /no stored result/);
    assert.equal(result.note, RECALL_NOTE);
  });

  test("a guessable id such as R001 is not resolvable", () => {
    const { service } = setup();
    const captured = service.capture(captureRequest());
    assert.equal(captured.status, "captured");
    const result = service.recall({ id: "R001" });
    assert.equal(result.status, "not-found");
  });

  test("an id from another session is denied and carries no bytes", () => {
    const first = setup({ scope: SCOPE, seed: 11 });
    const second = setup({ scope: OTHER_SCOPE, seed: 12 });
    const captured = first.service.capture(captureRequest());
    assert.equal(captured.status, "captured");

    // The second session reads the same database, so the row exists but is out of scope.
    const shared = createRecallService({
      scope: OTHER_SCOPE,
      storage: first.toolResults.repository,
      blobs: first.blobs,
      labels: createMemoryLabels(),
      ids: createRecallIdAllocator({ random: fixedRandom(12) }),
    });
    const result = shared.recall({ id: captured.id });

    assert.equal(result.status, "denied");
    assert.equal("record" in result, false);
    assert.equal("lines" in result, false);
    assert.match(result.message, /different session or workspace/);
    assert.equal(second.toolResults.rows.size, 0);
  });

  test("bytes that are no longer stored are expired, not empty", () => {
    const { blobs, service } = setup();
    const id = captureId(service, captureRequest());
    blobs.entries.clear();

    const result = service.recall({ id });
    assert.equal(result.status, "expired");
    assert.match(result.message, /no longer stored/);
  });

  test("a store that cannot be read is unavailable", () => {
    const { blobs, service } = setup();
    const id = captureId(service, captureRequest());
    blobs.getFailure = { status: "unavailable", reason: "blob-read-failed" };

    const result = service.recall({ id });
    assert.equal(result.status, "unavailable");
    assert.match(result.message, /blob-read-failed/);
  });

  test("an unreadable row store is unavailable rather than not-found", () => {
    const { toolResults, service } = setup();
    const id = captureId(service, captureRequest());
    toolResults.failWith = { status: "unavailable", reason: "database-busy" };

    assert.equal(service.recall({ id }).status, "unavailable");
  });

  test("a capture that is not complete is reported as partial", () => {
    const { service } = setup();
    const captured = captureOutcome(
      service,
      captureRequest({ completeness: "partial", captureLevel: "partial", callId: "call-partial" }),
    );
    const result = service.recall({ id: captured.id });

    assert.equal(result.status, "partial");
    if (result.status !== "partial") return;
    assert.equal(result.record.completeness, "partial");
    assert.equal(result.record.captureLevel, "partial");
    assert.match(formatRecallResult(result), /^Partial: capture is partial/m);
  });
});

describe("recall never re-executes", () => {
  test("the stored bytes win even when the command would print something else now", () => {
    const { service } = setup();
    const captured = captureOutcome(
      service,
      captureRequest({ command: "seq 1 3", outputText: "captured-before\n", callId: "call-drift" }),
    );
    const result = service.recall({ id: captured.id });

    assert.equal(result.status, "found");
    if (result.status !== "found") return;
    assert.deepEqual(result.lines, [{ number: 1, text: "captured-before" }]);
    assert.doesNotMatch(formatRecallResult(result), /^3$/m);
  });
});

describe("recall ids", () => {
  test("are short, formatted and distinct across sessions", () => {
    const first = createRecallIdAllocator({ random: fixedRandom(1) });
    const second = createRecallIdAllocator({ random: fixedRandom(90) });
    const firstIds = [first.next(), first.next(), first.next()];
    const secondIds = [second.next(), second.next()];

    for (const id of [...firstIds, ...secondIds]) {
      assert.ok(isRecallId(id), id);
      assert.ok(id.length <= 16, id);
    }
    assert.deepEqual(firstIds, [...new Set(firstIds)]);
    const prefix = (id: string) => id.slice(0, 7);
    assert.equal(prefix(firstIds[0] as string) === prefix(secondIds[0] as string), false);
  });

  test("a random id is not guessable from a sequence number", () => {
    const allocator = createRecallIdAllocator();
    const id = allocator.next();
    assert.notEqual(id, "R001");
    assert.match(id, new RegExp(RECALL_ID_PATTERN));
    assert.equal(isRecallId("R000000-001") && id === "R000000-001", false);
  });
});

const NORMALIZED_PAYLOAD = JSON.stringify({
  kind: "git-log",
  commits: [{ id: "abc1234", subject: "first commit" }],
  windowSize: 8,
});
const RENDERED_PAYLOAD = [
  "Execution: SUCCESS (exit 0)",
  "Result: FULL — git log report recognized (format-recognized); capture complete; 1 commits.",
  "Current: 1 commits.",
  "Evidence:",
  "  abc1234 first commit",
  "Recall: R-placeholder for the exact captured output.",
  "",
].join("\n");

/** The stored bytes of one content hash, as text, so a test reads what the store really holds. */
function storedText(blobs: FakeBlobs, contentHash: string | undefined): string | undefined {
  if (contentHash === undefined) return undefined;
  const blob = blobs.get(SCOPE, contentHash);
  return blob.status === "found" ? Buffer.from(blob.value.bytes).toString("utf8") : undefined;
}

function hashOf(payload: string): string {
  return sha256Hex(new Uint8Array(Buffer.from(payload, "utf8")));
}

/** A capture whose pipeline produced both derived forms, remembering the id it was given. */
function captureWithLevels(
  service: ReturnType<typeof createRecallService>,
  levels: CaptureLevels = { normalized: NORMALIZED_PAYLOAD, rendered: RENDERED_PAYLOAD },
  overrides: Partial<CaptureRequest> = {},
) {
  const asked: string[] = [];
  const outcome = captureOutcome(
    service,
    captureRequest({
      ...overrides,
      levels: (recordId: string) => {
        asked.push(recordId);
        return levels;
      },
    }),
  );
  return { outcome, asked };
}

/** Hides one stored level, as a blob that expired or was swept would be. */
function hideBlob(blobs: FakeBlobs, contentHash: string): void {
  const read = blobs.get.bind(blobs);
  blobs.get = (scope, id) => (id === contentHash ? { status: "not-found" } : read(scope, id));
}

describe("capture: the normalized and rendered snapshots", () => {
  test("stores both payloads beside the raw bytes and links them on the stored record", () => {
    const { toolResults, blobs, service } = setup();
    const { outcome, asked } = captureWithLevels(service);

    const row = [...toolResults.rows.values()][0];
    assert.ok(row);
    // The snapshots are named after the record they belong to.
    assert.deepEqual(asked, [row.id]);
    assert.equal(row.rawBlobId, row.contentHash);
    assert.equal(row.normalizedBlobId, hashOf(NORMALIZED_PAYLOAD));
    assert.equal(row.renderedBlobId, hashOf(RENDERED_PAYLOAD));
    assert.equal(outcome.record.normalizedBlobId, hashOf(NORMALIZED_PAYLOAD));
    assert.equal(outcome.record.renderedBlobId, hashOf(RENDERED_PAYLOAD));

    // Only the two derived payloads were added: the raw capture is still one write.
    assert.equal(blobs.puts, 3);
    assert.equal(storedText(blobs, row.normalizedBlobId), NORMALIZED_PAYLOAD);
    assert.equal(storedText(blobs, row.renderedBlobId), RENDERED_PAYLOAD);
    assert.equal(storedText(blobs, row.rawBlobId), captureRequest().outputText);
  });

  test("a capture that produced no derived form stores the raw bytes only", () => {
    const { toolResults, blobs, service } = setup();
    const { outcome } = captureWithLevels(service, {});

    const row = [...toolResults.rows.values()][0];
    assert.ok(row);
    assert.equal(row.rawBlobId, row.contentHash);
    assert.equal(row.normalizedBlobId, undefined);
    assert.equal(row.renderedBlobId, undefined);
    assert.equal(blobs.puts, 1);
    assert.equal(outcome.record.normalizedBlobId, undefined);
  });

  test("a level the store rejects leaves the record with the levels it does have", () => {
    const { toolResults, blobs, service } = setup();
    const put = blobs.put.bind(blobs);
    blobs.put = (scope, input) =>
      Buffer.from(input.bytes).toString("utf8") === NORMALIZED_PAYLOAD
        ? { status: "rejected", reason: "too-large" }
        : put(scope, input);

    captureWithLevels(service);

    const row = [...toolResults.rows.values()][0];
    assert.ok(row);
    assert.equal(row.rawBlobId, row.contentHash);
    assert.equal(row.normalizedBlobId, undefined);
    assert.equal(row.renderedBlobId, hashOf(RENDERED_PAYLOAD));
  });

  test("a level the store cannot keep is never recorded as stored", () => {
    const { toolResults, blobs, service } = setup();
    const put = blobs.put.bind(blobs);
    blobs.put = (scope, input) =>
      Buffer.from(input.bytes).toString("utf8") === RENDERED_PAYLOAD
        ? { status: "unavailable", reason: "blob-write-failed" }
        : put(scope, input);

    captureWithLevels(service);

    const row = [...toolResults.rows.values()][0];
    assert.ok(row);
    assert.equal(row.normalizedBlobId, hashOf(NORMALIZED_PAYLOAD));
    assert.equal(row.renderedBlobId, undefined);
    // Nothing points at a payload the store does not hold.
    assert.equal(storedText(blobs, row.renderedBlobId), undefined);
  });

  test("raw retention disabled stores no payload at all and recall claims none exists", () => {
    const { toolResults, blobs, service } = setup();
    blobs.putFailure = { status: "disabled", reason: "raw-retention-disabled" };

    const outcome = service.capture(
      captureRequest({
        levels: () => ({ normalized: NORMALIZED_PAYLOAD, rendered: RENDERED_PAYLOAD }),
      }),
    );

    assert.deepEqual(outcome, { status: "unavailable", reason: "raw-retention-disabled" });
    assert.equal(toolResults.rows.size, 0);
    // With no raw bytes, the derived levels are not written either.
    assert.equal(blobs.puts, 1);
    assert.equal(service.recall({ id: "Rabc123-001" }).status, "not-found");
  });

  test("a partial capture stores the levels it has and keeps saying partial", () => {
    const { toolResults, service } = setup();
    const { outcome } = captureWithLevels(service, undefined, {
      completeness: "partial",
      captureLevel: "partial",
      callId: "call-partial",
    });

    assert.equal(outcome.status, "captured");
    const row = [...toolResults.rows.values()][0];
    assert.ok(row);
    assert.equal(row.completeness, "partial");
    assert.equal(row.captureLevel, "partial");

    const result = service.recall({ id: outcome.id });
    assert.equal(result.status, "partial");
    if (result.status !== "partial") return;
    // Storing more forms never upgrades what the capture really holds.
    assert.equal(result.record.completeness, "partial");
    assert.equal(result.record.captureLevel, "partial");
  });
});

describe("recall: the stored snapshot it serves", () => {
  test("serves the exact captured bytes while they are stored and says which level it is", () => {
    const { service } = setup();
    const { outcome } = captureWithLevels(service);

    const result = service.recall({ id: outcome.id });

    assert.equal(result.status, "found");
    assert.equal(result.servedLevel, "raw");
    if (result.status !== "found") return;
    assert.deepEqual(result.lines?.[0], { number: 1, text: "1" });
    assert.match(formatRecallResult(result, result.servedLevel), /^Snapshot: raw — the exact captured bytes\.$/m);
  });

  test("serves the normalized form when the exact bytes are gone, and says so", () => {
    const { service, blobs } = setup();
    const { outcome } = captureWithLevels(service);
    hideBlob(blobs, outcome.record.rawBlobId as string);

    const result = service.recall({ id: outcome.id });

    assert.equal(result.status, "found");
    assert.equal(result.servedLevel, "normalized");
    if (result.status !== "found") return;
    assert.equal(result.lines?.length, 1);
    assert.equal(result.lines?.[0]?.text, NORMALIZED_PAYLOAD);
    assert.equal(result.page.totalBytes, Buffer.byteLength(NORMALIZED_PAYLOAD, "utf8"));
    const rendered = formatRecallResult(result, result.servedLevel);
    assert.match(rendered, /^Snapshot: normalized — the exact captured bytes are no longer stored/m);
    // The capture's own metadata is not upgraded by serving a derived form.
    assert.equal(result.record.completeness, "complete");
  });

  test("serves the rendered form when only it remains, with the same paging and query bounds", () => {
    const { service, blobs } = setup();
    const { outcome } = captureWithLevels(service);
    hideBlob(blobs, outcome.record.rawBlobId as string);
    hideBlob(blobs, outcome.record.normalizedBlobId as string);

    const page = service.recall({ id: outcome.id, offset: 1, limit: 2 });
    assert.equal(page.status, "found");
    assert.equal(page.servedLevel, "rendered");
    if (page.status !== "found") return;
    assert.equal(page.page.mode, "lines");
    assert.equal(page.page.returned, 2);
    assert.equal(page.page.totalLines, RENDERED_PAYLOAD.split("\n").length - 1);
    assert.deepEqual(page.page.omittedAfter, { from: 3, to: 6 });

    const matches = service.recall({ id: outcome.id, query: "Evidence" });
    assert.equal(matches.status, "found");
    if (matches.status !== "found") return;
    assert.equal(matches.page.mode, "matches");
    assert.deepEqual(matches.matches?.map((match) => match.text), ["Evidence:"]);
    assert.match(
      formatRecallResult(matches, matches.servedLevel),
      /^Snapshot: rendered — the exact captured bytes are no longer stored/m,
    );
  });

  test("every stored level gone is expired, not an empty page", () => {
    const { service, blobs } = setup();
    const { outcome } = captureWithLevels(service);
    hideBlob(blobs, outcome.record.rawBlobId as string);
    hideBlob(blobs, outcome.record.normalizedBlobId as string);
    hideBlob(blobs, outcome.record.renderedBlobId as string);

    const result = service.recall({ id: outcome.id });

    assert.equal(result.status, "expired");
    assert.equal("servedLevel" in result, false);
    assert.equal("lines" in result, false);
  });

  test("a remaining level the store cannot read is unavailable, not silently skipped", () => {
    const { service, blobs } = setup();
    const { outcome } = captureWithLevels(service);
    hideBlob(blobs, outcome.record.rawBlobId as string);
    const read = blobs.get.bind(blobs);
    blobs.get = (scope, id) =>
      id === outcome.record.normalizedBlobId ? { status: "unavailable", reason: "blob-read-failed" } : read(scope, id);

    const result = service.recall({ id: outcome.id });

    assert.equal(result.status, "unavailable");
    assert.match(result.message, /blob-read-failed/);
  });

  test("a capture without derived forms still serves its raw bytes", () => {
    const { service } = setup();
    const id = captureId(service, captureRequest());
    const result = service.recall({ id });

    assert.equal(result.status, "found");
    assert.equal(result.servedLevel, "raw");
  });
});
