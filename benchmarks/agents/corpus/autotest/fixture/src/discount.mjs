import { formatCents, roundCents } from "./money.mjs";

/** Applies a whole-number percentage discount to a cent amount. */
export function applyDiscount(cents, percent) {
  if (!Number.isFinite(cents) || !Number.isFinite(percent) || percent < 0 || percent > 100) {
    throw new Error("invalid discount input");
  }
  return roundCents(cents - (cents * percent) / 100);
}

/** Describes the discounted amount for a label. */
export function describeDiscount(cents, percent) {
  return `${formatCents(applyDiscount(cents, percent))} after ${percent}% off`;
}
