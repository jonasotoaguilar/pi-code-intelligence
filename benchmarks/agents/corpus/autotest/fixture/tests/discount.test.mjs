import test from "node:test";
import assert from "node:assert/strict";
import { applyDiscount, describeDiscount } from "../src/discount.mjs";

test("applies a whole-number percentage discount", () => {
  assert.equal(applyDiscount(1000, 10), 900);
  assert.equal(applyDiscount(499, 0), 499);
});

test("rounds a fractional discounted amount to whole cents", () => {
  assert.equal(applyDiscount(999, 15), 849);
});

test("rejects out-of-range or non-numeric percentages", () => {
  assert.throws(() => applyDiscount(1000, 120), /invalid discount input/);
  assert.throws(() => applyDiscount(1000, -5), /invalid discount input/);
});

test("describes the discounted amount", () => {
  assert.equal(describeDiscount(1000, 10), "$9.00 after 10% off");
});
