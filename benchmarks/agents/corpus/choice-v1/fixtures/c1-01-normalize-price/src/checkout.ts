import { normalizePrice } from "./pricing.ts";

export function checkoutTotal(items: readonly number[], taxRate: number): number {
  const subtotal = items.reduce((sum, item) => sum + normalizePrice(item), 0);
  return normalizePrice(subtotal * (1 + taxRate));
}
