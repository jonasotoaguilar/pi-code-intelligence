// Billing helper for module 10.
const legacyFee = 10;

/** Adds this module fee to an amount in cents. */
export function feeFor10(amountCents) {
  return amountCents + legacyFee;
}

/** Returns this module fee in cents. */
export function feeAmount10() {
  return legacyFee;
}
