import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

// Independent acceptance check for the large-tier exploration task: 28 paths out of a 245-file tree,
// compared exactly, so a plausible near-miss fails.
const GOLD = ["src/middleware/basic-auth/index.ts", "src/middleware/bearer-auth/index.ts", "src/middleware/body-limit/index.ts", "src/middleware/cache/index.ts", "src/middleware/combine/index.ts", "src/middleware/compress/index.ts", "src/middleware/context-storage/index.ts", "src/middleware/cors/index.ts", "src/middleware/csrf/index.ts", "src/middleware/etag/index.ts", "src/middleware/ip-restriction/index.ts", "src/middleware/jsx-renderer/index.ts", "src/middleware/jwk/jwk.ts", "src/middleware/jwt/index.ts", "src/middleware/jwt/jwt.ts", "src/middleware/language/language.ts", "src/middleware/logger/index.ts", "src/middleware/method-not-allowed/index.ts", "src/middleware/method-override/index.ts", "src/middleware/mount/index.ts", "src/middleware/powered-by/index.ts", "src/middleware/pretty-json/index.ts", "src/middleware/request-id/request-id.ts", "src/middleware/secure-headers/secure-headers.ts", "src/middleware/serve-static/index.ts", "src/middleware/timeout/index.ts", "src/middleware/timing/timing.ts", "src/middleware/trailing-slash/index.ts"];

function answer(): Record<string, unknown> {
  return JSON.parse(readFileSync(join(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
}

test("the answer names every middleware module that imports two or more levels up", () => {
  const files = answer()["files"];
  assert.ok(Array.isArray(files), "`files` must be an array of repository-relative paths");
  assert.deepEqual(files, [...GOLD].sort(), "required-file set");
});

test("the answer names nothing else", () => {
  assert.deepEqual(Object.keys(answer()).sort(), ["files"], "the schema is exactly {files}");
});
