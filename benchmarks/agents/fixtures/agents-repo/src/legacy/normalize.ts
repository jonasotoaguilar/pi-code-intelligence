/**
 * Vendored copy of the stage-name normalizer, kept for the pre-2.4 gateway build. It trims but
 * does not lower-case, so it disagrees with `src/text/normalize.ts` on `Alpha`.
 */
export function normalizeStageName(name: string): string {
  return name.trim();
}
