// Billing helper for module 04.
const legacyFee = 4;

/** Adds this module fee to an amount in cents. */
export function feeFor04(amountCents) {
  return amountCents + legacyFee;
}

/** Returns this module fee in cents. */
export function feeAmount04() {
  return legacyFee;
}
