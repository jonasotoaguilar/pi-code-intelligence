// Billing helper for module 13.
const legacyFee = 13;

/** Adds this module fee to an amount in cents. */
export function feeFor13(amountCents) {
  return amountCents + legacyFee;
}

/** Returns this module fee in cents. */
export function feeAmount13() {
  return legacyFee;
}
