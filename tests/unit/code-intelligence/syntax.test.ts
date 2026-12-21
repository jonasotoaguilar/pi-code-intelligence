import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";

import {
  SYNTAX_MAX_SOURCE_BYTES,
  extractSyntaxFactsFromFile,
  extractSyntaxFactsFromSource,
  loadDefaultSyntaxBackend,
  syntaxGrammarForPath,
  type SyntaxAstBackend,
} from "../../../lib/code-intelligence/syntax.ts";
import { loadDefaultAstGrepBackend } from "../../../lib/pi/tools/rewrite-ast.ts";

/**
 * T2 syntax slice (S2-S3): complete import/export statements, declarations and calls
 * from the shared ast-grep backend seam. Synthetic temp fixtures only.
 */

const scratch: string[] = [];

function scratchFile(name: string, content: string): string {
  const root = mkdtempSync(join(tmpdir(), "cie-syntax-"));
  scratch.push(root);
  const path = join(root, name);
  writeFileSync(path, content);
  return path;
}

after(() => {
  for (const root of scratch) rmSync(root, { recursive: true, force: true });
});

const sharedLoader = (): Promise<SyntaxAstBackend | null> =>
  loadDefaultAstGrepBackend() as unknown as Promise<SyntaxAstBackend | null>;

async function factsFor(name: string, content: string) {
  const path = scratchFile(name, content);
  return extractSyntaxFactsFromFile(path, { loadBackend: sharedLoader });
}

describe("grammar mapping", () => {
  test("maps JS/TS extensions to builtin grammars and rejects others explicitly", () => {
    assert.equal(syntaxGrammarForPath("a/b.ts"), "TypeScript");
    assert.equal(syntaxGrammarForPath("a/b.mts"), "TypeScript");
    assert.equal(syntaxGrammarForPath("a/b.cts"), "TypeScript");
    assert.equal(syntaxGrammarForPath("a/b.tsx"), "Tsx");
    assert.equal(syntaxGrammarForPath("a/b.js"), "JavaScript");
    assert.equal(syntaxGrammarForPath("a/b.jsx"), "JavaScript");
    assert.equal(syntaxGrammarForPath("a/b.mjs"), "JavaScript");
    assert.equal(syntaxGrammarForPath("a/b.py"), null);
    assert.equal(syntaxGrammarForPath("a/b.vue"), null);
    assert.equal(syntaxGrammarForPath("Makefile"), null);
  });
});

describe("multiline import/export statements", () => {
  test("multiline re-export is ONE complete statement with exact lines, text, specifier, names", async () => {
    const source = `export { a,\n b } from "./x";\n`;
    const facts = await factsFor("barrel.ts", source);
    assert.equal(facts.parseStatus, "ok");
    assert.equal(facts.statements.length, 1);
    const stmt = facts.statements[0] as NonNullable<(typeof facts.statements)[number]>;
    assert.equal(stmt.kind, "export");
    assert.equal(stmt.text, `export { a,\n b } from "./x";`);
    assert.equal(stmt.range.startLine, 1);
    assert.equal(stmt.range.endLine, 2);
    assert.equal(stmt.specifier, "./x");
    assert.equal(stmt.isReExport, true);
    assert.equal(stmt.targetKind, "import");
    assert.deepEqual(
      stmt.bindings.map((b) => [b.sourceName, b.exportedName]),
      [
        ["a", "a"],
        ["b", "b"],
      ],
    );
    assert.equal(source.slice(stmt.range.startUtf16, stmt.range.endUtf16), stmt.text);
  });

  test("re-export alias X as Y keeps source and exported names distinct", async () => {
    const facts = await factsFor("alias.ts", `export { X as Y } from './y';\n`);
    const stmt = facts.statements[0] as NonNullable<(typeof facts.statements)[number]>;
    assert.equal(stmt.specifier, "./y");
    assert.equal(stmt.bindings.length, 1);
    assert.equal(stmt.bindings[0]?.sourceName, "X");
    assert.equal(stmt.bindings[0]?.exportedName, "Y");
    assert.equal(stmt.bindings[0]?.localName, null);
  });

  test("multiline imports: default, namespace, type-only, aliases, side-effect", async () => {
    const source = [
      `import def, {`,
      `  a,`,
      `  b as c,`,
      `  type T,`,
      `  type U as V,`,
      `} from "./mod";`,
      `import * as ns from "./ns";`,
      `import type { TT } from "./types";`,
      `import "./side";`,
      ``,
    ].join("\n");
    const facts = await factsFor("imports.ts", source);
    assert.equal(facts.parseStatus, "ok");
    assert.equal(facts.statements.length, 4);
    const first = facts.statements[0] as NonNullable<(typeof facts.statements)[number]>;
    assert.ok(first.text.startsWith("import def, {"));
    assert.ok(first.text.includes(`} from "./mod";`));
    assert.equal(first.range.startLine, 1);
    assert.equal(first.range.endLine, 6);
    assert.equal(first.specifier, "./mod");
    assert.equal(first.isTypeOnly, false);
    const byLocal = new Map(first.bindings.map((b) => [b.localName, b]));
    assert.equal(byLocal.get("def")?.kind, "default");
    assert.equal(byLocal.get("def")?.sourceName, "default");
    assert.equal(byLocal.get("a")?.sourceName, "a");
    assert.equal(byLocal.get("a")?.kind, "named");
    assert.equal(byLocal.get("c")?.sourceName, "b");
    assert.equal(byLocal.get("T")?.isTypeOnly, true);
    assert.equal(byLocal.get("T")?.sourceName, "T");
    assert.equal(byLocal.get("V")?.sourceName, "U");
    assert.equal(byLocal.get("V")?.isTypeOnly, true);

    const ns = facts.statements[1] as NonNullable<(typeof facts.statements)[number]>;
    assert.equal(ns.isNamespace, true);
    assert.equal(ns.bindings[0]?.kind, "namespace");
    assert.equal(ns.bindings[0]?.localName, "ns");
    assert.equal(ns.specifier, "./ns");

    const typeOnly = facts.statements[2] as NonNullable<(typeof facts.statements)[number]>;
    assert.equal(typeOnly.isTypeOnly, true);
    assert.equal(typeOnly.bindings[0]?.sourceName, "TT");

    const side = facts.statements[3] as NonNullable<(typeof facts.statements)[number]>;
    assert.equal(side.isSideEffect, true);
    assert.equal(side.bindings.length, 0);
    assert.equal(side.specifier, "./side");
  });

  test("local export list without from is not a re-export", async () => {
    const facts = await factsFor("local.ts", `const X = 1;\nexport { X as Y };\n`);
    const stmt = facts.exports[0] as NonNullable<(typeof facts.exports)[number]>;
    assert.equal(stmt.isReExport, false);
    assert.equal(stmt.specifier, null);
    assert.equal(stmt.bindings[0]?.sourceName, "X");
    assert.equal(stmt.bindings[0]?.exportedName, "Y");
    assert.equal(stmt.bindings[0]?.localName, "X");
  });

  test("export * , export * as ns, export type", async () => {
    const facts = await factsFor(
      "star.ts",
      `export * from "./a";\nexport * as ns from "./b";\nexport type { T } from "./c";\n`,
    );
    assert.equal(facts.exports.length, 3);
    assert.equal(facts.exports[0]?.isReExport, true);
    assert.equal(facts.exports[0]?.specifier, "./a");
    assert.equal(facts.exports[1]?.bindings[0]?.kind, "namespace");
    assert.equal(facts.exports[1]?.bindings[0]?.exportedName, "ns");
    assert.equal(facts.exports[2]?.isTypeOnly, true);
    assert.equal(facts.exports[2]?.specifier, "./c");
  });
});

describe("calls and the stringify decoy", () => {
  test("aliased import call is distinct from JSON.stringify member call", async () => {
    const source = [
      `import { stringify as s } from "@vitest/utils/display";`,
      `export function show(v: unknown) {`,
      `  const a = s(v);`,
      `  const b = JSON.stringify(v);`,
      `  return a + b;`,
      `}`,
      ``,
    ].join("\n");
    const facts = await factsFor("show.ts", source);
    assert.equal(facts.parseStatus, "ok");
    const imp = facts.imports[0] as NonNullable<(typeof facts.imports)[number]>;
    assert.equal(imp.specifier, "@vitest/utils/display");
    assert.equal(imp.bindings[0]?.sourceName, "stringify");
    assert.equal(imp.bindings[0]?.localName, "s");

    const byText = new Map(facts.calls.map((c) => [c.calleeText, c]));
    const aliased = byText.get("s");
    assert.ok(aliased, "expected s(...) call fact");
    assert.equal(aliased.calleeBaseName, "s");
    assert.equal(aliased.calleePropertyName, null);
    assert.equal(aliased.enclosingName, "show");
    assert.equal(aliased.range.startLine, 3);

    const decoy = byText.get("JSON.stringify");
    assert.ok(decoy, "expected JSON.stringify call fact");
    assert.equal(decoy.calleeBaseName, "JSON");
    assert.equal(decoy.calleePropertyName, "stringify");
    assert.equal(decoy.enclosingName, "show");
    assert.notEqual(aliased.calleeText, decoy.calleeText);
  });

  test("member chains, optional calls, new and tagged templates are labelled", async () => {
    const source = `a.b.c();\nx?.y();\nconst n = new Thing();\nconst t = tag\`hi\`;\nimport("./dyn");\n`;
    const facts = await factsFor("calls.ts", source);
    const byText = new Map(facts.calls.map((c) => [c.calleeText, c]));
    assert.equal(byText.get("a.b.c")?.calleeBaseName, "a");
    assert.equal(byText.get("a.b.c")?.calleePropertyName, "c");
    assert.equal(byText.get("x?.y")?.calleeBaseName, "x");
    assert.equal(byText.get("new Thing")?.kind ?? byText.get("Thing")?.kind, "new");
    assert.equal(byText.get("tag")?.kind, "tagged-template");
    assert.equal(byText.get("import")?.calleeBaseName, "import");
  });
});

describe("declarations", () => {
  test("factory const, plain const, function, class, arrow, exported flags", async () => {
    const source = [
      `export const made = createThing({ name: "x" });`,
      `export const plain = 1;`,
      `const localArrow = () => helper();`,
      `export function fn() { return helper(); }`,
      `export class Klass {`,
      `  method() { return helper(); }`,
      `  field = () => helper();`,
      `}`,
      `export const arrowFn = (x: number) => x;`,
      `interface Shape { area(): number }`,
      `type Alias = string;`,
      ``,
    ].join("\n");
    const facts = await factsFor("decls.ts", source);
    assert.equal(facts.parseStatus, "ok");
    const decl = (name: string) => facts.declarations.find((d) => d.name === name);
    assert.ok(decl("made"));
    assert.equal(decl("made")?.kind, "variable");
    assert.equal(decl("made")?.declaratorKind, "const");
    assert.equal(decl("made")?.initializerKind, "call");
    assert.equal(decl("made")?.exported, true);
    assert.equal(decl("plain")?.exported, true);
    assert.equal(decl("plain")?.initializerKind, "number");
    assert.equal(decl("localArrow")?.exported, false);
    assert.equal(decl("localArrow")?.initializerKind, "arrow_function");
    assert.equal(decl("fn")?.kind, "function");
    assert.equal(decl("fn")?.exported, true);
    assert.equal(decl("fn")?.signature.includes("fn"), true);
    assert.equal(decl("Klass")?.kind, "class");
    assert.equal(decl("Klass")?.exported, true);
    assert.equal(decl("method")?.kind, "method");
    assert.equal(decl("method")?.exported, false);
    assert.equal(decl("field")?.kind, "field");
    assert.equal(decl("arrowFn")?.initializerKind, "arrow_function");
    assert.equal(decl("Shape")?.kind, "interface");
    assert.equal(decl("Alias")?.kind, "type-alias");

    // Statement-level target kinds for the export statements.
    const targetByName = new Map(
      facts.exports.map((s) => [s.declaredNames[0], s.targetKind]),
    );
    assert.equal(targetByName.get("made"), "factory");
    assert.equal(targetByName.get("plain"), "const");
    assert.equal(targetByName.get("fn"), "function");
    assert.equal(targetByName.get("Klass"), "class");
    assert.equal(targetByName.get("arrowFn"), "function");

    // Calls inside the arrow variable know their enclosing declaration.
    const inArrow = facts.calls.find((c) => c.calleeText === "helper" && c.enclosingName === "localArrow");
    assert.ok(inArrow, "expected helper() attributed to localArrow");
    const inMethod = facts.calls.find((c) => c.calleeText === "helper" && c.enclosingName === "method");
    assert.ok(inMethod, "expected helper() attributed to method");
  });

  test("destructured declarators emit each binding name", async () => {
    const facts = await factsFor("destructure.ts", `const { a, b: c } = obj;\nconst [x, , y] = arr;\n`);
    const names = facts.declarations.map((d) => d.name);
    assert.deepEqual(names, ["a", "c", "x", "y"]);
  });

  test("export default forms", async () => {
    const facts = await factsFor(
      "defaults.ts",
      `export default function make() { return 1; }\nexport default class D {}\nconst v = 1;\nexport default v;\n`,
    );
    // Three default statements in one file is invalid ESM but parseable syntax;
    // each is still a complete statement fact.
    const defaults = facts.exports.filter((s) => s.isDefault);
    assert.equal(defaults.length, 3);
    assert.equal(defaults[0]?.targetKind, "function");
    assert.equal(defaults[1]?.targetKind, "class");
    assert.equal(declName(facts, "make"), true);
    assert.equal(declName(facts, "D"), true);
  });

  function declName(f: Awaited<ReturnType<typeof factsFor>>, name: string): boolean {
    return f.declarations.some((d) => d.name === name && d.exported);
  }
});

describe("real-world shapes", () => {
  test("Hono-like multiline export and constructor", async () => {
    const source = [
      `import { Hono } from "hono";`,
      `const app = new Hono();`,
      `export {`,
      `  app,`,
      `};`,
      `export default app;`,
      ``,
    ].join("\n");
    const facts = await factsFor("index.ts", source);
    assert.equal(facts.parseStatus, "ok");
    const multiline = facts.exports.find((s) => s.range.startLine === 3);
    assert.ok(multiline, "expected multiline export statement starting line 3");
    assert.equal(multiline.range.endLine, 5);
    assert.equal(multiline.text, `export {\n  app,\n};`);
    const ctor = facts.calls.find((c) => c.kind === "new");
    assert.equal(ctor?.calleeText, "Hono");
  });

  test("two-hop barrel shape: re-export with alias", async () => {
    const facts = await factsFor(
      "barrel2.ts",
      `export { stringify as prettyStringify } from "./impl";\n`,
    );
    const stmt = facts.exports[0] as NonNullable<(typeof facts.exports)[number]>;
    assert.equal(stmt.isReExport, true);
    assert.equal(stmt.specifier, "./impl");
    assert.deepEqual(
      stmt.bindings.map((b) => [b.sourceName, b.exportedName]),
      [["stringify", "prettyStringify"]],
    );
  });

  test("Nest-like import specifier is exact", async () => {
    const facts = await factsFor(
      "service.ts",
      `import { Injectable } from "@nestjs/common";\n@Injectable()\nexport class Svc {}\n`,
    );
    assert.equal(facts.imports[0]?.specifier, "@nestjs/common");
    assert.equal(facts.imports[0]?.bindings[0]?.localName, "Injectable");
  });

  test("TSX and JSX files parse with their grammars", async () => {
    const tsx = await factsFor(
      "view.tsx",
      `import { helper } from "./helper";\nexport const View = () => <div>{helper()}</div>;\n`,
    );
    assert.equal(tsx.grammar, "Tsx");
    assert.equal(tsx.parseStatus, "ok");
    assert.ok(tsx.calls.some((c) => c.calleeText === "helper"));

    const jsx = await factsFor(
      "view.jsx",
      `export const View = () => <span>hi</span>;\n`,
    );
    assert.equal(jsx.grammar, "JavaScript");
    assert.equal(jsx.parseStatus, "ok");
    assert.ok(jsx.declarations.some((d) => d.name === "View"));
  });
});

describe("ranges: unicode, CRLF, byte offsets", () => {
  test("emoji/CJK before a statement keep utf16, byte and line positions exact", async () => {
    const source = `// 😀😀 漢字 é\nconst label = "🎉";\nimport { s } from "./x";\n`;
    const facts = await factsFor("unicode.ts", source);
    assert.equal(facts.parseStatus, "ok");
    const stmt = facts.imports[0] as NonNullable<(typeof facts.imports)[number]>;
    assert.equal(stmt.range.startLine, 3);
    assert.equal(stmt.range.startColumnUtf16, 0);
    assert.equal(source.slice(stmt.range.startUtf16, stmt.range.endUtf16), stmt.text);
    assert.equal(stmt.range.startByte, Buffer.byteLength(source.slice(0, stmt.range.startUtf16), "utf8"));
    assert.equal(stmt.range.endByte, Buffer.byteLength(source.slice(0, stmt.range.endUtf16), "utf8"));
    assert.ok(stmt.range.startByte > stmt.range.startUtf16, "byte offset must differ past non-ASCII");
    const label = facts.declarations.find((d) => d.name === "label");
    assert.ok(label);
    assert.equal(label.range.startLine, 2);
    assert.equal(source.slice(label.range.startUtf16, label.range.endUtf16), label.text);
  });

  test("CRLF source: lines correct and multiline statement text preserved", async () => {
    const source = `const a = 1;\r\nexport { a,\r\n b } from "./x";\r\n`;
    const facts = await factsFor("crlf.ts", source);
    assert.equal(facts.parseStatus, "ok");
    const stmt = facts.exports[0] as NonNullable<(typeof facts.exports)[number]>;
    assert.equal(stmt.range.startLine, 2);
    assert.equal(stmt.range.endLine, 3);
    assert.equal(stmt.text, `export { a,\r\n b } from "./x";`);
    assert.equal(source.slice(stmt.range.startUtf16, stmt.range.endUtf16), stmt.text);
  });
});

describe("honest failures and limits", () => {
  test("grammar unavailable via ensureLanguage false", async () => {
    const path = scratchFile("unavailable.ts", `export const x = 1;\n`);
    const fake: SyntaxAstBackend = {
      parse: () => {
        throw new Error("should not be called");
      },
      pattern: () => null,
      ensureLanguage: async () => false,
    };
    const facts = await extractSyntaxFactsFromFile(path, { loadBackend: async () => fake });
    assert.equal(facts.parseStatus, "grammar-unavailable");
    assert.deepEqual(facts.statements, []);
    assert.equal(facts.provenance, "verified-syntax");
    assert.equal(facts.confidence, "none");
  });

  test("grammar unavailable via null loader (missing optional backend)", async () => {
    const path = scratchFile("unavailable2.ts", `export const x = 1;\n`);
    const facts = await extractSyntaxFactsFromFile(path, { loadBackend: async () => null });
    assert.equal(facts.parseStatus, "grammar-unavailable");
    assert.equal(facts.grammar, "TypeScript");
    assert.ok(facts.errors.length > 0);
  });

  test("fake/missing grammar override is labelled, never throws", async () => {
    const path = scratchFile("fakegrammar.ts", `export const x = 1;\n`);
    const facts = await extractSyntaxFactsFromFile(path, {
      loadBackend: sharedLoader,
      grammar: "NoSuchGrammar",
    });
    assert.equal(facts.parseStatus, "grammar-unavailable");
    assert.equal(facts.grammar, "NoSuchGrammar");
  });

  test("parser failure and ERROR nodes are labelled with partial facts kept", async () => {
    const path = scratchFile("broken.ts", `import { a } from "./x";\nconst broken = ;\n`);
    const facts = await extractSyntaxFactsFromFile(path, { loadBackend: sharedLoader });
    assert.equal(facts.parseStatus, "parser-failure");
    assert.ok(facts.errors.length > 0);
    assert.equal(facts.imports[0]?.specifier, "./x");
  });

  test("backend parse throwing becomes parser-failure, not a crash", async () => {
    const path = scratchFile("throws.ts", `export const x = 1;\n`);
    const fake: SyntaxAstBackend = {
      parse: () => {
        throw new Error("boom from parser");
      },
      pattern: () => null,
    };
    const facts = await extractSyntaxFactsFromFile(path, { loadBackend: async () => fake });
    assert.equal(facts.parseStatus, "parser-failure");
    assert.ok(facts.errors.some((e) => e.message.includes("boom from parser")));
  });

  test("unsupported extension is explicit", async () => {
    const path = scratchFile("mod.py", `import os\n`);
    const facts = await extractSyntaxFactsFromFile(path, { loadBackend: sharedLoader });
    assert.equal(facts.parseStatus, "unsupported-extension");
    assert.equal(facts.grammar, null);
  });

  test("source over the byte cap is refused before parsing", async () => {
    const path = scratchFile("big.ts", `export const x = 1;\n`);
    let parses = 0;
    const counting = await sharedLoader();
    assert.ok(counting);
    const wrapped: SyntaxAstBackend = {
      parse: (g, s) => {
        parses += 1;
        return counting.parse(g, s);
      },
      pattern: (g, s) => counting.pattern(g, s),
      ...(counting.ensureLanguage ? { ensureLanguage: counting.ensureLanguage } : {}),
    };
    const facts = await extractSyntaxFactsFromFile(path, {
      loadBackend: async () => wrapped,
      maxSourceBytes: 4,
    });
    assert.equal(facts.parseStatus, "too-large");
    assert.equal(facts.truncated, true);
    assert.equal(parses, 0);
    assert.ok(SYNTAX_MAX_SOURCE_BYTES >= 1024 * 1024);
  });
});

describe("backend sharing and caching", () => {
  test("repeated parses re-parse (no retained roots) and return equal fresh facts", async () => {
    const source = `export const x = s(1);\n`;
    const backend = await sharedLoader();
    assert.ok(backend, "optional @ast-grep/napi backend expected in this environment");
    let parses = 0;
    const wrapped: SyntaxAstBackend = {
      parse: (g, s) => {
        parses += 1;
        return backend.parse(g, s);
      },
      pattern: (g, s) => backend.pattern(g, s),
      ...(backend.ensureLanguage ? { ensureLanguage: backend.ensureLanguage } : {}),
    };
    const a = extractSyntaxFactsFromSource(source, { path: "a.ts", backend: wrapped });
    const b = extractSyntaxFactsFromSource(source, { path: "a.ts", backend: wrapped });
    assert.equal(parses, 2);
    assert.deepEqual(a, b);
    assert.notEqual(a, b);
    assert.notEqual(a.statements, b.statements);
  });

  test("default syntax loader resolves the shared backend once (no per-call reload)", async () => {
    const first = await loadDefaultSyntaxBackend();
    const second = await loadDefaultSyntaxBackend();
    assert.ok(first, "optional @ast-grep/napi expected in this environment");
    assert.equal(first, second);
  });

  test("default shared loader from rewrite-ast drives extraction (no syntax-side registration)", async () => {
    const backend = await loadDefaultAstGrepBackend();
    assert.ok(backend, "optional @ast-grep/napi expected in this environment");
    const facts = await factsFor("shared.tsx", `export const V = () => <p>{x()}</p>;\n`);
    assert.equal(facts.parseStatus, "ok");
    assert.equal(facts.grammar, "Tsx");
    assert.ok(facts.calls.some((c) => c.calleeText === "x"));
  });
});

describe("prototype/static assignment methods + CJS shapes (T7 offline defects)", () => {
  test("Reply.prototype.send function assignment becomes a method declaration at the assignment line", async () => {
    const source = [
      `"use strict";`,
      `function helper(p) { return p; }`,
      `function Reply() {}`,
      `Reply.prototype.send = function (payload) {`,
      `  return helper(payload);`,
      `};`,
      `Reply.prototype.code = (status) => helper(status);`,
      `Reply.build = function (opts) { return helper(opts); };`,
      ``,
    ].join("\n");
    const facts = await factsFor("reply.js", source);
    assert.equal(facts.parseStatus, "ok");
    const send = facts.declarations.find((d) => d.name === "Reply.prototype.send");
    assert.ok(send, "prototype assignment must surface as a declaration");
    assert.equal(send?.kind, "method");
    assert.equal(send?.range.startLine, 4);
    assert.ok(send?.signature.includes("payload"));
    const code = facts.declarations.find((d) => d.name === "Reply.prototype.code");
    assert.equal(code?.kind, "method");
    assert.equal(code?.range.startLine, 7);
    const build = facts.declarations.find((d) => d.name === "Reply.build");
    assert.equal(build?.kind, "method");
    const inner = facts.calls.find((c) => c.calleeText === "helper" && c.range.startLine === 5);
    assert.equal(inner?.enclosingName, "Reply.prototype.send");
  });

  test("CJS exports/require assignments become export/import statement facts", async () => {
    const source = [
      `'use strict';`,
      `var proto = require('./application');`,
      `var Router = require('router');`,
      `const { serve } = require('./serve');`,
      `exports = module.exports = createApplication;`,
      `function createApplication() { return serve; }`,
      `exports.application = proto;`,
      `exports.Router = Router;`,
      `exports.helper = require('./helper');`,
      ``,
    ].join("\n");
    const facts = await factsFor("express.js", source);
    assert.equal(facts.parseStatus, "ok");
    const def = facts.exports.find((s) => s.isDefault);
    assert.ok(def, "module.exports = createApplication must be a default export fact");
    assert.equal(def?.bindings[0]?.localName, "createApplication");
    assert.equal(def?.bindings[0]?.exportedName, "default");
    const app = facts.exports.find((s) => s.bindings.some((b) => b.exportedName === "application"));
    assert.equal(app?.bindings[0]?.localName, "proto");
    const routerExport = facts.exports.find((s) => s.bindings.some((b) => b.exportedName === "Router"));
    assert.equal(routerExport?.bindings[0]?.localName, "Router");
    const helper = facts.exports.find((s) => s.specifier === "./helper");
    assert.ok(helper?.isReExport, "exports.helper = require(...) re-exports the required module");
    const protoImport = facts.imports.find((s) => s.specifier === "./application");
    assert.equal(protoImport?.bindings[0]?.localName, "proto");
    const serveImport = facts.imports.find((s) => s.specifier === "./serve");
    assert.deepEqual(
      serveImport?.bindings.map((b) => [b.sourceName, b.localName]),
      [["serve", "serve"]],
    );
    // The require declarators still surface as variable declarations.
    assert.ok(facts.declarations.some((d) => d.name === "proto" && d.kind === "variable"));
    assert.ok(facts.declarations.some((d) => d.name === "serve" && d.kind === "variable"));
  });

  test("module.exports = require(...) is a default re-export fact", async () => {
    const facts = await factsFor("index.js", `module.exports = require('./lib/express');\n`);
    const def = facts.exports.find((s) => s.isDefault);
    assert.equal(def?.specifier, "./lib/express");
    assert.ok(def?.isReExport);
    assert.equal(def?.bindings[0]?.exportedName, "default");
  });
});

describe("metadata", () => {
  test("ok parse carries grammar, verified-syntax provenance/confidence, source metrics", async () => {
    const facts = await factsFor("meta.ts", `export const x = 1;\n`);
    assert.equal(facts.parseStatus, "ok");
    assert.equal(facts.grammar, "TypeScript");
    assert.equal(facts.provenance, "verified-syntax");
    assert.equal(facts.confidence, "verified-syntax");
    assert.deepEqual(facts.errors, []);
    assert.equal(facts.truncated, false);
    assert.equal(facts.source.byteLength, Buffer.byteLength(`export const x = 1;\n`, "utf8"));
    assert.equal(facts.source.utf16Length, `export const x = 1;\n`.length);
    assert.equal(facts.source.lineCount, 2);
    assert.ok(facts.path.endsWith("meta.ts"));
  });
});
