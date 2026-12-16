import assert from "node:assert/strict";
import { test } from "node:test";

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

function answer(): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
}

// Independent verifier for the contract-barrel impact question: every expected path below was read
// out of the fixture's import statements, not out of the agent's answer. Each list is asserted on
// its own so a wrong classification says which role was missed rather than only that it was wrong.

test("the answer names exactly the files whose import goes through the contract barrel", () => {
  assert.deepEqual(answer()["barrelImporters"], [
    "src/domain/ledger/list.ts",
    "src/domain/ledger/projection.ts",
    "src/http/handlers/search.ts",
    "src/http/handlers/status.ts",
    "src/observability/metrics.ts",
  ]);
});

test("the answer names exactly the files that import the contract module itself", () => {
  assert.deepEqual(answer()["directImporters"], [
    "src/cli/import.ts",
    "src/db/store.ts",
    "src/domain/ledger/append.ts",
  ]);
});

test("the answer names exactly the files that only mention the name", () => {
  assert.deepEqual(answer()["unaffected"], ["src/legacy/bridge.ts", "src/legacy/ledger-store.ts"]);
});
