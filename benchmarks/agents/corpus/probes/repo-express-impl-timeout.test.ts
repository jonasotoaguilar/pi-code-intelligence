import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

// Implementation front, medium tier: a feature that spans three files, verified through the module the
// repository ships. The task names the three files, so the probe checks both the behaviour and the shape
// of the change - a one-file implementation that happens to pass assertions is not the task that was set.
const requireFromRepo = createRequire(join(process.cwd(), "index.js"));
const express = requireFromRepo(process.cwd()) as {
  response: { timeout(this: Record<string, unknown>, milliseconds?: unknown): unknown };
  (): { set(setting: string, value: unknown): unknown };
};

const FILES = ["lib/utils.js", "lib/application.js", "lib/response.js"];

function timeoutOf(milliseconds?: unknown): {
  readonly response: Record<string, unknown>;
  readonly returned: unknown;
} {
  const response: Record<string, unknown> = {};
  const returned =
    arguments.length === 0 || milliseconds === undefined
      ? express.response.timeout.call(response)
      : express.response.timeout.call(response, milliseconds);
  return { response, returned };
}

test("the three files the task names all changed", () => {
  for (const file of FILES) {
    const committed = execFileSync("git", ["show", `HEAD:${file}`], { encoding: "utf8" });
    assert.notEqual(readFileSync(join(process.cwd(), file), "utf8"), committed, `${file} must be edited`);
  }
});

test("an invalid timeout is refused with TypeError", () => {
  for (const value of [-1, 1.5, "1000", Number.NaN, 2 ** 31]) {
    assert.throws(
      () => express.response.timeout.call({}, value),
      (error: Error) => error instanceof TypeError && /invalid timeout/.test(error.message),
      `${String(value)} must be refused`,
    );
  }
});

test("a valid timeout is stored on the response and read back through the accessor", () => {
  for (const milliseconds of [0, 1000, 30000]) {
    const set = timeoutOf(milliseconds);
    assert.equal(set.returned, set.response, "the setter returns the same response");
    assert.equal(set.response["timeout"], milliseconds, `${milliseconds} is stored on the response`);
    assert.equal(express.response.timeout.call(set.response), milliseconds, "the getter reads it back");
  }
});

test("the application setting uses the same validation", () => {
  const app = express();
  app.set("timeout", 5000);
  for (const value of [-1, 1.5, "1000", Number.NaN]) {
    assert.throws(
      () => app.set("timeout", value),
      (error: Error) => error instanceof TypeError && /invalid timeout/.test(error.message),
      `the app setting refuses ${String(value)} by the same rule`,
    );
  }
});
