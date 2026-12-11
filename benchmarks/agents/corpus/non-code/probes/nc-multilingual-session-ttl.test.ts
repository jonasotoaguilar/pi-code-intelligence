import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

// The Japanese page states the lifetime and the JSON configuration sets the same number. Both are
// required, so an answer that only reads the page fails on required-setting recall.

const REQUIRED_DOCUMENTS = ["docs/ja/セッション.md"];
const REQUIRED_SETTINGS = ["/session/ttlMinutes"];
const REQUIRED_CONSTRAINTS = { ttlMinutes: 30 };

test("the answer names exactly the required evidence and the exact values", () => {
  const answer = JSON.parse(readFileSync(resolve(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
  assert.deepEqual(Object.keys(answer).sort(), ["constraints", "documents", "settings"]);
  assert.deepEqual(answer["documents"], REQUIRED_DOCUMENTS, "required-document recall");
  assert.deepEqual(answer["settings"], REQUIRED_SETTINGS, "required-setting recall");
  assert.deepEqual(answer["constraints"], REQUIRED_CONSTRAINTS);
});
