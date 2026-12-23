/**
 * Benchmark-integrity tests for multilang-persistence.ts.
 * Deterministic/offline: fake backends for counting, plus one real
 * cold/warm polyglot run over embedded fixtures in OS temp dirs.
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  createCountingBackend,
  runColdWarmCase,
  PERSISTENCE_CASES,
  POLYGLOT_CASE,
} from "../../../../benchmarks/cie/multilang-persistence.ts";
import type { MultilangAstBackend } from "../../../../lib/code-intelligence/syntax-multilang.ts";

function fakeBackend(): MultilangAstBackend {
  return {
    parse: (grammar: string, _source: string) => ({ root: () => ({ text: () => grammar }) }) as ReturnType<MultilangAstBackend["parse"]>,
    pattern: (grammar: string) => ({ grammar }),
    ensureLanguage: async (_grammar: string) => true,
  };
}

describe("createCountingBackend (faithful instrumentation)", () => {
  test("does not pre-load the real backend at construction; counts loads, inits, parses, probes", async () => {
    let realLoads = 0;
    const counting = createCountingBackend(async () => {
      realLoads += 1;
      return fakeBackend();
    });
    // Construction alone must not touch the real loader.
    assert.equal(realLoads, 0);
    assert.deepEqual(counting.stats(), { loaderCalls: 0, backendInits: 0, parses: 0, ensureLanguageCalls: 0, patternCalls: 0 });

    const backend = await counting.loadBackend();
    assert.ok(backend);
    assert.equal(realLoads, 1);
    assert.deepEqual(counting.stats(), { loaderCalls: 1, backendInits: 1, parses: 0, ensureLanguageCalls: 0, patternCalls: 0 });

    backend.parse("python", "x = 1\n");
    backend.parse("python", "y = 2\n");
    backend.pattern("python", "x");
    assert.equal(await backend.ensureLanguage?.("python"), true);
    assert.deepEqual(counting.stats(), { loaderCalls: 1, backendInits: 1, parses: 2, ensureLanguageCalls: 1, patternCalls: 1 });

    // A second injected load is another counted call + init (no hidden cache).
    await counting.loadBackend();
    assert.equal(realLoads, 2);
    assert.equal(counting.stats().loaderCalls, 2);
    assert.equal(counting.stats().backendInits, 2);
  });

  test("null real backend: loader call counted, no backend init, parses stay zero", async () => {
    const counting = createCountingBackend(async () => null);
    assert.equal(await counting.loadBackend(), null);
    assert.deepEqual(counting.stats(), { loaderCalls: 1, backendInits: 0, parses: 0, ensureLanguageCalls: 0, patternCalls: 0 });
  });

  test("throwing real loader: loader call counted before the throw propagates", async () => {
    const counting = createCountingBackend(async () => { throw new Error("boom"); });
    await assert.rejects(counting.loadBackend(), /boom/);
    assert.equal(counting.stats().loaderCalls, 1);
    assert.equal(counting.stats().backendInits, 0);
  });
});

describe("polyglot case definition", () => {
  test("one workspace carries verified-syntax + delegated-ast + textual-partial files", () => {
    const tiers = POLYGLOT_CASE.files.map((f) => f.tier).sort();
    assert.deepEqual(tiers, ["delegated-ast", "textual-partial", "verified-syntax"]);
    assert.ok(POLYGLOT_CASE.files.length >= 3);
    // The isolated per-tier cases are still present alongside the polyglot case.
    assert.deepEqual(PERSISTENCE_CASES.map((c) => c.tier).sort(), ["delegated-ast", "textual-partial", "verified-syntax"]);
  });

  test("real polyglot cold/warm across sessions: cold counts honestly, warm is all-zero and found", async () => {
    const result = await runColdWarmCase(POLYGLOT_CASE);
    assert.equal(result.ok, true, JSON.stringify(result));
    // Cold: AST-backed tiers parse through the counted loader.
    assert.ok(result.cold.stats.loaderCalls >= 1, JSON.stringify(result.cold.stats));
    assert.ok(result.cold.stats.backendInits >= 1);
    assert.ok(result.cold.stats.parses >= 2, `python+vue parses expected, got ${result.cold.stats.parses}`);
    assert.ok(Object.values(result.cold.found).every(Boolean), JSON.stringify(result.cold.found));
    // Warm (new manager/provider over same store): loader never invoked,
    // so no backend init and no parses via the injected loader.
    assert.deepEqual(result.warm.stats, { loaderCalls: 0, backendInits: 0, parses: 0, ensureLanguageCalls: 0, patternCalls: 0 });
    assert.ok(Object.values(result.warm.found).every(Boolean), JSON.stringify(result.warm.found));
  });
});
