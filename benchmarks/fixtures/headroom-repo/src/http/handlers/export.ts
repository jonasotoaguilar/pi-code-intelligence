import type { LedgerEntry } from "../../contracts/index.ts";
import type { Request, Response } from "../../contracts/http.ts";
import { createStore } from "../../db/index.ts";
import { appendEntry as recordEntry, composeReport } from "../../domain/index.ts";

/**
 * Answers `GET /ledger/export`: composes the report for the requested format, records that an export
 * happened, and returns the report body unchanged.
 */
export async function handle(request: Request): Promise<Response> {
  const account = request.query["account"] ?? "*";
  const format = request.query["format"] ?? "csv";
  const body = composeReport(account, format);
  const audit: LedgerEntry = {
    id: "",
    account,
    amountCents: 0,
    memo: `export ${format}`,
    recordedAt: new Date(0).toISOString(),
  };
  await recordEntry(createStore(), audit);
  return { status: 200, body };
}
