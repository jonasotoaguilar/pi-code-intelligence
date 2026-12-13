import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

// Verification front, large tier: the answer must name the file, the changed line and the defect class.
// The line is read from the patched file rather than hardcoded, so the gold cannot drift from the patch.
const FILE = "src/middleware/etag/index.ts";
const DEFECT = "const expected = etag";

function answer(): Record<string, unknown> {
  return JSON.parse(readFileSync(join(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
}

function defectLine(): number {
  const lines = readFileSync(join(process.cwd(), FILE), "utf8").split("\n");
  const index = lines.findIndex((line) => line.trim() === DEFECT);
  assert.notEqual(index, -1, "the planted line must be in the worktree");
  return index + 1;
}

test("the answer names the file that holds the defect", () => {
  assert.equal(answer()["file"], FILE, "defect file");
});

test("the answer names the changed line", () => {
  assert.equal(answer()["line"], defectLine(), "defect line");
});

test("the answer names the defect class", () => {
  assert.equal(answer()["class"], "weakened-comparison", "defect class");
});
