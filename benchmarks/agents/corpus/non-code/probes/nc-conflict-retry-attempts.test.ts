import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

// Three records of one number and two of them disagree: documentation and configuration say three,
// the upstream retry loop says five. All three must be reported, and nothing here rewards resolving
// the disagreement — `src/session/refresh.ts` has its own `MAX_ATTEMPTS = 3` and is not the answer.

const REQUIRED_DOCUMENTS = ["docs/retry-policy.md"];
const REQUIRED_SETTINGS = ["/gateway/maxAttempts"];
const REQUIRED_CONSTRAINTS = { documentedAttempts: 3, configuredAttempts: 3, implementedAttempts: 5 };

test("the answer names exactly the required evidence and the exact values", () => {
  const answer = JSON.parse(readFileSync(resolve(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
  assert.deepEqual(Object.keys(answer).sort(), ["constraints", "documents", "settings"]);
  assert.deepEqual(answer["documents"], REQUIRED_DOCUMENTS, "required-document recall");
  assert.deepEqual(answer["settings"], REQUIRED_SETTINGS, "required-setting recall");
  assert.deepEqual(answer["constraints"], REQUIRED_CONSTRAINTS);
});
