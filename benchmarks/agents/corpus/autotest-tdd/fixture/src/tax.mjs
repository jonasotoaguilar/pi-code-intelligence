import { roundCents } from "./money.mjs";

function assertTaxInput(cents, ratePercent) {
  if (!Number.isFinite(cents) || !Number.isFinite(ratePercent) || ratePercent < 0 || ratePercent > 100) {
    throw new Error("invalid tax input");
  }
}

/** Computes tax cents for an amount at a whole-number percentage rate. */
export function taxFor(cents, ratePercent) {
  assertTaxInput(cents, ratePercent);
  return roundCents((cents * ratePercent) / 100);
}

/** Returns the amount plus its tax. */
export function totalWithTax(cents, ratePercent) {
  assertTaxInput(cents, ratePercent);
  return cents + taxFor(cents, ratePercent);
}
