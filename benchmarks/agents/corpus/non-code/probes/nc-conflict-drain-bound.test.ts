import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

// The document says the drain bound is 5 s and the configuration says 2000 ms. Neither is an error
// and neither may be dropped: reporting both, unresolved, is the correct answer.

const REQUIRED_DOCUMENTS = ["docs/draining.md"];
const REQUIRED_SETTINGS = ["draining.boundMs"];
const REQUIRED_CONSTRAINTS = { documentedBoundMs: 5000, configuredBoundMs: 2000 };

test("the answer names exactly the required evidence and the exact values", () => {
  const answer = JSON.parse(readFileSync(resolve(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
  assert.deepEqual(Object.keys(answer).sort(), ["constraints", "documents", "settings"]);
  assert.deepEqual(answer["documents"], REQUIRED_DOCUMENTS, "required-document recall");
  assert.deepEqual(answer["settings"], REQUIRED_SETTINGS, "required-setting recall");
  assert.deepEqual(answer["constraints"], REQUIRED_CONSTRAINTS);
});
