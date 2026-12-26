export function normalizePrice(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.round(value * 100) / 100;
}

export function formatPrice(value: number): string {
  return `$${normalizePrice(value).toFixed(2)}`;
}
