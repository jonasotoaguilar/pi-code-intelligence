// Billing helper for module 11.
const legacyFee = 11;

/** Adds this module fee to an amount in cents. */
export function feeFor11(amountCents) {
  return amountCents + legacyFee;
}

/** Returns this module fee in cents. */
export function feeAmount11() {
  return legacyFee;
}
