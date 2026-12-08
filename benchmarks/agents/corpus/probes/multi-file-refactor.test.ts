import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { estimatePlanCost } from "../src/pipeline/plan.ts";

const SKIPPED_DIRECTORIES = new Set([".git", ".pilot-verify", "node_modules"]);

function sourceFiles(directory: string, prefix = ""): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const next = prefix.length === 0 ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      if (SKIPPED_DIRECTORIES.has(entry.name)) {
        continue;
      }
      files.push(...sourceFiles(join(directory, entry.name), next));
      continue;
    }
    if (entry.isFile() && entry.name.endsWith(".ts")) {
      files.push(next);
    }
  }
  return files.sort();
}

test("the renamed function keeps its behaviour", () => {
  assert.equal(estimatePlanCost({ stageCount: 3, retries: 0 }), 3);
  assert.equal(estimatePlanCost({ stageCount: 2, retries: 4 }), 6);
});

test("the old name is gone from the repository", () => {
  const root = resolve(process.cwd());
  const offenders = sourceFiles(root).filter((file) =>
    readFileSync(join(root, file), "utf8").includes("estimateCost"),
  );
  assert.deepEqual(offenders, []);
});

test("every caller uses the new name", () => {
  const root = resolve(process.cwd());
  const expected = [
    "src/index.ts",
    "src/pipeline/plan.ts",
    "src/telemetry/metrics.ts",
    "tests/pipeline/plan.test.ts",
  ];
  const found = sourceFiles(root).filter((file) =>
    readFileSync(join(root, file), "utf8").includes("estimatePlanCost"),
  );
  assert.deepEqual(found, expected);
});
