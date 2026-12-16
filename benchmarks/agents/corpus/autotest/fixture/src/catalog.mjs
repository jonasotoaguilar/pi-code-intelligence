import { formatCents } from "./money.mjs";

/** Default catalog used by examples and tests. */
export const CATALOG = [
  { sku: "TEA-01", name: "Green Tea", priceCents: 499 },
  { sku: "MUG-02", name: "Ceramic Mug", priceCents: 750 },
  { sku: "TEA-03", name: "Black Tea", priceCents: 525 },
];

/** Finds the first catalog item with the given SKU. */
export function findItem(catalog, sku) {
  return catalog.find((item) => item.sku === sku);
}

/** Formats one catalog item as `<sku>: <name> (<price>)`. */
export function formatItem(item) {
  return `${item.sku}: ${item.name} (${formatCents(item.priceCents)})`;
}
