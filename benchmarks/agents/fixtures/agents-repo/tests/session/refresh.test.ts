import assert from "node:assert/strict";
import { test } from "node:test";

import { refreshToken } from "../../src/session/refresh.ts";
import { rotateToken } from "../../src/session/token.ts";

test("rotates a token with a fresh expiry", () => {
  const rotated = rotateToken({ value: "a", expiresAt: 0 }, 1_000);
  assert.equal(rotated.value, "a:r");
  assert.equal(rotated.expiresAt, 61_000);
});

test("refresh delegates to the rotation", () => {
  assert.deepEqual(refreshToken({ value: "b", expiresAt: 5 }, 0), { value: "b:r", expiresAt: 60_000 });
});
