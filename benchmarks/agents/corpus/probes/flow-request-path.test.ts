import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { routeRequest } from "../src/gateway/router.ts";

/**
 * Independent verifier for the flow task. The expected path was read from the fixture bytes, and
 * the request is executed in the resulting worktree, so an answer that names a plausible but
 * unreachable path still fails.
 */

function answer(): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
}

test("the answer lists every module the refresh request passes through", () => {
  assert.deepEqual(answer(), {
    path: [
      "src/gateway/router.ts",
      "src/gateway/handlers/index.ts",
      "src/gateway/handlers/refresh.ts",
      "src/session/refresh.ts",
      "src/session/token.ts",
    ],
    unresolvedHop: ["src/gateway/handlers/index.ts", "src/gateway/handlers/refresh.ts"],
    localAlias: "rotate",
  });
});

test("the described path is the one that actually rotates the token", async () => {
  const response = await routeRequest({ name: "refresh", token: { value: "t", expiresAt: 0 }, now: 2_000 });
  assert.equal(response.status, 200);
  assert.equal(response.value, "t:r");
  assert.equal(response.expiresAt, 62_000);
});
