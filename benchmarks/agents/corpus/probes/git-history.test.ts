import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

function answer(): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
}

test("the answer names the commit subject that reduced the cap", () => {
  assert.equal(answer()["commitSubject"], "tighten retry cap");
});

test("the named commit exists in the repository history", () => {
  const log = spawnSync("git", ["log", "--format=%s"], { cwd: process.cwd(), encoding: "utf8" });
  assert.equal(log.status, 0, log.stderr);
  assert.ok(log.stdout.split("\n").includes(String(answer()["commitSubject"])));
});
