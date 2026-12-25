// Billing helper for module 01.
const legacyFee = 1;

/** Adds this module fee to an amount in cents. */
export function feeFor01(amountCents) {
  return amountCents + legacyFee;
}

/** Returns this module fee in cents. */
export function feeAmount01() {
  return legacyFee;
}
