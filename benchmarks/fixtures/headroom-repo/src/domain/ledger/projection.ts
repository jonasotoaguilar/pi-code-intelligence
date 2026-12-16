import type { LedgerEntry, LedgerStore } from "../../contracts/index.ts";

/** The subset of an entry the console renders: no memo, no internal id. */
export interface EntryProjection {
  readonly account: string;
  readonly amountCents: number;
  readonly recordedAt: string;
}

/** Projects one account's entries for the console, behind the contract and never behind a store. */
export async function projectFor(
  store: LedgerStore,
  account: string,
): Promise<readonly EntryProjection[]> {
  const entries: readonly LedgerEntry[] = await store.list(account);
  return entries.map((entry) => ({
    account: entry.account,
    amountCents: entry.amountCents,
    recordedAt: entry.recordedAt,
  }));
}
