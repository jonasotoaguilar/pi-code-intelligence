import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";

// Independent verifier for the Vitest deepMerge rename. It requires the new identifier at every
// expected file/occurrence, no old identifier across packages/ and test/, and deepClone's exact
// counts preserved inside the touched files.

const ROOT = resolve(process.cwd());
const OLD = "deepMerge";
const NEW = "mergeDeepObjects";
const EXPECTED: Readonly<Record<string, number>> = {
  "packages/browser/src/node/commands/screenshotMatcher/utils.ts": 2,
  "packages/utils/src/helpers.ts": 3,
  "packages/vitest/src/node/config/resolveConfig.ts": 4,
  "packages/vitest/src/node/core.ts": 2,
  "packages/vitest/src/node/plugins/testConfig.ts": 3,
  "packages/vitest/src/node/project.ts": 2,
  "packages/vitest/src/node/reporters/github-actions.ts": 2,
  "test/unit/test/utils.spec.ts": 4,
};
const DEEP_CLONE: Readonly<Record<string, number>> = {
  "packages/utils/src/helpers.ts": 1,
  "packages/vitest/src/node/config/resolveConfig.ts": 2,
  "packages/vitest/src/node/core.ts": 2,
  "test/unit/test/utils.spec.ts": 16,
};

const SKIPPED_DIRECTORIES = new Set([".git", "node_modules", "dist", ".codegraph", ".pilot-verify"]);
const EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];

function sourceFiles(): string[] {
  const files: string[] = [];
  const walk = (directory: string, relative: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const next = relative.length === 0 ? entry.name : `${relative}/${entry.name}`;
      if (entry.isDirectory()) {
        if (SKIPPED_DIRECTORIES.has(entry.name)) {
          continue;
        }
        walk(join(directory, entry.name), next);
        continue;
      }
      if (entry.isFile() && EXTENSIONS.some((extension) => entry.name.endsWith(extension))) {
        files.push(next);
      }
    }
  };
  for (const prefix of ["packages", "test"]) {
    walk(join(ROOT, prefix), prefix);
  }
  return files.sort();
}

function read(relativePath: string): string {
  return readFileSync(join(ROOT, relativePath), "utf8");
}

function count(source: string, token: string): number {
  return [...source.matchAll(new RegExp(`\\b${token}\\b`, "g"))].length;
}

test("no old deepMerge binding remains in packages/ or test/", () => {
  const oldFiles = sourceFiles().filter((file) => count(read(file), OLD) > 0);
  assert.deepEqual(oldFiles, [], `no ${OLD} occurrence may remain`);
});

test("every required file uses the new name the expected number of times", () => {
  for (const [file, expected] of Object.entries(EXPECTED)) {
    const source = read(file);
    assert.equal(count(source, NEW), expected, `${file} must use ${NEW} ${String(expected)} times`);
    assert.equal(count(source, OLD), 0, `${file} must not retain ${OLD}`);
  }
  const newFiles = sourceFiles().filter((file) => count(read(file), NEW) > 0);
  assert.deepEqual(newFiles, Object.keys(EXPECTED).sort(), "the new name appears only in required files");
});

test("similar identifiers such as deepClone keep their exact occurrence counts", () => {
  for (const [file, expected] of Object.entries(EXPECTED)) {
    const source = read(file);
    assert.equal(
      count(source, "deepClone"),
      DEEP_CLONE[file] ?? 0,
      `${file} must preserve its deepClone occurrences`,
    );
  }
});
