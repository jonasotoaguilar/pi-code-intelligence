import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { TOKEN_LIFETIME_MS, rotateToken } from "../src/session/token.ts";

/**
 * Independent verifier for the held-out tool-selection task. The constant is executed here, so
 * the answer's number must be the one the rotation really uses.
 */

function answer(): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
}

test("the answer names the declaring module, the constant, the value and the decoy", () => {
  assert.deepEqual(answer(), {
    file: "src/session/token.ts",
    constant: "TOKEN_LIFETIME_MS",
    value: 60_000,
    decoyFile: "src/gateway/ratelimit.ts",
  });
});

test("the declared lifetime is the one rotation applies", () => {
  assert.equal(TOKEN_LIFETIME_MS, 60_000);
  assert.equal(rotateToken({ value: "t", expiresAt: 0 }, 0).expiresAt, 60_000);
  const decoy = answer()["decoyFile"] as string;
  assert.match(readFileSync(resolve(process.cwd(), decoy), "utf8"), /60_000/);
});
