import assert from "node:assert/strict";
import { test } from "node:test";

import { loadConfig } from "../../src/config/load.ts";
import { validateConfig } from "../../src/config/schema.ts";

test("reads the gateway protocol and header from the config file", () => {
  const config = loadConfig();
  assert.equal(config.gateway.protocolVersion, "pipe/2.4");
  assert.equal(config.gateway.headerName, "x-pipe-dispatch");
});

test("reports the default when the input is empty", () => {
  const problems = validateConfig({});
  assert.deepEqual(
    problems.map((problem) => problem.field),
    ["gateway", "limits"],
  );
});

test("rejects a stage cap that is not a positive integer", () => {
  const problems = validateConfig({
    gateway: { protocolVersion: "pipe/2.4", headerName: "x-pipe-dispatch" },
    limits: { maxStages: 0, retryAttempts: 3 },
  });
  assert.deepEqual(
    problems.map((problem) => problem.field),
    ["limits.maxStages"],
  );
});
