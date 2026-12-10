import assert from "node:assert/strict";
import { test } from "node:test";

import { legacyCompatibilityState } from "../../src/legacy/compat.ts";

test("reports the compatibility state", () => {
  assert.equal(legacyCompatibilityState(), "legacy refresh path disabled");
});
