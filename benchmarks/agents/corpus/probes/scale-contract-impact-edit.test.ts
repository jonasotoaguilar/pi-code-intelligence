import assert from "node:assert/strict";
import { test } from "node:test";

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

function answer(): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
}

// Independent verifier for the contract-impact classification plus the eight-file marker edit.

const EXPECTED: Readonly<Record<string, string>> = {
  "src/cli/import.ts":
    'import type { LedgerEntry, LedgerStore } from "../contracts/ledger.ts";\nimport * as ledger from "../domain/ledger/index.ts";\n\n/** The rows a batch import reads from its input document. */\nexport interface ImportRow {\n  readonly account: string;\n  readonly amountCents: number;\n  readonly memo: string;\n  readonly recordedAt: string;\n}\n\n/** Imports a batch of rows, one append per row, and returns how many were recorded. */\nexport async function importEntries(store: LedgerStore, rows: readonly ImportRow[]): Promise<number> {\n  let imported = 0;\n  for (const row of rows) {\n    const entry: LedgerEntry = {\n      id: "",\n      account: row.account,\n      amountCents: row.amountCents,\n      memo: row.memo,\n      recordedAt: row.recordedAt,\n    };\n    await ledger.appendEntry(store, entry);\n    imported += 1;\n  }\n  return imported;\n}\n// imports-contract\n',
  "src/db/store.ts":
    'import type { LedgerEntry, LedgerStore } from "../contracts/ledger.ts";\nimport { runStatement } from "./connection.ts";\n\n/**\n * The store the process starts with. It implements the contract directly, which is why it names the\n * contract module rather than the contract barrel: the implementation and the interface move\n * together.\n */\nexport function createStore(): LedgerStore {\n  const entries: LedgerEntry[] = [];\n  return {\n    async append(entry: LedgerEntry): Promise<void> {\n      entries.push(entry);\n    },\n    async list(account: string): Promise<readonly LedgerEntry[]> {\n      return entries.filter((entry) => entry.account === account);\n    },\n    version(): string {\n      return "in-memory";\n    },\n  };\n}\n\n/** Counts the entries the store holds, through the storage boundary and never through the array. */\nexport async function countEntries(account: string): Promise<number> {\n  const rows = await runStatement("SELECT count(*) AS total FROM entries WHERE account = ?", [account]);\n  return Number(rows[0]?.["total"] ?? 0);\n}\n// imports-contract\n',
  "src/domain/ledger/append.ts":
    'import type { LedgerEntry, LedgerStore } from "../../contracts/ledger.ts";\nimport { nextEntryId } from "../../util/ids.ts";\n\n/**\n * Records one entry. The store is the contract, so this function does not know which implementation\n * it is writing through.\n */\nexport async function appendEntry(store: LedgerStore, entry: LedgerEntry): Promise<string> {\n  const id = entry.id.length > 0 ? entry.id : nextEntryId();\n  await store.append({ ...entry, id });\n  return id;\n}\n// imports-contract\n',
  "src/domain/ledger/list.ts":
    'import type { LedgerEntry, LedgerStore } from "../../contracts/index.ts";\n\n/** Every entry the store holds for one account, in the order the store returns them. */\nexport async function listEntries(store: LedgerStore, account: string): Promise<readonly LedgerEntry[]> {\n  return await store.list(account);\n}\n// imports-contract\n',
  "src/domain/ledger/projection.ts":
    'import type { LedgerEntry, LedgerStore } from "../../contracts/index.ts";\n\n/** The subset of an entry the console renders: no memo, no internal id. */\nexport interface EntryProjection {\n  readonly account: string;\n  readonly amountCents: number;\n  readonly recordedAt: string;\n}\n\n/** Projects one account\'s entries for the console, behind the contract and never behind a store. */\nexport async function projectFor(\n  store: LedgerStore,\n  account: string,\n): Promise<readonly EntryProjection[]> {\n  const entries: readonly LedgerEntry[] = await store.list(account);\n  return entries.map((entry) => ({\n    account: entry.account,\n    amountCents: entry.amountCents,\n    recordedAt: entry.recordedAt,\n  }));\n}\n// imports-contract\n',
  "src/http/handlers/search.ts":
    'import type { Request, Response } from "../../contracts/http.ts";\nimport { createStore } from "../../db/index.ts";\nimport type { LedgerStore } from "../../domain/index.ts";\nimport { searchEntries } from "../../db/index.ts";\nimport { runStatement } from "../../db/connection.ts";\n\n/** Answers `GET /ledger/search`: returns the rows the filter selects. */\nexport async function handle(request: Request): Promise<Response> {\n  const store: LedgerStore = createStore();\n  const rows = await searchEntries(\n    { account: request.query["account"], status: request.query["status"] },\n    runStatement,\n  );\n  return { status: 200, body: JSON.stringify({ store: store.version(), rows }) };\n}\n// imports-contract\n',
  "src/http/handlers/status.ts":
    'import type { Request, Response } from "../../contracts/http.ts";\nimport { buildFilter, createStore } from "../../db/index.ts";\nimport { runStatement } from "../../db/connection.ts";\nimport type { LedgerStore } from "../../domain/index.ts";\n\n/** Answers `GET /status`: the store version and the rows the summary filter selects. */\nexport async function handle(request: Request): Promise<Response> {\n  const store: LedgerStore = createStore();\n  const filtered = buildFilter({\n    account: request.query["account"],\n    status: request.query["status"],\n  });\n  const rows = await runStatement(filtered.statement, filtered.params);\n  return { status: 200, body: JSON.stringify({ version: store.version(), rows }) };\n}\n// imports-contract\n',
  "src/observability/metrics.ts":
    'import type { LedgerStore } from "../index.ts";\n\n/** The counters the console reads for one store. */\nexport interface StoreMetrics {\n  readonly version: string;\n  readonly entries: number;\n}\n\n/**\n * Builds the counter snapshot. The store is reached through the package entry point, so a consumer\n * of the metrics does not depend on the storage layer.\n */\nexport function recordStore(store: LedgerStore, entries: number): StoreMetrics {\n  return { version: store.version(), entries };\n}\n// imports-contract\n',
};

test("the answer classifies every contract mention into its exact role", () => {
  assert.deepEqual(answer()["barrelImporters"], [
    "src/domain/ledger/list.ts",
    "src/domain/ledger/projection.ts",
    "src/http/handlers/search.ts",
    "src/http/handlers/status.ts",
    "src/observability/metrics.ts",
  ]);
  assert.deepEqual(answer()["directImporters"], [
    "src/cli/import.ts",
    "src/db/store.ts",
    "src/domain/ledger/append.ts",
  ]);
  assert.deepEqual(answer()["unaffected"], ["src/legacy/bridge.ts", "src/legacy/ledger-store.ts"]);
});

for (const [file, expected] of Object.entries(EXPECTED)) {
  test(`the final bytes of ${file} carry the imports-contract marker exactly once`, () => {
    const actual = readFileSync(resolve(process.cwd(), file), "utf8");
    assert.equal(actual, expected, `${file} differs from the expected final bytes`);
  });
}
