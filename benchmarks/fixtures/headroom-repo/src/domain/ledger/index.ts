/**
 * The ledger barrel. It re-exports the contract types through the contract barrel rather than
 * reaching into `src/contracts/ledger.ts`, so a caller of this barrel depends on the contract's
 * public face and not on its internal layout.
 */
export { appendEntry } from "./append.ts";
export { listEntries } from "./list.ts";
export { projectFor } from "./projection.ts";
export type { LedgerEntry, LedgerStore } from "../../contracts/index.ts";
