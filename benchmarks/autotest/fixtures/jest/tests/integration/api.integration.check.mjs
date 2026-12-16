import test from "node:test";
import assert from "node:assert/strict";

import { apiValue } from "../../src/api.mjs";

test("api integration returns value", () => {
  assert.equal(apiValue(), 9);
});
