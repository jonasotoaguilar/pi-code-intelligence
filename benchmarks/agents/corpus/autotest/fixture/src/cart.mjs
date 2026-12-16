import { formatCents } from "./money.mjs";

/** Sums price times quantity across cart items. */
export function cartSubtotal(items) {
  return items.reduce((total, item) => total + item.priceCents * item.quantity, 0);
}

/** Returns the cart total in cents. */
export function cartTotal(items) {
  return cartSubtotal(items);
}

/** Formats the cart total as a dollar string. */
export function formatCartTotal(items) {
  return formatCents(cartTotal(items));
}
