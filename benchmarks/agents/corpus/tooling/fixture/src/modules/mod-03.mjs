// Billing helper for module 03.
const legacyFee = 3;

/** Adds this module fee to an amount in cents. */
export function feeFor03(amountCents) {
  return amountCents + legacyFee;
}

/** Returns this module fee in cents. */
export function feeAmount03() {
  return legacyFee;
}
