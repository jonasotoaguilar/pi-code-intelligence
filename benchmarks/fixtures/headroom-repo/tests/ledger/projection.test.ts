import assert from "node:assert/strict";
import { test } from "node:test";

import { createStore } from "../../src/db/index.ts";
import { projectFor } from "../../src/domain/ledger/index.ts";

test("the projection drops the memo and keeps the amount", async () => {
  const store = createStore();
  await store.append({
    id: "e1",
    account: "acme",
    amountCents: 250,
    memo: "internal note",
    recordedAt: "2026-01-01T00:00:00.000Z",
  });
  const projected = await projectFor(store, "acme");
  assert.deepEqual(projected, [
    { account: "acme", amountCents: 250, recordedAt: "2026-01-01T00:00:00.000Z" },
  ]);
});
