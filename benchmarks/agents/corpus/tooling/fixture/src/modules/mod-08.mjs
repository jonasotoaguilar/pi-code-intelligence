// Billing helper for module 08.
const legacyFee = 8;

/** Adds this module fee to an amount in cents. */
export function feeFor08(amountCents) {
  return amountCents + legacyFee;
}

/** Returns this module fee in cents. */
export function feeAmount08() {
  return legacyFee;
}
