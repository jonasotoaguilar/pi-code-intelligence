// Billing helper for module 05.
const legacyFee = 5;

/** Adds this module fee to an amount in cents. */
export function feeFor05(amountCents) {
  return amountCents + legacyFee;
}

/** Returns this module fee in cents. */
export function feeAmount05() {
  return legacyFee;
}
