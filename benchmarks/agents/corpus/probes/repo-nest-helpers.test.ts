import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

// Third large-tier task, on a second large repository: a 26-path answer out of 321 files under
// packages/core. Compared exactly, so a plausible near-miss fails.
const GOLD = [
  "packages/core/adapters/http-adapter.ts",
  "packages/core/discovery/discovery-service.ts",
  "packages/core/exceptions/base-exception-filter-context.ts",
  "packages/core/exceptions/base-exception-filter.ts",
  "packages/core/guards/guards-consumer.ts",
  "packages/core/guards/guards-context-creator.ts",
  "packages/core/helpers/external-proxy.ts",
  "packages/core/injector/injector.ts",
  "packages/core/injector/instance-loader.ts",
  "packages/core/injector/instance-wrapper.ts",
  "packages/core/injector/internal-providers-storage.ts",
  "packages/core/injector/lazy-module-loader/lazy-module-loader.ts",
  "packages/core/injector/module-ref.ts",
  "packages/core/injector/module.ts",
  "packages/core/inspector/serialized-graph.ts",
  "packages/core/interceptors/interceptors-consumer.ts",
  "packages/core/interceptors/interceptors-context-creator.ts",
  "packages/core/middleware/container.ts",
  "packages/core/middleware/middleware-module.ts",
  "packages/core/pipes/pipes-consumer.ts",
  "packages/core/pipes/pipes-context-creator.ts",
  "packages/core/router/route-params-factory.ts",
  "packages/core/router/router-execution-context.ts",
  "packages/core/router/router-explorer.ts",
  "packages/core/router/router-proxy.ts",
  "packages/core/router/routes-resolver.ts",
];

function answer(): Record<string, unknown> {
  return JSON.parse(readFileSync(join(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
}

test("the answer names every core module that imports the helpers module", () => {
  assert.deepEqual(answer()["files"], [...GOLD].sort(), "required-file set");
});

test("the answer names nothing else", () => {
  assert.deepEqual(Object.keys(answer()).sort(), ["files"], "the schema is exactly {files}");
});
