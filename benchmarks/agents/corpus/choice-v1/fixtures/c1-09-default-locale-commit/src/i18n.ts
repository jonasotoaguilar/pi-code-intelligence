export const DEFAULT_LOCALE = "en-US";

export function resolveLocale(requested?: string): string {
  return requested && requested.length > 0 ? requested : DEFAULT_LOCALE;
}
