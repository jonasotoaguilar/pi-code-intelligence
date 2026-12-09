import assert from "node:assert/strict";
import { test } from "node:test";

import { MAX_ATTEMPTS, backoffMs, shouldRetry } from "../../src/pipeline/retry.ts";

test("backs off exponentially", () => {
  assert.deepEqual(
    [1, 2, 3].map((attempt) => backoffMs(attempt)),
    [200, 400, 800],
  );
});

test("stops at the attempt cap", () => {
  assert.equal(shouldRetry(1), true);
  assert.equal(shouldRetry(MAX_ATTEMPTS), false);
});
