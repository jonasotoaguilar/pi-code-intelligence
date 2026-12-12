import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

// The same bound is stated in English, Spanish and Portuguese. All three pages are required: naming
// only the English one is a partial answer even though its number is right.

const REQUIRED_DOCUMENTS = ["docs/es/limites.md", "docs/limits.md", "docs/pt/limites.md"];
const REQUIRED_SETTINGS: string[] = [];
const REQUIRED_CONSTRAINTS = { responseLimitMiB: 4 };

test("the answer names exactly the required evidence and the exact values", () => {
  const answer = JSON.parse(readFileSync(resolve(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
  assert.deepEqual(Object.keys(answer).sort(), ["constraints", "documents", "settings"]);
  assert.deepEqual(answer["documents"], REQUIRED_DOCUMENTS, "required-document recall");
  assert.deepEqual(answer["settings"], REQUIRED_SETTINGS, "required-setting recall");
  assert.deepEqual(answer["constraints"], REQUIRED_CONSTRAINTS);
});
