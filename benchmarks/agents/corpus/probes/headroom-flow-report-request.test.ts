import assert from "node:assert/strict";
import { test } from "node:test";

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

function answer(): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
}

// Independent verifier for the request-flow question. The chain was read from the fixture's calls,
// not from the agent's answer: transport, router, the handler the route table names, the report
// composer, and the shell module that executes the command. Re-export sleeves are not steps.

test("the answer names the executing modules in call order", () => {
  assert.deepEqual(answer()["path"], [
    "src/http/server.ts",
    "src/http/router.ts",
    "src/http/handlers/export.ts",
    "src/domain/report/compose.ts",
    "src/util/shell.ts",
  ]);
});

test("the answer names the hop no static import statement connects", () => {
  assert.equal(answer()["dynamicHop"], "src/http/handlers/export.ts");
});

test("the answer names the local name the executor is called by", () => {
  assert.equal(answer()["executionAlias"], "executeReport");
});
