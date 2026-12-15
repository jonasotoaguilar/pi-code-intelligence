import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

// Independent acceptance check for the Nest helpers-barrel impact partition. Each list is compared
// exactly and sorted, so a file on the wrong side of the barrel boundary fails.
const AFFECTED = [
  "packages/microservices/listeners-controller.ts",
  "packages/platform-fastify/multipart/multipart/multipart-interceptor.factory.ts",
  "packages/websockets/web-sockets-controller.ts",
];
const UNAFFECTED = [
  "packages/core/exceptions/base-exception-filter.ts",
  "packages/core/injector/internal-core-module/internal-core-module-factory.ts",
  "packages/core/injector/internal-providers-storage.ts",
  "packages/core/inspector/serialized-graph.ts",
  "packages/core/middleware/middleware-module.ts",
  "packages/core/router/router-explorer.ts",
];

function answer(): Record<string, unknown> {
  return JSON.parse(readFileSync(join(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
}

test("the answer names exactly the files whose import goes through the barrel", () => {
  assert.deepEqual(answer()["affected"], AFFECTED, "affected set");
});

test("the answer names exactly the files that import the declaration modules directly", () => {
  assert.deepEqual(answer()["unaffected"], UNAFFECTED, "unaffected set");
});

test("the answer names nothing else", () => {
  assert.deepEqual(Object.keys(answer()).sort(), ["affected", "unaffected"], "the schema is exactly {affected, unaffected}");
});
