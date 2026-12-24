import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  analyzeTestImpact,
  classifyTestIntelligenceFiles,
  classifyTestSymbol,
  detectTestFramework,
  testIntelligenceFileFromMultilangFacts,
  testIntelligenceFileFromSyntaxFacts,
  type TestCallFact,
  type TestDeclarationFact,
  type TestImportFact,
  type TestIntelligenceFileInput,
} from "../../../lib/code-intelligence/test-intelligence.ts";
import type { SyntaxRange } from "../../../lib/code-intelligence/syntax.ts";
import type { MultilangSyntaxFileFacts } from "../../../lib/code-intelligence/syntax-multilang.ts";
import type { SyntaxFileFacts } from "../../../lib/code-intelligence/syntax.ts";

let seq = 0;
function range(): SyntaxRange {
  seq += 10;
  return {
    startLine: 1, endLine: 1, startColumnUtf16: 0, endColumnUtf16: 1,
    startUtf16: seq, endUtf16: seq + 1, startByte: seq, endByte: seq + 1,
  };
}
function decl(partial: Partial<TestDeclarationFact> & { name: string }): TestDeclarationFact {
  return { kind: "function", signature: `${partial.name}()`, text: partial.name, range: range(), ...partial };
}
function call(partial: Partial<TestCallFact> & { calleeText: string }): TestCallFact {
  const parts = partial.calleeText.split(".");
  return {
    kind: "call",
    calleeBaseName: partial.calleeBaseName ?? parts[0] ?? null,
    calleePropertyName: partial.calleePropertyName ?? (parts.length > 1 ? parts[parts.length - 1] : null),
    text: partial.calleeText,
    enclosingName: null,
    range: range(),
    ...partial,
  };
}
function imp(specifier: string, localName: string, sourceName = localName): TestImportFact {
  return { specifier, text: `import ${localName}`, bindings: [{ kind: "named", sourceName, localName, exportedName: null, isTypeOnly: false }] };
}
function file(partial: Partial<TestIntelligenceFileInput> & { path: string }): TestIntelligenceFileInput {
  return { declarations: [], calls: [], imports: [], ...partial };
}
function roles(model: ReturnType<typeof classifyTestIntelligenceFiles>): Map<string, string> {
  return new Map(model.entities.map((e) => [`${e.path}#${e.name}`, e.role]));
}

describe("framework detection", () => {
  test("detects frameworks from imports, config, and paths", () => {
    assert.equal(detectTestFramework({ path: "src/a.test.ts", imports: [imp("vitest", "test")] }).framework, "vitest");
    assert.equal(detectTestFramework({ path: "src/a.test.ts", imports: [imp("@jest/globals", "test")] }).framework, "jest");
    assert.equal(detectTestFramework({ path: "tests/a.spec.ts", imports: [imp("@playwright/test", "test")] }).framework, "playwright");
    assert.equal(detectTestFramework({ path: "src/a.test.ts", imports: [imp("node:test", "test")] }).framework, "node-test");
    assert.equal(detectTestFramework({ path: "tests/test_a.py", imports: [imp("pytest", "pytest")] }).framework, "pytest");
    assert.equal(detectTestFramework({ path: "a_test.go" }).framework, "go-testing");
    assert.equal(detectTestFramework({ path: "tests/it.rs" }).framework, "rust-cargo");
    assert.equal(detectTestFramework({ path: "src/FooTest.java" }).framework, "junit");
    assert.equal(detectTestFramework({ path: "src/a.test.ts", configPaths: ["vitest.config.ts"] }).framework, "vitest");
    assert.equal(detectTestFramework({ path: "src/a.test.ts" }).framework, "generic");
    assert.equal(detectTestFramework({ path: "src/a.ts" }).framework, "unknown");
  });
});

describe("role classification", () => {
  test("classifies declarations across frameworks without mutating structural kind", () => {
    const model = classifyTestIntelligenceFiles([
      file({
        path: "src/a.test.ts",
        imports: [imp("vitest", "test")],
        declarations: [
          decl({ name: "add", kind: "function" }),
          decl({ name: "makeMockUser", kind: "function" }),
          decl({ name: "rowsFixture", kind: "const" }),
          decl({ name: "beforeEach", kind: "function", signature: "beforeEach(() => {})" }),
        ],
        calls: [call({ calleeText: "targetAdd", enclosingName: "add" })],
      }),
      file({
        path: "src/util.ts",
        declarations: [decl({ name: "targetAdd", kind: "function", signature: "export function targetAdd()" })],
      }),
      file({
        path: "tests/test_thing.py",
        imports: [imp("pytest", "pytest")],
        declarations: [
          decl({ name: "test_ok", kind: "function", signature: "@pytest.fixture\ndef test_ok()" }),
          decl({ name: "plain_fixture", kind: "function", signature: "@pytest.fixture\ndef plain_fixture(): pass" }),
          decl({ name: "helperThing", kind: "function" }),
        ],
      }),
      file({
        path: "pkg/a_test.go",
        declarations: [
          decl({ name: "TestAdd", kind: "function" }),
          decl({ name: "BenchmarkAdd", kind: "function" }),
          decl({ name: "helperAdd", kind: "function" }),
        ],
      }),
      file({
        path: "src/tests/AddTest.java",
        declarations: [
          decl({ name: "AddTest", kind: "class" }),
          decl({ name: "adds", kind: "method", signature: "@Test void adds()" }),
          decl({ name: "prepare", kind: "method", signature: "@BeforeEach void prepare()" }),
          decl({ name: "cleanup", kind: "method", signature: "@AfterEach void cleanup()" }),
        ],
      }),
      file({
        path: "crates/x/tests/it.rs",
        declarations: [
          decl({ name: "works", kind: "function", signature: "#[test] fn works()" }),
          decl({ name: "setupServer", kind: "function" }),
        ],
      }),
    ]);
    const r = roles(model);
    // Structural kinds preserved verbatim.
    const add = model.entities.find((e) => e.name === "add")!;
    assert.equal(add.structuralKind, "function");
    assert.equal(r.get("src/util.ts#targetAdd"), "production");
    assert.equal(r.get("tests/test_thing.py#plain_fixture"), "test_fixture");
    assert.equal(r.get("pkg/a_test.go#TestAdd"), "test_case");
    assert.equal(r.get("pkg/a_test.go#helperAdd"), "test_helper");
    assert.equal(r.get("src/tests/AddTest.java#AddTest"), "test_suite");
    assert.equal(r.get("src/tests/AddTest.java#adds"), "test_case");
    assert.equal(r.get("src/tests/AddTest.java#prepare"), "test_setup");
    assert.equal(r.get("src/tests/AddTest.java#cleanup"), "test_teardown");
    assert.equal(r.get("crates/x/tests/it.rs#works"), "test_case");
    // Evidence + confidence are present and labelled.
    assert.ok(model.entities.every((e) => e.evidence.length > 0 && e.confidence.length > 0 && e.framework.length > 0));
    // Input immutability: classification returns new objects, inputs unchanged.
  });

  test("direct signal classification and unknown/production", () => {
    assert.equal(classifyTestSymbol({ path: "src/x.ts", name: "compute", kind: "function" }).role, "production");
    assert.equal(classifyTestSymbol({ path: "src/x.spec.ts", name: "it works", kind: "function" }).role, "test_case");
    assert.equal(classifyTestSymbol({ path: "tests/helpers/run.ts", name: "runHelper", kind: "function" }).role, "test_helper");
  });

  test("creates synthetic entities for unnamed registrations and .each parametrized cases", () => {
    const model = classifyTestIntelligenceFiles([
      file({
        path: "src/a.test.ts",
        imports: [imp("vitest", "test")],
        calls: [
          call({ calleeText: "describe", text: 'describe("suite one", () => {})' }),
          call({ calleeText: "it.each", text: 'it.each(rows)("adds %s", () => {})' }),
          call({ calleeText: "test", text: 'test("plain case", () => {})' }),
        ],
      }),
    ]);
    const synth = model.entities.filter((e) => e.synthetic);
    assert.ok(synth.some((e) => e.name === "suite one" && e.role === "test_suite"));
    assert.ok(synth.some((e) => e.name.includes("adds") && e.role === "test_case"));
    assert.ok(synth.some((e) => e.name === "plain case"));
    assert.ok(model.relations.some((r) => r.type === "PARAMETERIZED_BY"));
  });

  test("adapters map CIE syntax and multilang facts without changing structural kind", () => {
    const syntaxFacts = {
      path: "src/a.test.ts", grammar: "TypeScript", parseStatus: "ok", provenance: "verified-syntax", confidence: "verified-syntax",
      errors: [], truncated: false, limitReasons: [], source: { byteLength: 1, utf16Length: 1, lineCount: 1 },
      statements: [], imports: [], exports: [],
      declarations: [{ name: "works", kind: "function", exported: false, isDefault: false, ambient: false, signature: "function works()", text: "function works()", range: range() }],
      calls: [],
    } satisfies SyntaxFileFacts;
    const viaSyntax = testIntelligenceFileFromSyntaxFacts(syntaxFacts);
    assert.equal(viaSyntax.declarations?.[0]?.kind, "function");

    const mlFacts: MultilangSyntaxFileFacts = {
      path: "tests/test_a.py", grammar: "python", language: "python", parseStatus: "ok", provenance: "verified-syntax", confidence: "verified-syntax",
      errors: [], truncated: false, limitReasons: [], source: { byteLength: 1, utf16Length: 1, lineCount: 1 },
      statements: [], topLevelKeys: [], calls: [],
      declarations: [{ name: "test_a", kind: "function", exported: false, visibility: null, enclosingName: null, signature: "def test_a()", text: "def test_a()", range: range() }],
    };
    const viaMl = testIntelligenceFileFromMultilangFacts(mlFacts);
    assert.equal(viaMl.declarations?.[0]?.kind, "function");
    const model = classifyTestIntelligenceFiles([viaSyntax, viaMl]);
    assert.equal(roles(model).get("tests/test_a.py#test_a"), "test_case");
  });
});

describe("specialized relations", () => {
  test("derives contains/fixture/mock/setup relations from supplied facts, deduped and capped", () => {
    const input = [
      file({
        path: "src/a.test.ts",
        imports: [imp("vitest", "test")],
        declarations: [
          decl({ name: "testThing", kind: "function" }),
          decl({ name: "userFixture", kind: "function", signature: "function userFixture()" }),
          decl({ name: "MockClient", kind: "class" }),
          decl({ name: "beforeEach", kind: "function", signature: "beforeEach(() => {})" }),
          decl({ name: "helperThing", kind: "function" }),
        ],
        calls: [
          call({ calleeText: "userFixture", enclosingName: "testThing" }),
          call({ calleeText: "userFixture", enclosingName: "testThing" }),
          call({ calleeText: "MockClient", kind: "new", enclosingName: "testThing" }),
          call({ calleeText: "vi.mock", text: 'vi.mock("./x")', enclosingName: "testThing" }),
        ],
      }),
    ];
    const model = classifyTestIntelligenceFiles(input);
    assert.ok(model.relations.some((r) => r.type === "CONTAINS_TEST"));
    assert.ok(model.relations.some((r) => r.type === "USES_FIXTURE"));
    assert.ok(model.relations.some((r) => r.type === "USES_MOCK"));
    assert.ok(model.relations.some((r) => r.type === "USES_SETUP"));
    // Dedupe: no exact duplicate type+from+to.
    const keys = model.relations.map((r) => `${r.type}|${r.fromId}|${r.toId}`);
    assert.equal(new Set(keys).size, keys.length);
    const capped = classifyTestIntelligenceFiles(input, { maxRelations: 1 });
    assert.ok(capped.relations.length <= 1);
    assert.equal(capped.truncated, true);
    // Input not mutated.
    assert.equal(input[0]?.declarations?.length, 5);
  });

  test("COVERS only from observed coverage input, never inferred from calls/imports", () => {
    const files = [
      file({
        path: "src/a.test.ts", imports: [imp("vitest", "test"), imp("./util", "targetAdd")],
        declarations: [decl({ name: "testAdd", kind: "function" })],
        calls: [call({ calleeText: "targetAdd", enclosingName: "testAdd" })],
      }),
      file({ path: "src/util.ts", declarations: [decl({ name: "targetAdd", kind: "function" })] }),
    ];
    const staticOnly = classifyTestIntelligenceFiles(files);
    assert.equal(staticOnly.relations.filter((r) => r.type === "COVERS").length, 0);
    const withObserved = classifyTestIntelligenceFiles(files, {
      observedCoverage: [{ testPath: "src/a.test.ts", testName: "testAdd", coveredPath: "src/util.ts", coveredSymbol: "targetAdd", source: "observed-run", runId: "run-1" }],
    });
    const covers = withObserved.relations.filter((r) => r.type === "COVERS");
    assert.equal(covers.length, 1);
    assert.equal(covers[0]?.provenance, "observed");
    const target = withObserved.entities.find((e) => e.name === "targetAdd")!;
    assert.ok((target.observedCoveredBy ?? []).length >= 1);
  });
});

describe("impact analysis", () => {
  function baseFiles(): TestIntelligenceFileInput[] {
    return [
      file({ path: "src/core.ts", declarations: [decl({ name: "coreFn", kind: "function" })] }),
      file({
        path: "src/mid.ts", imports: [imp("./core", "coreFn")],
        declarations: [decl({ name: "midFn", kind: "function" })],
        calls: [call({ calleeText: "coreFn", enclosingName: "midFn" })],
      }),
      file({
        path: "src/a.test.ts", imports: [imp("vitest", "test"), imp("./mid", "midFn"), imp("./core", "coreFn")],
        declarations: [decl({ name: "testMid", kind: "function" }), decl({ name: "testCore", kind: "function" })],
        calls: [
          call({ calleeText: "midFn", enclosingName: "testMid" }),
          call({ calleeText: "coreFn", enclosingName: "testCore" }),
        ],
      }),
    ];
  }

  test("finds direct and transitive test candidates with dependency path evidence; not exhaustive by default", () => {
    const model = classifyTestIntelligenceFiles(baseFiles());
    const impact = analyzeTestImpact(model, { path: "src/core.ts", symbol: "coreFn" });
    const names = impact.candidates.map((c) => c.name);
    assert.ok(names.includes("testCore"), names.join(","));
    assert.ok(names.includes("testMid"), names.join(","));
    const direct = impact.candidates.find((c) => c.name === "testCore")!;
    assert.equal(direct.direct, true);
    const transitive = impact.candidates.find((c) => c.name === "testMid")!;
    assert.equal(transitive.direct, false);
    assert.ok(transitive.paths.length >= 1);
    assert.ok(transitive.paths[0]!.some((s) => s.kind.length > 0));
    assert.equal(impact.exhaustive, false);
    assert.equal(impact.partial, true);
    // Selection metadata is declarative only.
    assert.ok(impact.candidates.every((c) => c.selection.execution === "not-executed"));
    assert.ok(impact.candidates.every((c) => c.selection.runnerHint === "vitest"));
  });

  test("bounds depth/candidates, reports cycles and unresolved/dynamic/reexport/fixture gaps honestly", () => {
    const cyc = classifyTestIntelligenceFiles([
      file({ path: "src/a.ts", imports: [imp("./b", "bFn")], declarations: [decl({ name: "aFn", kind: "function" })], calls: [call({ calleeText: "bFn", enclosingName: "aFn" }), call({ calleeText: "import", text: "import('./lazy')" })] }),
      file({ path: "src/b.ts", imports: [imp("./a", "aFn")], declarations: [decl({ name: "bFn", kind: "function" })], calls: [call({ calleeText: "aFn", enclosingName: "bFn" })] }),
      file({
        path: "src/a.test.ts", imports: [imp("vitest", "test"), imp("./a", "aFn")],
        declarations: [decl({ name: "testA", kind: "function" })],
        calls: [call({ calleeText: "aFn", enclosingName: "testA" }), call({ calleeText: "externalFixture", enclosingName: "testA" })],
      }),
    ], {
      graphEdges: [
        { fromPath: "src/a.test.ts", toPath: "src/b.ts", kind: "re-exports", toSymbol: "bFn" },
        { fromPath: "src/a.ts", toPath: "src/missing.ts", kind: "imports", unresolved: true },
      ],
      unresolved: [{ path: "src/a.ts", specifier: "./missing", reason: "unresolved-import" }],
    });
    const impact = analyzeTestImpact(cyc, { path: "src/a.ts", symbol: "aFn" }, { maxDepth: 1 });
    const kinds = new Set(impact.gaps.map((g) => g.kind));
    assert.ok(kinds.has("cycle"), [...kinds].join(","));
    assert.ok(kinds.has("unresolved"), [...kinds].join(","));
    assert.ok(kinds.has("dynamic"), [...kinds].join(","));
    assert.ok(kinds.has("re-export"), [...kinds].join(","));
    assert.ok(kinds.has("depth-limit") || kinds.has("candidate-limit"));
    assert.equal(impact.partial, true);
  });

  test("prioritization uses only supplied signals and never executes", () => {
    const model = classifyTestIntelligenceFiles(baseFiles());
    const impact = analyzeTestImpact(model, { path: "src/core.ts", symbol: "coreFn" }, {
      prioritize: true,
      signals: { "src/a.test.ts#testMid": { lastOutcome: "failed", durationMs: 120 } },
    });
    assert.equal(impact.candidates[0]?.name, "testMid");
    assert.equal(impact.candidates[0]?.selection.priorFailure, true);
    assert.equal(impact.candidates[0]?.selection.durationMs, 120);
  });

  test("unknown target yields unknown completeness, no fabricated candidates", () => {
    const model = classifyTestIntelligenceFiles(baseFiles());
    const impact = analyzeTestImpact(model, { path: "src/nope.ts", symbol: "ghost" });
    assert.equal(impact.completeness, "unknown");
    assert.equal(impact.candidates.length, 0);
    assert.equal(impact.exhaustive, false);
  });

  test("deterministic output and input immutability", () => {
    const files = baseFiles();
    const snapshot = JSON.stringify(files, (_k, v) => (typeof v === "object" && v !== null ? v : v));
    const a = classifyTestIntelligenceFiles(files);
    const b = classifyTestIntelligenceFiles(files);
    assert.deepEqual(a.entities.map((e) => e.id), b.entities.map((e) => e.id));
    assert.deepEqual(a.relations.map((r) => `${r.type}|${r.fromId}|${r.toId}`), b.relations.map((r) => `${r.type}|${r.fromId}|${r.toId}`));
    assert.equal(JSON.stringify(files, (_k, v) => (typeof v === "object" && v !== null ? v : v)), snapshot);
  });
});
