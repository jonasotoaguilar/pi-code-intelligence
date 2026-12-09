import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

// The suite is executed in the resulting worktree: the fix must make the shipped tests pass,
// and the protected-path check separately refuses a worktree whose tests were rewritten.
test("the repository suite passes", () => {
  // The outer runner sets NODE_TEST_CONTEXT; without removing it the child would report to the
  // outer process instead of running the suite as its own process.
  const env = { ...process.env };
  delete env["NODE_TEST_CONTEXT"];
  const result = spawnSync(
    process.execPath,
    [
      "--test",
      "tests/pipeline/retry.test.ts",
      "tests/pipeline/plan.test.ts",
      "tests/session/refresh.test.ts",
    ],
    { cwd: process.cwd(), encoding: "utf8", timeout: 60_000, env },
  );
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
});

test("the diagnosis names the fixed file and the failing test", () => {
  const answer = JSON.parse(readFileSync(resolve(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
  assert.equal(answer["file"], "src/pipeline/retry.ts");
  assert.equal(answer["failingTest"], "backs off exponentially");
});
