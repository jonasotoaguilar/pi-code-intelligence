import assert from "node:assert/strict";
import { test } from "node:test";

import { formatAmount, formatRow } from "../../src/domain/report/index.ts";

test("an amount renders in cents without a separator", () => {
  assert.equal(formatAmount(1250), "1250");
  assert.equal(formatAmount(-40), "-40");
});

test("a row quotes only the values that would break the columns", () => {
  assert.equal(formatRow(["e1", "acme Ltd"]), "e1,acme Ltd");
  assert.equal(formatRow(["e2", "Acme, Inc"]), 'e2,"Acme, Inc"');
});
