import test from "node:test";
import assert from "node:assert/strict";

import { add } from "../../src/math.mjs";

test("math adds direct", () => {
  assert.equal(add(1, 2), 3);
});
