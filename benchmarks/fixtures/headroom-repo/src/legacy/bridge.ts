import { appendEntry } from "./append.ts";
import { createLegacyStore, type LedgerStore } from "./ledger-store.ts";

/**
 * The legacy bridge: the one importer that still uses the first store directly.
 *
 * Everything it touches is the legacy module, and that is on purpose: migrating the transport is a
 * single deletion once this function has no caller.
 */
export function recordLegacy(account: string, amountCents: number): LedgerStore {
  const legacy = createLegacyStore();
  appendEntry(account, amountCents);
  return legacy;
}
