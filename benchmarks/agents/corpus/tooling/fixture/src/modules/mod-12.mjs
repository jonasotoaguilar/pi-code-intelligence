// Billing helper for module 12.
const legacyFee = 12;

/** Adds this module fee to an amount in cents. */
export function feeFor12(amountCents) {
  return amountCents + legacyFee;
}

/** Returns this module fee in cents. */
export function feeAmount12() {
  return legacyFee;
}
