import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { MAX_CHAIN_ENTRIES } from "../../../../lib/context/visibility/states.ts";
import { CHAIN_STOP_REASONS, CHAIN_UNRECONSTRUCTABLE_REASONS } from "../../../../lib/context/visibility/derive.ts";
import {
  createVisibilityRegistry,
  type VisibilityRegistry,
} from "../../../../lib/context/visibility/registry.ts";
import { delivery, observation } from "./support.ts";

function carried(registry: VisibilityRegistry, request: number, branchId = "branch-1"): void {
  registry.observed(observation({ request, branchId, toolCallIds: ["call-alpha"] }));
}

describe("chain reconstruction", () => {
  test("lists the requests that provably carried the result, in order", () => {
    const registry = createVisibilityRegistry();
    registry.delivered(delivery({ recordId: "R000000-001" }));
    carried(registry, 2);
    carried(registry, 3);
    carried(registry, 4);

    assert.deepEqual(registry.chain("R000000-001"), {
      kind: "chain",
      recordId: "R000000-001",
      entries: [
        { request: 2, branchId: "branch-1" },
        { request: 3, branchId: "branch-1" },
        { request: 4, branchId: "branch-1" },
      ],
      truncated: false,
      stoppedBy: "no-later-request",
    });
  });

  test("names the boundary that broke the chain", () => {
    const registry = createVisibilityRegistry();
    registry.delivered(delivery({ recordId: "R000000-001" }));
    carried(registry, 2);
    carried(registry, 3);
    registry.observed(observation({ request: 4, toolCallIds: [] }));

    assert.deepEqual(registry.chain("R000000-001"), {
      kind: "chain",
      recordId: "R000000-001",
      entries: [
        { request: 2, branchId: "branch-1" },
        { request: 3, branchId: "branch-1" },
      ],
      truncated: false,
      stoppedBy: "absent",
    });
    assert.ok((CHAIN_STOP_REASONS as readonly string[]).includes("absent"));
  });

  test("is bounded to the documented number of entries and says it was cut", () => {
    const registry = createVisibilityRegistry();
    registry.delivered(delivery({ recordId: "R000000-001" }));
    for (let request = 2; request <= MAX_CHAIN_ENTRIES + 3; request += 1) {
      carried(registry, request);
    }

    const chain = registry.chain("R000000-001");
    assert.equal(chain.kind, "chain");
    if (chain.kind !== "chain") return;
    assert.equal(chain.entries.length, MAX_CHAIN_ENTRIES);
    assert.equal(chain.truncated, true);
    assert.equal(chain.stoppedBy, "entry-bound");
    assert.deepEqual(chain.entries[0], { request: 2, branchId: "branch-1" });
    assert.deepEqual(chain.entries[MAX_CHAIN_ENTRIES - 1], {
      request: MAX_CHAIN_ENTRIES + 1,
      branchId: "branch-1",
    });
  });

  test("stops at a compaction instead of claiming the earlier entries still hold", () => {
    const registry = createVisibilityRegistry();
    registry.delivered(delivery({ recordId: "R000000-001" }));
    carried(registry, 2);
    registry.invalidated({ kind: "compaction" });
    carried(registry, 3);

    assert.deepEqual(registry.chain("R000000-001"), {
      kind: "chain",
      recordId: "R000000-001",
      entries: [{ request: 2, branchId: "branch-1" }],
      truncated: false,
      stoppedBy: "compaction",
    });
  });

  test("stops at pruning and at an unattributable parallel batch", () => {
    const pruned = createVisibilityRegistry();
    pruned.delivered(delivery({ recordId: "R000000-001" }));
    carried(pruned, 2);
    pruned.observed(observation({ request: 3, contextToolCallIds: ["call-alpha"], toolCallIds: [] }));
    assert.deepEqual(pruned.chain("R000000-001"), {
      kind: "chain",
      recordId: "R000000-001",
      entries: [{ request: 2, branchId: "branch-1" }],
      truncated: false,
      stoppedBy: "pruning",
    });

    const parallel = createVisibilityRegistry();
    parallel.delivered(delivery({ recordId: "R000000-001", callId: "call-alpha", batchId: "batch-1" }));
    carried(parallel, 2);
    carried(parallel, 3);
    parallel.observed(observation({ request: 4, toolCallIds: [] }));
    parallel.delivered(delivery({ recordId: "R000000-002", callId: "call-beta", batchId: "batch-1" }));

    assert.deepEqual(parallel.chain("R000000-001"), {
      kind: "chain",
      recordId: "R000000-001",
      entries: [
        { request: 2, branchId: "branch-1" },
        { request: 3, branchId: "branch-1" },
      ],
      truncated: false,
      stoppedBy: "parallel-unattributed",
    });
  });

  test("steps over observations of another branch instead of ending the chain there", () => {
    const registry = createVisibilityRegistry();
    registry.delivered(delivery({ recordId: "R000000-001" }));
    carried(registry, 2);
    registry.observed(observation({ request: 3, branchId: "branch-2", toolCallIds: [] }));
    carried(registry, 4);

    const chain = registry.chain("R000000-001");
    assert.equal(chain.kind, "chain");
    if (chain.kind !== "chain") return;
    assert.deepEqual(chain.entries, [
      { request: 2, branchId: "branch-1" },
      { request: 4, branchId: "branch-1" },
    ]);
    assert.equal(chain.stoppedBy, "no-later-request");
  });

  test("reports that only another branch was observed, with no entries", () => {
    const registry = createVisibilityRegistry();
    registry.delivered(delivery({ recordId: "R000000-001" }));
    registry.observed(observation({ request: 2, branchId: "branch-2", toolCallIds: ["call-alpha"] }));

    assert.deepEqual(registry.chain("R000000-001"), {
      kind: "chain",
      recordId: "R000000-001",
      entries: [],
      truncated: false,
      stoppedBy: "other-branch",
    });
  });

  test("reports why a chain cannot be reconstructed at all", () => {
    const registry = createVisibilityRegistry();
    assert.deepEqual(registry.chain("R000000-404"), {
      kind: "unreconstructable",
      recordId: "R000000-404",
      reason: "not-recorded",
    });

    registry.delivered(delivery({ recordId: "R000000-001" }));
    assert.deepEqual(registry.chain("R000000-001"), {
      kind: "unreconstructable",
      recordId: "R000000-001",
      reason: "no-observation-after-delivery",
    });
    assert.deepEqual([...CHAIN_UNRECONSTRUCTABLE_REASONS], ["not-recorded", "no-observation-after-delivery"]);
  });

  test("reconstructs by host tool call id as well as by captured result id", () => {
    const registry = createVisibilityRegistry();
    registry.delivered(delivery({ recordId: "R000000-001", callId: "call-alpha", leafId: "leaf-7" }));
    registry.observed(observation({ request: 5, leafId: "leaf-7", toolCallIds: ["call-alpha"] }));

    assert.deepEqual(registry.chain("call-alpha"), {
      kind: "chain",
      recordId: "call-alpha",
      entries: [{ request: 5, branchId: "branch-1", leafId: "leaf-7" }],
      truncated: false,
      stoppedBy: "no-later-request",
    });
  });
});
