import assert from "node:assert/strict";
import { test } from "node:test";

import { routeRequest } from "../../src/gateway/router.ts";

test("routes a refresh request to the token rotation", async () => {
  const response = await routeRequest({ name: "refresh", token: { value: "t", expiresAt: 0 }, now: 2_000 });
  assert.equal(response.status, 200);
  assert.equal(response.value, "t:r");
  assert.equal(response.expiresAt, 62_000);
});

test("answers an unknown handler instead of throwing", async () => {
  const response = await routeRequest({ name: "backfill" });
  assert.deepEqual(response, { status: 404, body: "unknown handler" });
});
