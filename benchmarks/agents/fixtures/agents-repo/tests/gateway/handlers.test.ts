import assert from "node:assert/strict";
import { test } from "node:test";

import { handleRefresh } from "../../src/gateway/handlers/refresh.ts";
import { handleStatus } from "../../src/gateway/handlers/status.ts";

test("rejects a refresh request without a token", () => {
  assert.deepEqual(handleRefresh({ name: "refresh" }), {
    status: 400,
    body: "refresh needs a token and a clock",
  });
});

test("reports the legacy compatibility state for a status request", () => {
  assert.equal(handleStatus({ name: "status" }).body, "legacy refresh path disabled");
});
