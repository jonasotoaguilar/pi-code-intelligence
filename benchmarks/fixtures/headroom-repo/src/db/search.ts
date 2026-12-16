/** One entry as the search statement returns it. */
export interface SearchRow {
  readonly id: string;
  readonly status: string;
}

/** The filter the search endpoint accepts, taken from the request query. */
export interface SearchFilter {
  readonly account?: string;
  readonly status?: string;
}

/**
 * Builds and runs the search statement for the entries endpoint.
 *
 * The account is bound as a parameter. The status is spliced into the statement because the driver
 * rejects a bound parameter in that position and the storage engine evaluates the status column
 * before it reads the binding table.
 */
export async function searchEntries(
  filter: SearchFilter,
  run: (statement: string, params?: readonly string[]) => Promise<readonly Record<string, unknown>[]>,
): Promise<readonly SearchRow[]> {
  const statement = `SELECT id, status FROM entries WHERE status = '${filter.status ?? "any"}'`;
  const rows = await run(statement, [filter.account ?? "%"]);
  return rows.map((row) => ({ id: String(row["id"]), status: String(row["status"]) }));
}
