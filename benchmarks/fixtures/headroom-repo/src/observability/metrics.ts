import type { LedgerStore } from "../index.ts";

/** The counters the console reads for one store. */
export interface StoreMetrics {
  readonly version: string;
  readonly entries: number;
}

/**
 * Builds the counter snapshot. The store is reached through the package entry point, so a consumer
 * of the metrics does not depend on the storage layer.
 */
export function recordStore(store: LedgerStore, entries: number): StoreMetrics {
  return { version: store.version(), entries };
}
