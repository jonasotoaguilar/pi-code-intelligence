/**
 * Packed-install WASM expectations for scripts/smoke-pack.ts (T22):
 * the tarball must carry the 12 asset grammars, the installed
 * tree-sitter-wasms dependency must provide the 6 dep-only grammars,
 * and both an asset (arkts) and a dep (swift) grammar must actually
 * load and parse.
 */

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  ASSET_WASM_GRAMMARS,
  DEP_ONLY_WASM_GRAMMARS,
  packedWasmProblems,
  verifyPackedWasmGrammars,
} from "../../../scripts/smoke-pack.ts";

const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));

describe("packed WASM expectations", () => {
  test("12 asset grammars + 6 dep-only grammars are named exactly", () => {
    assert.equal(ASSET_WASM_GRAMMARS.length, 12);
    assert.deepEqual([...DEP_ONLY_WASM_GRAMMARS].sort(), ["dart", "kotlin", "objc", "scala", "solidity", "swift"]);
  });

  test("packedWasmProblems flags a missing asset grammar in the tarball", () => {
    const packed = ASSET_WASM_GRAMMARS.map((g) => `assets/grammars/tree-sitter-${g}.wasm`);
    const deps = new Set(DEP_ONLY_WASM_GRAMMARS.map((g) => `tree-sitter-${g}.wasm`));
    assert.deepEqual(packedWasmProblems(packed, deps), []);
    const missing = packed.filter((p) => !p.endsWith("tree-sitter-arkts.wasm"));
    const problems = packedWasmProblems(missing, deps);
    assert.ok(problems.some((p) => p.includes("arkts") && p.includes("assets/grammars")), problems.join("; "));
  });

  test("packedWasmProblems flags a missing dep-only grammar install file", () => {
    const packed = ASSET_WASM_GRAMMARS.map((g) => `assets/grammars/tree-sitter-${g}.wasm`);
    const deps = new Set(DEP_ONLY_WASM_GRAMMARS.filter((g) => g !== "swift").map((g) => `tree-sitter-${g}.wasm`));
    const problems = packedWasmProblems(packed, deps);
    assert.ok(problems.some((p) => p.includes("swift") && p.includes("tree-sitter-wasms")), problems.join("; "));
  });

  test("verifyPackedWasmGrammars loads+parses one asset and one dep grammar from this install", async () => {
    assert.ok(existsSync(join(REPO_ROOT, "node_modules", "tree-sitter-wasms", "out", "tree-sitter-swift.wasm")));
    const problems = await verifyPackedWasmGrammars(REPO_ROOT);
    assert.deepEqual(problems, []);
  });
});
