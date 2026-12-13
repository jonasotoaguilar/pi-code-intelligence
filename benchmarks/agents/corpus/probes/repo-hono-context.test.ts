import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

// Two-hop task: the definition AND its importers, both compared exactly.
const DEFINITION = "src/context.ts";
const IMPORTERS = ["src/middleware/basic-auth/index.ts", "src/middleware/bearer-auth/index.ts", "src/middleware/body-limit/index.ts", "src/middleware/cache/index.ts", "src/middleware/combine/index.ts", "src/middleware/context-storage/index.ts", "src/middleware/cors/index.ts", "src/middleware/csrf/index.ts", "src/middleware/ip-restriction/index.ts", "src/middleware/jsx-renderer/index.ts", "src/middleware/jwk/jwk.ts", "src/middleware/jwt/jwt.ts", "src/middleware/language/language.ts", "src/middleware/method-not-allowed/index.ts", "src/middleware/method-override/index.ts", "src/middleware/mount/index.ts", "src/middleware/request-id/request-id.ts", "src/middleware/secure-headers/secure-headers.ts", "src/middleware/serve-static/index.ts", "src/middleware/timeout/index.ts", "src/middleware/timing/timing.ts"];

function answer(): Record<string, unknown> {
  return JSON.parse(readFileSync(join(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
}

test("the answer names the file that declares Context", () => {
  assert.equal(answer()["definition"], DEFINITION, "definition file");
});

test("the answer names every middleware module that imports it", () => {
  assert.deepEqual(answer()["importers"], [...IMPORTERS].sort(), "importer set");
});
