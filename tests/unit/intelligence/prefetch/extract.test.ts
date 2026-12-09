import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULT_PREFETCH_CAPS } from "../../../../lib/intelligence/prefetch/caps.ts";
import { extractPrefetchNames } from "../../../../lib/intelligence/prefetch/extract.ts";

const caps = { maxPaths: 3, maxSymbols: 3 };

test("a path and a symbol named inline are both read, without their decoration", () => {
  const names = extractPrefetchNames(
    "Fix `refreshSession` in lib/workspace/identity.ts so the pending test passes",
    caps,
  );
  assert.deepEqual(names.paths, ["lib/workspace/identity.ts"]);
  assert.deepEqual(names.symbols, ["refreshSession"]);
});

test("a stack frame names its file and drops the line suffix", () => {
  const names = extractPrefetchNames(
    "This fails:\n    at run (src/task-runner.ts:42:7)\n    at Object.<anonymous> (src/main.ts:8:3)",
    caps,
  );
  assert.deepEqual(names.paths, ["src/task-runner.ts", "src/main.ts"]);
});

test("a bare file name with a known extension is a path; a token with neither shape names nothing", () => {
  const names = extractPrefetchNames("look at package.json and budget-notes.xyz", caps);
  assert.deepEqual(names.paths, ["package.json"]);
  assert.deepEqual(names.symbols, []);
});

test("prose words are not symbols: only code-shaped tokens are", () => {
  const names = extractPrefetchNames(
    "Please investigate the session handling and explain what happens in the refresh path",
    caps,
  );
  assert.deepEqual(names.paths, []);
  assert.deepEqual(names.symbols, []);
});

test("qualified names and underscore names are symbols", () => {
  const names = extractPrefetchNames("check Session.refresh and read_source_range and E03", caps);
  assert.deepEqual(names.symbols, ["Session.refresh", "read_source_range", "E03"]);
});

test("each kind is bounded and keeps the order the task mentioned the names in", () => {
  const names = extractPrefetchNames(
    "a/one.ts a/two.ts a/three.ts a/four.ts first_one second_two third_three fourth_four",
    caps,
  );
  assert.deepEqual(names.paths, ["a/one.ts", "a/two.ts", "a/three.ts"]);
  assert.deepEqual(names.symbols, ["first_one", "second_two", "third_three"]);
});

test("a repeated name is kept once", () => {
  const names = extractPrefetchNames("refreshSession then refreshSession in src/session.ts again", caps);
  assert.deepEqual(names.symbols, ["refreshSession"]);
  assert.deepEqual(names.paths, ["src/session.ts"]);
});

test("the task text is read only up to the documented cap", () => {
  const filler = "word ".repeat(DEFAULT_PREFETCH_CAPS.maxTaskTextChars);
  const names = extractPrefetchNames(`${filler} refreshSession`, caps);
  assert.deepEqual(names.symbols, []);
});
