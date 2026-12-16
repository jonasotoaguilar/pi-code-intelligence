/** A fixed-width timestamp, so two entries recorded in the same millisecond sort in recording order. */
export function stamp(date: Date): string {
  return `${date.toISOString()}`;
}

/** Whole seconds between two timestamps, used by the retention check. */
export function secondsBetween(later: Date, earlier: Date): number {
  return Math.round((later.getTime() - earlier.getTime()) / 1000);
}
