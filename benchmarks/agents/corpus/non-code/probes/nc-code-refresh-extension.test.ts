import assert from "node:assert/strict";
import { test } from "node:test";

import { refreshSession } from "../src/session/refresh.ts";

// The extension is measured by calling the function, never by reading the edited source: the clock
// is sampled around the call, so the assertion holds whatever millisecond the loop sees.

test("an expired session is extended by 120 000 ms", () => {
  const before = Date.now();
  const state = refreshSession({ id: "s1", expiresAt: 0 });
  const after = Date.now();
  assert.equal(state.id, "s1");
  assert.ok(state.expiresAt - after <= 120_000, `extended by ${state.expiresAt - after} ms`);
  assert.ok(state.expiresAt - before >= 120_000, `extended by ${state.expiresAt - before} ms`);
});

test("a session that has not expired is returned unchanged", () => {
  const live = { id: "s2", expiresAt: Date.now() + 60_000 };
  assert.deepEqual(refreshSession(live), live);
});
