import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, describe, test } from "node:test";

import {
  MULTILANG_MAX_SOURCE_BYTES,
  ensureWasmGrammar,
  extractMultilangSyntaxFactsFromFile,
  extractMultilangSyntaxFactsFromSource,
  loadDefaultMultilangBackend,
  multilangGrammarForPath,
  type MultilangAstBackend,
} from "../../../lib/code-intelligence/syntax-multilang.ts";
import {
  __resetWasmSyntaxForTests,
  extractWasmSyntaxFacts,
  wasmSyntaxStats,
} from "../../../lib/code-intelligence/wasm-syntax.ts";

/**
 * CIE multi-language syntax facts slice (T7 first slice, S2-S3/S5): per-language
 * declarations/imports/calls over the 12 optional dynamic grammars. Self-contained
 * synthetic samples plus one optional read-only real fixture (skipped when absent).
 */

const scratch: string[] = [];

function scratchFile(name: string, content: string): string {
  const root = mkdtempSync(join(tmpdir(), "cie-multilang-"));
  scratch.push(root);
  const path = join(root, name);
  writeFileSync(path, content);
  return path;
}

after(() => {
  for (const root of scratch) rmSync(root, { recursive: true, force: true });
});

async function factsFor(name: string, content: string) {
  const path = scratchFile(name, content);
  return extractMultilangSyntaxFactsFromFile(path);
}

const decl = (facts: Awaited<ReturnType<typeof factsFor>>, name: string) =>
  facts.declarations.find((d) => d.name === name);
const callByCallee = (facts: Awaited<ReturnType<typeof factsFor>>, callee: string) =>
  facts.calls.find((c) => c.calleeText === callee);

describe("grammar mapping", () => {
  test("maps the 12 non-JS/TS extensions; JS/TS and unknown stay unsupported here", () => {
    assert.equal(multilangGrammarForPath("a.py"), "python");
    assert.equal(multilangGrammarForPath("a.pyi"), "python");
    assert.equal(multilangGrammarForPath("a.rs"), "rust");
    assert.equal(multilangGrammarForPath("a.go"), "go");
    assert.equal(multilangGrammarForPath("a.java"), "java");
    assert.equal(multilangGrammarForPath("a.c"), "c");
    assert.equal(multilangGrammarForPath("a.h"), "c");
    assert.equal(multilangGrammarForPath("a.cpp"), "cpp");
    assert.equal(multilangGrammarForPath("a.hpp"), "cpp");
    assert.equal(multilangGrammarForPath("a.cs"), "csharp");
    assert.equal(multilangGrammarForPath("a.rb"), "ruby");
    assert.equal(multilangGrammarForPath("a.lua"), "lua");
    assert.equal(multilangGrammarForPath("a.sh"), "bash");
    assert.equal(multilangGrammarForPath("a.bash"), "bash");
    assert.equal(multilangGrammarForPath("a.json"), "json");
    assert.equal(multilangGrammarForPath("a.yaml"), "yaml");
    assert.equal(multilangGrammarForPath("a.yml"), "yaml");
    assert.equal(multilangGrammarForPath("a.ts"), null);
    assert.equal(multilangGrammarForPath("a.js"), null);
    assert.equal(multilangGrammarForPath("a.php"), "php");
    assert.equal(multilangGrammarForPath("src/FooTest.PHP"), "php");
    assert.equal(multilangGrammarForPath("Makefile"), null);
    assert.ok(MULTILANG_MAX_SOURCE_BYTES >= 1024 * 1024);
  });
});

describe("python", () => {
  test("import / from-import (alias, relative, multiline) / def / class / method / calls", async () => {
    const source = [
      `import os.path as osp`,
      `import sys`,
      `from collections import OrderedDict, defaultdict as dd`,
      `from . import sibling`,
      `from pkg import (`,
      `    alpha,`,
      `    beta as b2,`,
      `)`,
      `def greet(name):`,
      `    return say_hello(name)`,
      `class Greeter(Base):`,
      `    def method(self):`,
      `        return helper(1) + self.other()`,
      `x = top_call(2)`,
      ``,
    ].join("\n");
    const facts = await factsFor("sample.py", source);
    assert.equal(facts.parseStatus, "ok");
    assert.equal(facts.grammar, "python");
    assert.equal(facts.language, "python");
    assert.equal(facts.provenance, "verified-syntax");
    assert.equal(facts.confidence, "verified-syntax");

    const imports = facts.statements.filter((s) => s.kind === "import");
    assert.equal(imports.length, 5);
    assert.equal(imports[0]?.specifier, "os.path");
    assert.equal(imports[0]?.bindings[0]?.sourceName, "os.path");
    assert.equal(imports[0]?.bindings[0]?.localName, "osp");
    assert.equal(imports[0]?.text, "import os.path as osp");
    // import sys binds `sys`
    assert.equal(imports[1]?.bindings[0]?.localName, "sys");
    assert.equal(imports[2]?.specifier, "collections");
    assert.deepEqual(
      imports[2]?.bindings.map((b) => [b.sourceName, b.localName]),
      [
        ["OrderedDict", "OrderedDict"],
        ["defaultdict", "dd"],
      ],
    );
    assert.equal(imports[3]?.specifier, ".");
    assert.equal(imports[3]?.bindings[0]?.sourceName, "sibling");
    assert.equal(imports[4]?.specifier, "pkg");
    assert.equal(imports[4]?.range.startLine, 5);
    assert.equal(imports[4]?.range.endLine, 8);
    assert.deepEqual(
      imports[4]?.bindings.map((b) => b.localName),
      ["alpha", "b2"],
    );

    assert.equal(decl(facts, "greet")?.kind, "function");
    assert.equal(decl(facts, "Greeter")?.kind, "class");
    assert.equal(decl(facts, "method")?.kind, "method");
    assert.equal(decl(facts, "x")?.kind, "variable");

    const hello = callByCallee(facts, "say_hello");
    assert.ok(hello);
    assert.equal(hello.calleeBaseName, "say_hello");
    assert.equal(hello.enclosingName, "greet");
    assert.equal(hello.range.startLine, 10);
    const other = callByCallee(facts, "self.other");
    assert.equal(other?.calleeBaseName, "self");
    assert.equal(other?.calleePropertyName, "other");
    assert.equal(other?.enclosingName, "method");
    assert.ok(callByCallee(facts, "top_call"));
  });
});

describe("rust", () => {
  test("use / grouped use / mod / struct / enum / trait / const / impl methods / calls", async () => {
    const source = [
      `use std::collections::HashMap;`,
      `use std::io::{Read, Write as W};`,
      `use std::prelude::*;`,
      `mod inner;`,
      `pub struct Point { x: i32 }`,
      `pub enum Shape { Circle }`,
      `pub trait Drawable {}`,
      `const MAX: usize = 10;`,
      `impl Point {`,
      `  pub fn new(x: i32) -> Self { Point { x } }`,
      `  fn distance(&self) -> i32 { helper(3) }`,
      `}`,
      `fn main() { let p = Point::new(1); let d = p.distance(); }`,
      `type Alias = i32;`,
      ``,
    ].join("\n");
    const facts = await factsFor("sample.rs", source);
    assert.equal(facts.parseStatus, "ok");
    const uses = facts.statements.filter((s) => s.kind === "use");
    assert.equal(uses.length, 3);
    assert.equal(uses[0]?.specifier, "std::collections::HashMap");
    assert.equal(uses[0]?.bindings[0]?.localName, "HashMap");
    assert.equal(uses[0]?.text, "use std::collections::HashMap;");
    assert.equal(uses[1]?.specifier, "std::io");
    assert.deepEqual(
      uses[1]?.bindings.map((b) => [b.sourceName, b.localName]),
      [
        ["Read", "Read"],
        ["Write", "W"],
      ],
    );
    assert.equal(uses[2]?.isNamespace, true);
    assert.equal(uses[2]?.partial, true);

    const modStmt = facts.statements.find((s) => s.specifier === "inner");
    assert.equal(modStmt?.kind, "import");
    assert.equal(decl(facts, "inner")?.kind, "module");

    assert.equal(decl(facts, "Point")?.kind, "struct");
    assert.equal(decl(facts, "Point")?.exported, true);
    assert.equal(decl(facts, "Shape")?.kind, "enum");
    assert.equal(decl(facts, "Drawable")?.kind, "trait");
    assert.equal(decl(facts, "MAX")?.kind, "const");
    assert.equal(decl(facts, "new")?.kind, "method");
    assert.equal(decl(facts, "new")?.exported, true);
    assert.equal(decl(facts, "distance")?.kind, "method");
    assert.equal(decl(facts, "main")?.kind, "function");
    assert.equal(decl(facts, "Alias")?.kind, "type-alias");

    const assoc = callByCallee(facts, "Point::new");
    assert.ok(assoc);
    assert.equal(assoc.enclosingName, "main");
    const meth = callByCallee(facts, "p.distance");
    assert.equal(meth?.calleeBaseName, "p");
    assert.equal(meth?.calleePropertyName, "distance");
    assert.ok(callByCallee(facts, "helper"));
  });

  test("calls nested in evaluating macros are extracted; strings and unknown macros are not mined", async () => {
    const source = [
      `fn main() {`,
      `  println!("add result: {}", add());`,
      `  let s = format!("hi {}", greeter.format_greeting("Rust"));`,
      `  println!("nested {}", format!("x {}", crate::add()));`,
      `  let v = vec![add()];`,
      `  println!("add() in a string is not a call");`,
      `  unknown_macro!(foo());`,
      `}`,
      ``,
    ].join("\n");
    const facts = await factsFor("macro-calls.rs", source);
    assert.equal(facts.parseStatus, "ok");
    const add = callByCallee(facts, "add");
    assert.ok(add, "add() nested in println! must be a call fact");
    assert.equal(add.kind, "call");
    assert.equal(add.calleeBaseName, "add");
    assert.equal(add.calleePropertyName, null);
    assert.equal(add.enclosingName, "main");
    const member = callByCallee(facts, "greeter.format_greeting");
    assert.ok(member);
    assert.equal(member.calleeBaseName, "greeter");
    assert.equal(member.calleePropertyName, "format_greeting");
    const pathCall = callByCallee(facts, "crate::add");
    assert.ok(pathCall);
    assert.equal(pathCall.calleePropertyName, null);
    // The string-literal `add()` text must not become a call: exactly the
    // syntactic add() sites above (println!, nested crate::add is distinct, vec!).
    assert.equal(facts.calls.filter((c) => c.calleeText === "add").length, 2);
    // Unknown macros stay opaque: their token trees are not mined for calls.
    assert.equal(callByCallee(facts, "foo"), undefined);
    assert.ok(callByCallee(facts, "unknown_macro!"));
    assert.ok(facts.limitReasons.some((r) => r.includes("opaque macro")));
  });
});

describe("go", () => {
  test("package / multiline import block / types / func / method / calls; exported by convention", async () => {
    const source = [
      `package main`,
      `import (`,
      `\t"fmt"`,
      `\talias "os"`,
      `\t. "strings"`,
      `\t_ "net/http"`,
      `)`,
      `const Max = 10`,
      `var counter int`,
      `type Point struct { X int }`,
      `type Greeter interface { Greet() }`,
      `func (p Point) Distance() int { return helper(3) }`,
      `func main() { fmt.Println("hi"); p := Point{}; p.Distance() }`,
      ``,
    ].join("\n");
    const facts = await factsFor("sample.go", source);
    assert.equal(facts.parseStatus, "ok");
    const pkg = facts.statements.find((s) => s.kind === "package");
    assert.equal(pkg?.specifier, "main");

    const imports = facts.statements.filter((s) => s.kind === "import");
    assert.deepEqual(
      imports.map((s) => s.specifier),
      ["fmt", "os", "strings", "net/http"],
    );
    assert.equal(imports[0]?.bindings[0]?.localName, null); // package name not guessed from path
    assert.equal(imports[1]?.bindings[0]?.localName, "alias");
    assert.equal(imports[1]?.bindings[0]?.sourceName, "os");
    assert.equal(imports[2]?.bindings[0]?.localName, null); // dot import
    assert.equal(imports[3]?.bindings[0]?.localName, "_");
    assert.ok(imports[0] && imports[0].range.startLine === 3 && imports[0].range.endLine === 3);

    assert.equal(decl(facts, "main")?.kind, "function");
    assert.equal(decl(facts, "Distance")?.kind, "method");
    assert.equal(decl(facts, "Distance")?.exported, true);
    assert.equal(decl(facts, "Point")?.kind, "struct");
    assert.equal(decl(facts, "Point")?.exported, true);
    assert.equal(decl(facts, "Greeter")?.kind, "interface");
    assert.equal(decl(facts, "Max")?.kind, "const");
    assert.equal(decl(facts, "Max")?.exported, true);
    assert.equal(decl(facts, "counter")?.kind, "variable");
    assert.equal(decl(facts, "counter")?.exported, false);
    assert.equal(decl(facts, "Greet")?.kind, "method");

    const println = callByCallee(facts, "fmt.Println");
    assert.ok(println);
    assert.equal(println.calleeBaseName, "fmt");
    assert.equal(println.calleePropertyName, "Println");
    assert.equal(println.enclosingName, "main");
    const dist = callByCallee(facts, "p.Distance");
    assert.equal(dist?.calleePropertyName, "Distance");
  });

  test("single-line import", async () => {
    const facts = await factsFor("single.go", `package p\nimport "fmt"\n`);
    assert.equal(facts.statements.filter((s) => s.kind === "import")[0]?.specifier, "fmt");
  });
});

describe("java", () => {
  test("package / import (static, wildcard) / class / field / constructor / methods / enum / interface / record / calls", async () => {
    const source = [
      `package com.example;`,
      `import java.util.List;`,
      `import static java.lang.Math.max;`,
      `import java.io.*;`,
      `public class Greeter extends Base {`,
      `  private int counter;`,
      `  public static final int MAX = 10;`,
      `  public Greeter() {}`,
      `  public String greet(String name) { return helper(name); }`,
      `  void other() { obj.method(1); }`,
      `}`,
      `enum Color { RED }`,
      `interface Drawable { void draw(); }`,
      `record Point(int x, int y) {}`,
      ``,
    ].join("\n");
    const facts = await factsFor("Sample.java", source);
    assert.equal(facts.parseStatus, "ok");
    assert.equal(facts.statements.find((s) => s.kind === "package")?.specifier, "com.example");
    const imports = facts.statements.filter((s) => s.kind === "import");
    assert.deepEqual(
      imports.map((s) => s.specifier),
      ["java.util.List", "java.lang.Math.max", "java.io.*"],
    );
    assert.equal(imports[0]?.bindings[0]?.localName, "List");
    assert.equal(imports[1]?.bindings[0]?.sourceName, "max");
    assert.equal(imports[2]?.isNamespace, true);

    assert.equal(decl(facts, "Greeter")?.kind, "class");
    assert.equal(decl(facts, "Greeter")?.exported, true);
    assert.equal(decl(facts, "counter")?.kind, "field");
    assert.equal(decl(facts, "counter")?.exported, false);
    assert.equal(decl(facts, "MAX")?.exported, true);
    assert.equal(decl(facts, "Greeter")?.kind, "class");
    assert.ok(facts.declarations.some((d) => d.name === "Greeter" && d.kind === "constructor"));
    assert.equal(decl(facts, "greet")?.kind, "method");
    assert.equal(decl(facts, "greet")?.exported, true);
    assert.equal(decl(facts, "Color")?.kind, "enum");
    assert.equal(decl(facts, "Drawable")?.kind, "interface");
    assert.equal(decl(facts, "draw")?.kind, "method");
    assert.equal(facts.declarations.find((d) => d.name === "Point")?.kind, "record");

    const helper = callByCallee(facts, "helper");
    assert.ok(helper);
    assert.equal(helper.enclosingName, "greet");
    const meth = callByCallee(facts, "obj.method");
    assert.equal(meth?.calleeBaseName, "obj");
    assert.equal(meth?.calleePropertyName, "method");
    assert.equal(meth?.enclosingName, "other");
  });
});

describe("c", () => {
  test("include (system+quoted) / struct / typedef / enum / union / #define / function / prototype / variable / calls", async () => {
    const source = [
      `#include <stdio.h>`,
      `#include "local.h"`,
      `#define MAX 10`,
      `struct Point { int x; };`,
      `typedef struct { int y; } Anon;`,
      `enum Color { RED };`,
      `union U { int a; };`,
      `static int helper(int v) { return v + 1; }`,
      `int add(int a, int b) { return helper(a); }`,
      `extern int external_fn(int);`,
      `int global_var = compute(2);`,
      ``,
    ].join("\n");
    const facts = await factsFor("sample.c", source);
    assert.equal(facts.parseStatus, "ok");
    const includes = facts.statements.filter((s) => s.kind === "include");
    assert.deepEqual(
      includes.map((s) => s.specifier),
      ["stdio.h", "local.h"],
    );
    assert.equal(includes[0]?.text.trim(), "#include <stdio.h>");

    assert.equal(decl(facts, "Point")?.kind, "struct");
    assert.equal(decl(facts, "Anon")?.kind, "type-alias");
    assert.equal(decl(facts, "Color")?.kind, "enum");
    assert.equal(decl(facts, "U")?.kind, "union");
    assert.equal(decl(facts, "MAX")?.kind, "const");
    assert.equal(decl(facts, "helper")?.kind, "function");
    assert.equal(decl(facts, "add")?.kind, "function");
    assert.equal(decl(facts, "external_fn")?.kind, "function");
    assert.equal(decl(facts, "global_var")?.kind, "variable");

    const call = callByCallee(facts, "helper");
    assert.ok(call);
    assert.equal(call.enclosingName, "add");
    assert.ok(callByCallee(facts, "compute"));
  });
});

describe("cpp", () => {
  test("include / namespace / template class + method / struct / enum class / alias / qualified call", async () => {
    const source = [
      `#include <vector>`,
      `#include "local.hpp"`,
      `namespace app {`,
      `template<typename T>`,
      `class Box {`,
      ` public:`,
      `  T get() { return helper(); }`,
      ` private:`,
      `  T value;`,
      `};`,
      `struct Point { int x; };`,
      `enum class Color { Red };`,
      `using Alias = int;`,
      `int free_fn() { return helper(); }`,
      `}`,
      `using namespace std;`,
      `int main() { auto v = app::free_fn(); return v; }`,
      ``,
    ].join("\n");
    const facts = await factsFor("sample.cpp", source);
    assert.equal(facts.parseStatus, "ok");
    const includes = facts.statements.filter((s) => s.kind === "include");
    assert.deepEqual(
      includes.map((s) => s.specifier),
      ["vector", "local.hpp"],
    );
    assert.equal(facts.statements.find((s) => s.kind === "use")?.specifier, "std");

    assert.equal(decl(facts, "app")?.kind, "namespace");
    assert.equal(decl(facts, "Box")?.kind, "class");
    const get = decl(facts, "get");
    assert.equal(get?.kind, "method");
    assert.equal(get?.visibility, "public");
    assert.equal(get?.exported, true);
    assert.equal(decl(facts, "value")?.kind, "field");
    assert.equal(decl(facts, "value")?.visibility, "private");
    assert.equal(decl(facts, "Point")?.kind, "struct");
    assert.equal(decl(facts, "Color")?.kind, "enum");
    assert.equal(decl(facts, "Alias")?.kind, "type-alias");
    assert.equal(decl(facts, "free_fn")?.kind, "function");
    assert.equal(decl(facts, "main")?.kind, "function");

    const qualified = callByCallee(facts, "app::free_fn");
    assert.ok(qualified);
    assert.equal(qualified.calleeBaseName, "app");
    assert.equal(qualified.calleePropertyName, "free_fn");
    assert.equal(qualified.enclosingName, "main");
    assert.ok(callByCallee(facts, "helper"));
  });
});

describe("csharp", () => {
  test("using (plain/alias/static) / namespace / class / const field / ctor / methods / interface / enum / struct / calls", async () => {
    const source = [
      `using System;`,
      `using Aliased = System.Collections.Generic.List<int>;`,
      `using static System.Math;`,
      `namespace App {`,
      ` public class Greeter : Base {`,
      `   private int counter;`,
      `   public const int Max = 10;`,
      `   public Greeter() {}`,
      `   public string Greet(string name) { return Helper(name); }`,
      `   static int Helper(string s) { return obj.Method(s); }`,
      ` }`,
      ` public interface Drawable { void Draw(); }`,
      ` public enum Color { Red }`,
      ` public struct Point { public int X; }`,
      `}`,
      ``,
    ].join("\n");
    const facts = await factsFor("Sample.cs", source);
    assert.equal(facts.parseStatus, "ok");
    const uses = facts.statements.filter((s) => s.kind === "use");
    assert.deepEqual(
      uses.map((s) => s.specifier),
      ["System", "System.Collections.Generic.List<int>", "System.Math"],
    );
    assert.equal(uses[0]?.bindings[0]?.localName, "System");
    assert.equal(uses[1]?.bindings[0]?.localName, "Aliased");
    assert.equal(uses[1]?.bindings[0]?.sourceName, "System.Collections.Generic.List<int>");
    assert.equal(uses[2]?.bindings[0]?.localName, null);
    assert.equal(uses[2]?.partial, true);

    assert.equal(decl(facts, "App")?.kind, "namespace");
    assert.equal(decl(facts, "Greeter")?.kind, "class");
    assert.equal(decl(facts, "Greeter")?.exported, true);
    assert.equal(decl(facts, "counter")?.kind, "field");
    assert.equal(decl(facts, "Max")?.kind, "field");
    assert.equal(decl(facts, "Max")?.exported, true);
    assert.ok(facts.declarations.some((d) => d.name === "Greeter" && d.kind === "constructor"));
    assert.equal(decl(facts, "Greet")?.kind, "method");
    assert.equal(decl(facts, "Drawable")?.kind, "interface");
    assert.equal(decl(facts, "Draw")?.kind, "method");
    assert.equal(decl(facts, "Color")?.kind, "enum");
    assert.equal(decl(facts, "Point")?.kind, "struct");

    const helperCall = callByCallee(facts, "Helper");
    assert.ok(helperCall);
    assert.equal(helperCall.enclosingName, "Greet");
    const meth = callByCallee(facts, "obj.Method");
    assert.equal(meth?.calleeBaseName, "obj");
    assert.equal(meth?.calleePropertyName, "Method");
    assert.equal(meth?.enclosingName, "Helper");
  });
});

describe("ruby", () => {
  test("require/require_relative/load / class / const / methods / singleton / calls", async () => {
    const source = [
      `require 'json'`,
      `require_relative 'helper'`,
      `load 'setup.rb'`,
      `class Greeter < Base`,
      `  CONST_VAL = 10`,
      `  def initialize(name)`,
      `    @name = name`,
      `    greet_helper(name)`,
      `  end`,
      `  def greet`,
      `    self.class.helper(1)`,
      `  end`,
      `end`,
      `module M`,
      `  def self.build`,
      `    other_call()`,
      `  end`,
      `end`,
      `top_call(2)`,
      ``,
    ].join("\n");
    const facts = await factsFor("sample.rb", source);
    assert.equal(facts.parseStatus, "ok");
    const reqs = facts.statements.filter((s) => s.kind === "require");
    assert.deepEqual(
      reqs.map((s) => s.specifier),
      ["json", "helper", "setup.rb"],
    );
    assert.equal(reqs[0]?.text, "require 'json'");
    // require statements are not duplicated as calls
    assert.equal(callByCallee(facts, "require"), undefined);

    assert.equal(decl(facts, "Greeter")?.kind, "class");
    assert.equal(decl(facts, "CONST_VAL")?.kind, "const");
    assert.equal(decl(facts, "initialize")?.kind, "method");
    assert.equal(decl(facts, "greet")?.kind, "method");
    assert.equal(decl(facts, "M")?.kind, "module");
    assert.equal(decl(facts, "build")?.kind, "method");

    const gh = callByCallee(facts, "greet_helper");
    assert.ok(gh);
    assert.equal(gh.enclosingName, "initialize");
    const chained = facts.calls.find((c) => c.calleeText === "self.class.helper");
    assert.ok(chained);
    assert.equal(chained.calleeBaseName, "self");
    assert.equal(chained.calleePropertyName, "helper");
    assert.ok(callByCallee(facts, "top_call"));
    assert.ok(callByCallee(facts, "other_call"));
  });

  test("dynamic require is partial with null specifier, never throws", async () => {
    const facts = await factsFor("dyn.rb", `require some_var\n`);
    const req = facts.statements.find((s) => s.kind === "require");
    assert.equal(req?.specifier, null);
    assert.equal(req?.partial, true);
  });
});

describe("lua", () => {
  test("require (bare + local) / local function / global function / assigned fn / calls", async () => {
    const source = [
      `local M = require("mymod")`,
      `require 'other'`,
      `local x = 5`,
      `local function helper(a) return a end`,
      `function global_fn(a)`,
      `  return helper(a) + obj.method(a)`,
      `end`,
      `M.run = function() external() end`,
      ``,
    ].join("\n");
    const facts = await factsFor("sample.lua", source);
    assert.equal(facts.parseStatus, "ok");
    const reqs = facts.statements.filter((s) => s.kind === "require");
    assert.deepEqual(
      reqs.map((s) => s.specifier),
      ["mymod", "other"],
    );
    assert.equal(reqs[0]?.bindings[0]?.localName, "M");
    assert.equal(reqs[0]?.text, `local M = require("mymod")`);
    assert.equal(callByCallee(facts, "require"), undefined);

    assert.equal(decl(facts, "helper")?.kind, "function");
    assert.equal(decl(facts, "global_fn")?.kind, "function");
    assert.equal(decl(facts, "M.run")?.kind, "function");
    assert.equal(decl(facts, "M")?.kind, "variable");
    assert.equal(decl(facts, "x")?.kind, "variable");

    const h = callByCallee(facts, "helper");
    assert.ok(h);
    assert.equal(h.enclosingName, "global_fn");
    const meth = callByCallee(facts, "obj.method");
    assert.equal(meth?.calleePropertyName, "method");
    assert.ok(callByCallee(facts, "external"));
  });
});

describe("bash", () => {
  test("source/. / export / readonly / functions / commands incl substitution", async () => {
    const source = [
      `#!/bin/bash`,
      `source ./lib.sh`,
      `. ./other.sh`,
      `export FOO=bar`,
      `readonly MAX=10`,
      `helper() {`,
      `  echo "hi"`,
      `  other_cmd "$@"`,
      `}`,
      `function second {`,
      `  helper arg`,
      `}`,
      `helper "x"`,
      `result=$(helper)`,
      ``,
    ].join("\n");
    const facts = await factsFor("sample.sh", source);
    assert.equal(facts.parseStatus, "ok");
    const sources = facts.statements.filter((s) => s.kind === "source");
    assert.deepEqual(
      sources.map((s) => s.specifier),
      ["./lib.sh", "./other.sh"],
    );
    const exp = facts.statements.find((s) => s.kind === "export");
    assert.equal(exp?.bindings[0]?.localName, "FOO");

    assert.equal(decl(facts, "helper")?.kind, "function");
    assert.equal(decl(facts, "second")?.kind, "function");
    assert.equal(decl(facts, "FOO")?.kind, "variable");
    assert.equal(decl(facts, "FOO")?.exported, true);
    assert.equal(decl(facts, "MAX")?.kind, "variable");
    assert.equal(decl(facts, "result")?.kind, "variable");

    const other = callByCallee(facts, "other_cmd");
    assert.ok(other);
    assert.equal(other.kind, "command");
    assert.equal(other.enclosingName, "helper");
    const inner = facts.calls.filter((c) => c.calleeText === "helper");
    assert.ok(inner.length >= 2, "helper call at top level and inside $(...)");
    assert.equal(callByCallee(facts, "source"), undefined);
  });
});

describe("json and yaml structural facts", () => {
  test("json: no imports/declarations/calls; top-level keys with value kinds and ranges", async () => {
    const facts = await factsFor("data.json", `{"name": "x", "nested": {"a": 1}, "arr": [1,2], "n": 3}\n`);
    assert.equal(facts.parseStatus, "ok");
    assert.deepEqual(facts.statements, []);
    assert.deepEqual(facts.declarations, []);
    assert.deepEqual(facts.calls, []);
    assert.deepEqual(
      facts.topLevelKeys.map((k) => [k.name, k.valueKind]),
      [
        ["name", "string"],
        ["nested", "object"],
        ["arr", "array"],
        ["n", "number"],
      ],
    );
    const first = facts.topLevelKeys[0] as NonNullable<(typeof facts.topLevelKeys)[number]>;
    assert.equal(first.range.startLine, 1);
    assert.equal(first.range.startColumnUtf16, 1);
  });

  test("json top-level array parses ok with no top-level keys", async () => {
    const facts = await factsFor("arr.json", `[1, {"a": 2}]\n`);
    assert.equal(facts.parseStatus, "ok");
    assert.deepEqual(facts.topLevelKeys, []);
  });

  test("yaml: block mapping top-level keys; sequence document has none", async () => {
    const facts = await factsFor("data.yaml", `name: x\nnested:\n  a: 1\nlist:\n  - one\n  - two\n`);
    assert.equal(facts.parseStatus, "ok");
    assert.deepEqual(
      facts.topLevelKeys.map((k) => k.name),
      ["name", "nested", "list"],
    );
    assert.equal(facts.topLevelKeys[1]?.valueKind, "object");
    assert.equal(facts.topLevelKeys[2]?.valueKind, "array");
    assert.deepEqual(facts.statements, []);

    const seq = await factsFor("seq.yaml", `- a\n- b\n`);
    assert.equal(seq.parseStatus, "ok");
    assert.deepEqual(seq.topLevelKeys, []);
  });
});

describe("php", () => {
  test("namespace/use/group/aliases, require/include, types/methods/consts/properties, calls/new/static", async () => {
    const source = [
      `<?php`,
      `namespace App\\Lib;`,
      `use App\\Lib\\Helper as H;`,
      `use App\\Lib\\{A, B as C};`,
      `use function App\\Lib\\helperFn;`,
      `use const App\\Lib\\LIMIT;`,
      `require_once 'inc.php';`,
      `require __DIR__ . '/x.php';`,
      `include_once $p;`,
      `const TOP = 1;`,
      `interface Greeter { public function greet(string $n): string; }`,
      `trait T { public function t() {} }`,
      `enum Suit: string { case Hearts = 'h'; }`,
      `class Dog extends Animal implements Greeter {`,
      `  use T;`,
      `  private string $breed;`,
      `  public const KIND = 'x';`,
      `  public function __construct() { parent::__construct(); }`,
      `  public function fetch() { $this->greet(); Dog::make(); new Cat(); helperFn(); $a->b(); self::make(); }`,
      `}`,
      `function freeFn() { return new Dog(); }`,
      ``,
    ].join("\n");
    const facts = await factsFor("sample.php", source);
    assert.equal(facts.parseStatus, "ok", JSON.stringify(facts.errors));
    assert.equal(facts.grammar, "php");
    assert.equal(facts.language, "php");
    assert.equal(facts.provenance, "verified-syntax");

    const pkg = facts.statements.find((s) => s.kind === "package");
    assert.equal(pkg?.specifier, "App\\Lib");
    assert.equal(pkg?.range.startLine, 2);
    const uses = facts.statements.filter((s) => s.kind === "use");
    assert.deepEqual(
      uses.flatMap((s) => s.bindings.map((b) => [s.specifier, b.sourceName, b.localName])),
      [
        ["App\\Lib\\Helper", "Helper", "H"],
        ["App\\Lib\\A", "A", "A"],
        ["App\\Lib\\B", "B", "C"],
        ["App\\Lib\\helperFn", "helperFn", "helperFn"],
        ["App\\Lib\\LIMIT", "LIMIT", "LIMIT"],
      ],
    );
    const requires = facts.statements.filter((s) => s.kind === "require" || s.kind === "include");
    assert.deepEqual(requires.map((s) => [s.kind, s.specifier, s.partial]), [
      ["require", "inc.php", false],
      ["require", "./x.php", false],
      ["include", null, true],
    ]);

    assert.equal(decl(facts, "Greeter")?.kind, "interface");
    assert.equal(decl(facts, "T")?.kind, "trait");
    assert.equal(decl(facts, "Suit")?.kind, "enum");
    assert.equal(decl(facts, "Dog")?.kind, "class");
    assert.equal(decl(facts, "TOP")?.kind, "const");
    assert.equal(decl(facts, "KIND")?.kind, "const");
    assert.equal(decl(facts, "KIND")?.enclosingName, "Dog");
    assert.equal(decl(facts, "greet")?.kind, "method");
    assert.equal(decl(facts, "greet")?.visibility, "public");
    assert.equal(decl(facts, "__construct")?.kind, "constructor");
    assert.equal(decl(facts, "fetch")?.enclosingName, "Dog");
    assert.equal(decl(facts, "breed")?.kind, "property");
    assert.equal(decl(facts, "breed")?.visibility, "private");
    assert.equal(decl(facts, "freeFn")?.kind, "function");
    assert.equal(decl(facts, "Hearts")?.kind, "const");

    const plain = callByCallee(facts, "helperFn");
    assert.ok(plain);
    assert.equal(plain.calleeBaseName, "helperFn");
    assert.equal(plain.calleePropertyName, null);
    assert.equal(plain.enclosingName, "fetch");
    const member = callByCallee(facts, "$this->greet");
    assert.equal(member?.calleeBaseName, "this");
    assert.equal(member?.calleePropertyName, "greet");
    const scoped = callByCallee(facts, "Dog::make");
    assert.equal(scoped?.calleeBaseName, "Dog");
    assert.equal(scoped?.calleePropertyName, "make");
    const created = facts.calls.find((c) => c.kind === "new" && c.calleeText === "Cat");
    assert.ok(created);
    assert.equal(created.calleeBaseName, "Cat");
    assert.equal(callByCallee(facts, "parent::__construct")?.calleePropertyName, "__construct");
    assert.equal(callByCallee(facts, "self::make")?.calleeBaseName, "self");
  });

  test("broken php is honest parser-failure, never fabricated ok", async () => {
    const facts = await factsFor("broken.php", `<?php\nclass {\n`);
    assert.equal(facts.parseStatus, "parser-failure");
    assert.ok(facts.errors.length > 0);
  });
});

describe("parser-failure partial facts (Serena diagnostics constructs)", () => {
  // The offline comparison (benchmarks/reports/cie-offline-compare.md) flagged one
  // bash and one yaml parser-failure on the Serena fixtures. Those files
  // (diagnostics_sample.sh / diagnostics_sample.yaml) are intentionally malformed
  // LSP-diagnostics samples, so the honest outcome is parser-failure — never a
  // fabricated ok — with a precise ERROR location/limit reason, no facts invented
  // from inside the ERROR node, and complete facts outside it retained.
  test("bash: `if then` (missing condition) is parser-failure with no invented commands", async () => {
    const source = [`#!/usr/bin/env bash`, `if then`, `  echo "$missingGreeting"`, `fi`, ``].join("\n");
    const facts = await factsFor("diagnostics_sample.sh", source);
    assert.equal(facts.parseStatus, "parser-failure");
    assert.ok(facts.errors.length > 0);
    assert.equal(facts.errors[0]?.range?.startLine, 2);
    assert.ok(facts.errors[0]?.message.includes("line 2"), facts.errors[0]?.message);
    assert.ok(facts.errors[0]?.message.includes("suppressed"), facts.errors[0]?.message);
    assert.ok(facts.limitReasons.some((r) => r.includes("ERROR")), facts.limitReasons.join(";"));
    // Recovery words inside the ERROR node (`then`, `fi`) are not commands.
    assert.deepEqual(facts.calls, []);
    assert.deepEqual(facts.declarations, []);
  });

  test("bash: complete facts before a malformed construct are retained, ERROR interior suppressed", async () => {
    const source = [`greet() {`, `  echo hi`, `}`, `if then`, `  echo "$missingGreeting"`, `fi`, ``].join("\n");
    const facts = await factsFor("partial.sh", source);
    assert.equal(facts.parseStatus, "parser-failure");
    assert.equal(decl(facts, "greet")?.kind, "function");
    assert.deepEqual(
      facts.calls.map((c) => c.calleeText),
      ["echo"],
    );
    assert.equal(facts.calls[0]?.range.startLine, 2);
  });

  test("yaml: unclosed flow sequence is parser-failure; the complete pair before it is retained", async () => {
    const source = [`name: diagnostics`, `value:`, `  - good`, `  -`, `    broken: [`, ``].join("\n");
    const facts = await factsFor("diagnostics_sample.yaml", source);
    assert.equal(facts.parseStatus, "parser-failure");
    assert.ok(facts.errors.length > 0);
    assert.equal(facts.errors[0]?.range?.startLine, 1);
    assert.ok(facts.limitReasons.some((r) => r.includes("ERROR")), facts.limitReasons.join(";"));
    // Only the structurally complete `name` pair survives; `value`/`broken` are not fabricated.
    assert.deepEqual(
      facts.topLevelKeys.map((k) => [k.name, k.valueKind]),
      [["name", "string"]],
    );
    assert.equal(facts.topLevelKeys[0]?.range.startLine, 1);
  });
});

describe("ranges: unicode and CRLF", () => {
  test("emoji/CJK comment before a rust use keeps utf16/byte/line exact", async () => {
    const source = `// 😀😀 漢字\nuse std::io::Read;\nfn f() { helper(); }\n`;
    const facts = await factsFor("uni.rs", source);
    assert.equal(facts.parseStatus, "ok");
    const stmt = facts.statements[0] as NonNullable<(typeof facts.statements)[number]>;
    assert.equal(stmt.range.startLine, 2);
    assert.equal(source.slice(stmt.range.startUtf16, stmt.range.endUtf16), stmt.text);
    assert.equal(stmt.range.startByte, Buffer.byteLength(source.slice(0, stmt.range.startUtf16), "utf8"));
    assert.ok(stmt.range.startByte > stmt.range.startUtf16);
    const call = callByCallee(facts, "helper");
    assert.equal(call?.range.startLine, 3);
  });

  test("CRLF go import block: lines correct, specifier exact", async () => {
    const source = `package p\r\nimport (\r\n\t"fmt"\r\n)\r\n`;
    const facts = await factsFor("crlf.go", source);
    assert.equal(facts.parseStatus, "ok");
    const imp = facts.statements.find((s) => s.kind === "import");
    assert.equal(imp?.specifier, "fmt");
    assert.equal(imp?.range.startLine, 3);
  });
});

describe("honest failures and limits", () => {
  test("unsupported extension (incl JS/TS handled by syntax.ts)", async () => {
    const facts = await factsFor("mod.ts", `import { a } from "./x";\n`);
    assert.equal(facts.parseStatus, "unsupported-extension");
    assert.equal(facts.grammar, null);
    const php = await factsFor("mod.php", `<?php echo 1;\n`);
    assert.equal(php.parseStatus, "ok");
    assert.equal(php.grammar, "php");
  });

  test("grammar unavailable via ensureLanguage false and via null loader", async () => {
    const path = scratchFile("unavailable.py", `import os\n`);
    const fake: MultilangAstBackend = {
      parse: () => {
        throw new Error("should not be called");
      },
      pattern: () => null,
      ensureLanguage: async () => false,
    };
    const denied = await extractMultilangSyntaxFactsFromFile(path, { loadBackend: async () => fake });
    assert.equal(denied.parseStatus, "grammar-unavailable");
    assert.equal(denied.confidence, "none");
    assert.deepEqual(denied.statements, []);

    const missing = await extractMultilangSyntaxFactsFromFile(path, { loadBackend: async () => null });
    assert.equal(missing.parseStatus, "grammar-unavailable");
    assert.equal(missing.grammar, "python");
  });

  test("unknown grammar override -> grammar-unavailable with default loader", async () => {
    const path = scratchFile("fake.py", `import os\n`);
    const facts = await extractMultilangSyntaxFactsFromFile(path, { grammar: "NoSuchGrammar" });
    assert.equal(facts.parseStatus, "grammar-unavailable");
    assert.equal(facts.grammar, "NoSuchGrammar");
  });

  test("parser failure: backend throw and real ERROR node keep partial facts", async () => {
    const path = scratchFile("throws.py", `import os\n`);
    const fake: MultilangAstBackend = {
      parse: () => {
        throw new Error("boom from parser");
      },
      pattern: () => null,
    };
    const thrown = await extractMultilangSyntaxFactsFromFile(path, { loadBackend: async () => fake });
    assert.equal(thrown.parseStatus, "parser-failure");
    assert.ok(thrown.errors.some((e) => e.message.includes("boom from parser")));

    const broken = await factsFor("broken.c", `#include <stdio.h>\nint broken( {}\n`);
    assert.equal(broken.parseStatus, "parser-failure");
    assert.ok(broken.errors.length > 0);
    assert.equal(broken.statements.find((s) => s.kind === "include")?.specifier, "stdio.h");
  });

  test("over-cap source refused before parsing; read-failure labelled", async () => {
    const path = scratchFile("big.py", `import os\n`);
    let parses = 0;
    const base = await loadDefaultMultilangBackend();
    assert.ok(base, "optional @ast-grep/napi expected in this environment");
    const wrapped: MultilangAstBackend = {
      parse: (g, s) => {
        parses += 1;
        return base.parse(g, s);
      },
      pattern: (g, s) => base.pattern(g, s),
      ...(base.ensureLanguage ? { ensureLanguage: base.ensureLanguage } : {}),
    };
    const tooLarge = await extractMultilangSyntaxFactsFromFile(path, {
      loadBackend: async () => wrapped,
      maxSourceBytes: 4,
    });
    assert.equal(tooLarge.parseStatus, "too-large");
    assert.equal(parses, 0);

    const missing = await extractMultilangSyntaxFactsFromFile(join(tmpdir(), "cie-multilang-no-such-file.py"));
    assert.equal(missing.parseStatus, "read-failure");
  });

  test("missing file still reports grammar and source metrics are zeroed", async () => {
    const facts = await extractMultilangSyntaxFactsFromFile("nope/missing.rs");
    assert.equal(facts.grammar, "rust");
    assert.equal(facts.source.byteLength, 0);
  });
});

describe("backend sharing, determinism, no root retention", () => {
  test("repeated parses re-parse and return deep-equal fresh facts, sorted by offset", async () => {
    const source = `import os\ndef f():\n    return g(1)\n`;
    const backend = await loadDefaultMultilangBackend();
    assert.ok(backend, "optional @ast-grep/napi expected in this environment");
    let parses = 0;
    const wrapped: MultilangAstBackend = {
      parse: (g, s) => {
        parses += 1;
        return backend.parse(g, s);
      },
      pattern: (g, s) => backend.pattern(g, s),
      ...(backend.ensureLanguage ? { ensureLanguage: backend.ensureLanguage } : {}),
    };
    const a = extractMultilangSyntaxFactsFromSource(source, { path: "a.py", backend: wrapped });
    const b = extractMultilangSyntaxFactsFromSource(source, { path: "a.py", backend: wrapped });
    assert.equal(parses, 2);
    assert.deepEqual(a, b);
    assert.notEqual(a, b);
    assert.notEqual(a.declarations, b.declarations);
    for (const list of [a.statements, a.declarations, a.calls]) {
      const starts = list.map((x) => x.range.startUtf16);
      assert.deepEqual(starts, [...starts].sort((x, y) => x - y));
    }
  });

  test("default multilang loader is cached once (no per-call reload)", async () => {
    const first = await loadDefaultMultilangBackend();
    const second = await loadDefaultMultilangBackend();
    assert.ok(first);
    assert.equal(first, second);
  });

  test("shared rewrite-ast loader also drives multilang extraction when supplied", async () => {
    const { loadDefaultAstGrepBackend } = await import("../../../lib/pi/tools/rewrite-ast.ts");
    const shared = (await loadDefaultAstGrepBackend()) as unknown as MultilangAstBackend | null;
    assert.ok(shared, "optional @ast-grep/napi expected in this environment");
    const facts = await extractMultilangSyntaxFactsFromFile(scratchFile("shared.py", `import os\ndef f():\n    return g(1)\n`), {
      loadBackend: async () => shared,
    });
    assert.equal(facts.parseStatus, "ok");
    assert.ok(callByCallee(facts, "g"));
  });
});

describe("optional real fixture", () => {
  test("serena bash/yaml diagnostics samples stay honest parser-failures when present", async () => {
    const bashReal = "/home/sv-home/dev/upstream/serena/test/resources/repos/bash/test_repo/diagnostics_sample.sh";
    if (existsSync(bashReal)) {
      const facts = await extractMultilangSyntaxFactsFromFile(bashReal);
      assert.equal(facts.parseStatus, "parser-failure");
      assert.deepEqual(
        facts.calls.filter((c) => c.calleeText === "then" || c.calleeText === "fi"),
        [],
      );
    }
    const yamlReal = "/home/sv-home/dev/upstream/serena/test/resources/repos/yaml/test_repo/diagnostics_sample.yaml";
    if (existsSync(yamlReal)) {
      const facts = await extractMultilangSyntaxFactsFromFile(yamlReal);
      assert.equal(facts.parseStatus, "parser-failure");
      assert.deepEqual(
        facts.topLevelKeys.map((k) => k.name),
        ["name"],
      );
    }
  });

  test("serena python test_repo utils.py parses read-only when present", async () => {
    const real = "/home/sv-home/dev/upstream/serena/test/resources/repos/python/test_repo/test_repo/utils.py";
    if (!existsSync(real)) return;
    const facts = await extractMultilangSyntaxFactsFromFile(real);
    assert.equal(facts.grammar, "python");
    assert.ok(["ok", "parser-failure"].includes(facts.parseStatus));
    assert.ok(facts.declarations.length > 0 || facts.parseStatus === "parser-failure");
    for (const list of [facts.statements, facts.declarations, facts.calls]) {
      const starts = list.map((x) => x.range.startUtf16);
      assert.deepEqual(starts, [...starts].sort((x, y) => x - y));
    }
  });
});

describe("SFC + custom file-level grammars (T22)", () => {
  test("registry maps SFC and custom extensions", () => {
    assert.equal(multilangGrammarForPath("src/Comp.vue"), "vue");
    assert.equal(multilangGrammarForPath("src/Comp.VUE"), "vue");
    assert.equal(multilangGrammarForPath("src/page.svelte"), "svelte");
    assert.equal(multilangGrammarForPath("src/Card.astro"), "astro");
    assert.equal(multilangGrammarForPath("conf/mapper.xml"), "xml");
    assert.equal(multilangGrammarForPath("app.properties"), "properties");
    assert.equal(multilangGrammarForPath("theme.liquid"), "liquid");
    assert.equal(multilangGrammarForPath("page.twig"), "twig");
  });

  test("vue: script setup TS facts map to original lines; template/style not parsed as code", async () => {
    const source = [
      `<script setup lang="ts">`,
      `import { formatLabel } from './lib'`,
      `import Helper from './Helper.vue'`,
      `const title = formatLabel('x')`,
      `function handleClick(): void { emitThing(title) }`,
      `</script>`,
      `<template>`,
      `  <button @click="handleClick">{{ title }}</button>`,
      `  <Helper />`,
      `</template>`,
      `<style>.x { content: "styleCall()"; }</style>`,
      ``,
    ].join("\n");
    const facts = await factsFor("Comp.vue", source);
    assert.equal(facts.grammar, "vue");
    assert.equal(facts.parseStatus, "ok", JSON.stringify(facts.errors));
    const imp = facts.statements.find((s) => s.specifier === "./lib");
    assert.ok(imp, JSON.stringify(facts.statements));
    assert.equal(imp?.range.startLine, 2);
    assert.equal(imp?.bindings[0]?.localName, "formatLabel");
    assert.equal(decl(facts, "title")?.range.startLine, 4);
    assert.equal(decl(facts, "handleClick")?.range.startLine, 5);
    assert.equal(callByCallee(facts, "formatLabel")?.range.startLine, 4);
    assert.equal(callByCallee(facts, "emitThing")?.range.startLine, 5);
    // Template component usage is a cheap honest call fact; template expressions and CSS are not code.
    assert.equal(callByCallee(facts, "Helper")?.range.startLine, 9);
    assert.equal(callByCallee(facts, "handleClick"), undefined);
    assert.equal(callByCallee(facts, "styleCall"), undefined);
    const comp = decl(facts, "Comp");
    assert.equal(comp?.range.startLine, 1);
    assert.equal(comp?.exported, true);
  });

  test("vue malformed script block is parser-failure partial, good block facts retained", async () => {
    const source = [
      `<script lang="ts">import { a } from './a'</script>`,
      `<script setup lang="ts">const broken = ;</script>`,
      `<template><p>x</p></template>`,
      ``,
    ].join("\n");
    const facts = await factsFor("Broken.vue", source);
    assert.equal(facts.parseStatus, "parser-failure");
    assert.ok(facts.statements.some((s) => s.specifier === "./a"));
    assert.ok(facts.errors.length > 0);
  });

  test("svelte: module exports and instance calls with original lines", async () => {
    const source = [
      `<script lang="ts" module>`,
      `import { Spring } from 'svelte/motion'`,
      `export const count = new Spring(0)`,
      `</script>`,
      `<script lang="ts">`,
      `import { Game } from '$lib/game.js'`,
      `let game = new Game()`,
      `function modulo(n: number) { return n }`,
      `const off = modulo(2)`,
      `</script>`,
      `<div>{count.current}</div>`,
      ``,
    ].join("\n");
    const facts = await factsFor("Counter.svelte", source);
    assert.equal(facts.grammar, "svelte");
    assert.equal(facts.parseStatus, "ok", JSON.stringify(facts.errors));
    const count = decl(facts, "count");
    assert.equal(count?.range.startLine, 3);
    assert.equal(count?.exported, true);
    assert.equal(callByCallee(facts, "Game")?.range.startLine, 7);
    assert.equal(callByCallee(facts, "modulo")?.range.startLine, 9);
    assert.equal(callByCallee(facts, "Spring")?.range.startLine, 3);
  });

  test("astro: frontmatter + script blocks mapped; template expressions not parsed", async () => {
    const source = [
      `---`,
      `import { formatNumber } from '../utils/format'`,
      `const total = formatNumber(42)`,
      `function shout(s: string) { return s.toUpperCase() }`,
      `---`,
      `<p>{shout(total)}</p>`,
      `<script>initWidget()</script>`,
      ``,
    ].join("\n");
    const facts = await factsFor("Card.astro", source);
    assert.equal(facts.grammar, "astro");
    assert.equal(facts.parseStatus, "ok", JSON.stringify(facts.errors));
    assert.equal(decl(facts, "total")?.range.startLine, 3);
    assert.equal(decl(facts, "shout")?.range.startLine, 4);
    assert.equal(callByCallee(facts, "formatNumber")?.range.startLine, 3);
    assert.equal(callByCallee(facts, "initWidget")?.range.startLine, 7);
    assert.equal(callByCallee(facts, "shout"), undefined);
    assert.ok(facts.statements.some((s) => s.specifier === "../utils/format" && s.range.startLine === 2));
  });

  test("xml: id/namespace declarations and mybatis include statements, backend-independent", () => {
    const source = [
      `<?xml version="1.0"?>`,
      `<mapper namespace="com.example.UserMapper">`,
      `  <resultMap id="userResult"></resultMap>`,
      `  <select id="findUser">`,
      `    <include refid="userResult"/>`,
      `  </select>`,
      `</mapper>`,
      ``,
    ].join("\n");
    const throwing: MultilangAstBackend = {
      parse: () => { throw new Error("must not be called for custom grammars"); },
      pattern: () => { throw new Error("must not be called"); },
    };
    const facts = extractMultilangSyntaxFactsFromSource(source, { path: "mapper.xml", backend: throwing });
    assert.equal(facts.grammar, "xml");
    assert.equal(facts.parseStatus, "ok");
    assert.equal(decl(facts, "findUser")?.range.startLine, 4);
    assert.ok(decl(facts, "userResult"));
    assert.ok(decl(facts, "com.example.UserMapper"));
    const inc = facts.statements.find((s) => s.kind === "include");
    assert.equal(inc?.specifier, "userResult");
    assert.equal(inc?.range.startLine, 5);
    const bad = extractMultilangSyntaxFactsFromSource(`<mapper namespace="x"><select id="a"`, { path: "bad.xml", backend: throwing });
    assert.equal(bad.parseStatus, "parser-failure");
  });

  test("properties: keys are declarations + top-level keys; comments/continuations handled", () => {
    const source = ["# comment", "app.name=Demo", "app.port: 8080", "app.long=first \\", "  second", "app.name=Override", ""].join("\n");
    const facts = extractMultilangSyntaxFactsFromSource(source, {
      path: "app.properties",
      backend: { parse: () => { throw new Error("no"); }, pattern: () => { throw new Error("no"); } },
    });
    assert.equal(facts.grammar, "properties");
    assert.equal(facts.parseStatus, "ok");
    assert.deepEqual(facts.topLevelKeys.map((k) => k.name), ["app.name", "app.port", "app.long", "app.name"]);
    assert.equal(facts.topLevelKeys[0]?.range.startLine, 2);
    assert.ok(decl(facts, "app.port"));
  });

  test("liquid/twig: include/extends statements and assign/block/macro declarations", () => {
    const throwing: MultilangAstBackend = {
      parse: () => { throw new Error("must not be called"); },
      pattern: () => { throw new Error("must not be called"); },
    };
    const liquid = extractMultilangSyntaxFactsFromSource(
      ["{% assign greeting = 'hi' %}", "{% include 'header.liquid' %}", "{{ greeting }}", ""].join("\n"),
      { path: "page.liquid", backend: throwing },
    );
    assert.equal(liquid.grammar, "liquid");
    assert.equal(liquid.statements[0]?.kind, "include");
    assert.equal(liquid.statements[0]?.specifier, "header.liquid");
    assert.equal(decl(liquid, "greeting")?.range.startLine, 1);

    const twig = extractMultilangSyntaxFactsFromSource(
      [`{% extends "base.twig" %}`, `{% block content %}{% endblock %}`, `{% macro field(name) %}{% endmacro %}`, ""].join("\n"),
      { path: "page.twig", backend: throwing },
    );
    assert.equal(twig.grammar, "twig");
    assert.equal(twig.statements[0]?.specifier, "base.twig");
    assert.ok(decl(twig, "content"));
    assert.equal(decl(twig, "field")?.kind, "function");
  });
});

describe("T22 remaining 19: ArkTS/Razor delegation + WASM AST grammars", () => {
  const throwing: MultilangAstBackend = {
    parse: () => { throw new Error("must not be called for WASM grammars"); },
    pattern: () => { throw new Error("must not be called"); },
  };
  const lex = async (path: string, source: string) => {
    const grammar = multilangGrammarForPath(path) as string;
    assert.equal(await ensureWasmGrammar(grammar), true, `${grammar} wasm must load`);
    return extractMultilangSyntaxFactsFromSource(source, { path, backend: throwing });
  };

  const cases: readonly { file: string; grammar: string; source: string; decls: readonly string[]; spec?: string; callee?: string; parseStatus?: string; tier?: string }[] = [
    { file: "Greeter.swift", grammar: "swift", source: `import Foundation\nclass Greeter {\n  func greet() { helper() }\n}\nfunc helper() {}\n`, decls: ["Greeter", "greet", "helper"], spec: "Foundation", callee: "helper" },
    { file: "Greeter.kt", grammar: "kotlin", source: `import com.example.lib.Helper\nclass Greeter {\n  fun greet(): String { return helper() }\n}\nfun helper(): Int = 1\n`, decls: ["Greeter", "greet", "helper"], spec: "com.example.lib.Helper", callee: "helper" },
    { file: "greeter.dart", grammar: "dart", source: `import 'src/helper.dart';\nclass Greeter {\n  String greet() { return helper(); }\n}\nString helper() => 'x';\n`, decls: ["Greeter", "greet", "helper"], spec: "src/helper.dart", callee: "helper" },
    { file: "Demo.pas", grammar: "pascal", source: `unit Demo;\ninterface\nuses SysUtils;\ntype Greeter = class\nend;\nprocedure Run;\nfunction Helper(): Integer;\nimplementation\nprocedure Run;\nbegin\n  Helper;\nend;\nfunction Helper(): Integer;\nbegin\n  Result := 1;\nend;\nend.\n`, decls: ["Demo", "Greeter", "Run", "Helper"], spec: "SysUtils" },
    { file: "Greeter.scala", grammar: "scala", source: `import com.example.lib._\npackage demo\nclass Greeter {\n  def greet(): String = helper()\n}\ndef helper(): Int = 1\n`, decls: ["Greeter", "greet", "helper"], spec: "com.example.lib", callee: "helper" },
    { file: "greeter.luau", grammar: "luau", source: `local Helper = require("src.Helper")\nlocal function greet() return helper() end\nfunction helper() return 1 end\n`, decls: ["greet", "helper"], spec: "src.Helper", callee: "helper" },
    { file: "Greeter.m", grammar: "objc", source: `#import "Helper.h"\n@interface Greeter : NSObject\n- (void)greet;\n@end\n@implementation Greeter\n- (void)greet { helper(); }\n@end\n`, decls: ["Greeter", "greet"], spec: "Helper.h", callee: "helper" },
    { file: "greeter.R", grammar: "r", source: `library(dplyr)\nsource("R/helper.R")\ngreet <- function(name) { helper(name) }\nhelper <- function(x) x\n`, decls: ["greet", "helper"], spec: "dplyr", callee: "helper" },
    { file: "Greeter.sol", grammar: "solidity", source: `import "./Helper.sol";\ncontract Greeter {\n  function greet() public { helper(); }\n  function helper() internal {}\n}\n`, decls: ["Greeter", "greet", "helper"], spec: "./Helper.sol", callee: "helper" },
    { file: "greeter.nix", grammar: "nix", source: `let\n  helper = import ./helper.nix;\nin\n{\n  greet = helper.greet;\n}\n`, decls: ["helper", "greet"], spec: "./helper.nix" },
    { file: "Greeter.cfm", grammar: "cfml", source: `<cfcomponent name="Greeter">\n<cffunction name="greet"><cfset x = helper()></cffunction>\n<cfset helperResult = 1>\n<cfinclude template="helper.cfm">\n<cfquery name="getUsers" datasource="appdb">SELECT * FROM users</cfquery>\n</cfcomponent>\n`, decls: ["Greeter", "greet", "getUsers"], spec: "helper.cfm", callee: "helper" },
    { file: "Greeter.cfs", grammar: "cfscript", source: `component Greeter {\n  public function greet() { return helper(); }\n  private function helper() { return 1; }\n}\n`, decls: ["Greeter", "greet", "helper"], callee: "helper" },
    { file: "q.cfquery", grammar: "cfquery", source: `<cfquery name="getUsers" datasource="appdb">SELECT * FROM users</cfquery>\n`, decls: ["getUsers"], spec: "appdb", parseStatus: "parser-failure", tier: "textual-candidate" },
    { file: "GREETER.cbl", grammar: "cobol", source: `       IDENTIFICATION DIVISION.\n       PROGRAM-ID. GREETER.\n       DATA DIVISION.\n       WORKING-STORAGE SECTION.\n       01 GREET-COUNT PIC 9.\n       PROCEDURE DIVISION.\n       RUN-PARA.\n           CALL "HELPER".\n           COPY HELPER.\n`, decls: ["GREETER", "GREET-COUNT", "RUN-PARA"], spec: "HELPER", callee: "HELPER" },
    { file: "Greeter.vb", grammar: "vbnet", source: `Imports System.Text\nPublic Class Greeter\n  Public Function Greet() As String\n    Return Helper()\n  End Function\nEnd Class\n`, decls: ["Greeter", "Greet"], spec: "System.Text", callee: "Helper" },
    { file: "greeter.erl", grammar: "erlang", source: `-module(greeter).\n-include("helper.hrl").\ngreet(Name) -> helper(Name).\nhelper(X) -> X.\n`, decls: ["greeter", "greet", "helper"], spec: "helper.hrl", callee: "helper" },
    { file: "main.tf", grammar: "terraform", source: `resource "aws_s3_bucket" "bucket" {\n  bucket = "x"\n}\nvariable "region" {}\nmodule "vpc" { source = "./vpc" }\noutput "bucket_id" { value = aws_s3_bucket.bucket.id }\n`, decls: ["bucket", "region", "vpc", "bucket_id"], spec: "./vpc" },
  ];

  test("registry maps all 19 remaining extensions", () => {
    const want: Record<string, string> = {
      "a.ets": "arkts", "a.cshtml": "razor", "a.razor": "razor", "a.swift": "swift", "a.kt": "kotlin",
      "a.kts": "kotlin", "a.dart": "dart", "a.pas": "pascal", "a.dpr": "pascal", "a.scala": "scala",
      "a.sc": "scala", "a.luau": "luau", "a.m": "objc", "a.mm": "objc", "a.R": "r", "a.r": "r",
      "a.sol": "solidity", "a.nix": "nix", "a.cfc": "cfml", "a.cfm": "cfml", "a.cfs": "cfscript",
      "a.cfquery": "cfquery", "a.cbl": "cobol", "a.cob": "cobol", "a.cpy": "cobol", "a.vb": "vbnet",
      "a.erl": "erlang", "a.hrl": "erlang", "a.tf": "terraform", "a.tfvars": "terraform", "a.tofu": "terraform",
    };
    for (const [p, g] of Object.entries(want)) assert.equal(multilangGrammarForPath(p), g, p);
  });

  for (const c of cases) {
    test(`wasm ${c.grammar}: declarations/imports/calls via real tree-sitter WASM AST`, async () => {
      const facts = await lex(c.file, c.source);
      assert.equal(facts.grammar, c.grammar, c.file);
      const wantTier = c.tier ?? "wasm-ast";
      const wantStatus = c.parseStatus ?? "ok";
      assert.equal(facts.parseStatus, wantStatus, JSON.stringify(facts.errors));
      assert.equal((facts as { evidenceTier?: string }).evidenceTier, wantTier, c.grammar);
      if (wantTier === "textual-candidate") {
        assert.equal(facts.confidence, "none", c.grammar);
        assert.ok(facts.limitReasons.join("\n").includes("partial"), facts.limitReasons.join("\n"));
      } else {
        assert.equal(facts.confidence, "verified-syntax", c.grammar);
      }
      for (const name of c.decls) assert.ok(decl(facts, name), `${c.grammar} decl ${name}: ${JSON.stringify(facts.declarations.map((d) => d.name))}`);
      if (c.spec !== undefined) assert.ok(facts.statements.some((s) => s.specifier === c.spec), `${c.grammar} spec ${c.spec}: ${JSON.stringify(facts.statements.map((s) => s.specifier))}`);
      if (c.callee !== undefined) assert.ok(callByCallee(facts, c.callee), `${c.grammar} call ${c.callee}: ${JSON.stringify(facts.calls.map((x) => x.calleeText))}`);
      const ranged = [...facts.declarations, ...facts.statements, ...facts.calls];
      for (const f of ranged) assert.ok(sourceSlice(c.source, f.range) !== undefined && f.range.startUtf16 <= f.range.endUtf16);
    });
  }

  function sourceSlice(source: string, r: { startUtf16: number; endUtf16: number }): string {
    return source.slice(r.startUtf16, r.endUtf16);
  }

  test("wasm masking: comments and strings never become declarations or calls", async () => {
    const source = [
      `// class CommentedOut {}`,
      `/* func commentedCall() {} */`,
      `class Real { func greet() { let s = "func fakeCall()"; helper() } }`,
      ``,
    ].join("\n");
    const facts = await lex("Real.swift", source);
    assert.equal(decl(facts, "CommentedOut"), undefined);
    assert.equal(decl(facts, "commentedCall"), undefined);
    assert.equal(callByCallee(facts, "fakeCall"), undefined);
    assert.equal(callByCallee(facts, "commentedCall"), undefined);
    assert.ok(decl(facts, "Real"));
    assert.ok(callByCallee(facts, "helper"));
  });

  test("wasm vbnet: member invocation in assignment position emits a call fact (array-access grammar shape)", async () => {
    const source = [`Module Module1`, `  Sub Main()`, `    Dim calculator As New Calculator()`, `    Dim result As Integer = calculator.Add(5, 3)`, `  End Sub`, `End Module`, `Class Calculator`, `  Public Function Add(a As Integer, b As Integer) As Integer`, `    Return a + b`, `  End Function`, `End Class`, ``].join("\n");
    const facts = await lex("Module1.vb", source);
    const call = callByCallee(facts, "calculator.Add");
    assert.ok(call, JSON.stringify(facts.calls.map((c) => c.calleeText)));
    assert.equal(call.calleeBaseName, "calculator");
    assert.equal(call.calleePropertyName, "Add");
    assert.equal(call.enclosingName, "Main");
  });

  test("wasm erlang: remote call keeps module:function callee text, local call stays plain", async () => {
    const source = `-module(t).\nfoo() -> utils:capitalize("x"), local_fun(1).\n`;
    const facts = await lex("t.erl", source);
    const remote = callByCallee(facts, "utils:capitalize");
    assert.ok(remote, JSON.stringify(facts.calls.map((c) => c.calleeText)));
    assert.equal(remote.calleeBaseName, "utils");
    assert.equal(remote.calleePropertyName, "capitalize");
    assert.equal(callByCallee(facts, "capitalize"), undefined, "remote fun must not also emit a plain local call");
    assert.ok(callByCallee(facts, "local_fun"));
  });

  test("wasm luau: bare and assignment require statements emit require facts; script chains keep their dotted specifier", async () => {
    const bare = await lex("a.luau", `require("./side")\n`);
    assert.ok(bare.statements.some((s) => s.kind === "require" && s.specifier === "./side"), JSON.stringify(bare.statements));
    const assigned = await lex("a.luau", `local m = nil\nm = require("./module")\n`);
    assert.ok(assigned.statements.some((s) => s.kind === "require" && s.specifier === "./module" && s.bindings.some((b) => b.localName === "m")), JSON.stringify(assigned.statements));
    const scriptChain = await lex("a.luau", `local m = require(script.Parent.Module)\n`);
    assert.ok(scriptChain.statements.some((s) => s.kind === "require" && s.specifier === "script.Parent.Module"), JSON.stringify(scriptChain.statements));
    const dynamic = await lex("a.luau", `local m = require(someVar)\n`);
    const dynStmt = dynamic.statements.find((s) => s.kind === "require");
    assert.ok(dynStmt !== undefined && dynStmt.specifier === null && dynStmt.partial, JSON.stringify(dynamic.statements));
  });

  test("wasm terraform: var traversal emits a reference call fact", async () => {
    const source = `resource "x" "y" {\n  region = var.aws_region\n}\n`;
    const facts = await lex("main.tf", source);
    const ref = callByCallee(facts, "var.aws_region");
    assert.ok(ref, JSON.stringify(facts.calls.map((c) => c.calleeText)));
    assert.equal(ref.calleeBaseName, "var");
    assert.equal(ref.calleePropertyName, "aws_region");
  });

  test("wasm unterminated string/comment: parser-failure partial, prior facts retained, never throws", async () => {
    const facts = await lex("Real.swift", `class Real {}\nfunc broken( {\n`);
    assert.equal(facts.parseStatus, "parser-failure", JSON.stringify(facts.errors));
    assert.ok(facts.errors.length > 0);
    assert.ok(decl(facts, "Real"));
    assert.equal(decl(facts, "fake"), undefined);
    const unterminated = await lex("Real.swift", `class Real {}\nlet s = "unterminated func fake() {\n`);
    assert.ok(decl(unterminated, "Real"));
    assert.equal(decl(unterminated, "fake"), undefined);
    const blocked = await lex("Real.swift", `// class Hidden {}\n/* func hidden2() {} */\n`);
    assert.equal(blocked.declarations.length, 0);
    assert.equal(decl(blocked, "Hidden"), undefined);
  });

  test("wasm exact ranges: declaration/import/call ranges slice the original source", async () => {
    const source = `import Foundation\nclass Greeter {\n  func greet() { helper() }\n}\n`;
    const facts = await lex("Greeter.swift", source);
    const greeter = decl(facts, "Greeter");
    assert.ok(greeter);
    assert.equal(greeter.range.startLine, 2);
    assert.equal(greeter.range.startColumnUtf16, 0);
    assert.ok(source.slice(greeter.range.startUtf16, greeter.range.endUtf16).startsWith("class Greeter"));
    const stmt = facts.statements[0];
    assert.ok(stmt);
    assert.equal(stmt.range.startLine, 1);
    assert.equal(source.slice(stmt.range.startUtf16, stmt.range.endUtf16), "import Foundation");
    const call = callByCallee(facts, "helper");
    assert.ok(call);
    assert.equal(call.range.startLine, 3);
    assert.equal(source.slice(call.range.startUtf16, call.range.endUtf16), "helper()");
    assert.equal(call.enclosingName, "greet");
  });

  test("wasm missing grammar file: lexical fallback only, honestly labelled textual-candidate", async () => {
    __resetWasmSyntaxForTests();
    assert.equal(await ensureWasmGrammar("swift", { wasmPath: "/nonexistent/tree-sitter-swift.wasm" }), false);
    const fallback = extractMultilangSyntaxFactsFromSource(`class Real {}\n`, { path: "Real.swift", backend: throwing });
    assert.equal(fallback.parseStatus, "ok");
    assert.equal((fallback as { evidenceTier?: string }).evidenceTier, "textual-candidate");
    assert.equal(fallback.confidence, "none");
    assert.ok(fallback.limitReasons.join("\n").toLowerCase().includes("wasm"), fallback.limitReasons.join("\n"));
    assert.ok(decl(fallback, "Real"));
    assert.equal(await ensureWasmGrammar("swift"), true);
    const real = extractMultilangSyntaxFactsFromSource(`class Real {}\n`, { path: "Real.swift", backend: throwing });
    assert.equal((real as { evidenceTier?: string }).evidenceTier, "wasm-ast");
  });

  test("wasm parse cache is scoped per worktree root and bounded", async () => {
    __resetWasmSyntaxForTests();
    assert.equal(await ensureWasmGrammar("swift"), true);
    const source = `func scopedHelper() {}\n`;
    const a1 = extractWasmSyntaxFacts("swift", source, { cacheScope: "/worktree-a" });
    const a2 = extractWasmSyntaxFacts("swift", source, { cacheScope: "/worktree-a" });
    const b1 = extractWasmSyntaxFacts("swift", source, { cacheScope: "/worktree-b" });
    assert.ok(a1 && a2 && b1);
    const stats = wasmSyntaxStats();
    assert.equal(stats.scopes["/worktree-a"]?.cacheHits, 1, JSON.stringify(stats));
    assert.equal(stats.scopes["/worktree-a"]?.parses, 1, JSON.stringify(stats));
    assert.equal(stats.scopes["/worktree-b"]?.parses, 1, JSON.stringify(stats));
    assert.equal(stats.scopes["/worktree-b"]?.entries, 1);
  });

  test("wasm scope cache is bounded to 16 scopes (oldest-first eviction)", async () => {
    __resetWasmSyntaxForTests();
    assert.equal(await ensureWasmGrammar("swift"), true);
    const source = `func boundedHelper() {}\n`;
    for (let i = 0; i < 17; i++) {
      assert.ok(extractWasmSyntaxFacts("swift", source, { cacheScope: `/wt-${String(i)}` }));
    }
    const stats = wasmSyntaxStats();
    const scopes = Object.keys(stats.scopes);
    assert.ok(scopes.length <= 16, `expected <=16 scopes, got ${String(scopes.length)}: ${scopes.join(",")}`);
    assert.equal(stats.scopes["/wt-0"], undefined, "oldest scope must be evicted");
    assert.ok(stats.scopes["/wt-16"], "newest scope retained");
    assert.equal(stats.maxCacheScopes, 16);
  });

  test("wasm cold-start stats separate init/grammar-load from warm parse ms", async () => {
    __resetWasmSyntaxForTests();
    const before = wasmSyntaxStats();
    assert.equal(before.initMs, null);
    assert.equal(await ensureWasmGrammar("swift"), true);
    const stats = wasmSyntaxStats();
    assert.equal(typeof stats.initMs, "number");
    assert.ok((stats.initMs as number) >= 0);
    assert.ok("swift" in stats.grammarLoadMsByGrammar, JSON.stringify(stats));
    assert.ok(stats.grammarLoadMs >= 0);
    assert.equal(stats.coldStartMs, (stats.initMs as number) + stats.grammarLoadMs);
    const parsed = extractWasmSyntaxFacts("swift", `func coldHelper() {}\n`, { cacheScope: "/cold" });
    assert.ok(parsed);
    assert.ok(wasmSyntaxStats().scopes["/cold"]);
  });

  test("wasm explicit wasmPath switches builds and a bad explicit path never serves the old build", async () => {
    __resetWasmSyntaxForTests();
    assert.equal(await ensureWasmGrammar("swift"), true);
    const dir = mkdtempSync(join(tmpdir(), "cie-wasm-path-"));
    scratch.push(dir);
    const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
    const src = join(repoRoot, "node_modules", "tree-sitter-wasms", "out", "tree-sitter-swift.wasm");
    assert.ok(existsSync(src), src);
    const copy = join(dir, "tree-sitter-swift.wasm");
    copyFileSync(src, copy);
    assert.equal(await ensureWasmGrammar("swift", { wasmPath: copy }), true);
    assert.equal(wasmSyntaxStats().loadedGrammarPaths["swift"], copy);
    assert.equal(await ensureWasmGrammar("swift", { wasmPath: join(dir, "missing.wasm") }), false);
    assert.equal(extractWasmSyntaxFacts("swift", `func x() {}\n`), null, "old build must not serve after an explicit-path failure");
    assert.equal(await ensureWasmGrammar("swift"), true, "default candidate reloads after eviction");
    assert.ok(extractWasmSyntaxFacts("swift", `func x() {}\n`));
  });

  test("arkts: .ets parses with the real ArkTS WASM grammar at original ranges", async () => {
    const source = [
      `import { helper } from './helper'`,
      `export class Greeter {`,
      `  greet(): string { return helper() }`,
      `}`,
      `export function top() { return helper() }`,
      ``,
    ].join("\n");
    const facts = await factsFor("Greeter.ets", source);
    assert.equal(facts.grammar, "arkts");
    assert.equal(facts.parseStatus, "ok", JSON.stringify(facts.errors));
    assert.equal((facts as { evidenceTier?: string }).evidenceTier, "wasm-ast");
    assert.equal(facts.confidence, "verified-syntax");
    assert.ok(facts.statements.some((s) => s.specifier === "./helper" && s.range.startLine === 1));
    assert.equal(decl(facts, "Greeter")?.range.startLine, 2);
    assert.equal(callByCallee(facts, "helper")?.range.startLine, 3);
    assert.equal(source.slice(facts.declarations[0]!.range.startUtf16, facts.declarations[0]!.range.endUtf16).includes("Greeter"), true);
  });

  test("razor: @code C# + <script> JS delegate with remapped ranges; @using and markup calls", async () => {
    const source = [
      `@using MyApp.Models`,
      `@code {`,
      `  public string Greet() { return Helper(); }`,
      `}`,
      `<script>`,
      `function initWidget() { helper(); }`,
      `</script>`,
      `<p>@Helper()</p>`,
      ``,
    ].join("\n");
    const facts = await factsFor("View.cshtml", source);
    assert.equal(facts.grammar, "razor");
    assert.equal(facts.parseStatus, "ok", JSON.stringify(facts.errors));
    assert.equal((facts as { evidenceTier?: string }).evidenceTier, "delegated-ast");
    assert.ok(facts.statements.some((s) => s.specifier === "MyApp.Models" && s.range.startLine === 1), JSON.stringify(facts.statements));
    const greet = decl(facts, "Greet");
    assert.ok(greet, JSON.stringify(facts.declarations.map((d) => d.name)));
    assert.equal(greet?.range.startLine, 3);
    assert.equal(source.slice(greet!.range.startUtf16, greet!.range.endUtf16).includes("Greet"), true);
    assert.equal(callByCallee(facts, "Helper")?.range.startLine, 3);
    assert.equal(decl(facts, "initWidget")?.range.startLine, 6);
    assert.equal(callByCallee(facts, "helper")?.range.startLine, 6);
    assert.ok(facts.calls.some((c) => c.range.startLine === 8), JSON.stringify(facts.calls));
    assert.ok(facts.limitReasons.join("\n").includes("partial"));
  });

  test("kotlin: extension function declaration takes the post-dot name, not the receiver type", async () => {
    const facts = await lex("Util.kt", `package demo\ninternal fun String.escapeIfNecessary(validate: Boolean = true): String = "x"\nfun plain() {}\n`);
    const ext = decl(facts, "escapeIfNecessary");
    assert.ok(ext, JSON.stringify(facts.declarations.map((d) => d.name)));
    assert.equal(ext?.range.startLine, 2);
    assert.equal(decl(facts, "String"), undefined, JSON.stringify(facts.declarations.map((d) => d.name)));
  });

  test("swift: declaration range starts at the func line, not a preceding attribute line", async () => {
    const facts = await lex("Logger.swift", `extension Logger {\n    @inlinable\n    internal static func currentModule(filePath: String) -> String { return "" }\n}\n`);
    assert.equal(decl(facts, "currentModule")?.range.startLine, 3, JSON.stringify(facts.declarations));
  });

  test("erlang: fun_decl range starts at the function clause, not the -spec line", async () => {
    const facts = await lex("cowboy.erl", `-spec path(req()) -> binary().\npath(#{path := Path}) ->\n\tPath.\n`);
    assert.equal(decl(facts, "path")?.range.startLine, 2, JSON.stringify(facts.declarations));
  });

  test("scala: paren-less member access is a call fact", async () => {
    const facts = await lex("T.scala", `class OffsetPosition(source: String) { def lineContents: String = source }\nclass T { def check(op: OffsetPosition) = op.lineContents }\n`);
    assert.ok(callByCallee(facts, "op.lineContents"), JSON.stringify(facts.calls.map((c) => c.calleeText)));
  });

  test("terraform: var traversal nested in a binary operation is a call fact", async () => {
    const facts = await lex("main.tf", `locals {\n  create_bucket = var.create_bucket && var.other\n}\n`);
    assert.ok(facts.calls.some((c) => c.calleeText === "var.create_bucket"), JSON.stringify(facts.calls.map((c) => c.calleeText)));
  });

  test("objc: method name is the selector, never body identifiers", async () => {
    const facts = await lex("EXTNil.m", `@implementation EXTNil\n+ (EXTNil *)null { return singletonValue; }\n- (id)copyWithZone:(NSZone *)zone { return self; }\n@end\n`);
    assert.ok(decl(facts, "null"), JSON.stringify(facts.declarations.map((d) => d.name)));
    assert.equal(facts.declarations.some((d) => (d.name ?? "").includes("singleton")), false, JSON.stringify(facts.declarations.map((d) => d.name)));
  });

  test("razor: .razor file stem is a component declaration at line 1", async () => {
    const facts = await factsFor("Child.razor", `<p>Hello</p>\n@code {\n  public string? Title { get; set; }\n}\n`);
    const comp = decl(facts, "Child");
    assert.ok(comp, JSON.stringify(facts.declarations.map((d) => d.name)));
    assert.equal(comp?.range.startLine, 1);
  });
});

describe("hoisted npm grammar resolution (tree-sitter-wasms via package resolution)", () => {
  test("swift resolves from a hoisted tree-sitter-wasms and arkts from package assets when rootHint/cwd carry no node_modules", async () => {
    const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
    const hoisted = mkdtempSync(join(tmpdir(), "cie-hoisted-"));
    scratch.push(hoisted);
    // Installed-package layout: pkg under hoisted/node_modules/pkg with NO
    // pkg/node_modules (tree-sitter-wasms + web-tree-sitter hoisted beside it).
    const pkgLib = join(hoisted, "node_modules", "pkg", "lib", "code-intelligence");
    mkdirSync(pkgLib, { recursive: true });
    const copiedModule = join(pkgLib, "wasm-syntax.mjs");
    // Installed packages ship JS: transpile the TS source with Node's own
    // strip-types helper (type stripping refuses files under node_modules).
    const moduleApi = await import("node:module") as unknown as { stripTypeScriptTypes?: (code: string) => string };
    assert.equal(typeof moduleApi.stripTypeScriptTypes, "function", "node:module stripTypeScriptTypes required");
    writeFileSync(copiedModule, (moduleApi.stripTypeScriptTypes as (code: string) => string)(readFileSync(join(repoRoot, "lib", "code-intelligence", "wasm-syntax.ts"), "utf8")));
    const pkgAssets = join(hoisted, "node_modules", "pkg", "assets", "grammars");
    mkdirSync(pkgAssets, { recursive: true });
    copyFileSync(join(repoRoot, "assets", "grammars", "tree-sitter-arkts.wasm"), join(pkgAssets, "tree-sitter-arkts.wasm"));
    const wasmsPkg = join(hoisted, "node_modules", "tree-sitter-wasms");
    mkdirSync(join(wasmsPkg, "out"), { recursive: true });
    writeFileSync(join(wasmsPkg, "package.json"), JSON.stringify({ name: "tree-sitter-wasms", version: "0.1.13" }));
    copyFileSync(
      join(repoRoot, "node_modules", "tree-sitter-wasms", "out", "tree-sitter-swift.wasm"),
      join(wasmsPkg, "out", "tree-sitter-swift.wasm"),
    );
    symlinkSync(join(repoRoot, "node_modules", "web-tree-sitter"), join(hoisted, "node_modules", "web-tree-sitter"), "dir");
    // Unrelated checkout: no node_modules anywhere under rootHint or cwd.
    const unrelated = mkdtempSync(join(tmpdir(), "cie-unrelated-"));
    scratch.push(unrelated);
    const childScript = join(hoisted, "child.mts");
    writeFileSync(childScript, [
      `import { ensureWasmGrammar, extractWasmSyntaxFacts } from ${JSON.stringify("file://" + copiedModule)};`,
      `const rootHint = ${JSON.stringify(unrelated)};`,
      `const swiftOk = await ensureWasmGrammar("swift", { rootHint });`,
      `const arkOk = await ensureWasmGrammar("arkts", { rootHint });`,
      `const swiftFacts = extractWasmSyntaxFacts("swift", "func hoistedHelper() {}", { cacheScope: rootHint });`,
      `const arkFacts = extractWasmSyntaxFacts("arkts", "export function hoistedArk() { return 1 }", { cacheScope: rootHint });`,
      `console.log(JSON.stringify({ swiftOk, arkOk, swiftDecls: swiftFacts?.declarations.map((d) => d.name) ?? null, arkDecls: arkFacts?.declarations.map((d) => d.name) ?? null }));`,
      ``,
    ].join("\n"));
    const run = spawnSync(process.execPath, [childScript], { cwd: unrelated, encoding: "utf8", timeout: 60_000 });
    assert.equal(run.status, 0, `child failed: ${run.stderr} ${run.stdout}`);
    const parsed = JSON.parse(run.stdout.trim()) as { swiftOk: boolean; arkOk: boolean; swiftDecls: string[] | null; arkDecls: string[] | null };
    assert.equal(parsed.swiftOk, true, "swift grammar must resolve via the hoisted tree-sitter-wasms package");
    assert.equal(parsed.arkOk, true, "arkts asset grammar must still load from package assets");
    assert.ok(parsed.swiftDecls?.includes("hoistedHelper"), JSON.stringify(parsed));
    assert.ok(parsed.arkDecls?.includes("hoistedArk"), JSON.stringify(parsed));
    // The copied source under test is the real module (guards against a stale copy).
    assert.ok(readFileSync(join(repoRoot, "lib", "code-intelligence", "wasm-syntax.ts"), "utf8").includes("tree-sitter-wasms"));
  });
});
