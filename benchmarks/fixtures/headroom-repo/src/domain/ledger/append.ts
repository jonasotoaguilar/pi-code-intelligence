import type { LedgerEntry, LedgerStore } from "../../contracts/ledger.ts";
import { nextEntryId } from "../../util/ids.ts";

/**
 * Records one entry. The store is the contract, so this function does not know which implementation
 * it is writing through.
 */
export async function appendEntry(store: LedgerStore, entry: LedgerEntry): Promise<string> {
  const id = entry.id.length > 0 ? entry.id : nextEntryId();
  await store.append({ ...entry, id });
  return id;
}
