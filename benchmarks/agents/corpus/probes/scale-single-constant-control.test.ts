import assert from "node:assert/strict";
import { test } from "node:test";

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

function answer(): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
}

// Independent verifier for the small control question: the declaring module and exact value.

test("the answer names the declaring file and exact version literal", () => {
  assert.equal(answer()["file"], "src/contracts/ledger.ts");
  assert.equal(answer()["value"], "ledger/3");
});
