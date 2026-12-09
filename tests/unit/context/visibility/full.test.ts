import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createFullFallback, type FullFallback } from "../../../../lib/context/visibility/full.ts";
import { createVisibilityRegistry } from "../../../../lib/context/visibility/registry.ts";
import {
  capture,
  captureHarness,
  lines,
  OTHER_SCOPE,
  observation,
  retireBlob,
  SCOPE,
  type CaptureHarness,
} from "./support.ts";

function fallbackOf(harness: CaptureHarness, scope = SCOPE): FullFallback {
  return createFullFallback({ scope, storage: harness.toolResults.repository, blobs: harness.blobs });
}

describe("full fallback", () => {
  test("re-delivers the complete stored payload, byte for byte", () => {
    const harness = captureHarness();
    const output = lines(2_500);
    const captured = capture(harness, output);
    const delivery = fallbackOf(harness).redeliver(captured.id);

    assert.equal(delivery.status, "full");
    if (delivery.status !== "full") return;
    assert.equal(delivery.id, captured.id);
    assert.equal(delivery.level, "raw");
    assert.equal(delivery.text, output);
    assert.equal(delivery.byteLength, Buffer.byteLength(output, "utf8"));
    assert.equal(Buffer.from(delivery.bytes).toString("utf8"), output);
    assert.equal(delivery.note, "Complete stored form: the exact captured bytes, unchanged.");
  });

  test("serves the stored normalized form, and says the exact bytes are gone, when raw is evicted", () => {
    const harness = captureHarness();
    const output = lines(40);
    const normalized = JSON.stringify({ state: "changed", changes: [], total: 40 });
    const captured = capture(harness, output, { levels: { normalized } });
    assert.equal(retireBlob(harness.blobs, captured.record.contentHash), true);

    const delivery = fallbackOf(harness).redeliver(captured.id);
    assert.equal(delivery.status, "full");
    if (delivery.status !== "full") return;
    assert.equal(delivery.level, "normalized");
    assert.equal(delivery.text, normalized);
    assert.match(delivery.note, /exact captured bytes are no longer stored/);
  });

  test("serves the stored rendered form when only it remains", () => {
    const harness = captureHarness();
    const captured = capture(harness, lines(5), {
      levels: { normalized: "{\"state\":\"unchanged\"}", rendered: "Rendered: 5 lines" },
    });
    assert.equal(retireBlob(harness.blobs, captured.record.contentHash), true);
    const normalizedBlobId = captured.record.normalizedBlobId;
    assert.ok(normalizedBlobId);
    if (normalizedBlobId === undefined) return;
    assert.equal(retireBlob(harness.blobs, normalizedBlobId), true);

    const delivery = fallbackOf(harness).redeliver(captured.id);
    assert.equal(delivery.status, "full");
    if (delivery.status !== "full") return;
    assert.equal(delivery.level, "rendered");
    assert.equal(delivery.text, "Rendered: 5 lines");
  });

  test("reports every reason a complete stored form cannot be delivered", () => {
    const harness = captureHarness();
    const captured = capture(harness, lines(3));
    const fallback = fallbackOf(harness);

    assert.deepEqual(fallback.redeliver("R000000-999"), {
      status: "unavailable",
      id: "R000000-999",
      reason: "not-found",
      message: "no stored result has id \"R000000-999\" in this session",
    });

    const foreign = fallbackOf(harness, OTHER_SCOPE).redeliver(captured.id);
    assert.equal(foreign.status, "unavailable");
    if (foreign.status !== "unavailable") return;
    assert.equal(foreign.reason, "denied");

    assert.equal(retireBlob(harness.blobs, captured.record.contentHash), true);
    const expired = fallback.redeliver(captured.id);
    assert.equal(expired.status, "unavailable");
    if (expired.status !== "unavailable") return;
    assert.equal(expired.reason, "expired");
  });

  test("the registry's state never changes what is delivered", () => {
    const harness = captureHarness();
    const output = lines(1_000);
    const captured = capture(harness, output);
    const fallback = fallbackOf(harness);
    const registry = createVisibilityRegistry();
    registry.delivered({ recordId: captured.id, callId: "call-alpha", toolName: "bash", branchId: "branch-1" });

    const pending = fallback.redeliver(captured.id);
    assert.equal(pending.status, "full");

    registry.observed(observation({ request: 2, toolCallIds: ["call-alpha"] }));
    assert.equal(registry.state(captured.id).state, "present");
    const present = fallback.redeliver(captured.id);

    registry.invalidated({ kind: "compaction" });
    assert.equal(registry.state(captured.id).state, "invalidated");
    const invalidated = fallback.redeliver(captured.id);

    for (const delivery of [pending, present, invalidated]) {
      assert.equal(delivery.status, "full");
      if (delivery.status !== "full") return;
      assert.equal(delivery.text, output, "the delivery is the whole stored result in every state");
      assert.equal(delivery.level, "raw");
    }
  });

  test("never returns a delta, a page or a shortened payload", () => {
    const harness = captureHarness();
    const output = lines(3_000);
    const captured = capture(harness, output);
    const delivery = fallbackOf(harness).redeliver(captured.id);

    assert.equal(delivery.status, "full");
    if (delivery.status !== "full") return;
    assert.equal(delivery.text.length, output.length);
    assert.doesNotMatch(delivery.text, /omitted|truncated|partial page|delta/i);
    assert.deepEqual(Object.keys(delivery).sort(), ["byteLength", "bytes", "id", "level", "note", "status", "text"]);
  });
});
