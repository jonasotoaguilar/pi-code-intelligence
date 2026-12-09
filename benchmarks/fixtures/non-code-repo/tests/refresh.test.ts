import { strict as assert } from "node:assert";
import { test } from "node:test";

import { refreshSession } from "../src/session/refresh.ts";
import { MAX_ATTEMPTS } from "../src/retry.ts";

test("refreshes an expired session without failing", () => {
  const state = refreshSession({ id: "s1", expiresAt: 0 });
  assert.ok(state.expiresAt > 0);
});

test("retries with a bounded attempt count", () => {
  assert.equal(MAX_ATTEMPTS, 5);
});
