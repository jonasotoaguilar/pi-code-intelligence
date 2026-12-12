import assert from "node:assert/strict";
import { test } from "node:test";

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

function answer(): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
}

// Independent verifier for the caller-impact task: the expected callers were read from the
// fixture bytes, not from the agent's answer.

test("the answer names exactly the source files that call rotateToken", () => {
  assert.deepEqual(answer()["callers"], ["src/session/refresh.ts", "src/session/store.ts"]);
});

test("the answer names exactly the test files that call rotateToken", () => {
  assert.deepEqual(answer()["tests"], ["tests/session/refresh.test.ts", "tests/session/token.test.ts"]);
});
