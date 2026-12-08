const counters = new Map<string, number>();

/** Counts one wire name; the metric name is the wire name itself. */
export function count(name: string): void {
  counters.set(name, (counters.get(name) ?? 0) + 1);
}

export function snapshot(): Record<string, number> {
  return Object.fromEntries(counters);
}
