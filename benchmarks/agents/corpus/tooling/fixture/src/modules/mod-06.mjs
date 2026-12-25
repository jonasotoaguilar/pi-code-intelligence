// Billing helper for module 06.
const legacyFee = 6;

/** Adds this module fee to an amount in cents. */
export function feeFor06(amountCents) {
  return amountCents + legacyFee;
}

/** Returns this module fee in cents. */
export function feeAmount06() {
  return legacyFee;
}
