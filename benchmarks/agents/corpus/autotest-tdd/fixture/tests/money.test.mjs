import test from "node:test";
import assert from "node:assert/strict";
import { formatCents, roundCents } from "../src/money.mjs";
import { taxFor, totalWithTax } from "../src/tax.mjs";
import { applyDiscount, describeDiscount } from "../src/discount.mjs";

test("rounds fractional cents to the nearest whole cent", () => {
  assert.equal(roundCents(12.6), 13);
  assert.equal(roundCents(12.4), 12);
});

test("formats whole cents with two decimals", () => {
  assert.equal(formatCents(1234), "$12.34");
  assert.equal(formatCents(0), "$0.00");
});

test("computes rounded tax for a whole-number percentage", () => {
  assert.equal(taxFor(1000, 8), 80);
  assert.equal(taxFor(999, 15), 150);
});

test("rejects out-of-range or non-numeric tax input", () => {
  assert.throws(() => taxFor(1000, 120), /invalid tax input/);
  assert.throws(() => taxFor(1000, -1), /invalid tax input/);
  assert.throws(() => taxFor(Number.NaN, 8), /invalid tax input/);
});

test("adds tax to the amount", () => {
  assert.equal(totalWithTax(1000, 8), 1080);
  assert.equal(totalWithTax(1250, 8), 1350);
});

test("applies a whole-number percentage discount", () => {
  assert.equal(applyDiscount(1000, 10), 900);
  assert.equal(applyDiscount(499, 0), 499);
});

test("rounds a fractional discounted amount to whole cents", () => {
  assert.equal(applyDiscount(999, 15), 849);
});

test("describes the discounted amount", () => {
  assert.equal(describeDiscount(1000, 10), "$9.00 after 10% off");
});
