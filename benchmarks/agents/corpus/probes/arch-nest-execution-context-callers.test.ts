import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

// Independent acceptance check for the ExecutionContextHost caller task: the exact set of non-test
// files that construct the class, including callers that import it through @nestjs/core/internal.
const GOLD = [
  "packages/core/guards/guards-consumer.ts",
  "packages/core/helpers/context-utils.ts",
  "packages/core/helpers/external-proxy.ts",
  "packages/core/interceptors/interceptors-consumer.ts",
  "packages/core/middleware/middleware-module.ts",
  "packages/core/router/router-explorer.ts",
  "packages/core/router/router-proxy.ts",
  "packages/microservices/context/rpc-proxy.ts",
  "packages/microservices/listeners-controller.ts",
  "packages/websockets/context/ws-proxy.ts",
  "packages/websockets/web-sockets-controller.ts",
];

function answer(): Record<string, unknown> {
  return JSON.parse(readFileSync(join(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
}

test("the answer names every non-test file that constructs ExecutionContextHost", () => {
  assert.deepEqual(answer()["callers"], GOLD, "caller set");
});

test("the answer names nothing else", () => {
  assert.deepEqual(Object.keys(answer()).sort(), ["callers"], "the schema is exactly {callers}");
});
