import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

// Independent acceptance check for one non-code task: the answer file is read and the agent's prose
// is never consulted. `documents` and `settings` are the evidence the answer named, which is what
// BENCHMARKS §10.2 scores; `constraints` holds the exact values, so a misread constraint fails a
// key instead of a sentence.

const REQUIRED_DOCUMENTS = ["docs/quickstart.md"];
const REQUIRED_SETTINGS: string[] = [];
const REQUIRED_CONSTRAINTS = { graceWindowSeconds: 45 };

test("the answer names exactly the required evidence and the exact values", () => {
  const answer = JSON.parse(readFileSync(resolve(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
  assert.deepEqual(Object.keys(answer).sort(), ["constraints", "documents", "settings"]);
  assert.deepEqual(answer["documents"], REQUIRED_DOCUMENTS, "required-document recall");
  assert.deepEqual(answer["settings"], REQUIRED_SETTINGS, "required-setting recall");
  assert.deepEqual(answer["constraints"], REQUIRED_CONSTRAINTS);
});
