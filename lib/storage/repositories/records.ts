/** Stored timestamps are ISO-8601 strings so lexicographic order matches time order. */
export function isTimestamp(value: string): boolean {
  return typeof value === "string" && value !== "" && !Number.isNaN(Date.parse(value));
}

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}
