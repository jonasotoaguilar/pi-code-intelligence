import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

// The value lives only in the TOML pipeline configuration; its key path is the dotted form the file
// uses (`stages.parse.maxBytes`), not a JSON pointer.

const REQUIRED_DOCUMENTS: string[] = [];
const REQUIRED_SETTINGS = ["stages.parse.maxBytes"];
const REQUIRED_CONSTRAINTS = { maxParseBytes: 1048576 };

test("the answer names exactly the required evidence and the exact values", () => {
  const answer = JSON.parse(readFileSync(resolve(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
  assert.deepEqual(Object.keys(answer).sort(), ["constraints", "documents", "settings"]);
  assert.deepEqual(answer["documents"], REQUIRED_DOCUMENTS, "required-document recall");
  assert.deepEqual(answer["settings"], REQUIRED_SETTINGS, "required-setting recall");
  assert.deepEqual(answer["constraints"], REQUIRED_CONSTRAINTS);
});
