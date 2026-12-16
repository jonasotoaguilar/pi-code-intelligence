/** Rounds a fractional cent value to whole cents. */
export function roundCents(value) {
  return Math.round(value);
}

/** Formats whole cents as a dollar string with two decimals. */
export function formatCents(cents) {
  return `$${(cents / 100).toFixed(2)}`;
}
