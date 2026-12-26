import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

// large-v1 (fastify, JavaScript): a QUERY request that declares a media type but carries no
// body must reach its handler when the media type allows an empty body; the dedicated
// missing-content error is retired (removed from the registry). Missing Content-Type still
// refuses, empty JSON still fails in the parser, and bodied QUERY requests are unchanged.
// Behaviour is exercised through the repository's own module via inject(), never source text.
const requireFromRepo = createRequire(join(process.cwd(), "fastify.js"));
const Fastify = requireFromRepo(process.cwd()) as () => {
  route(options: { method: string; url: string; handler: (req: unknown, reply: { send(payload: unknown): void }) => void }): void;
  inject(options: { method: string; url: string; headers?: Record<string, string>; payload?: string }): Promise<{ statusCode: number; payload: string; body: string }>;
  close(): Promise<void>;
};
const errors = requireFromRepo(join(process.cwd(), "lib/errors.js")) as Record<string, unknown>;

const FILES = ["lib/errors.js", "lib/handle-request.js", "types/errors.d.ts"];

async function queryApp(): Promise<ReturnType<typeof Fastify>> {
  const app = Fastify();
  app.route({
    method: "QUERY",
    url: "/query",
    handler: (request, reply) => {
      reply.send((request as { body?: unknown }).body ?? "");
    },
  });
  return app;
}

// S16: equivalent subset solutions must pass. The behavioural tests below are the gate
// (they already require the registry entry gone and the empty body to reach the handler);
// this only proves a real mutation reached an editable file (protected paths are checked
// separately by the runner). FILES now mirrors the task's editable list incl. the type
// surface; no single file is required beyond what those behavioural tests already demand.
test("at least one editable file changed", () => {
  const changed = FILES.filter((file) => {
    const committed = execFileSync("git", ["show", `HEAD:${file}`], { cwd: process.cwd(), encoding: "utf8" });
    return readFileSync(join(process.cwd(), file), "utf8") !== committed;
  });
  assert.ok(changed.length >= 1, `at least one of ${FILES.join(", ")} must be edited`);
});

test("the dedicated missing-content error is retired from the registry", () => {
  assert.equal(errors["FST_ERR_ROUTE_MISSING_CONTENT"], undefined, "no missing-content error is exported any more");
});

test("an empty body with an empty-allowing media type reaches the handler", async () => {
  const app = await queryApp();
  try {
    const res = await app.inject({ method: "QUERY", url: "/query", headers: { "content-type": "text/plain" } });
    assert.equal(res.statusCode, 200, res.payload);
    assert.equal(res.body, "", "the handler observed an empty body");
  } finally {
    await app.close();
  }
});

test("a missing Content-Type is still refused before the handler", async () => {
  const app = await queryApp();
  try {
    const res = await app.inject({ method: "QUERY", url: "/query", payload: JSON.stringify({ hello: "world" }) });
    assert.equal(res.statusCode, 400, res.payload);
    assert.match(res.payload, /FST_ERR_ROUTE_MISSING_CONTENT_TYPE/);
  } finally {
    await app.close();
  }
});

test("an empty JSON body still fails in the JSON parser", async () => {
  const app = await queryApp();
  try {
    const res = await app.inject({ method: "QUERY", url: "/query", headers: { "content-type": "application/json" } });
    assert.equal(res.statusCode, 400, res.payload);
    assert.match(res.payload, /FST_ERR_CTP_EMPTY_JSON_BODY/, "the refusal now comes from the parser, not the retired check");
  } finally {
    await app.close();
  }
});

test("a bodied QUERY request behaves exactly as before", async () => {
  const app = await queryApp();
  try {
    const res = await app.inject({
      method: "QUERY",
      url: "/query",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ hello: "world" }),
    });
    assert.equal(res.statusCode, 200, res.payload);
    assert.deepEqual(JSON.parse(res.payload), { hello: "world" });
  } finally {
    await app.close();
  }
});
