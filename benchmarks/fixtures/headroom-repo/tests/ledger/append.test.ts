import assert from "node:assert/strict";
import { test } from "node:test";

import type { LedgerEntry } from "../../src/contracts/index.ts";
import { createStore } from "../../src/db/index.ts";
import { appendEntry } from "../../src/domain/ledger/index.ts";

function entry(account: string): LedgerEntry {
  return {
    id: "",
    account,
    amountCents: 100,
    memo: "opening balance",
    recordedAt: "2026-01-01T00:00:00.000Z",
  };
}

test("appendEntry returns the id it recorded", async () => {
  const id = await appendEntry(createStore(), entry("acme"));
  assert.match(id, /^entry-\d{6}$/);
});

test("appendEntry writes through the contract and not through a concrete store", async () => {
  const store = createStore();
  const id = await appendEntry(store, entry("acme"));
  const listed = await store.list("acme");
  assert.equal(listed.length, 1);
  assert.equal(listed[0]?.id, id);
});
