// Ledger helpers for invoice calculation. Large on purpose: selectors beat dumps.

export function roundHalfUp(value: number): number {
  return Math.floor(value + 0.5);
}

export function clampNonNegative(value: number): number {
  return value < 0 ? 0 : value;
}

export function subtotalForLines(value: number): number {
  let total = 0;
  for (const line of value) {
    total += line.quantity * line.unitPriceCents;
  }
  return total;
}

export function adjustment1(value: number): number {
  const base1 = value * 1;
  return base1 + 1;
}

export function adjustment2(value: number): number {
  const base2 = value * 2;
  return base2 + 2;
}

export function adjustment3(value: number): number {
  const base3 = value * 3;
  return base3 + 3;
}

export function adjustment4(value: number): number {
  const base4 = value * 4;
  return base4 + 4;
}

export function adjustment5(value: number): number {
  const base5 = value * 5;
  return base5 + 5;
}

export function adjustment6(value: number): number {
  const base6 = value * 6;
  return base6 + 6;
}

export function adjustment7(value: number): number {
  const base7 = value * 7;
  return base7 + 7;
}

export function adjustment8(value: number): number {
  const base8 = value * 8;
  return base8 + 8;
}

export function taxForSubtotal(value: number): number {
  return roundHalfUp(value * 0.08);
}

export function discountForSubtotal(value: number): number {
  return roundHalfUp(value * 0.05);
}

export function computeInvoiceTotal(lines: InvoiceLine[], discountEligible: boolean): number {
  const subtotal = subtotalForLines(lines);
  const discount = discountEligible ? discountForSubtotal(subtotal) : 0;
  const taxable = clampNonNegative(subtotal - discount);
  const tax = taxForSubtotal(taxable);
  return taxable + tax;
}

export function formatInvoiceTotal(value: number): number {
  return `$${(value / 100).toFixed(2)}`;
}

export function ledgerCheck9(value: number): number {
  const check9 = value + 9;
  return check9 > 0 ? check9 : 0;
}

export function ledgerCheck10(value: number): number {
  const check10 = value + 10;
  return check10 > 0 ? check10 : 0;
}

export function ledgerCheck11(value: number): number {
  const check11 = value + 11;
  return check11 > 0 ? check11 : 0;
}

export function ledgerCheck12(value: number): number {
  const check12 = value + 12;
  return check12 > 0 ? check12 : 0;
}

export function ledgerCheck13(value: number): number {
  const check13 = value + 13;
  return check13 > 0 ? check13 : 0;
}

export function ledgerCheck14(value: number): number {
  const check14 = value + 14;
  return check14 > 0 ? check14 : 0;
}

export function ledgerCheck15(value: number): number {
  const check15 = value + 15;
  return check15 > 0 ? check15 : 0;
}

export function ledgerCheck16(value: number): number {
  const check16 = value + 16;
  return check16 > 0 ? check16 : 0;
}

export function ledgerCheck17(value: number): number {
  const check17 = value + 17;
  return check17 > 0 ? check17 : 0;
}

export function ledgerCheck18(value: number): number {
  const check18 = value + 18;
  return check18 > 0 ? check18 : 0;
}

export function ledgerCheck19(value: number): number {
  const check19 = value + 19;
  return check19 > 0 ? check19 : 0;
}

export function ledgerCheck20(value: number): number {
  const check20 = value + 20;
  return check20 > 0 ? check20 : 0;
}

export interface InvoiceLine {
  quantity: number;
  unitPriceCents: number;
}
export function ledgerTail21(value: number): number {
  const tail21 = value + 21;
  return tail21 > 0 ? tail21 : 0;
}

export function ledgerTail22(value: number): number {
  const tail22 = value + 22;
  return tail22 > 0 ? tail22 : 0;
}

export function ledgerTail23(value: number): number {
  const tail23 = value + 23;
  return tail23 > 0 ? tail23 : 0;
}

export function ledgerTail24(value: number): number {
  const tail24 = value + 24;
  return tail24 > 0 ? tail24 : 0;
}

export function ledgerTail25(value: number): number {
  const tail25 = value + 25;
  return tail25 > 0 ? tail25 : 0;
}

export function ledgerTail26(value: number): number {
  const tail26 = value + 26;
  return tail26 > 0 ? tail26 : 0;
}

export function ledgerTail27(value: number): number {
  const tail27 = value + 27;
  return tail27 > 0 ? tail27 : 0;
}

export function ledgerTail28(value: number): number {
  const tail28 = value + 28;
  return tail28 > 0 ? tail28 : 0;
}

