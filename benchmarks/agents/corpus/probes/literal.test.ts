import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

function answer(): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
}

test("the answer names the config file and the exact values", () => {
  const value = answer();
  assert.equal(value["file"], "config/pipeline.json");
  assert.equal(value["protocolVersion"], "pipe/2.4");
  assert.equal(value["headerName"], "x-pipe-dispatch");
});

test("the declared value matches the bytes in the repository", () => {
  const config = readFileSync(resolve(process.cwd(), "config/pipeline.json"), "utf8");
  assert.ok(config.includes('"headerName": "x-pipe-dispatch"'));
  assert.ok(config.includes('"protocolVersion": "pipe/2.4"'));
});
