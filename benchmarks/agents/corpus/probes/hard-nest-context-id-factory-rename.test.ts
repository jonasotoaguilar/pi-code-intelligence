import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";

// Independent verifier for the Nest class rename. It requires the new identifier at every expected
// occurrence under packages/, no old identifier under packages/, and the twelve integration specs to
// keep the old name untouched.

const ROOT = resolve(process.cwd());
const OLD = "ContextIdFactory";
const NEW = "ScopeIdRegistry";
const EXPECTED: Readonly<Record<string, number>> = {
  "packages/core/helpers/context-id-factory.ts": 3,
  "packages/core/middleware/middleware-module.ts": 2,
  "packages/core/router/router-explorer.ts": 2,
  "packages/core/test/nest-application-context.spec.ts": 8,
  "packages/microservices/listeners-controller.ts": 2,
  "packages/websockets/web-sockets-controller.ts": 2,
};
const DECOYS = [
  "integration/injector/e2e/optional-failing-dependency.spec.ts",
  "integration/injector/e2e/request-scope-bubbling.spec.ts",
  "integration/injector/e2e/request-scoped-forward-ref.spec.ts",
  "integration/scopes/e2e/class-provider-hosts.spec.ts",
  "integration/scopes/e2e/durable-circular-dependency.spec.ts",
  "integration/scopes/e2e/durable-cross-module-forward-ref.spec.ts",
  "integration/scopes/e2e/durable-forward-ref.spec.ts",
  "integration/scopes/e2e/durable-providers.spec.ts",
  "integration/scopes/e2e/durable-request-payload.spec.ts",
  "integration/scopes/e2e/durable-transient.spec.ts",
  "integration/scopes/e2e/existing-transient-provider.spec.ts",
  "integration/websockets/e2e/scoped-disconnect-context.spec.ts",
] as const;

const SKIPPED_DIRECTORIES = new Set([".git", "node_modules", "dist", ".codegraph", ".pilot-verify"]);
const EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];

function sourceFiles(prefix: string): string[] {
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
  walk(join(ROOT, prefix), prefix);
  return files.sort();
}

function read(relativePath: string): string {
  return readFileSync(join(ROOT, relativePath), "utf8");
}

function count(source: string, token: string): number {
  return [...source.matchAll(new RegExp(`\\b${token}\\b`, "g"))].length;
}

test("every required packages file uses the new name and the old binding is gone", () => {
  for (const [file, expected] of Object.entries(EXPECTED)) {
    const source = read(file);
    assert.equal(count(source, NEW), expected, `${file} must use ${NEW} ${String(expected)} times`);
    assert.equal(count(source, OLD), 0, `${file} must not retain ${OLD}`);
  }
  const oldFiles = sourceFiles("packages").filter((file) => count(read(file), OLD) > 0);
  assert.deepEqual(oldFiles, [], `no ${OLD} occurrence may remain under packages/`);
  const newFiles = sourceFiles("packages").filter((file) => count(read(file), NEW) > 0);
  assert.deepEqual(newFiles, Object.keys(EXPECTED).sort(), "the new name appears only in required files");
});

test("the integration decoy specs keep the old name and never get the new one", () => {
  for (const file of DECOYS) {
    const source = read(file);
    assert.ok(count(source, OLD) > 0, `${file} must keep its ${OLD} references untouched`);
    assert.equal(count(source, NEW), 0, `${file} must not receive the new name`);
  }
});
