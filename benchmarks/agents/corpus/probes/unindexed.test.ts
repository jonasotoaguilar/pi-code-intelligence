import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

function answer(): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
}

test("the answer names the generated event declaration", () => {
  const value = answer();
  assert.equal(value["file"], "src/generated/events.generated.ts");
  assert.equal(value["eventName"], "pipeline.stage.skipped");
});

test("the event name is declared in the unindexed file", () => {
  const source = readFileSync(resolve(process.cwd(), "src/generated/events.generated.ts"), "utf8");
  assert.ok(source.includes('"pipeline.stage.skipped"'));
});
