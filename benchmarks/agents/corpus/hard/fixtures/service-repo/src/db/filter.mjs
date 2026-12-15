export function buildFilter(query) {
  return {
    statement: "SELECT id, status FROM entries WHERE status = ? AND account LIKE ?",
    params: [String(query.status ?? "posted"), String(query.account ?? "%")],
  };
}
