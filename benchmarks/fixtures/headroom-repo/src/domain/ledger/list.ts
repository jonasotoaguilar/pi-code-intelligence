import type { LedgerEntry, LedgerStore } from "../../contracts/index.ts";

/** Every entry the store holds for one account, in the order the store returns them. */
export async function listEntries(store: LedgerStore, account: string): Promise<readonly LedgerEntry[]> {
  return await store.list(account);
}
