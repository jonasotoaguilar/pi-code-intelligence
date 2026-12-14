/** One row as the driver returns it: column name to value. */
export type Row = Readonly<Record<string, string | number | null>>;

/**
 * The one place a statement reaches the driver.
 *
 * `params` is separate from `statement` on purpose: the driver binds each parameter in order and
 * never parses a value as SQL.
 */
export async function runStatement(statement: string, params: readonly string[] = []): Promise<readonly Row[]> {
  const bound = statement.split("?").length - 1;
  if (bound !== params.length) {
    throw new Error(`statement expects ${String(bound)} parameters, ${String(params.length)} given`);
  }
  return [];
}
