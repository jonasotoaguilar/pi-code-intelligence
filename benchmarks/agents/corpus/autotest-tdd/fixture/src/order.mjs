import { formatCents } from "./money.mjs";
import { applyDiscount } from "./discount.mjs";
import { taxFor, totalWithTax } from "./tax.mjs";
import { cartTotal } from "./cart.mjs";

/** Returns the order total in cents after discount and tax. */
export function orderTotal(items, discountPercent, taxPercent) {
  const subtotal = cartTotal(items);
  const discounted = applyDiscount(subtotal, discountPercent);
  return totalWithTax(discounted, taxPercent);
}

/** Describes an order with subtotal, discount, tax and total in dollars. */
export function describeOrder(items, discountPercent, taxPercent) {
  const subtotal = cartTotal(items);
  const discounted = applyDiscount(subtotal, discountPercent);
  const tax = taxFor(discounted, taxPercent);
  const total = discounted + tax;
  return `${formatCents(subtotal)} - ${discountPercent}% = ${formatCents(discounted)}, tax ${formatCents(tax)}, total ${formatCents(total)}`;
}
