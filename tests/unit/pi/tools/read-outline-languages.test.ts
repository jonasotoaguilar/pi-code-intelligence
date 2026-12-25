import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { extractSymbols, langForReadPath } from "../../../../lib/pi/tools/read-outline.ts";

/**
 * Transversal audit: the outline must list function-valued bindings across every supported
 * dynamic grammar where the language idiom exists (assignments, fields, closures, function
 * pointers), not just the JS/TS assignment case found in the traces.
 */

async function symbolsFor(file: string, source: string): Promise<Array<{ kind: string; name: string; signature: string; startLine: number; endLine: number }>> {
  const language = langForReadPath(file);
  assert.ok(language, `grammar for ${file}`);
  const out = await extractSymbols(language, source);
  assert.ok(out, `parse accepted for ${file}`);
  return out.map((s) => ({ kind: s.kind, name: s.name, signature: s.signature, startLine: s.startLine, endLine: s.endLine }));
}

function expectNamed(
  symbols: Array<{ kind: string; name: string; signature: string }>,
  expected: Array<{ kind: string; name: string; signature?: string }>,
): void {
  for (const item of expected) {
    const match = symbols.find((s) => s.name === item.name && s.kind === item.kind);
    assert.ok(match, `missing ${item.kind}:${item.name} in ${JSON.stringify(symbols)}`);
    if (item.signature !== undefined) {
      assert.equal(match.signature, item.signature, `${item.name} signature`);
    }
  }
}

describe("read outline transversal function-valued bindings", () => {
  test("JavaScript/TypeScript class fields and object arrow properties", async () => {
    const js = await symbolsFor(
      "assigned.js",
      [
        "class C { handler = (x) => x; static run = () => {}; }",
        "const obj = { method: (x) => x, callable() {} };",
        "exports.classic = function (a) { return a; };",
      ].join("\n"),
    );
    expectNamed(js, [
      { kind: "class", name: "C" },
      { kind: "function", name: "handler", signature: "(x)" },
      { kind: "function", name: "run", signature: "()" },
      { kind: "function", name: "method", signature: "(x)" },
      { kind: "function", name: "exports.classic", signature: "(a)" },
    ]);

    const ts = await symbolsFor("assigned.ts", "export class T { handler = (x: number): number => x; }");
    expectNamed(ts, [
      { kind: "class", name: "T" },
      { kind: "function", name: "handler", signature: "(x: number): number" },
    ]);
  });

  test("Java field lambdas and local lambda bindings", async () => {
    const symbols = await symbolsFor(
      "Lambdas.java",
      [
        "class C {",
        "  Runnable r = () -> {};",
        "  static Function<Integer,Integer> f = x -> x;",
        "  void run() { Runnable local = () -> {}; }",
        "}",
      ].join("\n"),
    );
    expectNamed(symbols, [
      { kind: "class", name: "C" },
      { kind: "function", name: "r" },
      { kind: "function", name: "f" },
      { kind: "function", name: "local" },
      { kind: "method", name: "run" },
    ]);
  });

  test("C# field lambda bindings", async () => {
    const symbols = await symbolsFor(
      "Lambdas.cs",
      "class C { Func<int,int> F = x => x; Action a = () => {}; int Normal() => 1; }",
    );
    expectNamed(symbols, [
      { kind: "class", name: "C" },
      { kind: "function", name: "F" },
      { kind: "function", name: "a" },
      { kind: "method", name: "Normal" },
    ]);
  });

  test("C function pointers and C++ field lambdas", async () => {
    const c = await symbolsFor("fp.c", "int foo(int x) { return x; }\nint (*fp)(int) = foo;");
    expectNamed(c, [
      { kind: "function", name: "foo", signature: "(int x)" },
      { kind: "function", name: "fp", signature: "(int)" },
    ]);
    const cpp = await symbolsFor(
      "field.cpp",
      "class C { std::function<int(int)> f = [](int x) { return x; }; };\nint (*fp)(int) = foo;",
    );
    expectNamed(cpp, [
      { kind: "class", name: "C" },
      { kind: "function", name: "f", signature: "(int x)" },
      { kind: "function", name: "fp", signature: "(int)" },
    ]);
  });

  test("Rust closures in const/static/let bindings", async () => {
    const symbols = await symbolsFor(
      "closures.rs",
      "const F: fn(i32) -> i32 = |x| x;\nstatic H: fn() = || {};\nfn main() { let g = |x| x; }",
    );
    expectNamed(symbols, [
      { kind: "function", name: "F", signature: "(x)" },
      { kind: "function", name: "H", signature: "()" },
      { kind: "function", name: "g", signature: "(x)" },
      { kind: "function", name: "main" },
    ]);
  });

  test("Lua empty-body function assignment keeps a bounded signature", async () => {
    const symbols = await symbolsFor("empty.lua", "local g = function() end\nt = { f = function(v) return v end }\n");
    expectNamed(symbols, [
      { kind: "function", name: "g", signature: "()" },
      { kind: "function", name: "f", signature: "(v)" },
    ]);
    for (const symbol of symbols) {
      assert.doesNotMatch(symbol.signature, /\bend\b/, `${symbol.name} leaked end into signature`);
    }
  });

  test("Python/Go/Ruby/Lua lambda and func-literal bindings remain covered", async () => {
    const py = await symbolsFor("a.py", "f = lambda x: x\n");
    expectNamed(py, [{ kind: "function", name: "f", signature: "(x)" }]);
    const go = await symbolsFor("a.go", "package p\nvar F = func(x int) int { return x }\nfunc main() { g := func() {}; _ = g }\n");
    expectNamed(go, [
      { kind: "function", name: "F", signature: "(x int) int" },
      { kind: "function", name: "g", signature: "()" },
    ]);
    const rb = await symbolsFor("a.rb", "f = ->(x) { x }\n");
    expectNamed(rb, [{ kind: "function", name: "f" }]);
    const lua = await symbolsFor("a.lua", "f = function(x) return x end\n");
    expectNamed(lua, [{ kind: "function", name: "f", signature: "(x)" }]);
  });
});
