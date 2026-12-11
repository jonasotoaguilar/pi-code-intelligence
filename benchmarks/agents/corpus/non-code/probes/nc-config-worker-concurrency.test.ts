import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

// The documented number is deliberately absent from docs/workers.md: only the configuration states
// it, so a documentation-only answer cannot name the setting.

const REQUIRED_DOCUMENTS: string[] = [];
const REQUIRED_SETTINGS = ["workers.limits.maxConcurrent"];
const REQUIRED_CONSTRAINTS = { maxConcurrent: 8 };

test("the answer names exactly the required evidence and the exact values", () => {
  const answer = JSON.parse(readFileSync(resolve(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
  assert.deepEqual(Object.keys(answer).sort(), ["constraints", "documents", "settings"]);
  assert.deepEqual(answer["documents"], REQUIRED_DOCUMENTS, "required-document recall");
  assert.deepEqual(answer["settings"], REQUIRED_SETTINGS, "required-setting recall");
  assert.deepEqual(answer["constraints"], REQUIRED_CONSTRAINTS);
});
