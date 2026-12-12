import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { routeRequest } from "../src/gateway/router.ts";
import { refreshToken as vendoredRefresh } from "../src/legacy/refresh-compat.ts";
import { refreshToken as liveRefresh } from "../src/session/refresh.ts";

/**
 * Independent verifier for the context task. Both same-named helpers are executed in the
 * resulting worktree and the gateway request is routed, so the answer must name the module that
 * really serves the request and report the values both modules really return.
 */

function answer(): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
}

const TOKEN = { value: "t", expiresAt: 0 };
const NOW = 2_000;

test("the answer separates the live helper from the vendored copy", () => {
  assert.deepEqual(answer(), {
    liveFile: "src/session/refresh.ts",
    callingModule: "src/gateway/handlers/refresh.ts",
    liveValue: "t:r",
    liveExpiresAt: 62_000,
    vendoredFile: "src/legacy/refresh-compat.ts",
    vendoredValue: "t::legacy",
    vendoredExpiresAt: 32_000,
  });
});

test("the reported values are the ones both modules return", () => {
  const reported = answer();
  assert.deepEqual(liveRefresh(TOKEN, NOW), { value: reported["liveValue"], expiresAt: reported["liveExpiresAt"] });
  assert.deepEqual(vendoredRefresh(TOKEN, NOW), {
    value: reported["vendoredValue"],
    expiresAt: reported["vendoredExpiresAt"],
  });
});

test("the gateway request reaches the module the answer calls live", async () => {
  const reported = answer();
  const response = await routeRequest({ name: "refresh", token: TOKEN, now: NOW });
  assert.equal(response.value, reported["liveValue"]);
  assert.equal(response.expiresAt, reported["liveExpiresAt"]);
});
