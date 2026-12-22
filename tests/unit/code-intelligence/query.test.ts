import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  buildQueryWorkspace,
  createQueryWorkspace,
  isTestPath,
  queryCallers,
  queryExportChain,
  queryExporters,
  queryImpact,
  queryImporters,
  queryStatements,
  queryTests,
  type CieQueryWorkspace,
} from "../../../lib/code-intelligence/query.ts";
import { buildResolverGraph, type ResolverSnapshot } from "../../../lib/code-intelligence/resolver.ts";
import {
  extractSyntaxFactsFromSource,
  type SyntaxAstBackend,
  type SyntaxFileFacts,
} from "../../../lib/code-intelligence/syntax.ts";
import { loadDefaultAstGrepBackend } from "../../../lib/pi/tools/rewrite-ast.ts";
import {
  extractMultilangSyntaxFactsFromSource,
  loadDefaultMultilangBackend,
  multilangGrammarForPath,
} from "../../../lib/code-intelligence/syntax-multilang.ts";

/**
 * T5 evidence query layer (S1-S5): pure queries over supplied snapshots / resolver
 * graphs. Synthetic fixtures only; no fs/shell/network, no production wiring.
 */

let backendPromise: Promise<SyntaxAstBackend | null> | undefined;
function sharedBackend(): Promise<SyntaxAstBackend | null> {
  backendPromise ??= loadDefaultAstGrepBackend() as unknown as Promise<SyntaxAstBackend | null>;
  return backendPromise;
}

async function build(map: Record<string, string>): Promise<CieQueryWorkspace> {
  const backend = await sharedBackend();
  assert.ok(backend, "optional @ast-grep/napi backend expected in this environment");
  return buildQueryWorkspace(new Map(Object.entries(map)), { backend });
}

/** Vitest-like fixture: package exports + __vitest_source__, barrel, aliases, decoy, type-only. */
const VITEST_Q: Record<string, string> = {
  "packages/utils/package.json": JSON.stringify({
    name: "@vitest/utils",
    exports: {
      ".": "./src/index.ts",
      "./display": {
        __vitest_source__: "./src/display.ts",
        import: "./dist/display.js",
        default: "./dist/display.js",
      },
      "./stringify": "./src/display.ts",
    },
    main: "./dist/index.js",
  }),
  "packages/utils/src/display.ts": [
    `export function stringify(value: unknown): string { return JSON.stringify(value); }`,
    `export interface DisplayOptions { pretty?: boolean }`,
    `export const VERSION = "1";`,
    ``,
  ].join("\n"),
  "packages/utils/src/index.ts": `export * from "./display";\n`,
  "packages/utils/dist/display.js": `export function stringify() { return "dist"; }\n`,
  "test/show.test.ts": [
    `import { stringify as s } from "@vitest/utils/display";`,
    `import type { DisplayOptions } from "@vitest/utils/display";`,
    `export function show(v: unknown) {`,
    `  const a = s(v);`,
    `  const b = JSON.stringify(v);`,
    `  return a + b;`,
    `}`,
    ``,
  ].join("\n"),
  "test/barrel.test.ts": [
    `import { stringify as bs } from "@vitest/utils";`,
    `export function showBarrel(v: unknown) {`,
    `  return bs(v);`,
    `}`,
    ``,
  ].join("\n"),
  "src/barrel-user.ts": [
    `import { stringify } from "@vitest/utils";`,
    `export const x = stringify({});`,
    ``,
  ].join("\n"),
  "src/direct-display.ts": [
    `import { stringify as str2 } from "@vitest/utils/stringify";`,
    `export const y = str2({});`,
    ``,
  ].join("\n"),
  "src/import-only.ts": [
    `import { stringify } from "@vitest/utils/display";`,
    `export const alias = stringify;`,
    ``,
  ].join("\n"),
  "public/browser.ts": [
    `export {`,
    `  stringify as browserStringify,`,
    `} from "../packages/utils/src/display";`,
    ``,
  ].join("\n"),
  "src/browser-user.ts": [
    `import { browserStringify } from "../public/browser";`,
    `export const z = browserStringify({});`,
    ``,
  ].join("\n"),
};

const DISPLAY = "packages/utils/src/display.ts";

describe("queryImporters: direct vs via-reexport, aliases, type-only, callsOnly", () => {
  test("partitions direct/via-reexport with exact aliases, statements, ranges; clean scope is complete", async () => {
    const ws = await build(VITEST_Q);
    const res = queryImporters(ws, { targetFile: DISPLAY, exportedName: "stringify" });
    assert.deepEqual(
      res.direct.items.map((i) => [i.file, i.localName, i.sourceName]),
      [
        ["src/direct-display.ts", "str2", "stringify"],
        ["src/import-only.ts", "stringify", "stringify"],
        ["test/show.test.ts", "s", "stringify"],
      ],
    );
    assert.deepEqual(
      res.viaReexport.items.map((i) => [i.file, i.localName]),
      [
        ["src/barrel-user.ts", "stringify"],
        ["src/browser-user.ts", "browserStringify"],
        ["test/barrel.test.ts", "bs"],
      ],
    );
    assert.equal(res.direct.total, 3);
    assert.equal(res.viaReexport.total, 3);
    const show = res.direct.items.find((i) => i.file === "test/show.test.ts");
    assert.equal(show?.specifier, "@vitest/utils/display");
    assert.equal(show?.statementRange?.startLine, 1);
    assert.equal(show?.statementRange?.endLine, 1);
    assert.ok(show?.statementText?.includes("stringify as s"));
    assert.equal(show?.isTest, true);
    assert.equal(show?.resolutionTargetFile, DISPLAY);
    assert.equal(show?.confidence, "resolved-config");
    const browser = res.viaReexport.items.find((i) => i.file === "src/browser-user.ts");
    assert.ok(browser?.chain.some((s) => s.file === "public/browser.ts"));
    assert.ok(!res.direct.items.some((i) => i.isTypeOnly));
    assert.equal(res.coverage, "complete-within-scope");
    assert.deepEqual(res.unresolved, []);
    assert.deepEqual(res.invalid, []);
  });

  test("callsOnly drops import-only users and never counts JSON.stringify decoy", async () => {
    const ws = await build(VITEST_Q);
    const res = queryImporters(ws, { targetFile: DISPLAY, exportedName: "stringify", callsOnly: true });
    assert.deepEqual(res.direct.items.map((i) => i.file), ["src/direct-display.ts", "test/show.test.ts"]);
    assert.equal(res.viaReexport.total, 3);
    const callers = queryCallers(ws, { targetFile: DISPLAY, exportedName: "stringify" });
    assert.equal(callers.items.length, 5);
    assert.ok(!callers.items.some((c) => c.calleeText === "JSON.stringify"));
    assert.ok(!callers.unverified.some((c) => c.calleeText === "JSON.stringify"));
  });

  test("type-only is excluded by default, includable, and separable as only", async () => {
    const ws = await build(VITEST_Q);
    const def = queryImporters(ws, { targetFile: DISPLAY, exportedName: "DisplayOptions" });
    assert.equal(def.direct.total, 0);
    const incl = queryImporters(ws, { targetFile: DISPLAY, exportedName: "DisplayOptions", typeOnly: "include" });
    assert.equal(incl.direct.total, 1);
    assert.equal(incl.direct.items[0]?.isTypeOnly, true);
    assert.equal(incl.direct.items[0]?.file, "test/show.test.ts");
    const only = queryImporters(ws, { targetFile: DISPLAY, exportedName: "DisplayOptions", typeOnly: "only" });
    assert.equal(only.direct.total, 1);
    const valueOnly = queryImporters(ws, { targetFile: DISPLAY, exportedName: "stringify", typeOnly: "only" });
    assert.equal(valueOnly.direct.total, 0);
    assert.equal(valueOnly.viaReexport.total, 0);
  });

  test("file-level importers (no exportedName) and testsOnly filter", async () => {
    const ws = await build(VITEST_Q);
    const file = queryImporters(ws, { targetFile: DISPLAY });
    assert.ok(file.direct.items.some((i) => i.file === "test/show.test.ts"));
    const testsOnly = queryImporters(ws, { targetFile: DISPLAY, exportedName: "stringify", testsOnly: true });
    assert.deepEqual(testsOnly.direct.items.map((i) => i.file), ["test/show.test.ts"]);
    assert.deepEqual(testsOnly.viaReexport.items.map((i) => i.file), ["test/barrel.test.ts"]);
  });
});

describe("queryCallers / queryTests / queryExporters / queryImpact", () => {
  test("callers carry alias, exact range, enclosing context; no false claims for decoy", async () => {
    const ws = await build(VITEST_Q);
    const res = queryCallers(ws, { targetFile: DISPLAY, exportedName: "stringify" });
    assert.deepEqual(
      res.items.map((c) => [c.file, c.calleeText, c.localName]),
      [
        ["src/barrel-user.ts", "stringify", "stringify"],
        ["src/browser-user.ts", "browserStringify", "browserStringify"],
        ["src/direct-display.ts", "str2", "str2"],
        ["test/barrel.test.ts", "bs", "bs"],
        ["test/show.test.ts", "s", "s"],
      ],
    );
    const show = res.items.find((c) => c.file === "test/show.test.ts");
    assert.equal(show?.range.startLine, 4);
    assert.equal(show?.enclosingName, "show");
    assert.equal(show?.enclosingRange?.startLine, 3);
    assert.equal(show?.via, "direct");
    assert.equal(show?.isTest, true);
    const barrel = res.items.find((c) => c.file === "test/barrel.test.ts");
    assert.equal(barrel?.via, "re-export");
    assert.equal(barrel?.enclosingName, "showBarrel");
    assert.deepEqual(res.unverified, []);
  });

  test("queryTests returns direct + via-reexport test importers with call evidence attached", async () => {
    const ws = await build(VITEST_Q);
    const res = queryTests(ws, { targetFile: DISPLAY, exportedName: "stringify" });
    assert.deepEqual(res.direct.items.map((i) => i.file), ["test/show.test.ts"]);
    assert.deepEqual(res.viaReexport.items.map((i) => i.file), ["test/barrel.test.ts"]);
    assert.equal(res.direct.items[0]?.localName, "s");
    assert.equal(res.direct.items[0]?.calls[0]?.calleeText, "s");
    assert.equal(res.direct.items[0]?.calls[0]?.range.startLine, 4);
    assert.equal(res.viaReexport.items[0]?.calls[0]?.calleeText, "bs");
    assert.ok(res.direct.items.every((i) => isTestPath(i.file)));
    const callsOnly = queryTests(ws, { targetFile: DISPLAY, exportedName: "stringify", callsOnly: true });
    assert.equal(callsOnly.direct.total, 1);
  });

  test("exporters include origin file, barrel and browser re-exporter with chains", async () => {
    const ws = await build(VITEST_Q);
    const res = queryExporters(ws, { targetFile: DISPLAY, exportedName: "stringify" });
    const files = res.items.map((e) => e.file);
    assert.ok(files.includes(DISPLAY));
    assert.ok(files.includes("packages/utils/src/index.ts"));
    assert.ok(files.includes("public/browser.ts"));
    const browser = res.items.find((e) => e.file === "public/browser.ts");
    assert.equal(browser?.exportedName, "browserStringify");
    assert.equal(browser?.isReExport, true);
    assert.equal(browser?.origin?.file, DISPLAY);
    assert.ok(browser?.statementText?.includes("browserStringify"));
    const chain = queryExportChain(ws, "public/browser.ts", "browserStringify");
    assert.equal(chain.status, "resolved");
    assert.equal(chain.origin?.file, DISPLAY);
    assert.equal(chain.origin?.name, "stringify");
    assert.ok(chain.chain.some((s) => s.specifier === "../packages/utils/src/display"));
  });

  test("impact composes labelled sections with per-section totals", async () => {
    const ws = await build(VITEST_Q);
    const res = queryImpact(ws, { targetFile: DISPLAY, exportedName: "stringify" });
    assert.equal(res.importers.direct.total, 3);
    assert.equal(res.importers.viaReexport.total, 3);
    assert.equal(res.tests.direct.total, 1);
    assert.equal(res.tests.viaReexport.total, 1);
    assert.equal(res.callers.total, 5);
    assert.ok(res.exporters.total >= 3);
    assert.equal(res.coverage, "complete-within-scope");
    assert.equal(res.callers.items[0]?.confidence, "resolved-config");
  });
});

describe("pagination, ordering, no-results, invalid/empty scope", () => {
  test("limit/offset paginate exactly incl. past-end; ordering is deterministic", async () => {
    const ws = await build(VITEST_Q);
    const p1 = queryCallers(ws, { targetFile: DISPLAY, exportedName: "stringify", limit: 2, offset: 0 });
    assert.equal(p1.items.length, 2);
    assert.equal(p1.total, 5);
    assert.equal(p1.limit, 2);
    assert.equal(p1.offset, 0);
    assert.equal(p1.nextOffset, 2);
    const p2 = queryCallers(ws, { targetFile: DISPLAY, exportedName: "stringify", limit: 2, offset: 2 });
    assert.equal(p2.items.length, 2);
    assert.equal(p2.nextOffset, 4);
    const p3 = queryCallers(ws, { targetFile: DISPLAY, exportedName: "stringify", limit: 2, offset: 4 });
    assert.equal(p3.items.length, 1);
    assert.equal(p3.nextOffset, null);
    const past = queryCallers(ws, { targetFile: DISPLAY, exportedName: "stringify", limit: 2, offset: 5 });
    assert.deepEqual(past.items, []);
    assert.equal(past.total, 5);
    assert.equal(past.nextOffset, null);
    const far = queryCallers(ws, { targetFile: DISPLAY, exportedName: "stringify", limit: 2, offset: 999 });
    assert.deepEqual(far.items, []);
    assert.equal(far.total, 5);
    const all = [...p1.items, ...p2.items, ...p3.items].map((c) => c.file);
    assert.deepEqual(all, [
      "src/barrel-user.ts",
      "src/browser-user.ts",
      "src/direct-display.ts",
      "test/barrel.test.ts",
      "test/show.test.ts",
    ]);
  });

  test("include/exclude patterns scope results; glob ** crosses directories", async () => {
    const ws = await build(VITEST_Q);
    const scoped = queryCallers(ws, {
      targetFile: DISPLAY,
      exportedName: "stringify",
      scope: ["src/**"],
    });
    assert.deepEqual(scoped.items.map((c) => c.file), [
      "src/barrel-user.ts",
      "src/browser-user.ts",
      "src/direct-display.ts",
    ]);
    const excluded = queryCallers(ws, {
      targetFile: DISPLAY,
      exportedName: "stringify",
      include: ["src/**", "test/**"],
      exclude: ["test/**"],
    });
    assert.equal(excluded.total, 3);
    assert.ok(!excluded.items.some((c) => c.file.startsWith("test/")));
  });

  test("no-results on a clean scope is complete-within-scope with total 0", async () => {
    const ws = await build(VITEST_Q);
    const res = queryStatements(ws, { name: "noSuchSymbolAnywhere" });
    assert.equal(res.total, 0);
    assert.deepEqual(res.items, []);
    assert.equal(res.nextOffset, null);
    assert.equal(res.coverage, "complete-within-scope");
  });

  test("empty scope and invalid/denied target paths are typed, never throws", async () => {
    const ws = await build(VITEST_Q);
    const empty = queryStatements(ws, { include: ["nope/**"] });
    assert.equal(empty.total, 0);
    assert.equal(empty.coverage, "unknown");
    assert.ok(empty.limits.some((l) => l.includes("empty scope")));
    for (const bad of ["../evil.ts", "/abs/a.ts", "src\\win.ts", ""]) {
      const res = queryImporters(ws, { targetFile: bad, exportedName: "stringify" });
      assert.equal(res.direct.total, 0, bad);
      assert.equal(res.viaReexport.total, 0, bad);
      assert.ok(res.invalid.some((i) => i.path === bad && i.reason === "invalid-path"), bad);
      assert.equal(res.coverage, "unknown", bad);
    }
    const badPath = queryStatements(ws, { path: "../evil.ts" });
    assert.ok(badPath.invalid.some((i) => i.reason === "invalid-path"));
    assert.equal(badPath.coverage, "unknown");
  });
});

describe("queryStatements on Hono/Nest-like shapes", () => {
  const FRAMEWORK_Q: Record<string, string> = {
    "node_modules/hono/package.json": JSON.stringify({
      name: "hono",
      exports: { ".": { import: "./dist/index.js", default: "./dist/index.js" } },
    }),
    "node_modules/hono/dist/index.js": `export class Hono {}\n`,
    "node_modules/@nestjs/core/package.json": JSON.stringify({ name: "@nestjs/core", main: "./index.js" }),
    "node_modules/@nestjs/core/index.js": [
      `export function Injectable() { return (t) => t; }`,
      `export function Module(m) { return (t) => t; }`,
      ``,
    ].join("\n"),
    "app/service.ts": [
      `import {`,
      `  Injectable,`,
      `  Module,`,
      `} from "@nestjs/core";`,
      `@Injectable()`,
      `export class Svc {}`,
      ``,
    ].join("\n"),
    "app/factory.ts": [
      `import { createApp } from "./runtime";`,
      `export const app = createApp();`,
      `export const version = "1";`,
      ``,
    ].join("\n"),
    "app/runtime.ts": `export function createApp() { return {}; }\n`,
    "app/barrel.ts": [`export { app } from "./factory";`, `export * from "./runtime";`, ``].join("\n"),
  };

  test("multiline import: one complete statement by specifier/kind/name with resolved target", async () => {
    const ws = await build(FRAMEWORK_Q);
    const bySpec = queryStatements(ws, { specifier: "@nestjs/core" });
    assert.equal(bySpec.total, 1);
    const stmt = bySpec.items[0];
    assert.equal(stmt?.kind, "import");
    assert.equal(stmt?.file, "app/service.ts");
    assert.equal(stmt?.range.startLine, 1);
    assert.equal(stmt?.range.endLine, 4);
    assert.ok(stmt?.text.includes("Injectable"));
    assert.ok(stmt?.text.includes("Module"));
    assert.deepEqual(stmt?.bindings.map((b) => b.sourceName), ["Injectable", "Module"]);
    assert.equal(stmt?.resolutionStatus, "resolved");
    assert.equal(stmt?.resolutionTargetFile, "node_modules/@nestjs/core/index.js");
    // Name matches the import AND the declaration in @nestjs/core/index.js.
    const byNameAll = queryStatements(ws, { name: "Injectable" });
    assert.equal(byNameAll.total, 2);
    const byName = queryStatements(ws, { name: "Injectable", kind: "import" });
    assert.equal(byName.total, 1);
    assert.equal(byName.items[0]?.specifier, "@nestjs/core");
  });

  test("declaration kind + targetKind factory/const + re-export kind partition", async () => {
    const ws = await build(FRAMEWORK_Q);
    const factory = queryStatements(ws, { kind: "declaration", targetKind: "factory" });
    assert.equal(factory.total, 1);
    assert.equal(factory.items[0]?.file, "app/factory.ts");
    assert.deepEqual(factory.items[0]?.declaredNames, ["app"]);
    const declApp = queryStatements(ws, { kind: "declaration", name: "app" });
    assert.equal(declApp.total, 1);
    assert.equal(declApp.items[0]?.targetKind, "factory");
    const svc = queryStatements(ws, { kind: "declaration", name: "Svc" });
    assert.equal(svc.items[0]?.targetKind, "class");
    const reexports = queryStatements(ws, { kind: "re-export" });
    assert.equal(reexports.total, 2);
    assert.ok(reexports.items.every((i) => i.isReExport));
    const reApp = queryStatements(ws, { kind: "re-export", name: "app" });
    assert.equal(reApp.total, 1);
    assert.equal(reApp.items[0]?.specifier, "./factory");
    const imports = queryStatements(ws, { kind: "import", path: "app/factory.ts" });
    assert.equal(imports.total, 1);
    assert.equal(imports.items[0]?.specifier, "./runtime");
  });

  test("include/exclude + specifier filters compose; statements are minimal evidence", async () => {
    const ws = await build(FRAMEWORK_Q);
    const excluded = queryStatements(ws, { include: ["app/**"], exclude: ["app/service.ts"], kind: "import" });
    assert.deepEqual(excluded.items.map((i) => i.file), ["app/factory.ts"]);
    const bySpec = queryStatements(ws, { specifier: "./runtime" });
    assert.ok(bySpec.items.every((i) => i.specifier === "./runtime"));
    assert.ok(bySpec.items.every((i) => typeof i.text === "string" && !i.text.includes("Svc")));
    assert.equal(bySpec.items[0]?.provenance, "verified-syntax");
  });
});

describe("queryStatements on Vitest fixture: type-only partitions + specifier", () => {
  test("typeOnly exclude/include/only over statements; specifier exact match", async () => {
    const ws = await build(VITEST_Q);
    const all = queryStatements(ws, { specifier: "@vitest/utils/display", path: "test/show.test.ts" });
    assert.equal(all.total, 2);
    const excl = queryStatements(ws, {
      specifier: "@vitest/utils/display",
      path: "test/show.test.ts",
      typeOnly: "exclude",
    });
    assert.equal(excl.total, 1);
    assert.equal(excl.items[0]?.isTypeOnly, false);
    const only = queryStatements(ws, {
      specifier: "@vitest/utils/display",
      path: "test/show.test.ts",
      typeOnly: "only",
    });
    assert.equal(only.total, 1);
    assert.equal(only.items[0]?.isTypeOnly, true);
    const alias = queryStatements(ws, { name: "s", path: "test/show.test.ts" });
    assert.equal(alias.items[0]?.bindings[0]?.localName, "s");
    assert.equal(alias.items[0]?.bindings[0]?.sourceName, "stringify");
  });
});

describe("unresolved, missing package, cycles, duplicates: coverage never complete", () => {
  const MESSY: Record<string, string> = {
    "src/display.ts": `export function stringify(v: unknown) { return JSON.stringify(v); }\n`,
    "src/uses-gone.ts": [
      `import { stringify } from "gone-pkg";`,
      `export const a = stringify({});`,
      ``,
    ].join("\n"),
    "src/dup.ts": [
      `export interface Shape { area(): number }`,
      `export const Shape = 1;`,
      ``,
    ].join("\n"),
    "loop/x.ts": `export * from "./y";\n`,
    "loop/y.ts": `export * from "./x";\n`,
  };

  test("missing package: statement still returned with unresolved resolution; importers partial + listed", async () => {
    const ws = await build(MESSY);
    const stmt = queryStatements(ws, { specifier: "gone-pkg" });
    assert.equal(stmt.total, 1);
    assert.equal(stmt.items[0]?.resolutionStatus, "unresolved");
    assert.equal(stmt.coverage, "partial");
    const imp = queryImporters(ws, { targetFile: "src/display.ts", exportedName: "stringify" });
    assert.equal(imp.direct.total, 0);
    assert.equal(imp.coverage, "partial");
    assert.ok(imp.unresolved.some((u) => u.specifier === "gone-pkg" && u.reason === "package-not-found"));
    assert.ok(imp.limits.length > 0);
  });

  test("unverified calls listed separately; JSON decoy in neither bucket", async () => {
    const ws = await build(MESSY);
    const res = queryCallers(ws, { targetFile: "src/display.ts", exportedName: "stringify" });
    assert.equal(res.items.length, 0);
    assert.equal(res.unverified.length, 1);
    assert.equal(res.unverified[0]?.file, "src/uses-gone.ts");
    assert.equal(res.unverified[0]?.calleeText, "stringify");
    assert.equal(res.unverified[0]?.reason, "no-verified-binding-origin");
    assert.ok(!res.unverified.some((c) => c.calleeText === "JSON.stringify"));
    assert.equal(res.coverage, "partial");
  });

  test("star cycle chain is bounded unresolved; duplicate declarations labelled ambiguous", async () => {
    const ws = await build(MESSY);
    const chain = queryExportChain(ws, "loop/x.ts", "missingName");
    assert.equal(chain.status, "unresolved");
    assert.ok(chain.chain.length <= 8);
    const dupChain = queryExportChain(ws, "src/dup.ts", "Shape");
    assert.equal(dupChain.status, "ambiguous");
    const dupStmts = queryStatements(ws, { name: "Shape", kind: "declaration" });
    assert.equal(dupStmts.total, 2);
    assert.ok(dupStmts.items.every((i) => i.ambiguous === true && i.duplicateNameCount === 2));
    const exp = queryExporters(ws, { targetFile: "src/display.ts", exportedName: "stringify" });
    assert.notEqual(exp.coverage, "complete-within-scope");
  });
});

describe("purity: determinism, no input mutation, graph-only workspace, frozen facts", () => {
  test("repeated builds are byte-identical, re-parse, and never mutate the input snapshot", async () => {
    const backend = await sharedBackend();
    assert.ok(backend);
    let parses = 0;
    const counting: SyntaxAstBackend = {
      parse: (g, s) => {
        parses += 1;
        return backend.parse(g, s);
      },
      pattern: (g, s) => backend.pattern(g, s),
      ...(backend.ensureLanguage ? { ensureLanguage: backend.ensureLanguage } : {}),
    };
    const snapshot: ResolverSnapshot = new Map(Object.entries(VITEST_Q));
    const before = [...(snapshot as Map<string, string>).entries()].map(([k, v]) => [k, v] as const);
    const ws1 = await buildQueryWorkspace(snapshot, { backend: counting });
    const afterFirst = parses;
    assert.ok(afterFirst > 0);
    const ws2 = await buildQueryWorkspace(snapshot, { backend: counting });
    assert.ok(parses > afterFirst, "second build must re-parse (no retained roots)");
    const snap = (ws: CieQueryWorkspace) =>
      JSON.stringify({
        callers: queryCallers(ws, { targetFile: DISPLAY, exportedName: "stringify" }),
        importers: queryImporters(ws, { targetFile: DISPLAY, exportedName: "stringify" }),
        statements: queryStatements(ws, { specifier: "@vitest/utils/display" }),
        exporters: queryExporters(ws, { targetFile: DISPLAY, exportedName: "stringify" }),
      });
    assert.equal(snap(ws1), snap(ws2));
    assert.deepEqual([...(snapshot as Map<string, string>).entries()], before);
    assert.equal((ws1 as unknown as Record<string, unknown>)["roots"], undefined);
  });

  test("graph-only workspace answers relational queries; statement queries honestly unknown", async () => {
    const backend = await sharedBackend();
    assert.ok(backend);
    const graph = await buildResolverGraph(new Map(Object.entries(VITEST_Q)), { backend });
    const ws = createQueryWorkspace({ graph });
    const imp = queryImporters(ws, { targetFile: DISPLAY, exportedName: "stringify" });
    assert.equal(imp.direct.total, 3);
    assert.equal(imp.viaReexport.total, 3);
    const callers = queryCallers(ws, { targetFile: DISPLAY, exportedName: "stringify" });
    assert.equal(callers.items.length, 5);
    const stmts = queryStatements(ws, { specifier: "@vitest/utils/display" });
    assert.equal(stmts.total, 0);
    assert.equal(stmts.coverage, "unknown");
    assert.ok(stmts.limits.some((l) => l.includes("syntax facts")));
  });

  test("frozen supplied syntax facts are never mutated (array snapshot input works)", async () => {
    const backend = await sharedBackend();
    assert.ok(backend);
    const entries: readonly { path: string; content: string }[] = [
      { path: "src/a.ts", content: `export const a = 1;\n` },
      { path: "src/b.ts", content: `import { a } from "./a";\nexport const b = a;\n` },
    ];
    const facts = new Map<string, SyntaxFileFacts>(
      entries.map((e) => {
        const f = extractSyntaxFactsFromSource(e.content, { path: e.path, backend });
        Object.freeze(f);
        Object.freeze(f.statements);
        Object.freeze(f.declarations);
        Object.freeze(f.calls);
        return [e.path, f];
      }),
    );
    const ws = createQueryWorkspace({ snapshot: entries, syntaxFacts: facts });
    const stmts = queryStatements(ws, { specifier: "./a" });
    assert.equal(stmts.total, 1);
    const imp = queryImporters(ws, { targetFile: "src/a.ts", exportedName: "a" });
    assert.equal(imp.direct.total, 1);
  });

  test("T7 Vitest shape: 7/7 stringify caller files across local-export and package re-export chains", async () => {
    const ws = await build({
      "packages/utils/package.json": JSON.stringify({
        name: "@vitest/utils",
        exports: { "./display": { __vitest_source__: "./src/display.ts", default: "./dist/display.js" } },
      }),
      "packages/utils/src/display.ts": `export function stringify(v: unknown) { return JSON.stringify(v); }\n`,
      "packages/utils/src/diff/index.ts": [
        `import { stringify } from "../display";`,
        `export const d = (v: unknown) => stringify(v);`,
        ``,
      ].join("\n"),
      "packages/vitest/package.json": JSON.stringify({
        name: "vitest",
        exports: { "./internal/browser": { __vitest_source__: "./src/public/browser.ts", default: "./dist/browser.js" } },
      }),
      "packages/vitest/src/public/browser.ts": `export { stringify } from "@vitest/utils/display";\n`,
      "packages/vitest/src/when.ts": [
        `import { stringify } from "@vitest/utils/display";`,
        `export const w = (v: unknown) => stringify(v);`,
        ``,
      ].join("\n"),
      "packages/expect/src/jest-matcher-utils.ts": [
        `import { stringify } from "@vitest/utils/display";`,
        `export { stringify };`,
        `export const m = (v: unknown) => stringify(v);`,
        ``,
      ].join("\n"),
      "packages/expect/src/jest-a.ts": [
        `import { stringify } from "./jest-matcher-utils";`,
        `export const a = (v: unknown) => stringify(v);`,
        `export const decoy = (v: unknown) => JSON.stringify(v);`,
        ``,
      ].join("\n"),
      "packages/expect/src/jest-b.ts": [
        `import { stringify as s } from "./jest-matcher-utils";`,
        `export const b = (v: unknown) => s(v);`,
        ``,
      ].join("\n"),
      "packages/expect/src/jest-c.ts": [
        `import { stringify } from "./jest-matcher-utils";`,
        `export const c = (v: unknown) => stringify(v);`,
        ``,
      ].join("\n"),
      "packages/browser/src/context.ts": [
        `import { stringify } from "vitest/internal/browser";`,
        `export const ctx = (v: unknown) => stringify(v);`,
        ``,
      ].join("\n"),
      "test/workspaces/fake/package.json": JSON.stringify({ name: "vitest" }),
    });
    const res = queryCallers(ws, { targetFile: "packages/utils/src/display.ts", exportedName: "stringify", limit: 1000 });
    const files = [...new Set(res.items.map((i) => i.file))].sort();
    assert.deepEqual(files, [
      "packages/browser/src/context.ts",
      "packages/expect/src/jest-a.ts",
      "packages/expect/src/jest-b.ts",
      "packages/expect/src/jest-c.ts",
      "packages/expect/src/jest-matcher-utils.ts",
      "packages/utils/src/diff/index.ts",
      "packages/vitest/src/when.ts",
    ]);
    const imp = queryImporters(ws, { targetFile: "packages/utils/src/display.ts", exportedName: "stringify", limit: 1000 });
    assert.ok(imp.direct.total >= 3);
    assert.ok(imp.viaReexport.total >= 4, `expected via-reexport importers, got direct=${imp.direct.total} via=${imp.viaReexport.total}`);
  });

  test("T7 Hono shape: alias export resolves, proven-other-origin calls are not unverified, declarations not duplicated", async () => {
    const ws = await build({
      "src/hono-base.ts": [
        `export class Hono { ping() { return 1; } }`,
        `export { Hono as HonoBase };`,
        ``,
      ].join("\n"),
      "src/hono.ts": [
        `import { HonoBase } from "./hono-base";`,
        `export class Hono extends HonoBase {}`,
        ``,
      ].join("\n"),
      "src/widget.ts": [
        `import { Hono } from "./hono";`,
        `export const app = new Hono();`,
        ``,
      ].join("\n"),
      "src/unbound.ts": `export const loose = new Hono();\n`,
      "src/gone.ts": [
        `import { Hono } from "gone-pkg";`,
        `export const lost = new Hono();`,
        ``,
      ].join("\n"),
    });
    const base = queryCallers(ws, { targetFile: "src/hono-base.ts", exportedName: "Hono", limit: 1000 });
    assert.equal(base.total, 0);
    assert.ok(!base.unverified.some((c) => c.file === "src/widget.ts"), "import proven to resolve to src/hono.ts must not be a textual candidate for hono-base");
    assert.ok(base.unverified.some((c) => c.file === "src/unbound.ts"), "unbound textual call stays an honest candidate");
    assert.ok(base.unverified.some((c) => c.file === "src/gone.ts"), "unresolved import stays an honest candidate");
    const sub = queryCallers(ws, { targetFile: "src/hono.ts", exportedName: "Hono", limit: 1000 });
    assert.deepEqual([...new Set(sub.items.map((i) => i.file))], ["src/widget.ts"]);
    const decls = queryStatements(ws, { kind: "declaration", includeDeclarations: true, name: "Hono", limit: 1000 });
    assert.equal(decls.total, 2, `expected one item per real declaration, got ${decls.items.map((i) => i.file + ":" + String(i.range.startLine)).join(",")}`);
  });

  test("T7 Nest-style relational queries stay correct and repeat fast (complexity smoke)", async () => {
    const files: Record<string, string> = {
      "packages/core/helpers/host.ts": `export class ExecutionContextHost {}\n`,
      "packages/core/helpers/index.ts": `export { ExecutionContextHost } from "./host";\n`,
      "packages/core/index.ts": `export * from "./helpers/index";\n`,
    };
    for (let i = 0; i < 600; i += 1) {
      files[`packages/feature-${String(i)}/use.ts`] = [
        `import { ExecutionContextHost } from "@nestjs/core";`,
        `export const make${String(i)} = () => new ExecutionContextHost();`,
        ``,
      ].join("\n");
    }
    files["packages/core/package.json"] = JSON.stringify({
      name: "@nestjs/core",
      exports: { ".": { __vitest_source__: "./index.ts", types: "./index.d.ts", default: "./index.js" } },
    });
    files["tsconfig.json"] = JSON.stringify({ compilerOptions: { paths: { "@/*": ["packages/*"] } } });
    const ws = await build(files);
    const query = () => ({
      callers: queryCallers(ws, { targetFile: "packages/core/helpers/host.ts", exportedName: "ExecutionContextHost", limit: 1000 }),
      importers: queryImporters(ws, { targetFile: "packages/core/helpers/host.ts", exportedName: "ExecutionContextHost", typeOnly: "include", limit: 1000 }),
      impact: queryImpact(ws, { targetFile: "packages/core/helpers/host.ts", exportedName: "ExecutionContextHost", typeOnly: "include", limit: 1000 }),
    });
    const t0 = Date.now();
    const first = query();
    const second = query();
    const elapsed = Date.now() - t0;
    assert.equal(first.callers.total, 600);
    assert.equal(first.importers.viaReexport.total, 600);
    assert.equal(second.callers.total, first.callers.total);
    assert.equal(second.impact.callers.total, first.impact.callers.total);
    assert.ok(elapsed < 3000, `two composed relational rounds took ${elapsed}ms (expected <3000ms)`);
  });

  test("multilang workspace: python callers/importers/tests/exporters/impact/statements over the multilang graph", async () => {
    const loaded = await loadDefaultMultilangBackend();
    assert.ok(loaded, "optional @ast-grep/napi backend expected");
    const files: Record<string, string> = {
      "pkg/__init__.py": "from .core import greet\n",
      "pkg/core.py": "def greet():\n    return 1\n\ndef _hidden():\n    return 2\n",
      "main.py": "from pkg.core import greet as hello\n\ndef main():\n    return hello()\n",
      "via.py": "from pkg import greet\n\ndef via():\n    return greet()\n",
      "pkg/test_core.py": "from pkg.core import greet\n\ndef test_greet():\n    assert greet() == 1\n",
      "decoy.py": "def greet():\n    return 0\n",
    };
    const multilangFacts = [];
    for (const [path, content] of Object.entries(files)) {
      const grammar = multilangGrammarForPath(path);
      assert.ok(grammar);
      if (loaded.ensureLanguage) await loaded.ensureLanguage(grammar);
      multilangFacts.push(extractMultilangSyntaxFactsFromSource(content, { path, backend: loaded }));
    }
    const ws = await buildQueryWorkspace(new Map(Object.entries(files)), {
      backend: (await sharedBackend()) as never,
      multilangFacts,
    });
    const callers = queryCallers(ws, { targetFile: "pkg/core.py", exportedName: "greet" });
    assert.deepEqual([...new Set(callers.items.map((i) => i.file))].sort(), ["main.py", "pkg/test_core.py", "via.py"]);
    assert.ok(!callers.items.some((i) => i.file === "decoy.py"), "decoy defining its own greet must not be a caller");
    const importers = queryImporters(ws, { targetFile: "pkg/core.py", exportedName: "greet" });
    assert.ok(importers.direct.items.some((i) => i.file === "main.py"));
    assert.ok(importers.viaReexport.items.some((i) => i.file === "via.py"));
    const tests = queryTests(ws, { targetFile: "pkg/core.py", exportedName: "greet" });
    assert.ok([...tests.direct.items, ...tests.viaReexport.items].some((i) => i.file === "pkg/test_core.py" && i.calls.length > 0));
    const exporters = queryExporters(ws, { targetFile: "pkg/core.py", exportedName: "greet" });
    assert.ok(exporters.items.some((i) => i.file === "pkg/__init__.py"), JSON.stringify(exporters.items.map((i) => i.file)));
    const impact = queryImpact(ws, { targetFile: "pkg/core.py", exportedName: "greet" });
    assert.ok(impact.callers.items.some((i) => i.file === "main.py"));
    assert.ok(impact.tests.direct.items.some((i) => i.file === "pkg/test_core.py"));
    const stmts = queryStatements(ws, { path: "pkg/core.py", name: "greet", includeDeclarations: true });
    assert.ok(stmts.items.some((i) => i.file === "pkg/core.py" && i.range.startLine >= 1), JSON.stringify(stmts.items));
    // JS/TS path unchanged on the same workspace shape.
    const jsWs = await build({ "a.ts": "export function f(): number { return 1; }\n", "b.ts": 'import { f } from "./a";\nexport const y = f();\n' });
    assert.equal(queryCallers(jsWs, { targetFile: "a.ts", exportedName: "f" }).items[0]?.file, "b.ts");
  });

  test("erlang: queryTests surfaces eunit callers with no import edge, without fabricating an importer", async () => {
    const loaded = await loadDefaultMultilangBackend();
    assert.ok(loaded, "optional @ast-grep/napi backend expected");
    const { ensureWasmGrammar } = await import("../../../lib/code-intelligence/syntax-multilang.ts");
    await ensureWasmGrammar("erlang");
    const files: Record<string, string> = {
      "src/utils.erl": "-module(utils).\n-export([capitalize/1]).\ncapitalize([]) -> [];\ncapitalize([H|T]) -> [H|T].\n",
      "test/utils_tests.erl": "-module(utils_tests).\n-include_lib(\"eunit/include/eunit.hrl\").\ncapitalize_test() -> ?assertEqual(\"Hello\", utils:capitalize(\"hello\")).\n",
      "src/other.erl": "-module(other).\nrun() -> utils:capitalize(\"x\").\n",
    };
    const multilangFacts = [];
    for (const [path, content] of Object.entries(files)) {
      const grammar = multilangGrammarForPath(path);
      assert.ok(grammar);
      multilangFacts.push(extractMultilangSyntaxFactsFromSource(content, { path, backend: loaded }));
    }
    const ws = await buildQueryWorkspace(new Map(Object.entries(files)), {
      backend: (await sharedBackend()) as never,
      multilangFacts,
    });
    const tests = queryTests(ws, { targetFile: "src/utils.erl", exportedName: "capitalize" });
    assert.deepEqual([...tests.direct.items, ...tests.viaReexport.items].map((i) => i.file), ["test/utils_tests.erl"], JSON.stringify(tests));
    assert.ok(tests.direct.items[0]?.calls.some((c) => c.calleeText === "utils:capitalize"), JSON.stringify(tests.direct.items[0]));
    // No import edge exists in Erlang remote calls: importers stay empty (never fabricated).
    const importers = queryImporters(ws, { targetFile: "src/utils.erl", exportedName: "capitalize" });
    assert.equal(importers.direct.total + importers.viaReexport.total, 0, JSON.stringify(importers));
    // A non-test caller never appears as a test candidate.
    assert.ok(!tests.direct.items.some((i) => i.file === "src/other.erl"));
  });

  test("isTestPath classifies .test./.spec./__tests__ only", () => {
    assert.equal(isTestPath("test/show.test.ts"), true);
    assert.equal(isTestPath("src/foo.spec.tsx"), true);
    assert.equal(isTestPath("src/__tests__/x.ts"), true);
    assert.equal(isTestPath("src/display.ts"), false);
    assert.equal(isTestPath("packages/utils/src/index.ts"), false);
    assert.equal(isTestPath("src/latest.ts"), false);
  });
});
