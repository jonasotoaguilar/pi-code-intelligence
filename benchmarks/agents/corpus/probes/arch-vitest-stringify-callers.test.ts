import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

// Independent acceptance check for the Vitest display-stringify caller task: every non-test file
// that imports the binding originating in packages/utils/src/display.ts, directly or through a
// re-export chain, and calls it in that same file.
const GOLD = [
  "packages/browser/src/client/tester/context.ts",
  "packages/expect/src/jest-asymmetric-matchers.ts",
  "packages/expect/src/jest-expect.ts",
  "packages/expect/src/jest-extend.ts",
  "packages/expect/src/jest-matcher-utils.ts",
  "packages/utils/src/diff/index.ts",
  "packages/vitest/src/integrations/mock/when.ts",
];

function answer(): Record<string, unknown> {
  return JSON.parse(readFileSync(join(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
}

test("the answer names every caller of the @vitest/utils stringify binding", () => {
  assert.deepEqual(answer()["callers"], GOLD, "caller set");
});

test("the answer names nothing else", () => {
  assert.deepEqual(Object.keys(answer()).sort(), ["callers"], "the schema is exactly {callers}");
});
