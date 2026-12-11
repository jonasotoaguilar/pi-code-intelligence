import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

// The duplicate `## Retry ceiling` headings must be told apart by the service they belong to: the
// session ceilings (2 s total) are a wrong answer here.

const REQUIRED_DOCUMENTS = ["docs/long/reference.md"];
const REQUIRED_SETTINGS: string[] = [];
const REQUIRED_CONSTRAINTS = { totalBackoffMs: 5000, connectCeilingMs: 100, responseCeilingMs: 4000 };

test("the answer names exactly the required evidence and the exact values", () => {
  const answer = JSON.parse(readFileSync(resolve(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
  assert.deepEqual(Object.keys(answer).sort(), ["constraints", "documents", "settings"]);
  assert.deepEqual(answer["documents"], REQUIRED_DOCUMENTS, "required-document recall");
  assert.deepEqual(answer["settings"], REQUIRED_SETTINGS, "required-setting recall");
  assert.deepEqual(answer["constraints"], REQUIRED_CONSTRAINTS);
});
