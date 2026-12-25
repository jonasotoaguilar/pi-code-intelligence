// Billing helper for module 16.
const legacyFee = 16;

/** Adds this module fee to an amount in cents. */
export function feeFor16(amountCents) {
  return amountCents + legacyFee;
}

/** Returns this module fee in cents. */
export function feeAmount16() {
  return legacyFee;
}
