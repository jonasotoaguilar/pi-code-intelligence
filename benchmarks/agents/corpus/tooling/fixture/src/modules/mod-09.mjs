// Billing helper for module 09.
const legacyFee = 9;

/** Adds this module fee to an amount in cents. */
export function feeFor09(amountCents) {
  return amountCents + legacyFee;
}

/** Returns this module fee in cents. */
export function feeAmount09() {
  return legacyFee;
}
