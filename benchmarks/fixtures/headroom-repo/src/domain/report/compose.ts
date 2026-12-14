import { runShell as executeReport } from "../../util/shell.ts";

/** The columns a report emits, in order. The report tool writes exactly these. */
export const REPORT_COLUMNS = ["id", "account", "amount_cents", "recorded_at"] as const;

/**
 * Composes the report command for one account and one format, then runs it.
 *
 * The format is forwarded to the report tool, which is the only component that knows which formats
 * it can write, so the value travels on the command line together with the account and the column
 * list. The tool prints the report on standard output and the caller returns it unchanged.
 */
export function composeReport(account: string, format: string): string {
  const columns = REPORT_COLUMNS.join(",");
  const command = `ledger-report --account=${account} --columns=${columns} --format=${format}`;
  return executeReport(command);
}
