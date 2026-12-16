import type { Request, Response } from "../../contracts/http.ts";
import { buildFilter, createStore } from "../../db/index.ts";
import { runStatement } from "../../db/connection.ts";
import type { LedgerStore } from "../../domain/index.ts";

/** Answers `GET /status`: the store version and the rows the summary filter selects. */
export async function handle(request: Request): Promise<Response> {
  const store: LedgerStore = createStore();
  const filtered = buildFilter({
    account: request.query["account"],
    status: request.query["status"],
  });
  const rows = await runStatement(filtered.statement, filtered.params);
  return { status: 200, body: JSON.stringify({ version: store.version(), rows }) };
}
