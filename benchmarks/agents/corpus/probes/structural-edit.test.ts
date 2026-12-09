import assert from "node:assert/strict";
import { test } from "node:test";

import { dispatchStages } from "../src/pipeline/dispatch.ts";

// Independent verifier for the structural-edit task: it calls the public function in the
// resulting worktree, so neither the agent's summary nor a matching comment can pass it.

test("dryRun plans every stage without executing any", () => {
  assert.deepEqual(dispatchStages(["alpha", "beta"], { dryRun: true }), {
    executed: [],
    skipped: ["alpha", "beta"],
  });
});

test("dryRun on an empty stage list returns empty results", () => {
  assert.deepEqual(dispatchStages([], { dryRun: true }), { executed: [], skipped: [] });
});

test("without dryRun dispatch behaviour is unchanged", () => {
  assert.deepEqual(dispatchStages(["alpha", "", "beta"]), {
    executed: ["alpha:run", "beta:run"],
    skipped: [""],
  });
  assert.deepEqual(dispatchStages(["alpha"], { dryRun: false }), {
    executed: ["alpha:run"],
    skipped: [],
  });
});
