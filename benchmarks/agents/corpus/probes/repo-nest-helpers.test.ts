import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

// Second repository: a 7-path answer out of 29 non-test files under packages/core/injector, resolved
// to packages/core/helpers (including nested injector directories, excluding injector/helpers).
// Compared exactly, so a plausible near-miss fails.
const GOLD = [
  "packages/core/injector/injector.ts",
  "packages/core/injector/instance-loader.ts",
  "packages/core/injector/instance-wrapper.ts",
  "packages/core/injector/internal-core-module/internal-core-module-factory.ts",
  "packages/core/injector/internal-providers-storage.ts",
  "packages/core/injector/module-ref.ts",
  "packages/core/injector/module.ts",
];

function answer(): Record<string, unknown> {
  return JSON.parse(readFileSync(join(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
}

test("the answer names every core module that imports the helpers module", () => {
  assert.deepEqual(answer()["files"], [...GOLD].sort(), "required-file set");
});

test("the answer names nothing else", () => {
  assert.deepEqual(Object.keys(answer()).sort(), ["files"], "the schema is exactly {files}");
});
