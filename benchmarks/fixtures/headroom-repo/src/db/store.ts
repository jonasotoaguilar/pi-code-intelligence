import type { LedgerEntry, LedgerStore } from "../contracts/ledger.ts";
import { runStatement } from "./connection.ts";

/**
 * The store the process starts with. It implements the contract directly, which is why it names the
 * contract module rather than the contract barrel: the implementation and the interface move
 * together.
 */
export function createStore(): LedgerStore {
  const entries: LedgerEntry[] = [];
  return {
    async append(entry: LedgerEntry): Promise<void> {
      entries.push(entry);
    },
    async list(account: string): Promise<readonly LedgerEntry[]> {
      return entries.filter((entry) => entry.account === account);
    },
    version(): string {
      return "in-memory";
    },
  };
}

/** Counts the entries the store holds, through the storage boundary and never through the array. */
export async function countEntries(account: string): Promise<number> {
  const rows = await runStatement("SELECT count(*) AS total FROM entries WHERE account = ?", [account]);
  return Number(rows[0]?.["total"] ?? 0);
}
