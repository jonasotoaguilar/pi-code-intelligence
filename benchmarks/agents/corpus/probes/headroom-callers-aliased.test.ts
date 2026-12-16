import assert from "node:assert/strict";
import { test } from "node:test";

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

function answer(): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
}

// Independent verifier for the caller-set question. The three callers were read from the fixture: one
// imports the function from the ledger barrel, one imports it through the domain barrel under the
// local name `recordEntry`, and one reaches it through a namespace import. The legacy module of the
// same name is a different function and is not a caller.

test("the answer names exactly the source files that call appendEntry", () => {
  assert.deepEqual(answer()["callers"], [
    "src/cli/import.ts",
    "src/http/handlers/export.ts",
    "src/http/handlers/post-entry.ts",
  ]);
});

test("the answer names exactly the test files that call appendEntry", () => {
  assert.deepEqual(answer()["tests"], ["tests/ledger/append.test.ts"]);
});
