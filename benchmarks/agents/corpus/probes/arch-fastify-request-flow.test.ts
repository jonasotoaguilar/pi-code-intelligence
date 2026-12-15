import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

// Independent acceptance check for the fastify request-flow task: an ordered chain of
// file:line:function entries, compared exactly so a missing step or wrong order fails.
const GOLD = [
  "lib/route.js:468:routeHandler",
  "lib/route.js:696:runPreParsing",
  "lib/handle-request.js:24:handleRequest",
  "lib/handle-request.js:89:handler",
  "lib/handle-request.js:106:preValidationCallback",
  "lib/handle-request.js:126:validationCompleted",
  "lib/handle-request.js:149:preHandlerCallback",
  "lib/handle-request.js:171:preHandlerCallbackInner",
  "lib/reply.js:157:Reply.prototype.send",
];

function answer(): Record<string, unknown> {
  return JSON.parse(readFileSync(join(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
}

test("the answer names the ordered request-to-response chain with declaration lines", () => {
  assert.deepEqual(answer()["flow"], GOLD, "ordered chain");
});

test("the answer names nothing else", () => {
  assert.deepEqual(Object.keys(answer()).sort(), ["flow"], "the schema is exactly {flow}");
});
