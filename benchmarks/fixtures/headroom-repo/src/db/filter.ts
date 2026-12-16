import type { SearchFilter } from "./search.ts";

/** One statement and the values it binds, kept together so a caller cannot pass one without the other. */
export interface FilteredStatement {
  readonly statement: string;
  readonly params: readonly string[];
}

/**
 * Builds the status filter for the console's summary panel.
 *
 * Both values are bound: the statement is a constant, and the engine reads the parameters from the
 * binding table, so no value can change what the statement means.
 */
export function buildFilter(filter: SearchFilter): FilteredStatement {
  return {
    statement: "SELECT id, status FROM entries WHERE status = ? AND account = ?",
    params: [filter.status ?? "any", filter.account ?? "%"],
  };
}
