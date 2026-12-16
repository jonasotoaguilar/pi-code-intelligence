const ROWS = [
  { id: "e-1", status: "posted", account: "ops" },
  { id: "e-2", status: "pending", account: "sales" },
];

/** Evaluates a parameterised in-memory statement against the fixture rows. */
export function runStatement(statement, params = []) {
  if (statement !== "SELECT id, status FROM entries WHERE status = ? AND account LIKE ?") {
    throw new Error("unsupported statement");
  }
  const status = String(params[0] ?? "");
  const account = String(params[1] ?? "%").replace(/%/g, "");
  return ROWS.filter((row) => row.status === status && row.account.includes(account));
}
