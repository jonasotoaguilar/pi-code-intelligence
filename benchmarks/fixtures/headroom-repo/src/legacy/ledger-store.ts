/**
 * The first store, kept because one importer still uses it.
 *
 * It declares its own interface. The contract in `src/contracts/` postdates it, and the two are not
 * the same type: this one stores amounts and never entries.
 */
export interface LedgerStore {
  write(account: string, amountCents: number): void;
  read(account: string): readonly number[];
}

/** One legacy store per process. */
export function createLegacyStore(): LedgerStore {
  const amounts = new Map<string, number[]>();
  return {
    write(account: string, amountCents: number): void {
      const existing = amounts.get(account) ?? [];
      existing.push(amountCents);
      amounts.set(account, existing);
    },
    read(account: string): readonly number[] {
      return amounts.get(account) ?? [];
    },
  };
}
