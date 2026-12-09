import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createVisibilityRegistry, type VisibilityRegistry } from "../../../../lib/context/visibility/registry.ts";
import {
  ABSENT_NOTE,
  CLAIM_BOUNDARY,
  INVALIDATION_NOTES,
  MAX_REQUEST_OBSERVATIONS,
  MAX_TRACKED_RESULTS,
  NOT_RECORDED_NOTE,
  OTHER_BRANCH_NOTE,
  PARALLEL_UNATTRIBUTED_NOTE,
  PENDING_NOTE,
  PRESENT_NOTE,
  VISIBILITY_STATES,
} from "../../../../lib/context/visibility/states.ts";
import { delivery, observation } from "./support.ts";

function present(registry: VisibilityRegistry, request: number, callId = "call-alpha", branchId = "branch-1"): void {
  registry.observed(observation({ request, branchId, toolCallIds: [callId] }));
}

describe("visibility states", () => {
  test("are a closed set with an explicit unknown and no visible claim", () => {
    assert.deepEqual([...VISIBILITY_STATES], ["present", "pending", "absent", "invalidated", "unknown"]);
    assert.equal((VISIBILITY_STATES as readonly string[]).includes("visible"), false);
    assert.equal((VISIBILITY_STATES as readonly string[]).includes("model-visible"), false);
  });

  test("present states the request, the branch, the leaf and the boundary of the claim", () => {
    const registry = createVisibilityRegistry();
    registry.delivered(delivery({ recordId: "R000000-001", callId: "call-alpha", leafId: "leaf-7" }));
    registry.observed(
      observation({ request: 3, branchId: "branch-1", leafId: "leaf-7", toolCallIds: ["call-alpha", "call-beta"] }),
    );

    const state = registry.state("R000000-001");
    assert.deepEqual(state, {
      state: "present",
      request: 3,
      branchId: "branch-1",
      leafId: "leaf-7",
      boundary: CLAIM_BOUNDARY,
      note: PRESENT_NOTE,
    });
    assert.equal(CLAIM_BOUNDARY, "pre-request-transcript");
    assert.match(PRESENT_NOTE, /not proof of what the model received/);
  });

  test("answers by host tool call id as well as by captured result id", () => {
    const registry = createVisibilityRegistry();
    registry.delivered(delivery({ recordId: "R000000-001", callId: "call-alpha" }));
    present(registry, 2);

    assert.equal(registry.state("call-alpha").state, "present");
    assert.equal(registry.state("R000000-001").state, "present");
  });

  test("pending while no later request has been observed", () => {
    const registry = createVisibilityRegistry();
    registry.delivered(delivery({ recordId: "R000000-001" }));

    assert.deepEqual(registry.state("R000000-001"), { state: "pending", note: PENDING_NOTE });
  });

  test("unknown when nothing about the result was recorded", () => {
    const registry = createVisibilityRegistry();
    assert.deepEqual(registry.state("R000000-404"), {
      state: "unknown",
      reason: "not-recorded",
      note: NOT_RECORDED_NOTE,
    });
  });

  test("absent when a later request on this branch did not carry it", () => {
    const registry = createVisibilityRegistry();
    registry.delivered(delivery({ recordId: "R000000-001" }));
    registry.observed(observation({ request: 2, toolCallIds: ["call-beta"] }));

    assert.deepEqual(registry.state("R000000-001"), {
      state: "absent",
      request: 2,
      branchId: "branch-1",
      note: ABSENT_NOTE,
    });
  });

  test("unknown when every later observation was another branch or leaf", () => {
    const registry = createVisibilityRegistry();
    registry.delivered(delivery({ recordId: "R000000-001", branchId: "branch-1", leafId: "leaf-1" }));
    registry.observed(observation({ request: 2, branchId: "branch-2", toolCallIds: ["call-alpha"] }));
    registry.observed(observation({ request: 3, branchId: "branch-1", leafId: "leaf-9", toolCallIds: ["call-alpha"] }));

    assert.deepEqual(registry.state("R000000-001"), {
      state: "unknown",
      reason: "other-branch",
      note: OTHER_BRANCH_NOTE,
    });
  });

  test("unknown when a parallel batch straddled the observation and cannot be attributed", () => {
    const registry = createVisibilityRegistry();
    registry.delivered(delivery({ recordId: "R000000-001", callId: "call-alpha", batchId: "batch-1" }));
    registry.observed(observation({ request: 2, toolCallIds: [] }));
    registry.delivered(delivery({ recordId: "R000000-002", callId: "call-beta", batchId: "batch-1" }));

    assert.deepEqual(registry.state("R000000-001"), {
      state: "unknown",
      reason: "parallel-unattributed",
      note: PARALLEL_UNATTRIBUTED_NOTE,
    });
    // The batch is attributable once no delivery of it is still to come.
    present(registry, 3, "call-alpha");
    assert.equal(registry.state("R000000-001").state, "present");
  });

  test("invalidated by a compaction that was announced after the claim", () => {
    const registry = createVisibilityRegistry();
    registry.delivered(delivery({ recordId: "R000000-001" }));
    present(registry, 2);
    registry.invalidated({ kind: "compaction" });

    assert.deepEqual(registry.state("R000000-001"), {
      state: "invalidated",
      reason: "compaction",
      note: INVALIDATION_NOTES.compaction,
    });
  });

  test("invalidated by pruning that this package's own two observations reveal", () => {
    const registry = createVisibilityRegistry();
    registry.delivered(delivery({ recordId: "R000000-001" }));
    registry.observed(
      observation({ request: 2, contextToolCallIds: ["call-alpha"], toolCallIds: [] }),
    );

    assert.deepEqual(registry.state("R000000-001"), {
      state: "invalidated",
      reason: "pruning",
      request: 2,
      note: INVALIDATION_NOTES.pruning,
    });
  });

  test("invalidated by a branch switch and by a session restart", () => {
    const switched = createVisibilityRegistry();
    switched.delivered(delivery({ recordId: "R000000-001" }));
    present(switched, 2);
    switched.invalidated({ kind: "branch-switch" });
    assert.equal(switched.state("R000000-001").state, "invalidated");
    assert.deepEqual(switched.state("R000000-001"), {
      state: "invalidated",
      reason: "branch-switch",
      note: INVALIDATION_NOTES["branch-switch"],
    });

    const restarted = createVisibilityRegistry();
    restarted.delivered(delivery({ recordId: "R000000-001" }));
    present(restarted, 2);
    restarted.invalidated({ kind: "session-restart" });
    assert.equal(restarted.state("R000000-001").state, "invalidated");
    assert.deepEqual(restarted.state("R000000-001"), {
      state: "invalidated",
      reason: "session-restart",
      note: INVALIDATION_NOTES["session-restart"],
    });
  });

  test("the newest evidence wins, so a claim after an invalidation is a claim again", () => {
    const registry = createVisibilityRegistry();
    registry.delivered(delivery({ recordId: "R000000-001" }));
    present(registry, 2);
    registry.invalidated({ kind: "branch-switch" });
    present(registry, 3);

    const state = registry.state("R000000-001");
    assert.equal(state.state, "present");
    if (state.state === "present") {
      assert.equal(state.request, 3);
    }
  });

  test("a stale claim loses to a newer absent observation", () => {
    const registry = createVisibilityRegistry();
    registry.delivered(delivery({ recordId: "R000000-001" }));
    present(registry, 2);
    registry.observed(observation({ request: 3, toolCallIds: [] }));

    assert.equal(registry.state("R000000-001").state, "absent");
  });

  test("holds at most the documented number of deliveries", () => {
    const registry = createVisibilityRegistry();
    for (let index = 0; index < MAX_TRACKED_RESULTS + 1; index += 1) {
      registry.delivered(delivery({ recordId: `R-oldest-${String(index)}`, callId: `call-${String(index)}` }));
    }
    assert.equal(registry.holdings().deliveries, MAX_TRACKED_RESULTS);
    assert.equal(registry.state("R-oldest-0").state, "unknown");
    assert.equal(registry.state(`R-oldest-${String(MAX_TRACKED_RESULTS)}`).state, "pending");
  });

  test("holds at most the documented number of request observations", () => {
    const registry = createVisibilityRegistry();
    registry.delivered(delivery({ recordId: "R000000-001" }));
    for (let request = 1; request <= MAX_REQUEST_OBSERVATIONS + 1; request += 1) {
      registry.observed(observation({ request, toolCallIds: ["call-alpha"] }));
    }
    assert.equal(registry.holdings().observations, MAX_REQUEST_OBSERVATIONS);
    // The evicted observation cannot be the answer; a retained one still can.
    assert.equal(registry.state("R000000-001").state, "present");
  });

  test("holdings reports the newest delivery and what is provable about it", () => {
    const registry = createVisibilityRegistry();
    assert.equal(registry.holdings().latest, undefined);

    registry.delivered(delivery({ recordId: "R000000-001", callId: "call-alpha" }));
    assert.deepEqual(registry.holdings().latest, {
      id: "R000000-001",
      state: { state: "pending", note: PENDING_NOTE },
    });

    present(registry, 2);
    assert.equal(registry.holdings().latest?.state.state, "present");
  });

  test("a delivery without a captured record id is identified by its host call id", () => {
    const registry = createVisibilityRegistry();
    registry.delivered({ callId: "call-alpha", toolName: "bash", branchId: "branch-1" });

    assert.equal(registry.state("call-alpha").state, "pending");
    assert.equal(registry.holdings().latest?.id, "call-alpha");
  });

  test("recording a claim never alters the inputs, so the tool result is untouched", () => {
    const registry = createVisibilityRegistry();
    const delivered = Object.freeze(delivery({ recordId: "R000000-001", callId: "call-alpha", leafId: "leaf-7" }));
    const callIds = Object.freeze(["call-alpha", "call-beta"]);
    const conversationIds = Object.freeze(["call-alpha", "call-beta", "call-gamma"]);
    const observed = Object.freeze(
      observation({ request: 4, leafId: "leaf-7", toolCallIds: callIds, contextToolCallIds: conversationIds }),
    );
    const before = JSON.stringify([delivered, observed]);

    registry.delivered(delivered);
    registry.observed(observed);

    assert.equal(JSON.stringify([delivered, observed]), before);
    assert.deepEqual([...callIds], ["call-alpha", "call-beta"]);
    assert.deepEqual([...conversationIds], ["call-alpha", "call-beta", "call-gamma"]);
    assert.equal(registry.state("R000000-001").state, "present");
  });

  test("a repeated delivery of the same capture is one delivery, not a rewrite", () => {
    const registry = createVisibilityRegistry();
    const input = delivery({ recordId: "R000000-001" });
    registry.delivered(input);
    present(registry, 2);
    registry.delivered({ ...input, branchId: "branch-9" });

    assert.equal(registry.holdings().deliveries, 1);
    const state = registry.state("R000000-001");
    assert.equal(state.state, "present");
    if (state.state === "present") {
      assert.equal(state.branchId, "branch-1");
    }
  });
});
