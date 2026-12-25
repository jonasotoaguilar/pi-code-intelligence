// Billing helper for module 02.
const legacyFee = 2;

/** Adds this module fee to an amount in cents. */
export function feeFor02(amountCents) {
  return amountCents + legacyFee;
}

/** Returns this module fee in cents. */
export function feeAmount02() {
  return legacyFee;
}
