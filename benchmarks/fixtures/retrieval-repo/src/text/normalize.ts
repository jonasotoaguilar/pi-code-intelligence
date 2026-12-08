/** Text normalization shared by slug generation and audit formatting. */
export function normalize(value: string): string {
  return value.trim().toLowerCase().replaceAll(/\s+/g, "-");
}
