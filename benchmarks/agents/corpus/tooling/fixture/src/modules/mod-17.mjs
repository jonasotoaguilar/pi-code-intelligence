// Billing helper for module 17.
const legacyFee = 17;

/** Adds this module fee to an amount in cents. */
export function feeFor17(amountCents) {
  return amountCents + legacyFee;
}

/** Returns this module fee in cents. */
export function feeAmount17() {
  return legacyFee;
}
