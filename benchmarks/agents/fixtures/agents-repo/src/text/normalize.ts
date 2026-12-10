/**
 * Canonical stage-name normalizer: surrounding whitespace is dropped and the name is lower-cased,
 * so `Alpha` and `alpha` are the same stage.
 */
export function normalizeStageName(name: string): string {
  return name.trim().toLowerCase();
}
