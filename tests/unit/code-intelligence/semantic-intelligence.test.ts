import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  analyzeSemanticImpact,
  analyzeSemantics,
  semanticFileInputFromSyntaxFacts,
  summarizeFlow,
  type SemanticFileInput,
} from "../../../lib/code-intelligence/semantic-intelligence.ts";

/** T3/S3-S5: low-cost internal semantics over supplied plain CIE-like facts. No parser/compiler/fs. */

const range = (s: number) => ({ startLine: 1, endLine: 1, startColumnUtf16: s, endColumnUtf16: s + 1, startUtf16: s, endUtf16: s + 1, startByte: s, endByte: s + 1 });

const files: SemanticFileInput[] = [
  {
    path: "src/shape.ts",
    language: "typescript",
    declarations: [
      { name: "Shape", kind: "interface", exported: true, signature: "interface Shape<T extends object> extends Named { area: number; describe(): string }", range: range(0) },
      { name: "makeShape", kind: "function", exported: true, signature: "export function makeShape<T extends object>(id: string, opts?: Shape<T>): Shape<T>", range: range(10) },
      { name: "count", kind: "variable", exported: false, signature: "const count: number = 3", range: range(20) },
    ],
    statements: [
      { kind: "export", text: "export interface Shape ...", specifier: null, declaredNames: ["Shape"], bindings: [], isTypeOnly: false, isReExport: false },
    ],
  },
  {
    path: "src/use.ts",
    language: "typescript",
    declarations: [
      { name: "render", kind: "function", exported: true, signature: "export function render(shape: Shape, loud: boolean = false): string", range: range(0) },
    ],
    statements: [
      { kind: "import", text: "import { Shape, makeShape } from './shape.ts'", specifier: "./shape.ts", declaredNames: [], bindings: [
        { kind: "named", sourceName: "Shape", localName: "Shape", exportedName: null, isTypeOnly: true },
        { kind: "named", sourceName: "makeShape", localName: "makeShape", exportedName: null, isTypeOnly: false },
      ], isTypeOnly: false, isReExport: false },
    ],
    calls: [{ kind: "call", calleeText: "makeShape", calleeBaseName: "makeShape", calleePropertyName: null, enclosingName: "render", text: "makeShape(...)", range: range(5) }],
  },
  {
    path: "src/index.ts",
    language: "typescript",
    declarations: [],
    statements: [
      { kind: "export", text: "export { Shape } from './shape.ts'", specifier: "./shape.ts", declaredNames: [], bindings: [{ kind: "named", sourceName: "Shape", localName: null, exportedName: "Shape", isTypeOnly: true }], isTypeOnly: false, isReExport: true },
      { kind: "export", text: "export * from './shape.ts'", specifier: "./shape.ts", declaredNames: [], bindings: [{ kind: "namespace", sourceName: "*", localName: null, exportedName: null, isTypeOnly: false }], isTypeOnly: false, isReExport: true, isNamespace: true },
    ],
  },
];

describe("contracts and type labels", () => {
  test("extracts declared types, params, returns, generics and members with parsed labels only", () => {
    const a = analyzeSemantics({ files });
    assert.ok(a.status === "complete" || a.status === "partial");
    const shape = a.contracts.find((c) => c.name === "Shape");
    assert.equal(shape?.kind, "interface");
    assert.deepEqual(shape?.extends, ["Named"]);
    assert.ok(shape?.generics.some((g) => g.name === "T" && g.constraint === "object"));
    assert.ok(shape?.members.some((m) => m.name === "area" && m.typeText === "number"));
    assert.ok(shape?.members.some((m) => m.name === "describe"));
    const fn = a.contracts.find((c) => c.name === "makeShape");
    assert.deepEqual(fn?.parameters.map((p) => [p.name, p.typeText, p.optional]), [["id", "string", false], ["opts", "Shape<T>", true]]);
    assert.equal(fn?.returnType?.text, "Shape<T>");
    assert.ok(a.typeAnnotations.every((t) => t.confidence !== "verified-type"));
    assert.ok(a.declaredTypes.some((d) => d.name === "Shape" && d.kind === "interface"));
    assert.ok(a.typeAnnotations.some((t) => t.typeText === "number" && t.role === "variable"));
  });

  test("verified-type only when the injected provider supplies it; injected inferred stays inferred", () => {
    const a = analyzeSemantics({ files, verifiedTypes: [{ file: "src/shape.ts", symbol: "makeShape", role: "return", typeText: "Shape<T>", tier: "verified" }, { file: "src/shape.ts", symbol: "count", role: "variable", typeText: "number", tier: "inferred" }] });
    assert.ok(a.typeAnnotations.some((t) => t.symbol === "makeShape" && t.role === "return" && t.confidence === "verified-type"));
    assert.ok(a.typeAnnotations.some((t) => t.symbol === "count" && t.confidence === "inferred"));
  });

  test("class implements and method contracts from supplied members", () => {
    const a = analyzeSemantics({ files: [{ path: "src/c.ts", declarations: [
      { name: "Box", kind: "class", exported: true, signature: "class Box<T> implements Shape<T> { }", range: range(0), members: [{ name: "area", kind: "field", typeText: "number" }, { name: "describe", kind: "method", signature: "describe(): string" }] },
    ] }] });
    const box = a.contracts.find((c) => c.name === "Box");
    assert.deepEqual(box?.implements, ["Shape<T>"]);
    assert.equal(box?.members.length, 2);
  });
});

describe("symbol resolution hints", () => {
  test("local, import, re-export and star hints resolve; missing and ambiguous are labelled", () => {
    const a = analyzeSemantics({ files: [...files,
      { path: "src/bad.ts", declarations: [], statements: [{ kind: "import", text: "import { Nope } from './shape.ts'", specifier: "./shape.ts", declaredNames: [], bindings: [{ kind: "named", sourceName: "Nope", localName: "Nope", exportedName: null, isTypeOnly: false }], isTypeOnly: false, isReExport: false }] },
      { path: "src/dup.ts", declarations: [{ name: "Shape", kind: "interface", exported: true, signature: "interface Shape { x: 1 }", range: range(0) }, { name: "Shape", kind: "interface", exported: true, signature: "interface Shape { y: 2 }", range: range(9) }] },
    ] });
    const byLocal = a.symbolHints.filter((h) => h.localName === "Shape" && h.file === "src/use.ts");
    assert.ok(byLocal.some((h) => h.status === "resolved" && h.candidates.some((c) => c.file === "src/shape.ts")));
    assert.ok(a.symbolHints.some((h) => h.localName === "Nope" && h.status === "unresolved"));
    assert.ok(a.symbolHints.some((h) => h.file === "src/dup.ts" && h.status === "ambiguous"));
    assert.ok(a.symbolHints.some((h) => h.via === "re-export" && h.status === "resolved"));
  });
});

describe("semantic impact", () => {
  test("direct, contract-breaking, candidates, paths and caps; abstains for unknown target", () => {
    const impact = analyzeSemanticImpact({ files, consumers: [
      { file: "src/use.ts", symbol: "makeShape", kind: "caller" },
      { file: "src/use.test.ts", symbol: "makeShape", kind: "test" },
      { file: "src/other.ts", symbol: "makeShape", kind: "caller", confidence: "textual-candidate" },
    ] }, { file: "src/shape.ts", name: "makeShape" }, { changeKind: "signature", maxConsumers: 2 });
    assert.equal(impact.target?.name, "makeShape");
    assert.ok(impact.direct.length >= 1);
    assert.ok(impact.contractBreaking.length >= 1);
    assert.ok(impact.candidateTests.some((t) => t.file === "src/use.test.ts"));
    assert.ok(impact.possibleConsumers.some((t) => t.file === "src/other.ts"));
    assert.equal(impact.truncated, true);
    assert.ok(impact.limits.length > 0);

    const missing = analyzeSemanticImpact({ files }, { file: "src/shape.ts", name: "Ghost" });
    assert.equal(missing.abstain, true);
    assert.equal(missing.status, "unknown");
  });
});

describe("limited flow", () => {
  test("branches/returns/throws and parameter data-flow with honest limits; abstains without source", () => {
    const src = "function f(a: number) { if (a > 0) { return a; } const b = a + 1; throw new Error(String(b)); }";
    const flow = summarizeFlow({ file: "src/f.ts", symbol: "f", sourceText: src, parameters: ["a"] });
    assert.equal(flow.status, "partial");
    assert.ok(flow.branches >= 1 && flow.returns >= 1 && flow.throws >= 1);
    assert.ok(flow.dataFlow.some((d) => d.from === "a"));
    assert.ok(flow.limits.join(" ").match(/no (complete|CFG)|textual|syntactic/i));
    const none = summarizeFlow({ file: "src/f.ts", symbol: "f" });
    assert.equal(none.abstain, true);
    assert.deepEqual({ b: none.branches, r: none.returns }, { b: 0, r: 0 });
  });
});

describe("determinism, caps, immutability, CIE adapter", () => {
  test("sorted, deduped, capped, inputs untouched", () => {
    const frozen = JSON.parse(JSON.stringify(files)) as SemanticFileInput[];
    const snapshot = JSON.stringify(frozen);
    const a1 = analyzeSemantics({ files: frozen }, { maxContracts: 2 });
    const a2 = analyzeSemantics({ files: frozen }, { maxContracts: 2 });
    assert.deepEqual(a1, a2);
    assert.equal(JSON.stringify(frozen), snapshot);
    assert.ok(a1.contracts.length <= 2);
    assert.equal(a1.truncated, true);
  });

  test("adapts CIE SyntaxFileFacts shape without importing a parser", () => {
    const adapted = semanticFileInputFromSyntaxFacts({
      path: "src/x.ts", grammar: "TypeScript", parseStatus: "ok", provenance: "verified-syntax", confidence: "verified-syntax",
      errors: [], truncated: false, limitReasons: [], source: { byteLength: 1, utf16Length: 1, lineCount: 1 },
      statements: [], imports: [], exports: [],
      declarations: [{ name: "go", kind: "function", exported: true, isDefault: false, ambient: false, signature: "go(n: number): void", text: "go", range: range(0) }],
      calls: [],
    });
    const a = analyzeSemantics({ files: [adapted] });
    assert.equal(a.contracts.find((c) => c.name === "go")?.returnType?.text, "void");
  });
});
