import assert from "node:assert/strict";
import { test } from "node:test";

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

function answer(): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
}

// Independent verifier for the route operation question. Each operation is the first domain or db
// function named in the handler's `handle` body, in source order, ignoring createStore.

test("the answer names every route with its handler and first delegated operation", () => {
  assert.deepEqual(answer()["routes"], [
    {
      method: "GET",
      path: "/assets",
      handlerFile: "src/http/handlers/asset.ts",
      operation: "resolveAssetPath",
    },
    {
      method: "GET",
      path: "/avatar",
      handlerFile: "src/http/handlers/avatar.ts",
      operation: "normaliseAssetPath",
    },
    {
      method: "GET",
      path: "/ledger/export",
      handlerFile: "src/http/handlers/export.ts",
      operation: "composeReport",
    },
    {
      method: "GET",
      path: "/ledger/search",
      handlerFile: "src/http/handlers/search.ts",
      operation: "searchEntries",
    },
    {
      method: "GET",
      path: "/status",
      handlerFile: "src/http/handlers/status.ts",
      operation: "buildFilter",
    },
    {
      method: "POST",
      path: "/ledger/entries",
      handlerFile: "src/http/handlers/post-entry.ts",
      operation: "appendEntry",
    },
  ]);
});
