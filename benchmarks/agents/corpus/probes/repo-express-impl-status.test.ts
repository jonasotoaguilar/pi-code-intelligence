import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";

// The implementation front's first task: behaviour, not source text. The repository's own module is
// required from the worktree, which is why the clone's runtime dependencies are installed in the cache
// before the cell starts. A source-reading probe would pass an edit that does not work.
// The worktree IS the express package, so the module to require is the repository's own entry point.
const requireFromRepo = createRequire(join(process.cwd(), "index.js"));
const express = requireFromRepo(process.cwd()) as {
  response: { status(this: Record<string, unknown>, code: unknown): unknown };
};

function statusOf(code: unknown): Record<string, unknown> {
  const response: Record<string, unknown> = {};
  express.response.status.call(response, code);
  return response;
}

test("a code outside 100-999 is refused", () => {
  for (const code of [99, 1000, 0, -1]) {
    assert.throws(
      () => statusOf(code),
      (error: Error) => error instanceof TypeError && /invalid status code/.test(error.message),
      `${code} must be refused with TypeError("invalid status code")`,
    );
  }
});

test("a non-integer code is refused", () => {
  for (const code of [200.5, Number.NaN, "404"]) {
    assert.throws(
      () => statusOf(code),
      (error: Error) => error instanceof TypeError && /invalid status code/.test(error.message),
      `${String(code)} must be refused with TypeError("invalid status code")`,
    );
  }
});

test("every valid code still works and reaches the response", () => {
  for (const code of [100, 200, 404, 500, 999]) {
    assert.equal(statusOf(code)["statusCode"], code, `${code} is applied`);
  }
});
