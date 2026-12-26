import { normalizePrice } from "./pricing.ts";

export function cartTotal(items: readonly number[]): number {
  return items.reduce((sum, item) => sum + normalizePrice(item), 0);
}
