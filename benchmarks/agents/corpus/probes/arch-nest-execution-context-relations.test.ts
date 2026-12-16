import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

// Independent acceptance check for the composite Nest task: the ExecutionContextHost declaration,
// its non-test constructor callers, the non-test importer impact partition (through the internal
// re-export versus directly), and every spec consumer under packages/. Each part is compared
// exactly so a wrong or missing part fails while the others still report partial credit.
const DEFINITION = "packages/core/helpers/execution-context-host.ts:9:ExecutionContextHost";
const CALLERS = [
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
const IMPACT = {
  via_reexport: [
    "packages/microservices/context/rpc-context-creator.ts",
    "packages/microservices/context/rpc-proxy.ts",
    "packages/microservices/listeners-controller.ts",
    "packages/websockets/context/ws-context-creator.ts",
    "packages/websockets/context/ws-proxy.ts",
    "packages/websockets/web-sockets-controller.ts",
  ],
  direct: [
    "packages/core/guards/guards-consumer.ts",
    "packages/core/helpers/context-utils.ts",
    "packages/core/helpers/external-proxy.ts",
    "packages/core/interceptors/interceptors-consumer.ts",
    "packages/core/middleware/middleware-module.ts",
    "packages/core/router/router-execution-context.ts",
    "packages/core/router/router-explorer.ts",
    "packages/core/router/router-proxy.ts",
  ],
};
const TEST_CONSUMERS = [
  "packages/core/test/exceptions/exceptions-handler.spec.ts",
  "packages/core/test/helpers/context-utils.spec.ts",
  "packages/core/test/helpers/execution-context-host.spec.ts",
  "packages/core/test/router/router-explorer.spec.ts",
  "packages/core/test/router/router-proxy.spec.ts",
  "packages/microservices/test/context/rpc-context-creator.spec.ts",
  "packages/microservices/test/listeners-controller.spec.ts",
  "packages/platform-express/test/multer/interceptors/any-files.interceptor.spec.ts",
  "packages/platform-express/test/multer/interceptors/file-fields.interceptor.spec.ts",
  "packages/platform-express/test/multer/interceptors/file.interceptor.spec.ts",
  "packages/platform-express/test/multer/interceptors/files.interceptor.spec.ts",
  "packages/platform-express/test/multer/interceptors/no-files.interceptor.spec.ts",
  "packages/platform-node/test/multer/interceptors/any-files.interceptor.spec.ts",
  "packages/platform-node/test/multer/interceptors/file-fields.interceptor.spec.ts",
  "packages/platform-node/test/multer/interceptors/file.interceptor.spec.ts",
  "packages/platform-node/test/multer/interceptors/files.interceptor.spec.ts",
  "packages/platform-node/test/multer/interceptors/no-files.interceptor.spec.ts",
  "packages/websockets/test/context/ws-context-creator.spec.ts",
  "packages/websockets/test/exceptions/ws-exceptions-handler.spec.ts",
];

function answer(): Record<string, unknown> {
  return JSON.parse(readFileSync(join(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
}

test("the answer names the ExecutionContextHost definition", () => {
  assert.equal(answer()["definition"], DEFINITION, "definition");
});

test("the answer names every non-test constructor caller", () => {
  assert.deepEqual(answer()["callers"], CALLERS, "caller set");
});

test("the answer partitions non-test importers into via_reexport and direct", () => {
  assert.deepEqual(answer()["impact"], IMPACT, "impact partition");
});

test("the answer names every spec consumer of ExecutionContextHost", () => {
  assert.deepEqual(answer()["test_consumers"], TEST_CONSUMERS, "test consumers");
});

test("the answer names nothing else", () => {
  assert.deepEqual(
    Object.keys(answer()).sort(),
    ["callers", "definition", "impact", "test_consumers"],
    "the schema is exactly {definition, callers, impact, test_consumers}",
  );
});
