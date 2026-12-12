import assert from "node:assert/strict";
import { test } from "node:test";

import { drainBound, shutdownBound } from "../src/gateway.ts";

// Independent acceptance check for the implementation task: it imports the module in the resulting
// worktree and calls the public function, so neither a summary nor a comment can pass it.

test("drainBound returns the configured timeout below the cap", () => {
  assert.equal(drainBound({ drainTimeoutMs: 5000 }), 5000);
  assert.equal(drainBound({ drainTimeoutMs: 2000 }), 2000);
  assert.equal(drainBound({ drainTimeoutMs: 10000 }), 10000);
});

test("drainBound never exceeds the 10 000 ms cap", () => {
  assert.equal(drainBound({ drainTimeoutMs: 10001 }), 10000);
  assert.equal(drainBound({ drainTimeoutMs: 60000 }), 10000);
});

test("the existing shutdown bound is unchanged", () => {
  assert.equal(shutdownBound({ shutdownTimeoutMs: 60000, maxAttempts: 3 }), 30000);
  assert.equal(shutdownBound({ shutdownTimeoutMs: 1200, maxAttempts: 3 }), 1200);
});
