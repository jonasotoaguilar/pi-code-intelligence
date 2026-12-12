import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

// Independent acceptance check for the exploration task on the express repository: the answer is a
// set of paths compared exactly, so a summary, a plausible guess or an extra file all fail.
const GOLD = ["lib/application.js", "lib/express.js", "lib/response.js"];

function answer(): Record<string, unknown> {
  return JSON.parse(readFileSync(join(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
}

test("the answer names every lib module that requires a sibling lib module", () => {
  const files = answer()["files"];
  assert.ok(Array.isArray(files), "`files` must be an array of repository-relative paths");
  assert.deepEqual(files, [...GOLD].sort(), "required-file set");
});

test("the answer names nothing else", () => {
  assert.deepEqual(Object.keys(answer()).sort(), ["files"], "the schema is exactly {files}");
});
