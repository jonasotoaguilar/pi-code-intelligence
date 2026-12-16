import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

// Independent acceptance check for the Hono middleware complete-set task: directories whose index
// re-exports a middleware factory declared in a sibling implementation file.
const GOLD = [
  "src/middleware/jwk",
  "src/middleware/jwt",
  "src/middleware/language",
  "src/middleware/request-id",
  "src/middleware/secure-headers",
  "src/middleware/timing",
];

function answer(): Record<string, unknown> {
  return JSON.parse(readFileSync(join(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
}

test("the answer names every middleware directory that re-exports a sibling factory", () => {
  assert.deepEqual(answer()["middleware"], GOLD, "middleware set");
});

test("the answer names nothing else", () => {
  assert.deepEqual(Object.keys(answer()).sort(), ["middleware"], "the schema is exactly {middleware}");
});
