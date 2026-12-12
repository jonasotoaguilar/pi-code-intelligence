import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

/**
 * Independent verifier for the impact task. The three lists were read from the fixture's static
 * import graph; the probe also checks that the answer's lists match the graph as it now stands,
 * so a half-copied answer fails.
 */

function answer(): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
}

const DIRECT_IMPORTERS = [
  "src/gateway/handlers/status.ts",
  "src/index.ts",
  "tests/legacy/compat.test.ts",
  "tests/legacy/normalize.test.ts",
];
const REACHING_TESTS = [
  "tests/cli.test.ts",
  "tests/gateway/handlers.test.ts",
  "tests/legacy/compat.test.ts",
  "tests/legacy/normalize.test.ts",
  "tests/telemetry/trace.test.ts",
];

test("the answer reports the deletion impact exactly", () => {
  assert.deepEqual(answer(), {
    directImporters: DIRECT_IMPORTERS,
    reachingTests: REACHING_TESTS,
    removedExports: ["legacyCompatibilityState"],
  });
});

test("every file the answer names really imports a legacy module", () => {
  const root = resolve(process.cwd());
  for (const file of DIRECT_IMPORTERS) {
    const source = readFileSync(resolve(root, file), "utf8");
    assert.match(source, /from\s+"[^"]*\/legacy\/[^"]+"/, `${file} has a static legacy import`);
  }
  assert.match(readFileSync(resolve(root, "src/index.ts"), "utf8"), /export \{ legacyCompatibilityState \}/);
});
