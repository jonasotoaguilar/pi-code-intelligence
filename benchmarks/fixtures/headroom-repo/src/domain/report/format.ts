/** Renders one amount as the decimal string the report uses, in cents. */
export function formatAmount(amountCents: number): string {
  const sign = amountCents < 0 ? "-" : "";
  const absolute = Math.abs(Math.trunc(amountCents));
  return `${sign}${String(absolute)}`;
}

/** Renders one report row from already-validated values. */
export function formatRow(values: readonly string[]): string {
  return values.map((value) => (value.includes(",") ? `"${value}"` : value)).join(",");
}
