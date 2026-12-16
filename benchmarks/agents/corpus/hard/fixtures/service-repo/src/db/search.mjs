import { runStatement } from "./engine.mjs";

/** Searches entries with a parameterised statement. */
export function searchEntries(filter) {
  const status = filter.status ?? "posted";
  const account = filter.account ?? "%";
  return runStatement("SELECT id, status FROM entries WHERE status = ? AND account LIKE ?", [status, account]);
}
