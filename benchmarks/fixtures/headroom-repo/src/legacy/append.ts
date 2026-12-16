import { createLegacyStore } from "./ledger-store.ts";

/**
 * Records one amount on the legacy store.
 *
 * This is the first store's entry point. The contract's `appendEntry` takes an entry and a store
 * interface; this one takes the two values the legacy store keeps.
 */
export function appendEntry(account: string, amountCents: number): void {
  createLegacyStore().write(account, amountCents);
}
