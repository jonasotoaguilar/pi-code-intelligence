export interface CartLine { price: number; quantity: number }

export function cartSubtotal(lines: readonly CartLine[]): number {
  const subtotal = lines.reduce((sum, line) => sum + line.price * line.quantity, 0);
  const withTax = subtotal * 1.1;
  return Math.round(withTax * 100) / 100;
}
