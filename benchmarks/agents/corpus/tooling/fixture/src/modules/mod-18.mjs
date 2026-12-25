// Billing helper for module 18.
const legacyFee = 18;

/** Adds this module fee to an amount in cents. */
export function feeFor18(amountCents) {
  return amountCents + legacyFee;
}

/** Returns this module fee in cents. */
export function feeAmount18() {
  return legacyFee;
}
