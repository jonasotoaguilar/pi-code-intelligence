// Billing helper for module 14.
const legacyFee = 14;

/** Adds this module fee to an amount in cents. */
export function feeFor14(amountCents) {
  return amountCents + legacyFee;
}

/** Returns this module fee in cents. */
export function feeAmount14() {
  return legacyFee;
}
