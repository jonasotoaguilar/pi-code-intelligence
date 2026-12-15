import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

// Independent acceptance check for the Vitest start-flow task: an ordered chain of
// file:line:function entries from the public startVitest API into @vitest/utils deepMerge.
const GOLD = [
  "packages/vitest/src/node/cli/cli-api.ts:104:startVitest",
  "packages/vitest/src/node/cli/cli-api.ts:230:prepareVitest",
  "packages/vitest/src/node/create.ts:25:createVitest",
  "packages/vitest/src/node/config/resolveConfig.ts:1212:resolveConfig",
  "packages/utils/src/helpers.ts:364:deepMerge",
];

function answer(): Record<string, unknown> {
  return JSON.parse(readFileSync(join(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
}

test("the answer names the ordered start-to-merge chain with implementation declaration lines", () => {
  assert.deepEqual(answer()["flow"], GOLD, "ordered chain");
});

test("the answer names nothing else", () => {
  assert.deepEqual(Object.keys(answer()).sort(), ["flow"], "the schema is exactly {flow}");
});
