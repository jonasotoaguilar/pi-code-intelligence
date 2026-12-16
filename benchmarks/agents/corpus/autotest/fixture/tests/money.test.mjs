import test from "node:test";
import assert from "node:assert/strict";
import { formatCents, roundCents } from "../src/money.mjs";

test("rounds fractional cents to the nearest whole cent", () => {
  assert.equal(roundCents(12.6), 13);
  assert.equal(roundCents(12.4), 12);
});

test("formats whole cents with two decimals", () => {
  assert.equal(formatCents(1234), "$12.34");
  assert.equal(formatCents(0), "$0.00");
});
