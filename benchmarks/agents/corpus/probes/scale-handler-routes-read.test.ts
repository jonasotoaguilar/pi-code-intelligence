import assert from "node:assert/strict";
import { test } from "node:test";

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

function answer(): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
}

// Independent verifier for the route query-key question. Every row was read from the router and the
// six handler files: method, path, handler module and the sorted query keys each handler reads.

test("the answer names every route with its handler and exactly the query keys it reads", () => {
  assert.deepEqual(answer()["routes"], [
    {
      method: "GET",
      path: "/assets",
      handlerFile: "src/http/handlers/asset.ts",
      queryKeys: ["name"],
    },
    {
      method: "GET",
      path: "/avatar",
      handlerFile: "src/http/handlers/avatar.ts",
      queryKeys: ["name"],
    },
    {
      method: "GET",
      path: "/ledger/export",
      handlerFile: "src/http/handlers/export.ts",
      queryKeys: ["account", "format"],
    },
    {
      method: "GET",
      path: "/ledger/search",
      handlerFile: "src/http/handlers/search.ts",
      queryKeys: ["account", "status"],
    },
    {
      method: "GET",
      path: "/status",
      handlerFile: "src/http/handlers/status.ts",
      queryKeys: ["account", "status"],
    },
    {
      method: "POST",
      path: "/ledger/entries",
      handlerFile: "src/http/handlers/post-entry.ts",
      queryKeys: [],
    },
  ]);
});
