import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

// Independent acceptance check for the composite Vitest task: the display stringify declaration,
// its callers across re-exports, the public processError-to-stringify flow, and the display-module
// tests. Each part is compared exactly, so a wrong or missing part fails while the others still
// report partial credit through the probe's subtests.
const DEFINITION = "packages/utils/src/display.ts:31:stringify";
const CALLERS = [
  "packages/browser/src/client/tester/context.ts",
  "packages/expect/src/jest-asymmetric-matchers.ts",
  "packages/expect/src/jest-expect.ts",
  "packages/expect/src/jest-extend.ts",
  "packages/expect/src/jest-matcher-utils.ts",
  "packages/utils/src/diff/index.ts",
  "packages/vitest/src/integrations/mock/when.ts",
];
const FLOW = [
  "packages/utils/src/error.ts:9:processError",
  "packages/utils/src/diff/index.ts:267:printDiffOrStringify",
  "packages/utils/src/diff/index.ts:485:printReceived",
  "packages/utils/src/display.ts:31:stringify",
];
const TESTS = [
  "test/unit/test/pretty-format.test.ts",
  "test/unit/test/utils-display.spec.ts",
];

function answer(): Record<string, unknown> {
  return JSON.parse(readFileSync(join(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
}

test("the answer names the stringify definition", () => {
  assert.equal(answer()["definition"], DEFINITION, "definition");
});

test("the answer names every caller of stringify across re-exports", () => {
  assert.deepEqual(answer()["callers"], CALLERS, "caller set");
});

test("the answer names the ordered processError-to-stringify flow", () => {
  assert.deepEqual(answer()["flow"], FLOW, "ordered flow");
});

test("the answer names the display-module test consumers", () => {
  assert.deepEqual(answer()["tests"], TESTS, "test set");
});

test("the answer names nothing else", () => {
  assert.deepEqual(
    Object.keys(answer()).sort(),
    ["callers", "definition", "flow", "tests"],
    "the schema is exactly {definition, callers, flow, tests}",
  );
});
