import test from "node:test";
import assert from "node:assert/strict";
import { cartSubtotal, cartTotal, formatCartTotal } from "../src/cart.mjs";
import { formatCents } from "../src/money.mjs";

const ITEMS = [
  { priceCents: 499, quantity: 2 },
  { priceCents: 750, quantity: 1 },
];

test("sums price times quantity across cart items", () => {
  assert.equal(cartSubtotal(ITEMS), 1748);
});

test("returns the cart total in cents", () => {
  assert.equal(cartTotal(ITEMS), 1748);
});

test("formats the cart total", () => {
  assert.equal(formatCartTotal(ITEMS), "$17.48");
});

test("formats cart amounts through the shared formatter", () => {
  assert.equal(formatCents(cartTotal(ITEMS)), "$17.48");
});
