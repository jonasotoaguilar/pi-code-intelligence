import type { LedgerEntry, LedgerStore } from "../contracts/ledger.ts";
import * as ledger from "../domain/ledger/index.ts";

/** The rows a batch import reads from its input document. */
export interface ImportRow {
  readonly account: string;
  readonly amountCents: number;
  readonly memo: string;
  readonly recordedAt: string;
}

/** Imports a batch of rows, one append per row, and returns how many were recorded. */
export async function importEntries(store: LedgerStore, rows: readonly ImportRow[]): Promise<number> {
  let imported = 0;
  for (const row of rows) {
    const entry: LedgerEntry = {
      id: "",
      account: row.account,
      amountCents: row.amountCents,
      memo: row.memo,
      recordedAt: row.recordedAt,
    };
    await ledger.appendEntry(store, entry);
    imported += 1;
  }
  return imported;
}
