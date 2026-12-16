import test from "node:test";
import assert from "node:assert/strict";

import { a } from "../../src/chain-a.mjs";

test("chain computes indirect", () => {
  assert.equal(a, 5);
});
