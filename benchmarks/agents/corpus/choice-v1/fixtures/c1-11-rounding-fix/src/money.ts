export function roundMoney(value: number): number {
  return Math.floor(value * 100) / 100;
}

export function totalWithFee(subtotal: number, fee: number): number {
  return roundMoney(subtotal + fee);
}
