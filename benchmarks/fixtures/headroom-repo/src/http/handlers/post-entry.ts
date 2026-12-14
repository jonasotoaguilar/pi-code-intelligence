import type { LedgerEntry } from "../../contracts/index.ts";
import type { Request, Response } from "../../contracts/http.ts";
import { createStore } from "../../db/index.ts";
import { appendEntry } from "../../domain/ledger/index.ts";

/** Answers `POST /ledger/entries`: records one entry and returns its id. */
export async function handle(request: Request): Promise<Response> {
  const body = (request.body ?? {}) as Partial<LedgerEntry>;
  const entry: LedgerEntry = {
    id: String(body.id ?? ""),
    account: String(body.account ?? ""),
    amountCents: Number(body.amountCents ?? 0),
    memo: String(body.memo ?? ""),
    recordedAt: String(body.recordedAt ?? ""),
  };
  const id = await appendEntry(createStore(), entry);
  return { status: 201, body: JSON.stringify({ id }) };
}
