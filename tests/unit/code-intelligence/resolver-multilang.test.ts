import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  createMultilangResolverGraph,
  isMultilangTestPath,
} from "../../../lib/code-intelligence/resolver-multilang.ts";
import { createResolverGraph as createJsResolverGraph } from "../../../lib/code-intelligence/resolver.ts";
import {
  MULTILANG_WASM_GRAMMARS,
  ensureWasmGrammar,
  extractMultilangSyntaxFactsFromSource,
  loadDefaultMultilangBackend,
  multilangGrammarForPath,
  type MultilangSyntaxFileFacts,
} from "../../../lib/code-intelligence/syntax-multilang.ts";
import type { ResolverFileInput } from "../../../lib/code-intelligence/resolver.ts";
import { createQueryWorkspace, queryCallers, queryTests } from "../../../lib/code-intelligence/query.ts";

/**
 * T19 multilang resolver graph (S2/S8/S10): ResolverGraph-compatible resolution
 * over `syntax-multilang` facts for Python/Rust/Go/Java/C/C++/C#/Ruby/Lua/Bash
 * plus JSON/YAML structural keys. Synthetic in-memory workspaces only: facts are
 * extracted with the real multilang extractor, then resolved from the snapshot.
 */

let backendPromise: ReturnType<typeof loadDefaultMultilangBackend> | undefined;
async function backend() {
  backendPromise ??= loadDefaultMultilangBackend();
  const loaded = await backendPromise;
  assert.ok(loaded, "optional @ast-grep/napi backend expected in this environment");
  return loaded;
}

async function build(map: Record<string, string>) {
  const loaded = await backend();
  const inputs: ResolverFileInput[] = Object.entries(map).map(([path, content]) => ({ path, content }));
  const facts: MultilangSyntaxFileFacts[] = [];
  for (const input of inputs) {
    const grammar = multilangGrammarForPath(input.path);
    if (grammar === null) continue;
    if (MULTILANG_WASM_GRAMMARS.has(grammar)) await ensureWasmGrammar(grammar);
    else if (loaded.ensureLanguage) await loaded.ensureLanguage(grammar);
    facts.push(extractMultilangSyntaxFactsFromSource(input.content, { path: input.path, backend: loaded }));
  }
  return createMultilangResolverGraph(inputs, facts);
}

const lines = (...rows: string[]) => [...rows, ""].join("\n");

describe("python", () => {
  const WS = {
    "pkg/__init__.py": lines(`from .core import greet`),
    "pkg/core.py": lines(
      `def greet():`,
      `    return _hidden()`,
      ``,
      `def _hidden():`,
      `    return 1`,
      ``,
      `class Greeter:`,
      `    def run(self):`,
      `        return greet()`,
    ),
    "pkg/sub/deep.py": lines(
      `from ..core import greet as g`,
      `def deep():`,
      `    return g()`,
    ),
    "main.py": lines(
      `from pkg.core import greet as hello`,
      `from pkg import greet`,
      `def main():`,
      `    return hello() + greet()`,
    ),
    "decoy.py": lines(
      `def greet():`,
      `    return greet()`,
    ),
  };

  test("definitions, exports, aliases, relative imports, re-export (barrel __init__), importers, callers", async () => {
    const graph = await build(WS);
    assert.ok(graph.files.includes("pkg/core.py"));

    // Public top-level names are exported; _hidden is not.
    assert.deepEqual(
      graph.listExports("pkg/core.py").map((e) => e.exportedName).sort(),
      ["Greeter", "greet"],
    );
    const greet = graph.traceExport("pkg/core.py", "greet");
    assert.equal(greet.status, "resolved");
    assert.equal(greet.origin?.file, "pkg/core.py");
    assert.equal(greet.origin?.name, "greet");
    assert.equal(graph.traceExport("pkg/core.py", "_hidden").status, "unresolved");

    // Barrel re-export through __init__.py traces to the origin declaration.
    const viaInit = graph.traceExport("pkg/__init__.py", "greet");
    assert.equal(viaInit.status, "resolved");
    assert.equal(viaInit.origin?.file, "pkg/core.py");
    assert.equal(viaInit.origin?.name, "greet");

    // Aliased + relative bindings resolve to the origin.
    const alias = graph.resolveBinding("main.py", "hello");
    assert.equal(alias.status, "resolved");
    assert.equal(alias.origin?.file, "pkg/core.py");
    assert.equal(alias.origin?.name, "greet");
    const relative = graph.resolveBinding("pkg/sub/deep.py", "g");
    assert.equal(relative.status, "resolved");
    assert.equal(relative.origin?.file, "pkg/core.py");

    // Module resolution: relative and absolute dotted paths.
    assert.equal(graph.resolveModule("pkg/sub/deep.py", "..core").targetFile, "pkg/core.py");
    assert.equal(graph.resolveModule("main.py", "pkg.core").targetFile, "pkg/core.py");
    assert.equal(graph.resolveModule("pkg/__init__.py", ".core").targetFile, "pkg/core.py");

    // Importers: direct (from pkg.core) vs via re-export (from pkg).
    const bindingImporters = graph.importersOfBinding("pkg/core.py", "greet");
    assert.deepEqual(bindingImporters.direct.map((e) => e.importerFile), ["main.py", "pkg/__init__.py", "pkg/sub/deep.py"]);
    assert.ok(bindingImporters.viaReexport.some((e) => e.importerFile === "main.py"));
    const fileImporters = graph.importersOfFile("pkg/core.py");
    assert.ok(fileImporters.direct.some((e) => e.importerFile === "pkg/__init__.py"));

    // Callers: aliased/imported + same-module calls; the decoy that only
    // defines its own greet must not be reported.
    const callers = graph.callersOfBinding("pkg/core.py", "greet");
    const callerFiles = [...new Set(callers.map((c) => c.file))].sort();
    assert.deepEqual(callerFiles, ["main.py", "pkg/core.py", "pkg/sub/deep.py"]);
    assert.ok(callers.every((c) => c.confidence !== "unresolved"));

    // findExporters follows the __init__ re-export back to the origin.
    assert.ok(graph.findExporters("pkg/core.py", "greet").some((e) => e.file === "pkg/__init__.py"));
  });

  test("cycles and ambiguous suffix matches stay typed and unresolved, never throw", async () => {
    const cyclic = await build({
      "aa/__init__.py": lines(`from ..bb import foo`),
      "bb/__init__.py": lines(`from ..aa import foo`),
    });
    const traced = cyclic.traceExport("aa/__init__.py", "foo");
    assert.equal(traced.status, "unresolved");
    assert.equal(traced.reason, "export-cycle");

    const ambiguous = await build({
      "x/pkg/mod.py": lines(`def f():`, `    return 1`),
      "y/pkg/mod.py": lines(`def f():`, `    return 2`),
      "main.py": lines(`import pkg.mod as m`),
    });
    const resolution = ambiguous.resolveModule("main.py", "pkg.mod");
    assert.equal(resolution.status, "ambiguous");
    assert.deepEqual(resolution.candidates, ["x/pkg/mod.py", "y/pkg/mod.py"]);
    assert.ok(ambiguous.unresolved.some((u) => u.file === "main.py" && u.status === "ambiguous"));
  });
});

describe("rust", () => {
  const WS = {
    "src/lib.rs": lines(`pub mod foo;`, `pub use crate::foo::Bar as Baz;`),
    "src/foo.rs": lines(
      `pub mod inner;`,
      `pub fn bar() -> i32 { helper() }`,
      `fn helper() -> i32 { 1 }`,
      `fn hidden() {}`,
      `pub struct Bar;`,
    ),
    "src/foo/inner.rs": lines(`pub fn deep() -> i32 { 2 }`),
    "src/main.rs": lines(
      `use crate::foo::bar as run;`,
      `fn main() { run(); }`,
    ),
  };

  test("mod tree, grouped/aliased use, pub use re-export, bindings, importers, callers", async () => {
    const graph = await build(WS);
    assert.ok(graph.listExports("src/foo.rs").some((e) => e.exportedName === "bar"));
    assert.ok(graph.listExports("src/foo.rs").some((e) => e.exportedName === "Bar"));
    assert.ok(!graph.listExports("src/foo.rs").some((e) => e.exportedName === "hidden"));
    assert.equal(graph.traceExport("src/foo.rs", "hidden").status, "unresolved");

    const run = graph.resolveBinding("src/main.rs", "run");
    assert.equal(run.status, "resolved");
    assert.equal(run.origin?.file, "src/foo.rs");
    assert.equal(run.origin?.name, "bar");

    // pub use re-export with alias traces to the origin struct.
    const baz = graph.traceExport("src/lib.rs", "Baz");
    assert.equal(baz.status, "resolved");
    assert.equal(baz.origin?.file, "src/foo.rs");
    assert.equal(baz.origin?.name, "Bar");

    // Module resolution: crate path and foo/mod-style submodule.
    assert.equal(graph.resolveModule("src/main.rs", "crate::foo::inner").targetFile, "src/foo/inner.rs");
    assert.equal(graph.resolveModule("src/lib.rs", "crate::foo::Bar").targetFile, "src/foo.rs");
    assert.equal(graph.resolveModule("src/main.rs", "std::collections::HashMap").status, "external");

    const callers = graph.callersOfBinding("src/foo.rs", "bar");
    assert.deepEqual(callers.map((c) => c.file), ["src/main.rs"]);
    assert.deepEqual(graph.importersOfBinding("src/foo.rs", "bar").direct.map((e) => e.importerFile), ["src/main.rs"]);
  });

  test("grouped use through the Cargo package name resolves bindings, importers, callers", async () => {
    const graph = await build({
      "Cargo.toml": lines(`[package]`, `name = "mylib"`, `version = "0.1.0"`, `edition = "2021"`),
      "src/lib.rs": lines(`pub fn add() -> i32 { 3 }`, `pub struct Greeter;`),
      "src/main.rs": lines(`use mylib::{add, Greeter};`, `fn main() { let _ = add(); let _g = Greeter; }`),
    });
    assert.equal(graph.resolveModule("src/main.rs", "mylib").targetFile, "src/lib.rs");
    const binding = graph.resolveBinding("src/main.rs", "add");
    assert.equal(binding.status, "resolved");
    assert.equal(binding.origin?.file, "src/lib.rs");
    assert.equal(binding.origin?.name, "add");
    assert.deepEqual(graph.callersOfBinding("src/lib.rs", "add").map((c) => c.file), ["src/main.rs"]);
    assert.deepEqual(graph.importersOfBinding("src/lib.rs", "add").direct.map((e) => e.importerFile), ["src/main.rs"]);
  });

  test("caller inside println! resolves; unknown macro stays opaque and partial", async () => {
    const wsFiles = {
      "src/lib.rs": lines(`pub fn add() -> i32 { 3 }`),
      "src/main.rs": lines(
        `use crate::add;`,
        `fn main() { println!("add result: {}", add()); }`,
      ),
    };
    const graph = await build(wsFiles);
    assert.deepEqual(graph.callersOfBinding("src/lib.rs", "add").map((c) => c.file), ["src/main.rs"]);
    assert.deepEqual(graph.importersOfBinding("src/lib.rs", "add").direct.map((e) => e.importerFile), ["src/main.rs"]);
    assert.ok(!graph.unresolved.some((u) => u.reason === "opaque-macro-call"));

    // End-to-end coverage: the known evaluating macro does not force partial.
    const loaded = await backend();
    const snapshot = Object.entries(wsFiles).map(([path, content]) => ({ path, content }));
    const facts = snapshot.map((i) => extractMultilangSyntaxFactsFromSource(i.content, { path: i.path, backend: loaded }));
    const ws = createQueryWorkspace({ snapshot, multilangFacts: facts });
    const callers = queryCallers(ws, { targetFile: "src/lib.rs", exportedName: "add", limit: 100 });
    assert.deepEqual([...new Set(callers.items.map((c) => c.file))], ["src/main.rs"]);
    assert.equal(callers.coverage, "complete-within-scope");

    // An unknown macro could generate a call: no mined caller, honest partial.
    const opaque = await build({
      "src/lib.rs": lines(`pub fn add() -> i32 { 3 }`),
      "src/main.rs": lines(
        `use crate::add;`,
        `fn main() { opaque_macro!(add()); }`,
      ),
    });
    assert.deepEqual(opaque.callersOfBinding("src/lib.rs", "add"), []);
    assert.ok(opaque.unresolved.some((u) => u.file === "src/main.rs" && u.reason === "opaque-macro-call"));
  });

  test("glob use is partial/textual; pub use cycles are typed unresolved", async () => {
    const graph = await build({
      ...WS,
      "src/globber.rs": lines(`use crate::foo::*;`, `fn f() { bar(); }`),
    });
    const globbed = graph.resolveBinding("src/globber.rs", "bar");
    assert.equal(globbed.status, "resolved");
    assert.equal(globbed.confidence, "textual-candidate");
    assert.ok(graph.limits.some((l) => l.includes("glob")));

    const cyclic = await build({
      "src/lib.rs": lines(`pub use crate::a::x;`, `pub mod a;`, `pub mod b;`),
      "src/a.rs": lines(`pub use crate::b::x;`),
      "src/b.rs": lines(`pub use crate::a::x;`),
    });
    const traced = cyclic.traceExport("src/lib.rs", "x");
    assert.equal(traced.status, "unresolved");
    assert.equal(traced.reason, "export-cycle");
  });
});

describe("go", () => {
  const WS = {
    "go.mod": lines(`module example.com/proj`, ``, `go 1.22`),
    "bar/bar.go": lines(
      `package bar`,
      ``,
      `func Exported() int { return helper() }`,
      `func helper() int { return 1 }`,
      `type T struct{}`,
    ),
    "bar/bar_test.go": lines(
      `package bar`,
      ``,
      `func TestExported() { Exported() }`,
    ),
    "main.go": lines(
      `package main`,
      ``,
      `import b "example.com/proj/bar"`,
      ``,
      `func main() { b.Exported() }`,
    ),
    "cmd/main.go": lines(
      `package main`,
      ``,
      `import "example.com/proj/bar"`,
      ``,
      `func main() { bar.Exported() }`,
    ),
  };

  test("go.mod mapping, named/aliased imports, exported names, package exports across files", async () => {
    const graph = await build(WS);
    assert.equal(graph.resolveModule("main.go", "example.com/proj/bar").status, "resolved");
    assert.equal(graph.resolveModule("main.go", "example.com/proj/bar").targetFile, "bar/bar.go");

    const alias = graph.resolveBinding("main.go", "b");
    assert.equal(alias.status, "resolved");
    assert.equal(alias.origin?.file, "bar/bar.go");

    assert.deepEqual(
      graph.listExports("bar/bar.go").map((e) => e.exportedName).sort(),
      ["Exported", "T"],
    );
    // Package exports are visible from any file of the package.
    assert.equal(graph.traceExport("bar/bar_test.go", "Exported").origin?.file, "bar/bar.go");

    // Unnamed import: the package clause name is the local binding.
    const unnamed = graph.resolveBinding("cmd/main.go", "bar");
    assert.equal(unnamed.status, "resolved");
    assert.equal(unnamed.origin?.file, "bar/bar.go");
    assert.equal(unnamed.origin?.kind, "namespace");

    const callers = graph.callersOfBinding("bar/bar.go", "Exported");
    assert.deepEqual(callers.map((c) => c.file), ["bar/bar_test.go", "cmd/main.go", "main.go"]);
    assert.deepEqual(graph.importersOfFile("bar/bar.go").direct.map((e) => e.importerFile), ["cmd/main.go", "main.go"]);
    assert.ok(graph.limits.some((l) => l.includes("go:")));
  });

  test("ambiguous single-segment package suffix is refused, never guessed", async () => {
    const graph = await build({
      "x/util/util.go": lines(`package util`, `func F() {}`),
      "y/util/util.go": lines(`package util`, `func F() {}`),
      "main.go": lines(`package main`, `import "util"`, `func main() { util.F() }`),
    });
    const resolution = graph.resolveModule("main.go", "util");
    assert.equal(resolution.status, "ambiguous");
    assert.deepEqual(resolution.candidates, ["x/util/util.go", "y/util/util.go"]);
  });
});

describe("java", () => {
  const WS = {
    "src/com/example/Bar.java": lines(
      `package com.example;`,
      `public class Bar {`,
      `  public void b() {}`,
      `  private void hidden() {}`,
      `}`,
    ),
    "src/com/example/Foo.java": lines(
      `package com.example;`,
      `public class Foo {`,
      `  void make() { Object o = new Bar(); Bar.b(); }`,
      `}`,
    ),
    "src/other/Use.java": lines(
      `package other;`,
      `import com.example.Bar;`,
      `public class Use { void make() { new Bar(); } }`,
    ),
    "src/other/Wild.java": lines(
      `package other;`,
      `import com.example.*;`,
      `public class Wild { void make() { new Bar(); } }`,
    ),
  };

  test("package paths, class/static/wildcard imports, same-package visibility, callers", async () => {
    const graph = await build(WS);
    assert.deepEqual(
      graph.listExports("src/com/example/Bar.java").map((e) => e.exportedName).sort(),
      ["Bar", "b"],
    );
    assert.equal(graph.resolveModule("src/other/Use.java", "com.example.Bar").targetFile, "src/com/example/Bar.java");

    const imported = graph.resolveBinding("src/other/Use.java", "Bar");
    assert.equal(imported.status, "resolved");
    assert.equal(imported.origin?.file, "src/com/example/Bar.java");
    const samePackage = graph.resolveBinding("src/com/example/Foo.java", "Bar");
    assert.equal(samePackage.status, "resolved");
    assert.equal(samePackage.origin?.file, "src/com/example/Bar.java");

    const callers = graph.callersOfBinding("src/com/example/Bar.java", "Bar");
    assert.deepEqual(
      [...new Set(callers.map((c) => c.file))].sort(),
      ["src/com/example/Foo.java", "src/other/Use.java", "src/other/Wild.java"],
    );
    const wildcardCaller = callers.find((c) => c.file === "src/other/Wild.java");
    assert.equal(wildcardCaller?.confidence, "textual-candidate");
  });

  test("single-segment package visibility resolves same-package types and member callers", async () => {
    const graph = await build({
      "src/demo/Utils.java": lines(
        `package demo;`,
        `public class Utils {`,
        `  public static void printHello() {}`,
        `}`,
      ),
      "src/demo/Main.java": lines(
        `package demo;`,
        `public class Main {`,
        `  public static void main(String[] args) { Utils.printHello(); }`,
        `}`,
      ),
    });
    const binding = graph.resolveBinding("src/demo/Main.java", "Utils");
    assert.equal(binding.status, "resolved");
    assert.equal(binding.origin?.file, "src/demo/Utils.java");
    assert.deepEqual(
      graph.callersOfBinding("src/demo/Utils.java", "printHello").map((c) => c.file),
      ["src/demo/Main.java"],
    );
  });
});

describe("c and cpp", () => {
  test("c: quoted include resolution, declarations, callers only through the include", async () => {
    const graph = await build({
      "include/local.h": lines(`int helper(int v);`, `int other(int v);`),
      "src/main.c": lines(`#include "local.h"`, `int add(int a) { return helper(a); }`),
      "src/decoy.c": lines(`int add(int a) { return helper(a); }`),
    });
    assert.equal(graph.resolveModule("src/main.c", "local.h").targetFile, "include/local.h");
    assert.equal(graph.resolveModule("src/main.c", "stdio.h").status, "external");
    assert.ok(graph.listExports("include/local.h").some((e) => e.exportedName === "helper"));

    const binding = graph.resolveBinding("src/main.c", "helper");
    assert.equal(binding.status, "resolved");
    assert.equal(binding.origin?.file, "include/local.h");

    const callers = graph.callersOfBinding("include/local.h", "helper");
    assert.deepEqual(callers.map((c) => c.file), ["src/main.c"]);
  });

  test("cpp: namespaces, qualified calls, public-only exports", async () => {
    const graph = await build({
      "include/app.hpp": lines(
        `namespace app {`,
        `int free_fn();`,
        `int helper(int v);`,
        `class Box { public: int get(); private: int hidden(); };`,
        `}`,
      ),
      "src/main.cpp": lines(
        `#include "app.hpp"`,
        `int main() { return app::free_fn() + helper(1); }`,
      ),
      "src/decoy.cpp": lines(`int main() { return app::free_fn(); }`),
    });
    const names = graph.listExports("include/app.hpp").map((e) => e.exportedName);
    assert.ok(names.includes("free_fn"));
    assert.ok(names.includes("helper"));
    assert.ok(names.includes("get"));
    assert.ok(!names.includes("hidden"));

    assert.deepEqual(graph.callersOfBinding("include/app.hpp", "free_fn").map((c) => c.file), ["src/main.cpp"]);
    assert.deepEqual(graph.callersOfBinding("include/app.hpp", "helper").map((c) => c.file), ["src/main.cpp"]);
  });
});

describe("csharp", () => {
  const WS = {
    "App/Foo.cs": lines(
      `namespace App {`,
      `  public class Foo {`,
      `    public void M() {}`,
      `  }`,
      `}`,
    ),
    "Other/Program.cs": lines(
      `using App;`,
      `namespace Other {`,
      `  public class Program { void X() { new Foo(); } }`,
      `}`,
    ),
    "Other/Aliased.cs": lines(
      `using F = App.Foo;`,
      `namespace Other {`,
      `  public class Aliased { void Y() { new F(); } }`,
      `}`,
    ),
  };

  test("using/namespace mapping, alias bindings, new callers, exports", async () => {
    const graph = await build(WS);
    assert.ok(graph.listExports("App/Foo.cs").some((e) => e.exportedName === "Foo"));
    assert.ok(graph.listExports("App/Foo.cs").some((e) => e.exportedName === "M"));

    const viaUsing = graph.resolveBinding("Other/Program.cs", "Foo");
    assert.equal(viaUsing.status, "resolved");
    assert.equal(viaUsing.origin?.file, "App/Foo.cs");
    const alias = graph.resolveBinding("Other/Aliased.cs", "F");
    assert.equal(alias.status, "resolved");
    assert.equal(alias.origin?.file, "App/Foo.cs");
    assert.equal(alias.origin?.name, "Foo");

    const callers = graph.callersOfBinding("App/Foo.cs", "Foo");
    assert.deepEqual(callers.map((c) => c.file), ["Other/Aliased.cs", "Other/Program.cs"]);
  });
});

describe("ruby", () => {
  test("require_relative, classes/methods, callers, dynamic require partial", async () => {
    const graph = await build({
      "lib/helper.rb": lines(
        `def helper_top`,
        `  1`,
        `end`,
        ``,
        `class Greeter`,
        `  def greet`,
        `    helper_top()`,
        `  end`,
        `end`,
      ),
      "app/main.rb": lines(
        `require_relative "../lib/helper"`,
        ``,
        `def run_app`,
        `  helper_top()`,
        `end`,
      ),
      "app/dynamic.rb": lines(`require some_var`),
    });
    assert.equal(graph.resolveModule("app/main.rb", "../lib/helper").targetFile, "lib/helper.rb");
    const names = graph.listExports("lib/helper.rb").map((e) => e.exportedName);
    assert.ok(names.includes("Greeter"));
    assert.ok(names.includes("helper_top"));

    const klass = graph.resolveBinding("app/main.rb", "Greeter");
    assert.equal(klass.status, "resolved");
    assert.equal(klass.origin?.file, "lib/helper.rb");

    const callers = graph.callersOfBinding("lib/helper.rb", "helper_top");
    assert.deepEqual([...new Set(callers.map((c) => c.file))].sort(), ["app/main.rb", "lib/helper.rb"]);
    assert.ok(graph.unresolved.some((u) => u.file === "app/dynamic.rb" && u.reason === "dynamic-specifier"));
    assert.ok(graph.limits.some((l) => l.includes("ruby:")));
    assert.equal(isMultilangTestPath("spec/helper_spec.rb"), true);
  });
});

describe("lua", () => {
  test("require dotted path, local module binding, dotted exports, callers", async () => {
    const graph = await build({
      "lib/mymod.lua": lines(
        `local function hidden_local() return 1 end`,
        `function exported_fn() return hidden_local() end`,
        `M = {}`,
        `M.run = function() exported_fn() end`,
      ),
      "main.lua": lines(
        `local M = require("lib.mymod")`,
        `local function go() M.run() end`,
      ),
    });
    assert.equal(graph.resolveModule("main.lua", "lib.mymod").targetFile, "lib/mymod.lua");
    const bound = graph.resolveBinding("main.lua", "M");
    assert.equal(bound.status, "resolved");
    assert.equal(bound.origin?.file, "lib/mymod.lua");

    const names = graph.listExports("lib/mymod.lua").map((e) => e.exportedName);
    assert.ok(names.includes("run"));
    assert.ok(names.includes("exported_fn"));
    assert.ok(!names.includes("hidden_local"));

    assert.deepEqual(graph.callersOfBinding("lib/mymod.lua", "run").map((c) => c.file), ["main.lua"]);
    assert.deepEqual(graph.importersOfFile("lib/mymod.lua").direct.map((e) => e.importerFile), ["main.lua"]);
  });

  test("require-based test importer surfaces for a member export (add)", async () => {
    const files = {
      "src/calculator.lua": lines(
        `local calculator = {}`,
        `function calculator.add(a, b) return a + b end`,
        `return calculator`,
      ),
      "main.lua": lines(
        `local calculator = require("src.calculator")`,
        `local x = calculator.add(1, 2)`,
      ),
      "tests/test_calculator.lua": lines(
        `local calculator = require("src.calculator")`,
        `local y = calculator.add(2, 3)`,
      ),
    };
    const graph = await build(files);
    assert.deepEqual(
      [...new Set(graph.callersOfBinding("src/calculator.lua", "add").map((c) => c.file))].sort(),
      ["main.lua", "tests/test_calculator.lua"],
    );
    // Module (require) bindings import the member's file: both importers,
    // direct, so test classification can select the test file.
    assert.deepEqual(
      graph.importersOfBinding("src/calculator.lua", "add").direct.map((e) => e.importerFile).sort(),
      ["main.lua", "tests/test_calculator.lua"],
    );
    // A name the module does not export must not gain module importers.
    assert.deepEqual(graph.importersOfBinding("src/calculator.lua", "nonexistent").direct, []);

    const loaded = await backend();
    const snapshot = Object.entries(files).map(([path, content]) => ({ path, content }));
    const facts = snapshot.map((i) => extractMultilangSyntaxFactsFromSource(i.content, { path: i.path, backend: loaded }));
    const ws = createQueryWorkspace({ snapshot, multilangFacts: facts });
    const tests = queryTests(ws, { targetFile: "src/calculator.lua", exportedName: "add", typeOnly: "include", limit: 100 });
    assert.deepEqual(
      [...tests.direct.items, ...tests.viaReexport.items].map((e) => e.file),
      ["tests/test_calculator.lua"],
    );
    assert.equal(isMultilangTestPath("tests/test_calculator.lua"), true);
    assert.equal(isMultilangTestPath("test_calculator.lua"), true);
    assert.equal(isMultilangTestPath("src/calculator.lua"), false);
  });
});

describe("php", () => {
  const WS = {
    "lib/helpers.php": lines(`<?php`, `function helperFn() { return 1; }`, `const TOP = 10;`),
    "app/Helper.php": lines(`<?php`, `namespace App\\Lib;`, `require_once '../lib/helpers.php';`, `class Helper { public static function run() { return helperFn(); } }`),
    "app/Greeter.php": lines(`<?php`, `namespace App\\Lib;`, `interface Greeter { public function greet(); }`),
    "app/Dog.php": lines(
      `<?php`,
      `namespace App;`,
      `use App\\Lib\\Helper as H;`,
      `use App\\Lib\\{Greeter};`,
      `require_once '../lib/helpers.php';`,
      `class Dog implements Greeter {`,
      `  public function greet() { return helperFn(); }`,
      `  public function fetch() { $this->greet(); Dog::make(); }`,
      `  public static function make() { H::run(); }`,
      `}`,
    ),
    "app/main.php": lines(
      `<?php`,
      `namespace App;`,
      `require_once '../lib/helpers.php';`,
      `$a = helperFn();`,
      `$b = new Dog();`,
      `Dog::make();`,
      `\\App\\Lib\\Helper::run();`,
    ),
    "tests/DogTest.php": lines(
      `<?php`,
      `namespace Tests;`,
      `use App\\Dog;`,
      `class DogTest extends Dog { public function testFetch() { $d = new Dog(); $d->fetch(); } }`,
    ),
    "app/dyn.php": lines(`<?php`, `include_once $p;`),
  };

  test("namespace/use aliases/group, require include mapping, exports, bindings, callers, importers, tests", async () => {
    const graph = await build(WS);
    assert.ok(graph.files.includes("app/Dog.php"));
    assert.deepEqual(graph.listExports("lib/helpers.php").map((e) => e.exportedName).sort(), ["TOP", "helperFn"]);
    assert.ok(graph.listExports("app/Helper.php").some((e) => e.exportedName === "Helper"));

    const helper = graph.resolveBinding("app/Dog.php", "H");
    assert.equal(helper.status, "resolved");
    assert.equal(helper.origin?.file, "app/Helper.php");
    assert.equal(helper.origin?.name, "Helper");
    const greeter = graph.resolveBinding("app/Dog.php", "Greeter");
    assert.equal(greeter.status, "resolved");
    assert.equal(greeter.origin?.file, "app/Greeter.php");

    assert.equal(graph.resolveModule("app/Dog.php", "../lib/helpers.php").targetFile, "lib/helpers.php");
    assert.equal(graph.resolveModule("app/Dog.php", "App\\Lib\\Helper").targetFile, "app/Helper.php");
    assert.equal(graph.resolveModule("app/main.php", "\\App\\Lib\\Helper").targetFile, "app/Helper.php");

    const callerFiles = (file: string, name: string) => [...new Set(graph.callersOfBinding(file, name).map((c) => c.file))].sort();
    assert.deepEqual(callerFiles("lib/helpers.php", "helperFn"), ["app/Dog.php", "app/Helper.php", "app/main.php"]);
    assert.deepEqual(callerFiles("app/Helper.php", "run"), ["app/Dog.php", "app/main.php"]);
    assert.deepEqual(callerFiles("app/Dog.php", "Dog"), ["app/main.php", "tests/DogTest.php"]);
    assert.deepEqual(callerFiles("app/Dog.php", "make"), ["app/Dog.php", "app/main.php"]);
    assert.ok(callerFiles("app/Dog.php", "fetch").includes("tests/DogTest.php"));
    assert.ok(callerFiles("app/Dog.php", "greet").includes("app/Dog.php"));

    assert.ok(graph.importersOfBinding("app/Helper.php", "Helper").direct.some((e) => e.importerFile === "app/Dog.php"));
    assert.ok(graph.importersOfBinding("app/Dog.php", "Dog").direct.some((e) => e.importerFile === "tests/DogTest.php"));
    assert.ok(graph.importersOfBinding("lib/helpers.php", "helperFn").direct.some((e) => e.importerFile === "app/Dog.php"));
    assert.ok(graph.unresolved.some((u) => u.file === "app/dyn.php" && u.reason.includes("dynamic")));
    assert.ok(graph.limits.some((l) => l.includes("php:")));

    assert.equal(isMultilangTestPath("tests/DogTest.php"), true);
    assert.equal(isMultilangTestPath("src/DogTest.php"), true);
    assert.equal(isMultilangTestPath("src/Dog.php"), false);
  });

  test("queryTests surfaces PHPUnit-style test importers through the multilang graph", async () => {
    const loaded = await backend();
    const inputs = Object.entries(WS).map(([path, content]) => ({ path, content }));
    const facts: MultilangSyntaxFileFacts[] = [];
    for (const input of inputs) {
      if (loaded.ensureLanguage) await loaded.ensureLanguage("php");
      facts.push(extractMultilangSyntaxFactsFromSource(input.content, { path: input.path, backend: loaded }));
    }
    const ws = createQueryWorkspace({ snapshot: inputs, multilangFacts: facts });
    const tests = queryTests(ws, { targetFile: "app/Dog.php", exportedName: "Dog", typeOnly: "include", limit: 100 });
    assert.deepEqual([...tests.direct.items, ...tests.viaReexport.items].map((e) => e.file), ["tests/DogTest.php"]);
  });
});

describe("bash", () => {
  test("source resolution, function definitions/callers, honest dynamic-source limit", async () => {
    const graph = await build({
      "lib/lib.sh": lines(`helper() {`, `  echo hi`, `}`, ``, `other_fn() {`, `  helper`, `}`),
      "scripts/main.sh": lines(`source ../lib/lib.sh`, ``, `helper "x"`),
    });
    assert.equal(graph.resolveModule("scripts/main.sh", "../lib/lib.sh").targetFile, "lib/lib.sh");
    assert.deepEqual(graph.listExports("lib/lib.sh").map((e) => e.exportedName), ["helper", "other_fn"]);

    const binding = graph.resolveBinding("scripts/main.sh", "helper");
    assert.equal(binding.status, "resolved");
    assert.equal(binding.origin?.file, "lib/lib.sh");
    assert.deepEqual(
      [...new Set(graph.callersOfBinding("lib/lib.sh", "helper").map((c) => c.file))].sort(),
      ["lib/lib.sh", "scripts/main.sh"],
    );
    assert.deepEqual(graph.importersOfFile("lib/lib.sh").direct.map((e) => e.importerFile), ["scripts/main.sh"]);
    assert.ok(graph.limits.some((l) => l.includes("bash:")));
  });
});

describe("json and yaml", () => {
  test("no code relationships; top-level keys are the only declarations", async () => {
    const graph = await build({
      "data.json": lines(`{"name": "x", "version": 3}`),
      "config.yaml": lines(`name: x`, `enabled: true`),
    });
    assert.deepEqual(graph.files, ["config.yaml", "data.json"]);
    assert.deepEqual(graph.listExports("data.json").map((e) => e.exportedName), ["name", "version"]);
    const traced = graph.traceExport("data.json", "name");
    assert.equal(traced.status, "resolved");
    assert.equal(traced.origin?.kind, "json");
    assert.deepEqual(graph.listExports("config.yaml").map((e) => e.exportedName), ["name", "enabled"]);
    assert.deepEqual(graph.importersOfFile("data.json"), { direct: [], viaReexport: [] });
    assert.deepEqual(graph.callersOfBinding("data.json", "name"), []);
    assert.ok(graph.limits.some((l) => l.includes("json/yaml:")));
  });
});

describe("shared graph contracts", () => {
  test("deterministic, no input mutation, invalid paths recorded, caps honoured", async () => {
    const snapshot = {
      "b.py": lines(`from a import f`, `def g():`, `    return f()`),
      "a.py": lines(`def f():`, `    return 1`),
      "../evil.py": lines(`def f():`, `    return 0`),
    };
    const loaded = await backend();
    const inputs = Object.entries(snapshot).map(([path, content]) => ({ path, content }));
    const facts = inputs
      .filter((i) => multilangGrammarForPath(i.path) !== null)
      .map((i) => {
        if (loaded.ensureLanguage) return loaded.ensureLanguage("python").then(() => extractMultilangSyntaxFactsFromSource(i.content, { path: i.path, backend: loaded }));
        return extractMultilangSyntaxFactsFromSource(i.content, { path: i.path, backend: loaded });
      });
    const resolvedFacts = await Promise.all(facts);
    const before = JSON.stringify({ inputs, facts: resolvedFacts });
    const first = createMultilangResolverGraph(inputs, resolvedFacts);
    const second = createMultilangResolverGraph(inputs, resolvedFacts);
    assert.equal(JSON.stringify({ inputs, facts: resolvedFacts }), before);
    assert.deepEqual(first.files, second.files);
    assert.deepEqual(first.unresolved, second.unresolved);
    assert.deepEqual(first.listExports("a.py"), second.listExports("a.py"));
    assert.deepEqual(first.files, ["a.py", "b.py"]);
    assert.ok(first.invalidPaths.some((p) => p.path === "../evil.py"));

    const capped = createMultilangResolverGraph(inputs, resolvedFacts, { maxFiles: 1 });
    assert.deepEqual(capped.files, ["a.py"]);
    assert.ok(capped.limits.some((l) => l.includes("maxFiles")));
  });

  test("test path heuristics cover the common multilang layouts", () => {
    assert.equal(isMultilangTestPath("pkg/test_thing.py"), true);
    assert.equal(isMultilangTestPath("pkg/thing_test.go"), true);
    assert.equal(isMultilangTestPath("src/ThingTest.java"), true);
    assert.equal(isMultilangTestPath("tests/ThingTests.cs"), true);
    assert.equal(isMultilangTestPath("spec/thing_spec.rb"), true);
    assert.equal(isMultilangTestPath("lua/thing_test.lua"), true);
    assert.equal(isMultilangTestPath("lua/test_thing.lua"), true);
    assert.equal(isMultilangTestPath("tests/run.sh"), true);
    assert.equal(isMultilangTestPath("src/thing.py"), false);
    assert.equal(isMultilangTestPath("src/latest.py"), false);
  });

  test("JS/TS resolver parity is unaffected by this module", async () => {
    const loaded = await backend();
    const tsFacts = [extractMultilangSyntaxFactsFromSource(lines(`export const x = 1;`), { path: "ax.ts", backend: loaded })];
    void tsFacts;
    const jsGraph = createJsResolverGraph(
      [
        { path: "src/a.ts", content: `export function f(): number { return 1; }\n` },
        { path: "src/b.ts", content: `import { f } from "./a";\nexport const y = f();\n` },
      ],
      [],
    );
    assert.equal(jsGraph.files.length, 2);
    assert.equal(jsGraph.resolveModule("src/b.ts", "./a").status, "resolved");
    assert.equal(jsGraph.resolveBinding("src/b.ts", "f").status, "unresolved"); // no JS facts supplied to either graph
  });
});

describe("sfc + custom file-level resolver (T22)", () => {
  const VUE_WS = {
    "src/components/CalculatorButton.vue": lines(
      `<script setup lang="ts">`,
      `const label = 'x'`,
      `function handleClick() { return label }`,
      `</script>`,
      `<template><button @click="handleClick">{{ label }}</button></template>`,
    ),
    "src/components/CalculatorInput.vue": lines(
      `<script setup lang="ts">`,
      `import CalculatorButton from './CalculatorButton.vue'`,
      `import { formatLabel } from '../utils/format'`,
      `const shown = formatLabel('a')`,
      `</script>`,
      `<template><CalculatorButton :label="shown" /></template>`,
    ),
    "src/utils/format.ts": lines(`export function formatLabel(s: string) { return s }`),
  };

  test("vue: component default export importers and template-usage callers; TS-target imports stay unresolved in this graph", async () => {
    const graph = await build(VUE_WS);
    assert.equal(graph.resolveModule("src/components/CalculatorInput.vue", "./CalculatorButton.vue").status, "resolved");
    assert.equal(graph.resolveModule("src/components/CalculatorInput.vue", "./CalculatorButton.vue").targetFile, "src/components/CalculatorButton.vue");
    const importers = graph.importersOfBinding("src/components/CalculatorButton.vue", "default");
    assert.deepEqual(importers.direct.map((i) => i.importerFile), ["src/components/CalculatorInput.vue"]);
    const callers = graph.callersOfBinding("src/components/CalculatorButton.vue", "default");
    assert.deepEqual(callers.map((c) => c.file), ["src/components/CalculatorInput.vue"]);
    // Cross-graph honesty: a TS file has no multilang facts here, so this
    // graph must not claim to trace the formatLabel binding origin.
    const trace = graph.traceExport("src/utils/format.ts", "formatLabel");
    assert.notEqual(trace.status, "resolved");
  });

  test("svelte $lib alias and astro relative component imports resolve", async () => {
    const graph = await build({
      "src/lib/components/Header.svelte": lines(`<script lang="ts">export const title = 'x'</script>`, `<header>{title}</header>`),
      "src/routes/+layout.svelte": lines(
        `<script lang="ts">`,
        `import Header from '$lib/components/Header.svelte'`,
        `</script>`,
        `<Header />`,
      ),
      "src/components/Card.astro": lines(`---`, `const t = 'x'`, `---`, `<p>{t}</p>`),
      "src/pages/index.astro": lines(`---`, `import Card from '../components/Card.astro'`, `---`, `<Card />`),
    });
    assert.equal(graph.resolveModule("src/routes/+layout.svelte", "$lib/components/Header.svelte").targetFile, "src/lib/components/Header.svelte");
    assert.deepEqual(graph.importersOfBinding("src/lib/components/Header.svelte", "default").direct.map((i) => i.importerFile), ["src/routes/+layout.svelte"]);
    assert.deepEqual(graph.callersOfBinding("src/lib/components/Header.svelte", "default").map((c) => c.file), ["src/routes/+layout.svelte"]);
    assert.deepEqual(graph.importersOfBinding("src/components/Card.astro", "default").direct.map((i) => i.importerFile), ["src/pages/index.astro"]);
  });

  test("xml include edge and liquid include resolve as file edges; properties keys trace as exports", async () => {
    const graph = await build({
      "mapper.xml": lines(
        `<mapper namespace="com.example.UserMapper">`,
        `  <select id="findUser"><include refid="frag.xml"/></select>`,
        `</mapper>`,
      ),
      "frag.xml": lines(`<sql id="userCols">id, name</sql>`),
      "page.liquid": lines(`{% include 'header.liquid' %}`),
      "header.liquid": lines(`<h1>hi</h1>`),
      "app.properties": lines(`app.name=Demo`, `app.port=8080`),
    });
    assert.equal(graph.resolveModule("mapper.xml", "frag.xml").targetFile, "frag.xml");
    assert.equal(graph.resolveModule("page.liquid", "header.liquid").targetFile, "header.liquid");
    const trace = graph.traceExport("app.properties", "app.name");
    assert.equal(trace.status, "resolved");
    assert.equal(trace.origin?.file, "app.properties");
    assert.equal(graph.limits.some((l) => l.includes("vue/svelte/astro")), false);
  });
});

describe("T22 WASM AST languages + ArkTS/Razor (resolver)", () => {
  test("dart: file import resolves, binding traces with verified confidence, callers + exports + limits", async () => {
    const graph = await build({
      "src/helper.dart": lines(
        `String helperFn() => 'x';`,
        `class HelperThing {}`,
      ),
      "src/greeter.dart": lines(
        `import 'helper.dart';`,
        `class Greeter {`,
        `  String greet() { return helperFn(); }`,
        `}`,
      ),
      "src/dyn.dart": lines(
        `void run() { print(helperFn()); }`,
      ),
    });
    assert.equal(graph.resolveModule("src/greeter.dart", "helper.dart").targetFile, "src/helper.dart");
    const binding = graph.resolveBinding("src/greeter.dart", "helperFn");
    assert.equal(binding.status, "resolved", JSON.stringify(binding));
    assert.equal(binding.origin?.file, "src/helper.dart");
    assert.ok(["resolved-config", "verified-syntax"].includes(binding.confidence), JSON.stringify(binding));
    assert.ok(graph.listExports("src/helper.dart").some((e) => e.exportedName === "helperFn"));
    const callers = graph.callersOfBinding("src/helper.dart", "helperFn");
    assert.ok(callers.some((c) => c.file === "src/greeter.dart"), JSON.stringify(callers));
    assert.ok(graph.limits.some((l) => l.includes("WASM AST") && l.includes("partial")), graph.limits.join("\n"));
    assert.equal(graph.limits.some((l) => l.includes("no AST grammar installed")), false, graph.limits.join("\n"));
  });

  test("swift: bare module imports stay external/unresolved, never fabricated resolved", async () => {
    const graph = await build({
      "src/a.swift": lines(`import Foundation`, `func greetSwift() { helperSwift() }`),
      "src/b.swift": lines(`func helperSwift() {}`),
    });
    const res = graph.resolveModule("src/a.swift", "Foundation");
    assert.notEqual(res.status, "resolved", JSON.stringify(res));
    assert.ok(graph.listExports("src/b.swift").some((e) => e.exportedName === "helperSwift"));
  });

  test("solidity/erlang/terraform: relative import/include/module-source resolve with verified confidence", async () => {
    const graph = await build({
      "src/Helper.sol": lines(`contract Helper { function help() public pure returns (uint) { return 1; } }`),
      "src/Greeter.sol": lines(`import "./Helper.sol";`, `contract Greeter { function greet() public { helper(); } }`),
      "src/greeter.erl": lines(`-module(greeter).`, `-include("helper.hrl").`, `greet(Name) -> helper(Name).`),
      "src/helper.hrl": lines(`-record(helper_state, {name}).`),
      "main.tf": lines(`module "vpc" { source = "./vpc" }`),
      "vpc.tf": lines(`variable "region" {}`),
    });
    assert.equal(graph.resolveModule("src/Greeter.sol", "./Helper.sol").targetFile, "src/Helper.sol");
    assert.equal(graph.resolveModule("src/greeter.erl", "helper.hrl").targetFile, "src/helper.hrl");
    assert.equal(graph.resolveModule("main.tf", "./vpc").targetFile, "vpc.tf");
    assert.ok(graph.listExports("src/Helper.sol").some((e) => e.exportedName === "help" || e.exportedName === "Helper"), JSON.stringify(graph.listExports("src/Helper.sol")));
    const binding = graph.resolveBinding("src/Greeter.sol", "Helper");
    assert.ok(["resolved", "unresolved"].includes(binding.status));
    if (binding.status === "resolved") assert.ok(["resolved-config", "verified-syntax"].includes(binding.confidence), JSON.stringify(binding));
  });

  test("arkts: relative .ets import resolves inside the multilang graph", async () => {
    const graph = await build({
      "src/helper.ets": lines(`export function helperFn(): string { return 'x' }`),
      "src/main.ets": lines(`import { helperFn } from './helper.ets'`, `export function runArkts() { return helperFn() }`),
    });
    assert.equal(graph.resolveModule("src/main.ets", "./helper.ets").targetFile, "src/helper.ets");
    assert.ok(graph.listExports("src/helper.ets").some((e) => e.exportedName === "helperFn"));
  });

  test("arkts: extensionless relative import resolves and its plain call is a caller", async () => {
    const graph = await build({
      "src/helper.ets": lines(`export function helper() { return 1 }`),
      "src/main.ets": lines(`import { helper } from './helper'`, `export function main() { return helper() }`),
    });
    assert.equal(graph.resolveModule("src/main.ets", "./helper").targetFile, "src/helper.ets");
    const callers = graph.callersOfBinding("src/helper.ets", "helper");
    assert.ok(callers.some((c) => c.file === "src/main.ets"), JSON.stringify(callers));
    const imps = graph.importersOfBinding("src/helper.ets", "helper");
    assert.ok([...imps.direct, ...imps.viaReexport].some((i) => i.importerFile === "src/main.ets"), JSON.stringify(imps));
  });

  test("swift: same-module static member call Utils.calculateArea resolves to the unique owner decl", async () => {
    const graph = await build({
      "src/utils.swift": lines(`public struct Utils {`, `  public static func calculateArea(radius: Double) -> Double { return radius }`, `}`),
      "src/main.swift": lines(`func main() {`, `  let area = Utils.calculateArea(radius: 5.0)`, `  _ = area`, `}`),
    });
    const callers = graph.callersOfBinding("src/utils.swift", "calculateArea");
    assert.ok(callers.some((c) => c.file === "src/main.swift"), JSON.stringify(callers));
  });

  test("swift decoy: two same-named owner types make the member call ambiguous, never guessed", async () => {
    const graph = await build({
      "src/a.swift": lines(`public struct Utils { public static func calculateArea(radius: Double) -> Double { return radius } }`),
      "src/b.swift": lines(`public struct Utils { public static func calculateArea(radius: Double) -> Double { return radius } }`),
      "src/main.swift": lines(`func main() { let area = Utils.calculateArea(radius: 5.0); _ = area }`),
    });
    for (const target of ["src/a.swift", "src/b.swift"]) {
      const callers = graph.callersOfBinding(target, "calculateArea");
      assert.equal(callers.some((c) => c.file === "src/main.swift"), false, JSON.stringify(callers));
    }
  });

  test("kotlin: same-package object member call resolves; scala: same-package object member call resolves", async () => {
    const kotlin = await build({
      "src/main/kotlin/test_repo/Utils.kt": lines(`package test_repo`, ``, `object Utils {`, `  fun printHello() { println("x") }`, `}`),
      "src/main/kotlin/test_repo/Main.kt": lines(`package test_repo`, ``, `object Main {`, `  fun main(args: Array<String>) { Utils.printHello() }`, `}`),
    });
    assert.ok(kotlin.callersOfBinding("src/main/kotlin/test_repo/Utils.kt", "printHello").some((c) => c.file === "src/main/kotlin/test_repo/Main.kt"), JSON.stringify(kotlin.callersOfBinding("src/main/kotlin/test_repo/Utils.kt", "printHello")));
    const scala = await build({
      "Utils.scala": lines(`package com.example`, ``, `object Utils {`, `  def multiply(x: Int, y: Int): Int = x * y`, `}`),
      "Main.scala": lines(`package com.example`, ``, `object Main {`, `  def main(args: Array[String]): Unit = { val r = Utils.multiply(3, 4); println(r) }`, `}`),
    });
    assert.ok(scala.callersOfBinding("Utils.scala", "multiply").some((c) => c.file === "Main.scala"), JSON.stringify(scala.callersOfBinding("Utils.scala", "multiply")));
  });

  test("dart: library-import plain call resolves despite a same-named method in an unrelated class; shadowed top-level stays honest", async () => {
    const graph = await build({
      "lib/helper.dart": lines(`int subtract(int a, int b) { return a - b; }`),
      "lib/main.dart": lines(
        `import 'helper.dart';`,
        `class Calculator {`,
        `  int performSubtract(int a, int b) { return subtract(a, b); }`,
        `}`,
        `class CalculatorInterface {`,
        `  int subtract(int a, int b) { return a - b; }`,
        `}`,
      ),
    });
    const callers = graph.callersOfBinding("lib/helper.dart", "subtract");
    assert.ok(callers.some((c) => c.file === "lib/main.dart"), JSON.stringify(callers));
    const imps = graph.importersOfBinding("lib/helper.dart", "subtract");
    assert.ok([...imps.direct, ...imps.viaReexport].some((i) => i.importerFile === "lib/main.dart"), JSON.stringify(imps));
    const shadowed = await build({
      "lib/helper.dart": lines(`int subtract(int a, int b) { return a - b; }`),
      "lib/main.dart": lines(`import 'helper.dart';`, `int subtract(int a, int b) { return a - b; }`, `int run(int a, int b) { return subtract(a, b); }`),
    });
    assert.equal(shadowed.callersOfBinding("lib/helper.dart", "subtract").some((c) => c.file === "lib/main.dart"), false, JSON.stringify(shadowed.callersOfBinding("lib/helper.dart", "subtract")));
  });

  test("r: package function called unqualified after library(workspacePackage) resolves via the unique snapshot decl", async () => {
    const graph = await build({
      DESCRIPTION: lines(`Package: testpackage`, `Version: 0.1.0`),
      "R/utils.R": lines(`create_data_frame <- function(n = 100) {`, `  data.frame(id = 1:n)`, `}`),
      "examples/analysis.R": lines(`library(testpackage)`, `sample_data <- create_data_frame(n = 50)`),
    });
    const callers = graph.callersOfBinding("R/utils.R", "create_data_frame");
    assert.ok(callers.some((c) => c.file === "examples/analysis.R"), JSON.stringify(callers));
  });

  test("r: quoted/require workspace-package loads bind; character.only=TRUE variable arg does not", async () => {
    const graph = await build({
      DESCRIPTION: lines(`Package: testpackage`),
      "R/utils.R": lines(`create_data_frame <- function(n = 100) { n }`),
      "a.R": lines(`library("testpackage", character.only = TRUE)`, `x <- create_data_frame(1)`),
      "b.R": lines(`require('testpackage')`, `y <- create_data_frame(2)`),
      "c.R": lines(`library(pkg_var, character.only = TRUE)`, `z <- create_data_frame(3)`),
      "d.R": lines(`library(testpackage, character.only = FALSE)`, `w <- create_data_frame(4)`),
    });
    const files = graph.callersOfBinding("R/utils.R", "create_data_frame").map((c) => c.file);
    assert.ok(files.includes("a.R"), JSON.stringify(files));
    assert.ok(files.includes("b.R"), JSON.stringify(files));
    assert.ok(files.includes("d.R"), JSON.stringify(files));
    assert.ok(!files.includes("c.R"), `character.only=TRUE unquoted arg is a variable, not a package name: ${JSON.stringify(files)}`);
  });

  test("r: library(stats) decoy (unqualified and stats:: qualified) never binds to workspace median", async () => {
    const graph = await build({
      DESCRIPTION: lines(`Package: testpackage`),
      "R/utils.R": lines(`median <- function(x) { 1 }`),
      "decoy-unqualified.R": lines(`library(stats)`, `m <- median(c(1, 2))`),
      "decoy-qualified.R": lines(`library(stats)`, `k <- stats::median(c(1, 2))`),
    });
    const callers = graph.callersOfBinding("R/utils.R", "median");
    assert.deepEqual(callers, [], JSON.stringify(callers));
  });

  test("r: no DESCRIPTION / non-matching DESCRIPTION means no package-function binding", async () => {
    const noDesc = await build({
      "R/utils.R": lines(`create_data_frame <- function(n = 100) { n }`),
      "examples/analysis.R": lines(`library(testpackage)`, `sample_data <- create_data_frame(n = 50)`),
    });
    assert.deepEqual(noDesc.callersOfBinding("R/utils.R", "create_data_frame"), []);
    const wrongDesc = await build({
      DESCRIPTION: lines(`Package: otherpkg`),
      "R/utils.R": lines(`median <- function(x) { 1 }`),
      "decoy.R": lines(`library(stats)`, `m <- median(c(1, 2))`),
    });
    assert.deepEqual(wrongDesc.callersOfBinding("R/utils.R", "median"), []);
  });

  test("r: source() edge to the target binds without any library() load", async () => {
    const graph = await build({
      "R/utils.R": lines(`create_data_frame <- function(n = 100) { n }`),
      "script.R": lines(`source("R/utils.R")`, `x <- create_data_frame(1)`),
    });
    const callers = graph.callersOfBinding("R/utils.R", "create_data_frame");
    assert.ok(callers.some((c) => c.file === "script.R"), JSON.stringify(callers));
  });

  test("r: workspace-package qualified call binds; query coverage stays honest for the stats decoy", async () => {
    const loaded = await backend();
    await ensureWasmGrammar("r");
    const map: Record<string, string> = {
      DESCRIPTION: lines(`Package: testpackage`),
      "R/utils.R": lines(`create_data_frame <- function(n = 100) { n }`, `median <- function(x) { 1 }`),
      "qualified.R": lines(`v <- testpackage::create_data_frame(1)`),
      "decoy.R": lines(`library(stats)`, `m <- stats::median(c(1, 2))`, `u <- median(c(1, 2))`),
    };
    const inputs = Object.entries(map).map(([path, content]) => ({ path, content }));
    const facts: MultilangSyntaxFileFacts[] = [];
    for (const input of inputs) {
      const grammar = multilangGrammarForPath(input.path);
      if (grammar === null) continue;
      facts.push(extractMultilangSyntaxFactsFromSource(input.content, { path: input.path, backend: loaded }));
    }
    const ws = createQueryWorkspace({ snapshot: inputs, multilangFacts: facts });
    const positive = queryCallers(ws, { targetFile: "R/utils.R", exportedName: "create_data_frame" });
    assert.ok(positive.items.some((c) => c.file === "qualified.R"), JSON.stringify(positive.items));
    const decoy = queryCallers(ws, { targetFile: "R/utils.R", exportedName: "median" });
    assert.deepEqual(decoy.items, [], JSON.stringify(decoy.items));
    assert.notEqual(decoy.coverage, "complete-within-scope", `stats decoy must not claim complete coverage: ${decoy.coverage}`);
  });

  test("r: multi-package — load/qualifier must match the TARGET's owning package", async () => {
    const graph = await build({
      "alphapkg/DESCRIPTION": lines(`Package: alphapkg`),
      "alphapkg/R/alpha.R": lines(`alphaOnly <- function() { 1 }`),
      "betapkg/DESCRIPTION": lines(`Package: betapkg`),
      "betapkg/R/beta.R": lines(`betaOnly <- function() { 2 }`),
      "caller.R": lines(
        `library(alphapkg)`,
        `a <- alphaOnly()`,
        `b <- betaOnly()`,
        `c <- alphapkg::betaOnly()`,
        `d <- alphapkg::alphaOnly()`,
        `e <- betapkg::betaOnly()`,
      ),
    });
    const alphaCallees = graph.callersOfBinding("alphapkg/R/alpha.R", "alphaOnly").map((c) => c.calleeText).sort();
    assert.deepEqual(alphaCallees, ["alphaOnly", "alphapkg::alphaOnly"], JSON.stringify(alphaCallees));
    const betaCallees = graph.callersOfBinding("betapkg/R/beta.R", "betaOnly").map((c) => c.calleeText);
    assert.deepEqual(betaCallees, ["betapkg::betaOnly"], `library(alphapkg) and alphapkg:: must not attribute to betapkg: ${JSON.stringify(betaCallees)}`);
  });

  test("r: nested DESCRIPTION shadows outer package; duplicate package names abstain", async () => {
    const graph = await build({
      DESCRIPTION: lines(`Package: rootpkg`),
      "R/root.R": lines(`rootFn <- function() { 1 }`),
      "sub/DESCRIPTION": lines(`Package: subpkg`),
      "sub/R/sub.R": lines(`subFn <- function() { 2 }`),
      "x/DESCRIPTION": lines(`Package: dup`),
      "x/R/x.R": lines(`dupFn <- function() { 3 }`),
      "y/DESCRIPTION": lines(`Package: dup`),
      "caller-root.R": lines(`library(rootpkg)`, `a <- subFn()`, `b <- rootFn()`),
      "caller-sub.R": lines(`library(subpkg)`, `c <- subFn()`),
      "caller-dup.R": lines(`library(dup)`, `d <- dupFn()`, `e <- dup::dupFn()`),
    });
    const subCallers = graph.callersOfBinding("sub/R/sub.R", "subFn");
    assert.deepEqual(subCallers.map((c) => c.file), ["caller-sub.R"], `only library(subpkg) binds subFn; library(rootpkg) must not: ${JSON.stringify(subCallers)}`);
    const rootCallers = graph.callersOfBinding("R/root.R", "rootFn");
    assert.deepEqual(rootCallers.map((c) => c.file), ["caller-root.R"], JSON.stringify(rootCallers));
    assert.deepEqual(graph.callersOfBinding("x/R/x.R", "dupFn"), [], "ambiguous duplicate package name must abstain");
  });

  test("vbnet: same-file instance member call in assignment resolves to the unique method", async () => {
    const graph = await build({
      "Module1.vb": lines(
        `Module Module1`,
        `  Sub Main()`,
        `    Dim calculator As New Calculator()`,
        `    Dim result As Integer = calculator.Add(5, 3)`,
        `  End Sub`,
        `End Module`,
        `Class Calculator`,
        `  Public Function Add(a As Integer, b As Integer) As Integer`,
        `    Return a + b`,
        `  End Function`,
        `End Class`,
      ),
    });
    const callers = graph.callersOfBinding("Module1.vb", "Add");
    assert.ok(callers.some((c) => c.file === "Module1.vb" && c.calleeText === "calculator.Add"), JSON.stringify(callers));
  });

  test("erlang: remote module:function call resolves to the owning module file", async () => {
    const graph = await build({
      "src/utils.erl": lines(`-module(utils).`, `capitalize([]) -> [];`, `capitalize([H|T]) -> [H|T].`),
      "test/utils_tests.erl": lines(`-module(utils_tests).`, `capitalize_test() -> utils:capitalize("hello").`),
    });
    const callers = graph.callersOfBinding("src/utils.erl", "capitalize");
    assert.ok(callers.some((c) => c.file === "test/utils_tests.erl"), JSON.stringify(callers));
  });

  test("terraform: var.<name> reference in a sibling .tf file resolves to the variable declaration", async () => {
    const graph = await build({
      "variables.tf": lines(`variable "aws_region" {`, `  default = "us-west-2"`, `}`),
      "main.tf": lines(`resource "aws_instance" "web" {`, `  region = var.aws_region`, `}`),
    });
    const callers = graph.callersOfBinding("variables.tf", "aws_region");
    assert.ok(callers.some((c) => c.file === "main.tf"), JSON.stringify(callers));
  });

  test("razor: component-file member call @Greeter.Greet() resolves to the .cshtml @code method", async () => {
    const graph = await build({
      "Greeter.cshtml": lines(`@code {`, `  public string Greet() { return "x"; }`, `}`),
      "Index.cshtml": lines(`@using Lib`, `<p>@Greeter.Greet()</p>`),
    });
    const callers = graph.callersOfBinding("Greeter.cshtml", "Greet");
    assert.ok(callers.some((c) => c.file === "Index.cshtml"), JSON.stringify(callers));
  });

  test("cobol: CALL \"HELPER\" resolves to the PROGRAM-ID declaration in the other file", async () => {
    const graph = await build({
      "HELPER.cbl": lines(`       IDENTIFICATION DIVISION.`, `       PROGRAM-ID. HELPER.`, `       PROCEDURE DIVISION.`, `       RUN-PARA.`, `           DISPLAY "hi".`),
      "MAIN.cbl": lines(`       IDENTIFICATION DIVISION.`, `       PROGRAM-ID. GREETER.`, `       PROCEDURE DIVISION.`, `       MAIN-PARA.`, `           CALL "HELPER".`),
    });
    const callers = graph.callersOfBinding("HELPER.cbl", "HELPER");
    assert.ok(callers.some((c) => c.file === "MAIN.cbl"), JSON.stringify(callers));
  });

  test("objc: message send to an instance whose header is imported resolves; header import counts as importer of the implementation", async () => {
    const graph = await build({
      "Helper.h": lines(`#import <Foundation/Foundation.h>`, `@interface Helper : NSObject`, `- (NSInteger)greetHelper;`, `@end`),
      "Helper.m": lines(`#import "Helper.h"`, `@implementation Helper`, `- (NSInteger)greetHelper { return 1; }`, `@end`),
      "Main.m": lines(`#import "Helper.h"`, `@implementation Main`, `- (void)run { Helper *h = [[Helper alloc] init]; [h greetHelper]; }`, `@end`),
    });
    const callers = graph.callersOfBinding("Helper.m", "greetHelper");
    assert.ok(callers.some((c) => c.file === "Main.m"), JSON.stringify(callers));
    const imps = graph.importersOfBinding("Helper.m", "greetHelper");
    assert.ok([...imps.direct, ...imps.viaReexport].some((i) => i.importerFile === "Main.m"), JSON.stringify(imps));
  });

  test("luau: relative require binds the whole module; the require site is a direct importer of its members", async () => {
    const graph = await build({
      "src/module.luau": lines(`local function process(data: { name: string }): string`, `  return data.name`, `end`, `return { process = process }`),
      "src/init.luau": lines(`local module = require("./module")`, `local function main()`, `  return module.process({ name = "x" })`, `end`),
    });
    assert.equal(graph.resolveModule("src/init.luau", "./module").targetFile, "src/module.luau");
    assert.equal(graph.resolveModule("src/init.luau", "./module.luau").targetFile, "src/module.luau");
    const imps = graph.importersOfBinding("src/module.luau", "process");
    assert.ok(imps.direct.some((i) => i.importerFile === "src/init.luau"), JSON.stringify(imps));
    const callers = graph.callersOfBinding("src/module.luau", "process");
    assert.ok(callers.some((c) => c.file === "src/init.luau"), JSON.stringify(callers));
    assert.equal(graph.unresolved.some((u) => u.file === "src/init.luau" && u.reason === "export-not-found"), false, JSON.stringify(graph.unresolved));
  });

  test("luau: dotted, script-relative and @alias requires resolve uniquely; unknown/ambiguous stay unresolved", async () => {
    const graph = await build({
      ".luaurc": lines(`{ "aliases": { "Packages": "Packages/" } }`),
      "Packages/Foo.luau": lines(`local function foo() return 1 end`, `return { foo = foo }`),
      "src/Helper.luau": lines(`local function help() return 2 end`, `return { help = help }`),
      "src/Module.luau": lines(`local function run() return 3 end`, `return { run = run }`),
      "src/main.luau": lines(
        `local a = require("src.Helper")`,
        `local b = require(script.Module)`,
        `local c = require("@Packages/Foo")`,
        `local d = require("./missing")`,
        `local e = require(someVar)`,
      ),
    });
    assert.equal(graph.resolveModule("src/main.luau", "src.Helper").targetFile, "src/Helper.luau", JSON.stringify(graph.resolveModule("src/main.luau", "src.Helper")));
    assert.equal(graph.resolveModule("src/main.luau", "script.Module").targetFile, "src/Module.luau", JSON.stringify(graph.resolveModule("src/main.luau", "script.Module")));
    assert.equal(graph.resolveModule("src/main.luau", "@Packages/Foo").targetFile, "Packages/Foo.luau", JSON.stringify(graph.resolveModule("src/main.luau", "@Packages/Foo")));
    assert.notEqual(graph.resolveModule("src/main.luau", "./missing").status, "resolved");
    assert.notEqual(graph.resolveModule("src/main.luau", "@Nope/Foo").status, "resolved");
    const imps = graph.importersOfBinding("Packages/Foo.luau", "foo");
    assert.ok(imps.direct.some((i) => i.importerFile === "src/main.luau"), JSON.stringify(imps));
  });

  test("luau: ambiguous dotted suffix is refused, never guessed", async () => {
    const graph = await build({
      "a/Helper.luau": lines(`local function help() return 1 end`, `return { help = help }`),
      "b/Helper.luau": lines(`local function help() return 2 end`, `return { help = help }`),
      "src/main.luau": lines(`local m = require("Helper")`),
    });
    const res = graph.resolveModule("src/main.luau", "Helper");
    assert.notEqual(res.status, "resolved", JSON.stringify(res));
  });

  test("erlang: eunit test path classification covers *_tests.erl outside a test dir", () => {
    assert.equal(isMultilangTestPath("src/utils_tests.erl"), true);
    assert.equal(isMultilangTestPath("src/utils_test.erl"), true);
    assert.equal(isMultilangTestPath("test/utils_tests.erl"), true);
    assert.equal(isMultilangTestPath("src/utils.erl"), false);
    assert.equal(isMultilangTestPath("src/contest.erl"), false);
    // PascalCase layouts (SwiftPM Tests/, Kotlin jvmTest/, ObjC *Test.m)
    assert.equal(isMultilangTestPath("Tests/LoggingTests/LoggingTest.swift"), true);
    assert.equal(isMultilangTestPath("kotlinpoet/src/jvmTest/kotlin/com/squareup/kotlinpoet/UtilTest.kt"), true);
    assert.equal(isMultilangTestPath("Tests/EXTNilTest.m"), true);
    assert.equal(isMultilangTestPath("Sources/Logging/Logger.swift"), false);
    assert.equal(isMultilangTestPath("src/main/kotlin/demo/Util.kt"), false);
  });

  test("pascal: unit `uses Helper` in another directory counts as a direct importer of a unit function", async () => {
    const graph = await build({
      "lib/helper.pas": lines(`unit Helper;`, `interface`, `function GetHelperMessage(): String;`, `implementation`, `function GetHelperMessage(): String;`, `begin`, `  Result := 'hi';`, `end;`, `end.`),
      "main.pas": lines(`program Main;`, `uses Helper;`, `begin`, `end.`),
    });
    const imps = graph.importersOfBinding("lib/helper.pas", "GetHelperMessage");
    assert.ok([...imps.direct, ...imps.viaReexport].some((i) => i.importerFile === "main.pas"), JSON.stringify(imps));
  });

  test("kotlin: same-package extension calls resolve to the unique extension declaration", async () => {
    const graph = await build({
      "src/Util.kt": lines(`package demo`, `internal fun String.escapeIfNecessary(): String = this`), "src/Import.kt": lines(`package demo`, `fun render(alias: String): String { return alias.escapeIfNecessary() }`),
    });
    assert.ok(graph.callersOfBinding("src/Util.kt", "escapeIfNecessary").some((c) => c.file === "src/Import.kt"), JSON.stringify(graph.callersOfBinding("src/Util.kt", "escapeIfNecessary")));
  });

  test("Kotlin does not bind an external method to a top-level non-extension", async () => {
    const graph = await build({
      "src/Local.kt": lines("package demo", 'fun normalize(): String = "local"'),
      "src/Caller.kt": lines("package demo", "import com.example.Remote", "fun check(remote: Remote): String = remote.normalize()"),
    });
    assert.deepEqual(graph.callersOfBinding("src/Local.kt", "normalize"), []);
  });

  test("swift: test file importing the module directory resolves Logger.currentModule", async () => {
    const graph = await build({
      "Sources/Logging/Logger.swift": lines(`public struct Logger {`, `  public static func currentModule(filePath: String) -> String { return filePath }`, `}`),
      "Tests/LoggingTests/LoggingTest.swift": lines(`import Logging`, `func check() { _ = Logger.currentModule(filePath: "x") }`),
    });
    assert.ok(graph.callersOfBinding("Sources/Logging/Logger.swift", "currentModule").some((c) => c.file === "Tests/LoggingTests/LoggingTest.swift"), JSON.stringify(graph.callersOfBinding("Sources/Logging/Logger.swift", "currentModule")));
  });

  test("scala: composed package clauses + paren-less access resolve the test caller", async () => {
    const graph = await build({
      "shared/src/main/scala/scala/util/parsing/input/OffsetPosition.scala": lines(`package scala`, `package util.parsing.input`, `case class OffsetPosition(source: String) {`, `  def lineContents: String = source`, `}`),
      "shared/src/test/scala/scala/util/parsing/input/OffsetPositionTest.scala": lines(`package scala.util.parsing.input`, `class OffsetPositionTest {`, `  def check(): Unit = {`, `    val op = new OffsetPosition("x")`, `    val s = op.lineContents`, `    val _ = s`, `  }`, `}`),
    });
    assert.ok(graph.callersOfBinding("shared/src/main/scala/scala/util/parsing/input/OffsetPosition.scala", "lineContents").some((c) => c.file.endsWith("OffsetPositionTest.scala")), JSON.stringify(graph.callersOfBinding("shared/src/main/scala/scala/util/parsing/input/OffsetPosition.scala", "lineContents")));
  });

  test("r: testthat file inside the owning package binds without library(); other-package test abstains", async () => {
    const graph = await build({
      DESCRIPTION: lines(`Package: cli`),
      "R/pluralize.R": lines(`pluralize <- function(x) { x }`),
      "tests/testthat/test-pluralization.R": lines(`test_that("x", { print(pluralize("hi")) })`),
      "otherpkg/DESCRIPTION": lines(`Package: otherpkg`),
      "otherpkg/tests/testthat/test-other.R": lines(`test_that("y", { print(pluralize("hi")) })`),
    });
    assert.ok(graph.callersOfBinding("R/pluralize.R", "pluralize").some((c) => c.file === "tests/testthat/test-pluralization.R"), JSON.stringify(graph.callersOfBinding("R/pluralize.R", "pluralize")));
    assert.equal(graph.callersOfBinding("R/pluralize.R", "pluralize").some((c) => c.file.startsWith("otherpkg/")), false, JSON.stringify(graph.callersOfBinding("R/pluralize.R", "pluralize")));
  });

  test("terraform: var traversal inside && binds the variable declaration", async () => {
    const graph = await build({
      "variables.tf": lines(`variable "create_bucket" {`, `  type = bool`, `}`),
      "main.tf": lines(`locals {`, `  create_bucket = var.create_bucket && var.other`, `}`),
    });
    assert.ok(graph.callersOfBinding("variables.tf", "create_bucket").some((c) => c.file === "main.tf"), JSON.stringify(graph.callersOfBinding("variables.tf", "create_bucket")));
  });

  test("solidity: using-for chained call .mul(5).add binds SafeMath.add", async () => {
    const graph = await build({
      "contracts/libraries/SafeMath.sol": lines(`library SafeMath {`, `  function add(uint a, uint b) internal pure returns (uint) { return a + b; }`, `  function mul(uint a, uint b) internal pure returns (uint) { return a * b; }`, `}`),
      "contracts/Pair.sol": lines(`contract Pair {`, `  using SafeMath for uint;`, `  function f(uint rootK) public pure returns (uint) { return rootK.mul(5).add(1); }`, `}`),
    });
    assert.ok(graph.callersOfBinding("contracts/libraries/SafeMath.sol", "add").some((c) => c.file === "contracts/Pair.sol"), JSON.stringify(graph.callersOfBinding("contracts/libraries/SafeMath.sol", "add")));
  });

  test("objc: header-mediated test caller binds [EXTNil null]", async () => {
    const graph = await build({
      "extobjc/EXTNil.h": lines(`@interface EXTNil : NSProxy`, `+ (id)null;`, `@end`),
      "extobjc/EXTNil.m": lines(`#import "EXTNil.h"`, `@implementation EXTNil`, `+ (EXTNil *)null { return nil; }`, `@end`),
      "Tests/EXTNilTest.h": lines(`#import "EXTNil.h"`, `@interface EXTNilTest : NSObject`, `@end`),
      "Tests/EXTNilTest.m": lines(`#import "EXTNilTest.h"`, `@implementation EXTNilTest`, `- (void)testReturnValues { id obj = [EXTNil null]; }`, `@end`),
    });
    assert.ok(graph.callersOfBinding("extobjc/EXTNil.m", "null").some((c) => c.file === "Tests/EXTNilTest.m"), JSON.stringify(graph.callersOfBinding("extobjc/EXTNil.m", "null")));
  });

  test("nix: callPackage-assigned attr access binds the unique buildPackage declaration", async () => {
    const graph = await build({
      "default.nix": lines(`{ pkgs }:`, `let`, `  buildPackage = arg: arg;`, `in buildPackage`),
      "readme.nix": lines(`{ pkgs }:`, `let`, `  naersk = pkgs.callPackage ./default.nix {};`, `  docparse = naersk.buildPackage { src = ./docparse; };`, `in docparse`),
    });
    assert.ok(graph.callersOfBinding("default.nix", "buildPackage").some((c) => c.file === "readme.nix"), JSON.stringify(graph.callersOfBinding("default.nix", "buildPackage")));
  });

  test("razor: <Child> component usage binds the file-stem declaration", async () => {
    const loaded = await backend();
    const inputs = [
      { path: "Shared/Child.razor", content: lines(`<p>child</p>`, `@code {`, `  public string? Title { get; set; }`, `}`) },
      { path: "Pages/ParentChild.razor", content: lines(`@page "/parent"`, `<Child Title="x" />`) },
    ];
    const facts: MultilangSyntaxFileFacts[] = [];
    for (const input of inputs) facts.push(extractMultilangSyntaxFactsFromSource(input.content, { path: input.path, backend: loaded }));
    const graph = createMultilangResolverGraph(inputs, facts);
    assert.ok(graph.callersOfBinding("Shared/Child.razor", "Child").some((c) => c.file === "Pages/ParentChild.razor"), JSON.stringify(graph.callersOfBinding("Shared/Child.razor", "Child")));
  });
});
