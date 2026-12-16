import test from "node:test";
import assert from "node:assert/strict";
import { CATALOG, findItem, formatItem } from "../src/catalog.mjs";
import { cartSubtotal, cartTotal, formatCartTotal } from "../src/cart.mjs";
import { formatCents } from "../src/money.mjs";
import { describeOrder, orderTotal } from "../src/order.mjs";

const ITEMS = [
  { priceCents: 500, quantity: 2 },
  { priceCents: 250, quantity: 1 },
];

test("ships the default catalog", () => {
  assert.deepEqual(
    CATALOG.map((item) => item.sku),
    ["TEA-01", "MUG-02", "TEA-03"],
  );
});

test("finds an item by sku and misses unknown skus", () => {
  assert.equal(findItem(CATALOG, "MUG-02")?.name, "Ceramic Mug");
  assert.equal(findItem(CATALOG, "missing"), undefined);
});

test("formats an item line", () => {
  assert.equal(formatItem(CATALOG[0]), "TEA-01: Green Tea ($4.99)");
});

test("sums price times quantity across cart items", () => {
  assert.equal(cartSubtotal(ITEMS), 1250);
});

test("returns the cart total in cents", () => {
  assert.equal(cartTotal(ITEMS), 1250);
});

test("formats the cart total", () => {
  assert.equal(formatCartTotal(ITEMS), "$12.50");
});

test("formats cart amounts through the shared formatter", () => {
  assert.equal(formatCents(cartTotal(ITEMS)), "$12.50");
});

test("computes order total after discount and tax", () => {
  assert.equal(orderTotal(ITEMS, 10, 8), 1215);
  assert.equal(orderTotal(ITEMS, 0, 0), 1250);
});

test("describes an order with subtotal, discount, tax and total", () => {
  assert.equal(describeOrder(ITEMS, 10, 8), "$12.50 - 10% = $11.25, tax $0.90, total $12.15");
});
