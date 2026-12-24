/**
 * Slice 4 (T4): multi-language fact persistence helpers + corrupt-payload
 * honesty in the shared content-addressed manifest store.
 */

import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";

import { openManifestStore } from "../../../lib/code-intelligence/manifest.ts";
import {
  isPersistableMultilangFacts,
  multilangFactsKind,
  multilangGrammarTier,
  restoreMultilangSyntaxFacts,
  validateMultilangFactsPayload,
  type MultilangSyntaxFileFacts,
} from "../../../lib/code-intelligence/syntax-multilang.ts";
import { sha256Hex, makeTempTree } from "../workspace/support.ts";

function range() {
  return {
    startLine: 1, endLine: 1, startColumnUtf16: 0, endColumnUtf16: 1,
    startUtf16: 0, endUtf16: 1, startByte: 0, endByte: 1,
  };
}

function payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    path: "app.py",
    grammar: "python",
    language: "python",
    parseStatus: "ok",
    provenance: "verified-syntax",
    confidence: "verified-syntax",
    errors: [],
    truncated: false,
    limitReasons: [],
    source: { byteLength: 12, utf16Length: 12, lineCount: 1 },
    statements: [],
    declarations: [{
      name: "greet_py", kind: "function", exported: false, visibility: null,
      enclosingName: null, signature: "greet_py", text: "greet_py", range: range(),
    }],
    calls: [],
    topLevelKeys: [],
    ...overrides,
  };
}

describe("multilang grammar tiers (slice 4)", () => {
  test("tier labels cover verified-syntax, delegated-ast and textual-partial grammars", () => {
    for (const g of ["python", "rust", "go", "java", "c", "cpp", "csharp", "ruby", "lua", "bash", "json", "yaml", "php", "swift", "kotlin", "terraform"]) {
      assert.equal(multilangGrammarTier(g), "verified-syntax", g);
    }
    for (const g of ["vue", "svelte", "astro", "razor", "arkts"]) {
      assert.equal(multilangGrammarTier(g), "delegated-ast", g);
    }
    for (const g of ["xml", "properties", "liquid", "twig"]) {
      assert.equal(multilangGrammarTier(g), "textual-partial", g);
    }
  });

  test("fact kind keys facts by grammar and tier", () => {
    assert.equal(multilangFactsKind("python"), "multilang:python:verified-syntax");
    assert.equal(multilangFactsKind("vue"), "multilang:vue:delegated-ast");
    assert.equal(multilangFactsKind("xml"), "multilang:xml:textual-partial");
    assert.notEqual(multilangFactsKind("python"), multilangFactsKind("go"));
  });
});

describe("multilang fact payload validation (slice 4)", () => {
  test("accepts a well-formed verified payload and restores it onto the current path", () => {
    const restored = restoreMultilangSyntaxFacts(payload(), "python", "other/renamed.py", 12);
    assert.ok(restored);
    assert.equal(restored.path, "other/renamed.py");
    assert.equal(restored.declarations[0]?.name, "greet_py");
  });

  test("rejects corrupt/tier-mismatched/unavailable payloads instead of serving them", () => {
    assert.equal(validateMultilangFactsPayload(payload({ language: "go", grammar: "go" }), "python"), null, "wrong language");
    assert.equal(validateMultilangFactsPayload(payload({ language: "go" }), "python"), null, "language mismatch");
    assert.equal(validateMultilangFactsPayload(payload({ parseStatus: "grammar-unavailable" }), "python"), null, "cached unavailable must not be served");
    assert.equal(validateMultilangFactsPayload(payload({ evidenceTier: "textual-candidate" }), "python"), null, "textual fallback under a verified grammar");
    assert.equal(validateMultilangFactsPayload(payload({ confidence: "none" }), "python"), null, "ok with no confidence");
    assert.equal(validateMultilangFactsPayload(payload({ declarations: "nope" }), "python"), null, "non-array declarations");
    assert.equal(validateMultilangFactsPayload("not an object", "python"), null);
    assert.equal(restoreMultilangSyntaxFacts(payload(), "python", "app.py", 999), null, "byte-length mismatch");
  });

  test("deep-validates ranges and essential fact shapes: range-only declarations and bad shapes are rejected", () => {
    assert.equal(validateMultilangFactsPayload(payload({ declarations: [{ range: range() }] }), "python"), null, "declaration with only a range");
    const goodDecl = { name: "greet_py", kind: "function", exported: false, visibility: null, enclosingName: null, signature: "greet_py", text: "greet_py", range: range() };
    assert.equal(validateMultilangFactsPayload(payload({ declarations: [{ ...goodDecl, name: "" }] }), "python"), null, "empty declaration name");
    assert.equal(validateMultilangFactsPayload(payload({ declarations: [{ ...goodDecl, kind: "" }] }), "python"), null, "empty declaration kind");
    assert.equal(validateMultilangFactsPayload(payload({ declarations: [{ ...goodDecl, range: { startLine: 1, endLine: 1 } }] }), "python"), null, "range missing columns/offsets");
    assert.equal(validateMultilangFactsPayload(payload({ declarations: [{ ...goodDecl, range: { ...range(), endLine: 0 } }] }), "python"), null, "inverted line ordering");
    assert.equal(validateMultilangFactsPayload(payload({ declarations: [{ ...goodDecl, range: { ...range(), endUtf16: -1 } }] }), "python"), null, "negative offset");
    assert.equal(validateMultilangFactsPayload(payload({ calls: [{ range: range() }] }), "python"), null, "call with only a range");
    assert.equal(validateMultilangFactsPayload(payload({ statements: [{ kind: "import", text: "x", range: range() }] }), "python"), null, "statement missing bindings/specifier shape");
    assert.equal(validateMultilangFactsPayload(payload({ limitReasons: "nope" }), "python"), null, "limitReasons must be strings");
    assert.equal(validateMultilangFactsPayload(payload({
      statements: [{ kind: "import", text: "import os", range: range(), specifier: "os", bindings: [], declaredNames: [], isNamespace: false, isSideEffect: false, partial: false, targetKind: "module" }],
      calls: [{ kind: "call", calleeText: "f", calleeBaseName: "f", calleePropertyName: null, text: "f()", enclosingName: null, range: range() }],
    }), "python") !== null, true, "well-formed statement/call shapes still validate");
  });

  test("persistable: ok and extractor parser-failure persist; unavailable/textual-candidate do not", () => {
    const ok = payload() as unknown as MultilangSyntaxFileFacts;
    assert.equal(isPersistableMultilangFacts(ok), true);
    const failed = payload({
      parseStatus: "parser-failure", confidence: "none",
      errors: [{ message: "boom" }], declarations: [],
    }) as unknown as MultilangSyntaxFileFacts;
    assert.equal(isPersistableMultilangFacts(failed), true);
    const unavailable = payload({ parseStatus: "grammar-unavailable", confidence: "none" }) as unknown as MultilangSyntaxFileFacts;
    assert.equal(isPersistableMultilangFacts(unavailable), false);
    const textual = payload({ grammar: "swift", language: "swift", evidenceTier: "textual-candidate", confidence: "none" }) as unknown as MultilangSyntaxFileFacts;
    assert.equal(isPersistableMultilangFacts(textual), false);
  });
});

describe("manifest store corrupt payload (slice 4)", () => {
  test("getFact reports corrupt payload_json as invalid instead of throwing", () => {
    const tree = makeTempTree();
    const storePath = tree.path("cie.db");
    try {
      const contentHash = sha256Hex("x = 1\n");
      const opened = openManifestStore({ path: storePath });
      assert.equal(opened.status, "opened");
      if (opened.status !== "opened") return;
      assert.equal(opened.store.putFact({ contentHash, parser: "p", parserVersion: "v1", payload: { a: 1 } }).status, "stored");
      opened.store.close();

      const db = new DatabaseSync(storePath);
      db.prepare("UPDATE blob_facts SET payload_json = '{' WHERE content_hash = ?").run(contentHash);
      db.close();

      const reopened = openManifestStore({ path: storePath });
      assert.equal(reopened.status, "opened");
      if (reopened.status !== "opened") return;
      const got = reopened.store.getFact({ contentHash, parser: "p", parserVersion: "v1" });
      assert.equal(got.status, "invalid");
      if (got.status === "invalid") assert.equal(got.reason, "corrupt-payload");
      reopened.store.close();
    } finally {
      tree.cleanup();
    }
  });
});
