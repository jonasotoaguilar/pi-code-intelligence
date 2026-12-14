import type { Request, Response } from "../../contracts/http.ts";
import { createStore } from "../../db/index.ts";
import type { LedgerStore } from "../../domain/index.ts";
import { searchEntries } from "../../db/index.ts";
import { runStatement } from "../../db/connection.ts";

/** Answers `GET /ledger/search`: returns the rows the filter selects. */
export async function handle(request: Request): Promise<Response> {
  const store: LedgerStore = createStore();
  const rows = await searchEntries(
    { account: request.query["account"], status: request.query["status"] },
    runStatement,
  );
  return { status: 200, body: JSON.stringify({ store: store.version(), rows }) };
}
