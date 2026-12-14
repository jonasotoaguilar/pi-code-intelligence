/** Version of the store contract. It changes only when an implementation must change with it. */
export const STORE_VERSION = "ledger/3";

/** One recorded entry, as the store keeps it. */
export interface LedgerEntry {
  readonly id: string;
  readonly account: string;
  readonly amountCents: number;
  readonly memo: string;
  readonly recordedAt: string;
}

/**
 * The contract every ledger store implements.
 *
 * Callers depend on this interface and never on a concrete store, so a store can be replaced without
 * touching a handler or a projection.
 */
export interface LedgerStore {
  append(entry: LedgerEntry): Promise<void>;
  list(account: string): Promise<readonly LedgerEntry[]>;
  version(): string;
}
