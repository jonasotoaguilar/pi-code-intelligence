import test from "node:test";
import assert from "node:assert/strict";
import { CATALOG, findItem, formatItem } from "../src/catalog.mjs";

test("finds an item by sku", () => {
  assert.equal(findItem(CATALOG, "MUG-02")?.name, "Ceramic Mug");
  assert.equal(findItem(CATALOG, "missing"), undefined);
});

test("formats an item line", () => {
  assert.equal(formatItem(CATALOG[0]), "TEA-01: Green Tea ($4.99)");
});
