import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { DEFAULT_CONFIG } from "../../../contracts/config.ts";
import { resolveIncrementalPolicy } from "../../../lib/output/profile.ts";

/**
 * The one place `output.mode` and the retention bounds decide what may be rendered incrementally
 * (O06, requirement 5). These cases pin the mapping itself, so no later caller has to re-derive it.
 */

const BASE = DEFAULT_CONFIG.output;

describe("incremental policy: output.mode and the retention bounds decide", () => {
  test("raw mode never renders incrementally", () => {
    assert.deepEqual(resolveIncrementalPolicy({ ...BASE, mode: "raw" }), {
      allowed: false,
      reason: "mode:raw",
    });
  });

  test("a zero chain bound refuses every delta, whatever the mode", () => {
    for (const mode of ["safe", "adaptive"] as const) {
      assert.deepEqual(resolveIncrementalPolicy({ ...BASE, mode, maxDeltaChain: 0 }), {
        allowed: false,
        reason: "delta-chain:0",
      });
    }
  });

  test("safe mode allows a bounded chain and a session-scoped recovery", () => {
    assert.deepEqual(resolveIncrementalPolicy(BASE), {
      allowed: true,
      mode: "safe",
      maxDeltaChain: 3,
      recovery: { durable: false },
    });
  });

  test("raw retention turns the recovery reference into a durable one with its window", () => {
    assert.deepEqual(resolveIncrementalPolicy({ ...BASE, retainRaw: true, retentionDays: 30 }), {
      allowed: true,
      mode: "safe",
      maxDeltaChain: 3,
      recovery: { durable: true, retentionDays: 30 },
    });
  });

  test("adaptive mode is admitted under exactly the same conservative rules", () => {
    assert.deepEqual(resolveIncrementalPolicy({ ...BASE, mode: "adaptive" }), {
      allowed: true,
      mode: "adaptive",
      maxDeltaChain: 3,
      recovery: { durable: false },
    });
  });

  test("the chain bound travels with the policy instead of being re-read elsewhere", () => {
    const policy = resolveIncrementalPolicy({ ...BASE, maxDeltaChain: 7 });
    assert.equal(policy.allowed, true);
    assert.equal(policy.allowed === true ? policy.maxDeltaChain : undefined, 7);
  });
});
