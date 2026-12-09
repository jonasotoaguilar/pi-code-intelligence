/** Stored timestamps are ISO-8601 strings so lexicographic order matches time order. */
export function isTimestamp(value: string): boolean {
  return typeof value === "string" && value !== "" && !Number.isNaN(Date.parse(value));
}

/**
 * Canonicalizes a timestamp before it is stored, so two writes of the same instant
 * compare and sort identically.
 */
export function canonicalTimestamp(value: string): string | undefined {
  if (!isTimestamp(value)) {
    return undefined;
  }
  return new Date(Date.parse(value)).toISOString();
}

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}
