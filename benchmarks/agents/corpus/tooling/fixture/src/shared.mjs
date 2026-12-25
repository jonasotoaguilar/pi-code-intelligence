// Shared billing fee used across modules.
export const legacyFee = 100;

/** Adds the shared fee to an amount in cents. */
export function addSharedFee(amountCents) {
  return amountCents + legacyFee;
}
