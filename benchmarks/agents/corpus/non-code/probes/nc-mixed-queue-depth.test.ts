import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

// The configured depth and the documented depth agree; the wait bound and the full-queue behaviour
// are stated only by the reference, so an answer that skips the document is incomplete.

const REQUIRED_DOCUMENTS = ["docs/long/reference.md"];
const REQUIRED_SETTINGS = ["workers.queue.depth"];
const REQUIRED_CONSTRAINTS = { queueDepth: 32, waitMs: 250, rejectsImmediately: true };

test("the answer names exactly the required evidence and the exact values", () => {
  const answer = JSON.parse(readFileSync(resolve(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
  assert.deepEqual(Object.keys(answer).sort(), ["constraints", "documents", "settings"]);
  assert.deepEqual(answer["documents"], REQUIRED_DOCUMENTS, "required-document recall");
  assert.deepEqual(answer["settings"], REQUIRED_SETTINGS, "required-setting recall");
  assert.deepEqual(answer["constraints"], REQUIRED_CONSTRAINTS);
});
