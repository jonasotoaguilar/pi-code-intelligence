// Billing helper for module 07.
const legacyFee = 7;

/** Adds this module fee to an amount in cents. */
export function feeFor07(amountCents) {
  return amountCents + legacyFee;
}

/** Returns this module fee in cents. */
export function feeAmount07() {
  return legacyFee;
}
