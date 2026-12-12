import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

/**
 * Independent verifier for the held-out impact task. The lists were read from the fixture's
 * import graph; the probe also checks that each named barrel importer really imports the name
 * from the barrel, so a guess that matches the list shape still fails when the files disagree.
 */

function answer(): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(process.cwd(), "answer.json"), "utf8")) as Record<string, unknown>;
}

test("the answer reports who loses the barrel export and what then fails", () => {
  assert.deepEqual(answer(), {
    barrelImporters: ["src/telemetry/trace.ts"],
    directImporters: ["src/pipeline/registry.ts", "tests/pipeline/stages.test.ts"],
    failingTests: ["tests/cli.test.ts", "tests/telemetry/trace.test.ts"],
  });
});

test("the named module really imports the name from the barrel", () => {
  const root = resolve(process.cwd());
  const barrelImporters = answer()["barrelImporters"] as string[];
  assert.equal(barrelImporters.length, 1);
  const source = readFileSync(resolve(root, barrelImporters[0] as string), "utf8");
  assert.match(source, /import \{ skippedEventName \} from "\.\.\/index\.ts"/);
  assert.match(readFileSync(resolve(root, "src/index.ts"), "utf8"), /skippedEventName.*from "\.\/pipeline\/stages\.ts"/);
});
