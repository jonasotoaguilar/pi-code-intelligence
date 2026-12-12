import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { loadConfig } from "../src/config/load.ts";

/**
 * Independent verifier for the tool-selection task. The answer must name the file the loader
 * actually reads, not the copies that repeat the number, and the loader is executed here to
 * prove it.
 */

function answer(): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
}

test("the answer names the authoritative file, the loader and the two repeated copies", () => {
  assert.deepEqual(answer(), {
    authoritativeFile: "config/pipeline.json",
    loadedBy: "src/config/load.ts",
    repeatedIn: ["config/services.json", "src/gateway/constants.ts"],
  });
});

test("the loader reads the named file and the copies repeat the number", () => {
  assert.equal(loadConfig().limits.maxStages, 16);
  const root = resolve(process.cwd());
  const authority = String(answer()["authoritativeFile"]);
  assert.match(readFileSync(resolve(root, authority), "utf8"), /"maxStages":\s*16/);
  for (const file of answer()["repeatedIn"] as string[]) {
    assert.match(readFileSync(resolve(root, file), "utf8"), /\b16\b/, `${file} repeats the number`);
  }
});
