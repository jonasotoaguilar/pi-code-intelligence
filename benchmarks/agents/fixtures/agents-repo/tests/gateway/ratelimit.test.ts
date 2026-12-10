import assert from "node:assert/strict";
import { test } from "node:test";

import { afterRequest, currentWindow, requestAllowed } from "../../src/gateway/ratelimit.ts";

test("opens a new window once the period elapsed", () => {
  assert.deepEqual(currentWindow({ startedAt: 0, used: 7 }, 60_000), { startedAt: 60_000, used: 0 });
});

test("keeps counting inside one window", () => {
  assert.deepEqual(afterRequest({ startedAt: 0, used: 2 }, 10), { startedAt: 0, used: 3 });
  assert.equal(requestAllowed({ startedAt: 0, used: 59 }, 10), true);
  assert.equal(requestAllowed({ startedAt: 0, used: 60 }, 10), false);
});
