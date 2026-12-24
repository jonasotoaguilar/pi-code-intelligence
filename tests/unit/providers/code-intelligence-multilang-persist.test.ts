/**
 * Slice 4 (T4): provider-level persistence of multi-language syntax facts in
 * the shared content-addressed store — cold parse vs warm reuse across
 * sessions/worktrees, honest parser-failure/grammar-unavailable outcomes,
 * corrupt-fact fallback, and bounded-payload honesty. JS/TS paths unchanged.
 */

import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { describe, test } from "node:test";

import type { EvidenceOutcome } from "../../../contracts/evidence.ts";
import { createCieIndexManager, CIE_MULTILANG_FACTS_PARSER, CIE_MULTILANG_FACTS_PARSER_VERSION } from "../../../lib/code-intelligence/indexer.ts";
import { openManifestStore } from "../../../lib/code-intelligence/manifest.ts";
import { createCodeIntelligenceProvider } from "../../../lib/providers/code-intelligence.ts";
import {
  loadDefaultMultilangBackend,
  multilangFactsKind,
  type MultilangAstBackend,
} from "../../../lib/code-intelligence/syntax-multilang.ts";
import { contextFor, makeTempTree, sha256Hex, type TempTree } from "../workspace/support.ts";

const PY = "def greet_py(name):\n    return name\n";
const VUE = `<script lang="ts">\nexport function greetVue(): string { return "hi"; }\n</script>\n<template><div /></template>\n`;
const XML = `<root>\n  <item id="greetXml" />\n</root>\n`;
const TS = `export function greetTs(): string { return "hi"; }\n`;

function polyglotTree(): TempTree {
  const tree = makeTempTree();
  tree.write("greet.py", PY);
  tree.write("Comp.vue", VUE);
  tree.write("data.xml", XML);
  tree.write("display.ts", TS);
  tree.write("package.json", JSON.stringify({ name: "polyglot" }));
  return tree;
}

function valued(outcome: EvidenceOutcome): Extract<EvidenceOutcome, { value: unknown }> {
  assert.ok("value" in outcome, `expected valued outcome, got ${outcome.status}: ${JSON.stringify(outcome).slice(0, 400)}`);
  return outcome as Extract<EvidenceOutcome, { value: unknown }>;
}

function itemsOf(outcome: EvidenceOutcome): readonly Record<string, unknown>[] {
  return (valued(outcome).value as { items: readonly Record<string, unknown>[] }).items;
}

function limitsOf(outcome: EvidenceOutcome): readonly string[] {
  const value = outcome as { limits?: readonly string[]; value?: { limits?: readonly string[] } };
  return value.limits ?? value.value?.limits ?? [];
}

interface CountingBackend {
  readonly loadBackend: () => Promise<MultilangAstBackend | null>;
  readonly stats: () => { loaderCalls: number; parses: number };
}

async function countingMultilangBackend(): Promise<CountingBackend> {
  const inner = await loadDefaultMultilangBackend();
  assert.ok(inner, "optional @ast-grep/napi backend expected in this environment");
  let loaderCalls = 0;
  let parses = 0;
  return {
    stats: () => ({ loaderCalls, parses }),
    loadBackend: async () => {
      loaderCalls += 1;
      return {
        parse(grammar: string, source: string) {
          parses += 1;
          return inner.parse(grammar, source);
        },
        pattern: (grammar: string, source: string) => inner.pattern(grammar, source),
        ...(inner.ensureLanguage !== undefined
          ? { ensureLanguage: (g: string) => inner.ensureLanguage!(g) }
          : {}),
      };
    },
  };
}

describe("slice 4: multilang fact persistence across sessions (polyglot)", () => {
  test("cold parse stores facts per tier; warm second session/worktree reuses without reparsing", async () => {
    const tree = polyglotTree();
    const storeTree = makeTempTree();
    const storePath = join(storeTree.root, "cie.db");
    try {
      // Cold build: parse once, store under content hash + parser + tier kind.
      const cold = await countingMultilangBackend();
      const manager1 = createCieIndexManager({ storePath });
      const provider1 = createCodeIntelligenceProvider({ indexManager: manager1, loadMultilangBackend: cold.loadBackend });
      try {
        const ctx = contextFor(tree.root);
        assert.equal((await provider1.search(ctx, { term: "greet_py" })).status, "ok");
        assert.ok(cold.stats().parses >= 1, `cold build parses, got ${JSON.stringify(cold.stats())}`);
        const vue = itemsOf(await provider1.search(ctx, { term: "greetVue" }));
        assert.ok(vue.some((i) => i["name"] === "greetVue"), JSON.stringify(vue));
        const xml = itemsOf(await provider1.search(ctx, { term: "greetXml" }));
        assert.ok(xml.some((i) => i["name"] === "greetXml"), JSON.stringify(xml));
        const ts = itemsOf(await provider1.search(ctx, { term: "greetTs" }));
        assert.ok(ts.some((i) => i["name"] === "greetTs"), JSON.stringify(ts));
      } finally {
        await provider1.close();
        await manager1.close();
      }

      // Stored facts carry language/tier metadata under tier-specific kinds.
      const opened = openManifestStore({ path: storePath });
      assert.equal(opened.status, "opened");
      if (opened.status !== "opened") return;
      const cases: readonly (readonly [string, string, string])[] = [
        [PY, "python", "multilang:python:verified-syntax"],
        [VUE, "vue", "multilang:vue:delegated-ast"],
        [XML, "xml", "multilang:xml:textual-partial"],
      ];
      for (const [content, grammar, kind] of cases) {
        assert.equal(multilangFactsKind(grammar), kind);
        const got = opened.store.getFact({
          contentHash: sha256Hex(content),
          parser: CIE_MULTILANG_FACTS_PARSER,
          parserVersion: CIE_MULTILANG_FACTS_PARSER_VERSION,
          kind,
        });
        assert.equal(got.status, "found", `${grammar} facts stored under ${kind}`);
        if (got.status === "found") {
          const payload = got.fact.payload as { language?: unknown; parseStatus?: unknown };
          assert.equal(payload.language, grammar);
          assert.equal(payload.parseStatus, "ok");
        }
      }
      opened.store.close();

      // Warm build, new session (new manager + provider): zero multilang
      // parses and the backend loader is never even invoked.
      const warm = await countingMultilangBackend();
      const manager2 = createCieIndexManager({ storePath });
      const provider2 = createCodeIntelligenceProvider({ indexManager: manager2, loadMultilangBackend: warm.loadBackend });
      try {
        const ctx = contextFor(tree.root);
        assert.equal((await provider2.search(ctx, { term: "greet_py" })).status, "ok");
        assert.equal((await provider2.search(ctx, { term: "greetVue" })).status, "ok");
        assert.deepEqual(warm.stats(), { loaderCalls: 0, parses: 0 });
      } finally {
        await provider2.close();
        await manager2.close();
      }

      // Warm build, different worktree + different relative path, same bytes.
      const tree2 = makeTempTree();
      try {
        tree2.write("renamed.py", PY);
        tree2.write("package.json", JSON.stringify({ name: "polyglot2" }));
        const warm2 = await countingMultilangBackend();
        const manager3 = createCieIndexManager({ storePath });
        const provider3 = createCodeIntelligenceProvider({ indexManager: manager3, loadMultilangBackend: warm2.loadBackend });
        try {
          const found = await provider3.search(contextFor(tree2.root), { term: "greet_py" });
          assert.equal(found.status, "ok");
          const item = itemsOf(found).find((i) => i["name"] === "greet_py");
          assert.ok(item, JSON.stringify(itemsOf(found)));
          const refs = item["refs"] as readonly Record<string, unknown>[];
          assert.equal(refs[0]?.["relativePath"], "renamed.py");
          assert.equal(refs[0]?.["contentHash"], sha256Hex(PY));
          assert.equal(warm2.stats().parses, 0, "cross-worktree reuse without reparse");
        } finally {
          await provider3.close();
          await manager3.close();
        }
      } finally {
        tree2.cleanup();
      }
    } finally {
      tree.cleanup();
      storeTree.cleanup();
    }
  });

  test("parser-failure facts persist as parser-failure and are never served as ok on warm builds", async () => {
    const tree = makeTempTree();
    const storeTree = makeTempTree();
    const storePath = join(storeTree.root, "cie.db");
    try {
      tree.write("greet.py", PY);
      tree.write("broken.py", "x = (\n");
      tree.write("package.json", JSON.stringify({ name: "broken-polyglot" }));

      const cold = await countingMultilangBackend();
      const manager1 = createCieIndexManager({ storePath });
      const provider1 = createCodeIntelligenceProvider({ indexManager: manager1, loadMultilangBackend: cold.loadBackend });
      try {
        const found = await provider1.search(contextFor(tree.root), { term: "greet_py" });
        assert.equal(found.status, "partial");
        assert.ok(limitsOf(found).some((l) => l.includes("multilang-parser-failure:broken.py")), JSON.stringify(limitsOf(found)));
        assert.ok(itemsOf(found).some((i) => i["name"] === "greet_py"));
      } finally {
        await provider1.close();
        await manager1.close();
      }

      const warm = await countingMultilangBackend();
      const manager2 = createCieIndexManager({ storePath });
      const provider2 = createCodeIntelligenceProvider({ indexManager: manager2, loadMultilangBackend: warm.loadBackend });
      try {
        const found = await provider2.search(contextFor(tree.root), { term: "greet_py" });
        assert.equal(found.status, "partial", "warm parser-failure must not become ok");
        assert.ok(limitsOf(found).some((l) => l.includes("multilang-parser-failure:broken.py")), JSON.stringify(limitsOf(found)));
        assert.equal(warm.stats().parses, 0, "warm build reuses stored facts incl. the failure");
      } finally {
        await provider2.close();
        await manager2.close();
      }
    } finally {
      tree.cleanup();
      storeTree.cleanup();
    }
  });

  test("grammar-unavailable is never cached as a fact: a later working backend parses and answers ok", async () => {
    const tree = makeTempTree();
    const storeTree = makeTempTree();
    const storePath = join(storeTree.root, "cie.db");
    try {
      tree.write("greet.py", PY);
      tree.write("package.json", JSON.stringify({ name: "no-backend" }));

      const manager1 = createCieIndexManager({ storePath });
      const provider1 = createCodeIntelligenceProvider({
        indexManager: manager1,
        loadMultilangBackend: async () => null,
      });
      try {
        const found = await provider1.search(contextFor(tree.root), { term: "greet_py" });
        assert.equal(found.status, "partial");
        assert.equal(itemsOf(found).length, 0);
        assert.ok(limitsOf(found).some((l) => l.includes("multilang-grammar-unavailable")), JSON.stringify(limitsOf(found)));
      } finally {
        await provider1.close();
        await manager1.close();
      }

      const working = await countingMultilangBackend();
      const manager2 = createCieIndexManager({ storePath });
      const provider2 = createCodeIntelligenceProvider({ indexManager: manager2, loadMultilangBackend: working.loadBackend });
      try {
        const found = await provider2.search(contextFor(tree.root), { term: "greet_py" });
        assert.equal(found.status, "ok", "grammar-unavailable cold build must not poison the store");
        assert.ok(working.stats().parses >= 1);
      } finally {
        await provider2.close();
        await manager2.close();
      }
    } finally {
      tree.cleanup();
      storeTree.cleanup();
    }
  });

  test("corrupt/wrong-tier stored facts fall back to a reparse, are named, and are overwritten", async () => {
    const tree = makeTempTree();
    const storeTree = makeTempTree();
    const storePath = join(storeTree.root, "cie.db");
    try {
      tree.write("greet.py", PY);
      tree.write("package.json", JSON.stringify({ name: "corrupt" }));

      // Seed a wrong-language payload under the python key, then (second
      // round) corrupt the JSON itself.
      const seed = openManifestStore({ path: storePath });
      assert.equal(seed.status, "opened");
      if (seed.status !== "opened") return;
      const range = {
        startLine: 1, endLine: 1, startColumnUtf16: 0, endColumnUtf16: 1,
        startUtf16: 0, endUtf16: 1, startByte: 0, endByte: 1,
      };
      const wrongTier = seed.store.putFact({
        contentHash: sha256Hex(PY),
        parser: CIE_MULTILANG_FACTS_PARSER,
        parserVersion: CIE_MULTILANG_FACTS_PARSER_VERSION,
        kind: multilangFactsKind("python"),
        payload: {
          path: "greet.py", grammar: "go", language: "go", parseStatus: "ok",
          provenance: "verified-syntax", confidence: "verified-syntax",
          errors: [], truncated: false, limitReasons: [],
          source: { byteLength: Buffer.byteLength(PY), utf16Length: PY.length, lineCount: 2 },
          statements: [], declarations: [], calls: [], topLevelKeys: [],
          range,
        },
      });
      assert.equal(wrongTier.status, "stored");
      seed.store.close();

      const cold = await countingMultilangBackend();
      const manager1 = createCieIndexManager({ storePath });
      const provider1 = createCodeIntelligenceProvider({ indexManager: manager1, loadMultilangBackend: cold.loadBackend });
      try {
        const found = await provider1.search(contextFor(tree.root), { term: "greet_py" });
        assert.ok(itemsOf(found).some((i) => i["name"] === "greet_py"), "reparse recovers correct facts");
        assert.ok(cold.stats().parses >= 1, "corrupt facts are not served; the file is reparsed");
        assert.ok(limitsOf(found).some((l) => l.includes("multilang-fact-unusable:greet.py")), JSON.stringify(limitsOf(found)));
      } finally {
        await provider1.close();
        await manager1.close();
      }

      // Warm again: the overwritten fact serves cleanly with no reparse.
      const warm = await countingMultilangBackend();
      const manager2 = createCieIndexManager({ storePath });
      const provider2 = createCodeIntelligenceProvider({ indexManager: manager2, loadMultilangBackend: warm.loadBackend });
      try {
        const found = await provider2.search(contextFor(tree.root), { term: "greet_py" });
        assert.equal(found.status, "ok");
        assert.equal(warm.stats().parses, 0);
      } finally {
        await provider2.close();
        await manager2.close();
      }

      // Corrupt the stored JSON payload itself; the next build must fall
      // back to a reparse instead of throwing or serving garbage.
      const db = new DatabaseSync(storePath);
      db.prepare("UPDATE blob_facts SET payload_json = '{' WHERE parser = ?").run(CIE_MULTILANG_FACTS_PARSER);
      db.close();

      const repair = await countingMultilangBackend();
      const manager3 = createCieIndexManager({ storePath });
      const provider3 = createCodeIntelligenceProvider({ indexManager: manager3, loadMultilangBackend: repair.loadBackend });
      try {
        const found = await provider3.search(contextFor(tree.root), { term: "greet_py" });
        assert.ok(itemsOf(found).some((i) => i["name"] === "greet_py"), "corrupt JSON falls back to reparse");
        assert.ok(repair.stats().parses >= 1);
        assert.ok(limitsOf(found).some((l) => l.includes("multilang-fact-unusable:greet.py")), JSON.stringify(limitsOf(found)));
      } finally {
        await provider3.close();
        await manager3.close();
      }
    } finally {
      tree.cleanup();
      storeTree.cleanup();
    }
  });

  test("stored fact with a range-only declaration is named unusable, reparsed and overwritten (never backend-failure)", async () => {
    const tree = makeTempTree();
    const storeTree = makeTempTree();
    const storePath = join(storeTree.root, "cie.db");
    try {
      tree.write("greet.py", PY);
      tree.write("package.json", JSON.stringify({ name: "malformed-decl" }));
      const range = {
        startLine: 1, endLine: 1, startColumnUtf16: 0, endColumnUtf16: 1,
        startUtf16: 0, endUtf16: 1, startByte: 0, endByte: 1,
      };
      const seed = openManifestStore({ path: storePath });
      assert.equal(seed.status, "opened");
      if (seed.status !== "opened") return;
      assert.equal(seed.store.putFact({
        contentHash: sha256Hex(PY),
        parser: CIE_MULTILANG_FACTS_PARSER,
        parserVersion: CIE_MULTILANG_FACTS_PARSER_VERSION,
        kind: multilangFactsKind("python"),
        payload: {
          path: "greet.py", grammar: "python", language: "python", parseStatus: "ok",
          provenance: "verified-syntax", confidence: "verified-syntax",
          errors: [], truncated: false, limitReasons: [],
          source: { byteLength: Buffer.byteLength(PY), utf16Length: PY.length, lineCount: 2 },
          statements: [], declarations: [{ range }], calls: [], topLevelKeys: [],
        },
      }).status, "stored");
      seed.store.close();

      const cold = await countingMultilangBackend();
      const manager1 = createCieIndexManager({ storePath });
      const provider1 = createCodeIntelligenceProvider({ indexManager: manager1, loadMultilangBackend: cold.loadBackend });
      try {
        const found = await provider1.search(contextFor(tree.root), { term: "greet_py" });
        assert.notEqual(found.status, "failed", JSON.stringify(found.status));
        assert.ok(itemsOf(found).some((i) => i["name"] === "greet_py"), "reparse recovers the symbol despite the bad row");
        assert.ok(limitsOf(found).some((l) => l.includes("multilang-fact-unusable:greet.py")), JSON.stringify(limitsOf(found)));
        assert.ok(cold.stats().parses >= 1, "bad row is reparsed, not served");
      } finally {
        await provider1.close();
        await manager1.close();
      }
      const warm = await countingMultilangBackend();
      const manager2 = createCieIndexManager({ storePath });
      const provider2 = createCodeIntelligenceProvider({ indexManager: manager2, loadMultilangBackend: warm.loadBackend });
      try {
        const found = await provider2.search(contextFor(tree.root), { term: "greet_py" });
        assert.equal(found.status, "ok", "overwritten fact serves cleanly on warm build");
        assert.deepEqual(warm.stats(), { loaderCalls: 0, parses: 0 });
      } finally {
        await provider2.close();
        await manager2.close();
      }
    } finally {
      tree.cleanup();
      storeTree.cleanup();
    }
  });

  test("per-language cold/warm evidence: verified-syntax, delegated-ast and textual-partial tiers parse once, reuse warm", async () => {
    const cases = [
      { file: "greet.py", content: PY, term: "greet_py", kind: "multilang:python:verified-syntax" },
      { file: "Comp.vue", content: VUE, term: "greetVue", kind: "multilang:vue:delegated-ast" },
      { file: "data.xml", content: XML, term: "greetXml", kind: "multilang:xml:textual-partial" },
    ];
    for (const c of cases) {
      const tree = makeTempTree();
      const storeTree = makeTempTree();
      const storePath = join(storeTree.root, "cie.db");
      try {
        tree.write(c.file, c.content);
        tree.write("package.json", JSON.stringify({ name: "tier-evidence" }));
        const cold = await countingMultilangBackend();
        const m1 = createCieIndexManager({ storePath });
        const p1 = createCodeIntelligenceProvider({ indexManager: m1, loadMultilangBackend: cold.loadBackend });
        try {
          const found = await p1.search(contextFor(tree.root), { term: c.term });
          assert.equal(found.status, "ok", `${c.file} cold: ${JSON.stringify(found.status)}`);
          assert.ok(itemsOf(found).some((i) => i["name"] === c.term), `${c.file} cold finds ${c.term}`);
        } finally { await p1.close(); await m1.close(); }
        const opened = openManifestStore({ path: storePath });
        assert.equal(opened.status, "opened");
        if (opened.status !== "opened") return;
        assert.equal(opened.store.getFact({ contentHash: sha256Hex(c.content), parser: CIE_MULTILANG_FACTS_PARSER, parserVersion: CIE_MULTILANG_FACTS_PARSER_VERSION, kind: c.kind }).status, "found", `${c.file} stored under ${c.kind}`);
        opened.store.close();
        const warm = await countingMultilangBackend();
        const m2 = createCieIndexManager({ storePath });
        const p2 = createCodeIntelligenceProvider({ indexManager: m2, loadMultilangBackend: warm.loadBackend });
        try {
          const found = await p2.search(contextFor(tree.root), { term: c.term });
          assert.equal(found.status, "ok", `${c.file} warm`);
          assert.deepEqual(warm.stats(), { loaderCalls: 0, parses: 0 }, `${c.file} warm reuses stored facts without backend load/parse`);
        } finally { await p2.close(); await m2.close(); }
      } finally {
        tree.cleanup();
        storeTree.cleanup();
      }
    }
  });

  test("oversized fact payloads are honestly not cached (named limit, reparse next build, never a crash)", async () => {
    const tree = makeTempTree();
    const storeTree = makeTempTree();
    const storePath = join(storeTree.root, "cie.db");
    try {
      tree.write("greet.py", PY);
      tree.write("package.json", JSON.stringify({ name: "tiny-payload" }));

      const cold = await countingMultilangBackend();
      const manager1 = createCieIndexManager({ storePath, maxPayloadBytes: 128 });
      const provider1 = createCodeIntelligenceProvider({ indexManager: manager1, loadMultilangBackend: cold.loadBackend });
      try {
        const found = await provider1.search(contextFor(tree.root), { term: "greet_py" });
        assert.ok(itemsOf(found).some((i) => i["name"] === "greet_py"), "in-memory facts still answer");
        assert.ok(
          limitsOf(found).some((l) => l.includes("multilang-fact-not-cached:greet.py:payload-too-large")),
          JSON.stringify(limitsOf(found)),
        );
      } finally {
        await provider1.close();
        await manager1.close();
      }

      const warm = await countingMultilangBackend();
      const manager2 = createCieIndexManager({ storePath, maxPayloadBytes: 128 });
      const provider2 = createCodeIntelligenceProvider({ indexManager: manager2, loadMultilangBackend: warm.loadBackend });
      try {
        const found = await provider2.search(contextFor(tree.root), { term: "greet_py" });
        assert.ok(itemsOf(found).some((i) => i["name"] === "greet_py"));
        assert.ok(warm.stats().parses >= 1, "not-cached facts are reparsed, honestly");
      } finally {
        await provider2.close();
        await manager2.close();
      }
    } finally {
      tree.cleanup();
      storeTree.cleanup();
    }
  });
});
