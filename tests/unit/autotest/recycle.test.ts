import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { decideRecyclable, type RecycleCurrentState, type RecycleRecordedState } from "../../../lib/autotest/recycle.ts";

const h = (c: string): string => c.repeat(64);

const current: RecycleCurrentState = {
  testFileDigest: h("a"),
  dependencyDigest: h("b"),
  envFingerprint: h("c"),
  runnerFingerprint: h("d"),
  configFingerprint: h("e"),
};

const passing: RecycleRecordedState = {
  outcome: "pass",
  complete: true,
  filtered: false,
  hermetic: true,
  ...current,
};

describe("decideRecyclable truth table", () => {
  it("recycles only a complete, unfiltered, hermetic, identical PASS", () => {
    assert.deepEqual(decideRecyclable(passing, current), { recyclable: true, reason: "recyclable" });
  });

  it("never recycles non-PASS outcomes", () => {
    for (const outcome of ["fail", "error", "skip", "flaky"] as const) {
      const decision = decideRecyclable({ ...passing, outcome }, current);
      assert.equal(decision.recyclable, false, outcome);
      assert.equal(decision.reason, `outcome-${outcome}`);
    }
    assert.deepEqual(decideRecyclable(undefined, current), { recyclable: false, reason: "no-record" });
  });

  it("never recycles a partial, filtered or non-hermetic run", () => {
    assert.deepEqual(decideRecyclable({ ...passing, complete: false }, current), {
      recyclable: false,
      reason: "incomplete-run",
    });
    assert.deepEqual(decideRecyclable({ ...passing, filtered: true }, current), {
      recyclable: false,
      reason: "filtered-run",
    });
    assert.deepEqual(decideRecyclable({ ...passing, hermetic: false }, current), {
      recyclable: false,
      reason: "non-hermetic",
    });
  });

  it("never recycles when any current input digest differs", () => {
    const cases: Array<[Partial<RecycleRecordedState>, string]> = [
      [{ testFileDigest: h("f") }, "changed-test-file"],
      [{ dependencyDigest: h("f") }, "changed-dependencies"],
      [{ envFingerprint: h("f") }, "changed-env"],
      [{ runnerFingerprint: h("f") }, "changed-runner"],
      [{ configFingerprint: h("f") }, "changed-config"],
    ];
    for (const [patch, reason] of cases) {
      assert.deepEqual(decideRecyclable({ ...passing, ...patch }, current), { recyclable: false, reason });
    }
  });

  it("does not recycle an older pass once a later failure exists", () => {
    assert.deepEqual(decideRecyclable(passing, current, { laterFailure: true }), {
      recyclable: false,
      reason: "later-failure",
    });
  });
});
