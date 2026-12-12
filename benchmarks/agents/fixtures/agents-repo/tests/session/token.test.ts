import assert from "node:assert/strict";
import { test } from "node:test";

import { TOKEN_LIFETIME_MS, rotateToken } from "../../src/session/token.ts";

test("keeps the previous value and adds the lifetime", () => {
  assert.deepEqual(rotateToken({ value: "a", expiresAt: 0 }, 1_000), { value: "a:r", expiresAt: 61_000 });
});

test("honours the declared lifetime", () => {
  assert.equal(TOKEN_LIFETIME_MS, 60_000);
  assert.equal(rotateToken({ value: "b", expiresAt: 0 }, 0).expiresAt, TOKEN_LIFETIME_MS);
});
