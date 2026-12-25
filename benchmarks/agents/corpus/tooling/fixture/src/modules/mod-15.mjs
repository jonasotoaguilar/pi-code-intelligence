// Billing helper for module 15.
const legacyFee = 15;

/** Adds this module fee to an amount in cents. */
export function feeFor15(amountCents) {
  return amountCents + legacyFee;
}

/** Returns this module fee in cents. */
export function feeAmount15() {
  return legacyFee;
}
