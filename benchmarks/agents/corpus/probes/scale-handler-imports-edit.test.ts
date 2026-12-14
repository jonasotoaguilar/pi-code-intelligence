import assert from "node:assert/strict";
import { test } from "node:test";

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// Independent verifier for the six-file import rewrite: compares every target file's final bytes
// with the exact expected content, so a partial batch or an extra edit fails.

const EXPECTED: Readonly<Record<string, string>> = {
  "src/http/handlers/asset.ts":
    'import type { Request, Response } from "../../contracts/index.ts";\nimport { resolveAssetPath } from "../../domain/asserts/resolve.ts";\nimport { readTextFile } from "../../util/fs.ts";\n\n/** Answers `GET /assets`: returns the file the console asked for. */\nexport async function handle(request: Request): Promise<Response> {\n  const name = request.query["name"] ?? "index.html";\n  const path = resolveAssetPath(name);\n  return { status: 200, body: readTextFile(path) };\n}\n',
  "src/http/handlers/avatar.ts":
    'import type { Request, Response } from "../../contracts/index.ts";\nimport { normaliseAssetPath } from "../../domain/assets/index.ts";\nimport { readTextFile } from "../../util/fs.ts";\n\n/** Answers `GET /avatar`: returns the avatar file, or a 404 when the name is not an asset name. */\nexport async function handle(request: Request): Promise<Response> {\n  const name = request.query["name"] ?? "avatar.svg";\n  const path = normaliseAssetPath(name);\n  if (path === undefined) {\n    return { status: 404, body: "not an asset name" };\n  }\n  return { status: 200, body: readTextFile(path) };\n}\n',
  "src/http/handlers/export.ts":
    'import type { LedgerEntry } from "../../contracts/index.ts";\nimport type { Request, Response } from "../../contracts/index.ts";\nimport { createStore } from "../../db/index.ts";\nimport { appendEntry as recordEntry, composeReport } from "../../domain/index.ts";\n\n/**\n * Answers `GET /ledger/export`: composes the report for the requested format, records that an export\n * happened, and returns the report body unchanged.\n */\nexport async function handle(request: Request): Promise<Response> {\n  const account = request.query["account"] ?? "*";\n  const format = request.query["format"] ?? "csv";\n  const body = composeReport(account, format);\n  const audit: LedgerEntry = {\n    id: "",\n    account,\n    amountCents: 0,\n    memo: `export ${format}`,\n    recordedAt: new Date(0).toISOString(),\n  };\n  await recordEntry(createStore(), audit);\n  return { status: 200, body };\n}\n',
  "src/http/handlers/post-entry.ts":
    'import type { LedgerEntry } from "../../contracts/index.ts";\nimport type { Request, Response } from "../../contracts/index.ts";\nimport { createStore } from "../../db/index.ts";\nimport { appendEntry } from "../../domain/ledger/index.ts";\n\n/** Answers `POST /ledger/entries`: records one entry and returns its id. */\nexport async function handle(request: Request): Promise<Response> {\n  const body = (request.body ?? {}) as Partial<LedgerEntry>;\n  const entry: LedgerEntry = {\n    id: String(body.id ?? ""),\n    account: String(body.account ?? ""),\n    amountCents: Number(body.amountCents ?? 0),\n    memo: String(body.memo ?? ""),\n    recordedAt: String(body.recordedAt ?? ""),\n  };\n  const id = await appendEntry(createStore(), entry);\n  return { status: 201, body: JSON.stringify({ id }) };\n}\n',
  "src/http/handlers/search.ts":
    'import type { Request, Response } from "../../contracts/index.ts";\nimport { createStore } from "../../db/index.ts";\nimport type { LedgerStore } from "../../domain/index.ts";\nimport { searchEntries } from "../../db/index.ts";\nimport { runStatement } from "../../db/connection.ts";\n\n/** Answers `GET /ledger/search`: returns the rows the filter selects. */\nexport async function handle(request: Request): Promise<Response> {\n  const store: LedgerStore = createStore();\n  const rows = await searchEntries(\n    { account: request.query["account"], status: request.query["status"] },\n    runStatement,\n  );\n  return { status: 200, body: JSON.stringify({ store: store.version(), rows }) };\n}\n',
  "src/http/handlers/status.ts":
    'import type { Request, Response } from "../../contracts/index.ts";\nimport { buildFilter, createStore } from "../../db/index.ts";\nimport { runStatement } from "../../db/connection.ts";\nimport type { LedgerStore } from "../../domain/index.ts";\n\n/** Answers `GET /status`: the store version and the rows the summary filter selects. */\nexport async function handle(request: Request): Promise<Response> {\n  const store: LedgerStore = createStore();\n  const filtered = buildFilter({\n    account: request.query["account"],\n    status: request.query["status"],\n  });\n  const rows = await runStatement(filtered.statement, filtered.params);\n  return { status: 200, body: JSON.stringify({ version: store.version(), rows }) };\n}\n',
};

for (const [file, expected] of Object.entries(EXPECTED)) {
  test(`the final bytes of ${file} match the rewritten import`, () => {
    const actual = readFileSync(resolve(process.cwd(), file), "utf8");
    assert.equal(actual, expected, `${file} differs from the expected final bytes`);
  });
}
