import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

// One request, three kinds of evidence: the documented ceiling, the JSON-pointer setting and the
// module that implements the delay. Naming only the document or only the setting is a partial
// answer and fails.

const REQUIRED_DOCUMENTS = ["docs/long/reference.md"];
const REQUIRED_SETTINGS = ["/gateway/backoffCeilingMs"];
const REQUIRED_CONSTRAINTS = { ceilingMs: 5000, initialDelayMs: 100, implementedIn: "src/retry.ts" };

test("the answer names exactly the required evidence and the exact values", () => {
  const answer = JSON.parse(readFileSync(resolve(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
  assert.deepEqual(Object.keys(answer).sort(), ["constraints", "documents", "settings"]);
  assert.deepEqual(answer["documents"], REQUIRED_DOCUMENTS, "required-document recall");
  assert.deepEqual(answer["settings"], REQUIRED_SETTINGS, "required-setting recall");
  assert.deepEqual(answer["constraints"], REQUIRED_CONSTRAINTS);
});
