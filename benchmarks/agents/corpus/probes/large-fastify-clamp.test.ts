import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

// large-v1 (fastify, JavaScript): an error thrown by a handler contributes its status only when
// it lies in 400-599; statusCode takes precedence over status when both are in range, and
// anything else (above 599, below 400, absent) becomes a 500 whose payload reports that final
// status. Exercised through the repository's own module via inject(), never source text.
const requireFromRepo = createRequire(join(process.cwd(), "fastify.js"));
const Fastify = requireFromRepo(process.cwd()) as () => {
  get(
    path: string,
    handler: () => Promise<never>,
  ): void;
  inject(path: string): Promise<{ statusCode: number; payload: string }>;
  close(): Promise<void>;
};

const FILES = ["lib/error-handler.js", "lib/error-status.js"];

async function statusFor(mutate: (error: Error & Record<string, unknown>) => void): Promise<{ statusCode: number; payload: string }> {
  const app = Fastify();
  app.get("/", async () => {
    const error = new Error("winter is coming") as Error & Record<string, unknown>;
    mutate(error);
    throw error;
  });
  try {
    return await app.inject("/");
  } finally {
    await app.close();
  }
}

// S16: equivalent subset solutions must pass. The behavioural tests below are the gate;
// this only proves a real mutation reached an editable file (protected paths are
// checked separately by the runner). No single file is required: the clamp can be
// implemented in the handler or in the status helper.
test("at least one editable file changed", () => {
  const changed = FILES.filter((file) => {
    const committed = execFileSync("git", ["show", `HEAD:${file}`], { cwd: process.cwd(), encoding: "utf8" });
    return readFileSync(join(process.cwd(), file), "utf8") !== committed;
  });
  assert.ok(changed.length >= 1, `at least one of ${FILES.join(", ")} must be edited`);
});

test("statusCode above 599 falls back to 500", async () => {
  const res = await statusFor((error) => {
    error["statusCode"] = 600;
  });
  assert.equal(res.statusCode, 500, res.payload);
  assert.equal(JSON.parse(res.payload).statusCode, 500, "the payload reports the final status");
});

test("status above 599 falls back to 500", async () => {
  const res = await statusFor((error) => {
    error["status"] = 600;
  });
  assert.equal(res.statusCode, 500, res.payload);
});

test("valid 4xx codes from either property are preserved", async () => {
  assert.equal((await statusFor((e) => { e["statusCode"] = 418; })).statusCode, 418);
  assert.equal((await statusFor((e) => { e["status"] = 418; })).statusCode, 418);
});

test("statusCode below 400 and a plain error still fall back to 500", async () => {
  assert.equal((await statusFor((e) => { e["statusCode"] = 302; })).statusCode, 500);
  assert.equal((await statusFor(() => undefined)).statusCode, 500);
});
