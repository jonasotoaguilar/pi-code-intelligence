import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  buildResolverGraph,
  createResolverGraph,
  normalizeWorkspacePath,
  type ResolverFileInput,
} from "../../../lib/code-intelligence/resolver.ts";
import type { SyntaxAstBackend } from "../../../lib/code-intelligence/syntax.ts";
import { loadDefaultAstGrepBackend } from "../../../lib/pi/tools/rewrite-ast.ts";

/**
 * T4 resolver slice (S2/S3): pure syntactic/config JS/TS module + binding resolution
 * over supplied in-memory workspace snapshots. Synthetic fixtures only.
 */

let backendPromise: Promise<SyntaxAstBackend | null> | undefined;
function sharedBackend(): Promise<SyntaxAstBackend | null> {
  backendPromise ??= loadDefaultAstGrepBackend() as unknown as Promise<SyntaxAstBackend | null>;
  return backendPromise;
}

function filesOf(map: Record<string, string>): ResolverFileInput[] {
  return Object.entries(map).map(([path, content]) => ({ path, content }));
}

async function build(map: Record<string, string>, extra: { conditions?: readonly string[] } = {}) {
  const backend = await sharedBackend();
  assert.ok(backend, "optional @ast-grep/napi backend expected in this environment");
  return buildResolverGraph(filesOf(map), { backend, ...extra });
}

/** Vitest-like fixture: @vitest/utils/display via __vitest_source__, barrel + browser chain. */
const VITEST = {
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

describe("path normalization", () => {
  test("normalizes workspace-relative POSIX paths and refuses escapes/absolutes", () => {
    assert.equal(normalizeWorkspacePath("src/a.ts"), "src/a.ts");
    assert.equal(normalizeWorkspacePath("./src/a.ts"), "src/a.ts");
    assert.equal(normalizeWorkspacePath("src/./a.ts"), "src/a.ts");
    assert.equal(normalizeWorkspacePath("src/../a.ts"), "a.ts");
    assert.equal(normalizeWorkspacePath("../evil.ts"), null);
    assert.equal(normalizeWorkspacePath("src/../../evil.ts"), null);
    assert.equal(normalizeWorkspacePath("/abs/a.ts"), null);
    assert.equal(normalizeWorkspacePath("C:/win/a.ts"), null);
    assert.equal(normalizeWorkspacePath("src\\a.ts"), null);
    assert.equal(normalizeWorkspacePath(""), null);
    assert.equal(normalizeWorkspacePath("src/"), null);
  });

  test("invalid and duplicate snapshot paths are recorded, never silently kept", async () => {
    const graph = await build({
      "../evil.ts": `export const e = 1;\n`,
      "/abs.ts": `export const a = 1;\n`,
      "src/a.ts": `export const a = 1;\n`,
      "./src/a.ts": `export const a2 = 2;\n`,
    });
    assert.deepEqual(graph.files, ["src/a.ts"]);
    assert.ok(graph.invalidPaths.some((p) => p.path === "../evil.ts"));
    assert.ok(graph.invalidPaths.some((p) => p.path === "/abs.ts"));
    assert.ok(graph.invalidPaths.some((p) => p.path === "./src/a.ts" && p.reason.includes("duplicate")));
  });
});

describe("relative resolution", () => {
  const REL = {
    "src/util/index.ts": `export const idx = 1;\n`,
    "src/util/helper.tsx": `export const helper = 1;\n`,
    "src/compat.ts": `export const compat = 1;\n`,
    "src/data.json": `{"v": 1}\n`,
    "src/dup.ts": `export const d = "ts";\n`,
    "src/dup.js": `export const d = "js";\n`,
    "src/feat.ts": [
      `import { idx } from "./util";`,
      `import { helper } from "./util/helper";`,
      `import { compat } from "./compat.js";`,
      `import data from "./data.json";`,
      `import { d } from "./dup";`,
      `import { gone } from "./gone";`,
      `export const feat = [idx, helper, compat, data, d, gone];`,
      ``,
    ].join("\n"),
  };

  test("extension, directory-index, .js->.ts swap and JSON targets resolve", async () => {
    const graph = await build(REL);
    const idx = graph.resolveModule("src/feat.ts", "./util");
    assert.equal(idx.status, "resolved");
    assert.equal(idx.targetFile, "src/util/index.ts");
    assert.equal(graph.resolveModule("src/feat.ts", "./util/helper").targetFile, "src/util/helper.tsx");
    assert.equal(graph.resolveModule("src/feat.ts", "./compat.js").targetFile, "src/compat.ts");
    const json = graph.resolveModule("src/feat.ts", "./data.json");
    assert.equal(json.status, "resolved");
    assert.equal(json.targetFile, "src/data.json");
    const dataBinding = graph.resolveBinding("src/feat.ts", "data");
    assert.equal(dataBinding.status, "resolved");
    assert.equal(dataBinding.origin?.file, "src/data.json");
  });

  test("extensionless specifier matching two files is ambiguous, never guessed", async () => {
    const graph = await build(REL);
    const dup = graph.resolveModule("src/feat.ts", "./dup");
    assert.equal(dup.status, "ambiguous");
    assert.equal(dup.reason, "ambiguous-target");
    assert.deepEqual(dup.candidates, ["src/dup.ts", "src/dup.js"]);
    const binding = graph.resolveBinding("src/feat.ts", "d");
    assert.equal(binding.status, "ambiguous");
    assert.equal(binding.confidence, "unresolved");
  });

  test("missing relative file and escaping/absolutes are typed failures, not throws", async () => {
    const graph = await build(REL);
    const gone = graph.resolveModule("src/feat.ts", "./gone");
    assert.equal(gone.status, "unresolved");
    assert.equal(gone.reason, "missing-file");
    assert.equal(graph.resolveModule("src/feat.ts", "../../escape").status, "invalid");
    assert.equal(graph.resolveModule("src/feat.ts", "../../escape").reason, "outside-workspace");
    assert.equal(graph.resolveModule("src/feat.ts", "/etc/passwd").status, "invalid");
    assert.equal(graph.resolveModule("src/feat.ts", "node:fs").status, "external");
    assert.ok(graph.unresolved.some((u) => u.file === "src/feat.ts" && u.specifier === "./gone"));
    assert.ok(graph.unresolved.some((u) => u.file === "src/feat.ts" && u.specifier === "./dup"));
  });
});

describe("Vitest-like package + binding graph", () => {
  test("__vitest_source__ wins over dist exports; binding traces to declaration", async () => {
    const graph = await build(VITEST);
    const res = graph.resolveModule("test/show.test.ts", "@vitest/utils/display");
    assert.equal(res.status, "resolved");
    assert.equal(res.targetFile, "packages/utils/src/display.ts");
    assert.equal(res.matchedCondition, "__vitest_source__");
    assert.equal(res.matchedExportKey, "./display");
    assert.equal(res.via, "vitest-source");
    assert.equal(res.confidence, "resolved-config");

    const binding = graph.resolveBinding("test/show.test.ts", "s");
    assert.equal(binding.status, "resolved");
    assert.equal(binding.origin?.file, "packages/utils/src/display.ts");
    assert.equal(binding.origin?.name, "stringify");
    assert.equal(binding.declaration?.kind, "function");
    assert.ok(binding.declaration?.range.startLine === 1);
    assert.ok(binding.chain.some((s) => s.specifier === "@vitest/utils/display"));
  });

  test("callers follow aliases and re-exports but never the JSON.stringify decoy", async () => {
    const graph = await build(VITEST);
    const callers = graph.callersOfBinding("packages/utils/src/display.ts", "stringify");
    const byFile = new Map(callers.map((c) => [c.file, c]));
    assert.equal(byFile.get("test/show.test.ts")?.calleeText, "s");
    assert.equal(byFile.get("src/barrel-user.ts")?.via, "re-export");
    assert.equal(byFile.get("src/browser-user.ts")?.via, "re-export");
    assert.equal(byFile.get("src/direct-display.ts")?.calleeText, "str2");
    assert.ok(!callers.some((c) => c.calleeText === "JSON.stringify"));
    assert.ok(!byFile.has("packages/utils/src/display.ts"));
    assert.equal(callers.length, 4);
  });

  test("direct vs via-reexport importers partition for a binding", async () => {
    const graph = await build(VITEST);
    const { direct, viaReexport } = graph.importersOfBinding(
      "packages/utils/src/display.ts",
      "stringify",
    );
    assert.deepEqual(direct.map((i) => i.importerFile).sort(), ["src/direct-display.ts", "test/show.test.ts"]);
    assert.deepEqual(viaReexport.map((i) => i.importerFile).sort(), ["src/barrel-user.ts", "src/browser-user.ts"]);
    const browser = viaReexport.find((i) => i.importerFile === "src/browser-user.ts");
    assert.equal(browser?.localName, "browserStringify");
    assert.ok(browser?.chain.some((s) => s.file === "public/browser.ts"));
    assert.ok(browser?.statementText?.includes("browserStringify"));
  });

  test("multiline re-export barrel traces alias to the original declaration", async () => {
    const graph = await build(VITEST);
    const trace = graph.traceExport("public/browser.ts", "browserStringify");
    assert.equal(trace.status, "resolved");
    assert.equal(trace.origin?.file, "packages/utils/src/display.ts");
    assert.equal(trace.origin?.name, "stringify");
    assert.equal(trace.declaration?.name, "stringify");
    const exports = graph.listExports("public/browser.ts");
    assert.equal(exports.length, 1);
    assert.equal(exports[0]?.exportedName, "browserStringify");
    assert.equal(exports[0]?.origin?.name, "stringify");
  });

  test("type-only imports are separated and excludable", async () => {
    const graph = await build(VITEST);
    const def = graph.importersOfBinding("packages/utils/src/display.ts", "DisplayOptions");
    assert.deepEqual(def, { direct: [], viaReexport: [] });
    const incl = graph.importersOfBinding("packages/utils/src/display.ts", "DisplayOptions", {
      includeTypeOnly: true,
    });
    assert.equal(incl.direct.length, 1);
    assert.equal(incl.direct[0]?.isTypeOnly, true);
    const binding = graph.resolveBinding("test/show.test.ts", "DisplayOptions");
    assert.equal(binding.isTypeOnly, true);
    assert.equal(binding.status, "resolved");
    assert.equal(graph.callersOfBinding("packages/utils/src/display.ts", "DisplayOptions").length, 0);
  });

  test("file-level importers include side-effect and type-only separation", async () => {
    const graph = await build({
      ...VITEST,
      "src/side.ts": `import "@vitest/utils/display";\n`,
    });
    const { direct } = graph.importersOfFile("packages/utils/src/display.ts");
    assert.ok(direct.some((i) => i.importerFile === "src/side.ts" && i.localName === null));
  });

  test("exporters query finds files re-exporting the origin binding", async () => {
    const graph = await build(VITEST);
    const exporters = graph.findExporters("packages/utils/src/display.ts", "stringify");
    const files = exporters.map((e) => e.file).sort();
    assert.ok(files.includes("packages/utils/src/display.ts"));
    assert.ok(files.includes("packages/utils/src/index.ts"));
    assert.ok(files.includes("public/browser.ts"));
  });
});

describe("package exports variants", () => {
  const PKG = {
    "pkgs/cond/package.json": JSON.stringify({
      name: "cond-pkg",
      exports: {
        ".": { types: "./types.d.ts", import: "./esm.js", require: "./cjs.cjs", default: "./def.js" },
        "./only-browser": { browser: "./browser.js" },
        "./missing-target": "./nope.js",
        "./pattern/*": "./src/*.ts",
      },
    }),
    "pkgs/cond/types.d.ts": `export declare const v: string;\n`,
    "pkgs/cond/esm.js": `export const v = "esm";\n`,
    "pkgs/cond/cjs.cjs": `export const v = "cjs";\n`,
    "pkgs/cond/def.js": `export const v = "def";\n`,
    "pkgs/cond/browser.js": `export const b = 1;\n`,
    "pkgs/cond/src/foo.ts": `export const foo = 1;\n`,
    "pkgs/cond/src/self.ts": `import { v } from "cond-pkg";\nexport const mine = v;\n`,
    "pkgs/cond/src/consumer.ts": [
      `import { v } from "cond-pkg";`,
      `import { b } from "cond-pkg/only-browser";`,
      `import { foo } from "cond-pkg/pattern/foo";`,
      `import { gone } from "cond-pkg/no-such-subpath";`,
      `import { miss } from "cond-pkg/missing-target";`,
      `export const all = [v, b, foo, gone, miss];`,
      ``,
    ].join("\n"),
    "pkgs/legacy/package.json": JSON.stringify({
      name: "legacy-pkg",
      main: "./main.cjs",
      module: "./module.js",
    }),
    "pkgs/legacy/main.cjs": `export const l = "main";\n`,
    "pkgs/legacy/module.js": `export const l = "module";\n`,
    "pkgs/vtop/package.json": JSON.stringify({
      name: "vtop",
      __vitest_source__: { ".": "./src/top.ts" },
      exports: { ".": "./dist/top.js" },
    }),
    "pkgs/vtop/src/top.ts": `export const top = 1;\n`,
    "pkgs/vtop/dist/top.js": `export const top = 2;\n`,
    "src/use-legacy.ts": `import { l } from "legacy-pkg";\nexport const u = l;\n`,
    "src/use-vtop.ts": `import { top } from "vtop";\nexport const t = top;\n`,
  };

  test("import condition beats types/default; require via options; self-reference works", async () => {
    const graph = await build(PKG);
    const self = graph.resolveModule("pkgs/cond/src/self.ts", "cond-pkg");
    assert.equal(self.status, "resolved");
    assert.equal(self.targetFile, "pkgs/cond/esm.js");
    assert.equal(self.matchedCondition, "import");
    assert.equal(self.via, "package-self-reference");

    const reqGraph = await build(PKG, { conditions: ["require", "default"] });
    const req = reqGraph.resolveModule("pkgs/cond/src/consumer.ts", "cond-pkg");
    assert.equal(req.targetFile, "pkgs/cond/cjs.cjs");
    assert.equal(req.matchedCondition, "require");
  });

  test("unsupported condition, missing exports key and missing target are unresolved with reasons", async () => {
    const graph = await build(PKG);
    const browser = graph.resolveModule("pkgs/cond/src/consumer.ts", "cond-pkg/only-browser");
    assert.equal(browser.status, "unresolved");
    assert.equal(browser.reason, "exports-condition-unsupported");
    const sub = graph.resolveModule("pkgs/cond/src/consumer.ts", "cond-pkg/no-such-subpath");
    assert.equal(sub.status, "unresolved");
    assert.equal(sub.reason, "exports-not-found");
    const miss = graph.resolveModule("pkgs/cond/src/consumer.ts", "cond-pkg/missing-target");
    assert.equal(miss.status, "unresolved");
    assert.equal(miss.reason, "missing-file");
    assert.equal(graph.resolveBinding("pkgs/cond/src/consumer.ts", "b").status, "unresolved");
  });

  test("pattern subpath, module-over-main and top-level __vitest_source__ map resolve", async () => {
    const graph = await build(PKG);
    const pat = graph.resolveModule("pkgs/cond/src/consumer.ts", "cond-pkg/pattern/foo");
    assert.equal(pat.status, "resolved");
    assert.equal(pat.targetFile, "pkgs/cond/src/foo.ts");
    assert.equal(pat.matchedExportKey, "./pattern/*");
    assert.equal(graph.resolveModule("src/use-legacy.ts", "legacy-pkg").targetFile, "pkgs/legacy/module.js");
    const vtop = graph.resolveModule("src/use-vtop.ts", "vtop");
    assert.equal(vtop.targetFile, "pkgs/vtop/src/top.ts");
    assert.equal(vtop.via, "vitest-source");
  });

  test("invalid package.json is a typed unresolved + limit, not a throw", async () => {
    const graph = await build({
      "pkgs/bad/package.json": JSON.stringify({ name: "bad-pkg", exports: 42 }),
      "pkgs/broken/package.json": "{ not json",
      "src/x.ts": `import { q } from "bad-pkg";\nexport const x = q;\n`,
    });
    const res = graph.resolveModule("src/x.ts", "bad-pkg");
    assert.equal(res.status, "unresolved");
    assert.equal(res.reason, "invalid-package-json");
    assert.ok(graph.limits.some((l) => l.includes("pkgs/bad/package.json")));
    assert.equal(graph.resolveBinding("src/x.ts", "q").status, "unresolved");
  });

  test("duplicate package names make the package ambiguous", async () => {
    const graph = await build({
      "a/package.json": JSON.stringify({ name: "dup-pkg", exports: "./index.js" }),
      "b/package.json": JSON.stringify({ name: "dup-pkg", exports: "./index.js" }),
      "a/index.js": `export const q = 1;\n`,
      "b/index.js": `export const q = 2;\n`,
      "src/x.ts": `import { q } from "dup-pkg";\n`,
    });
    const res = graph.resolveModule("src/x.ts", "dup-pkg");
    assert.equal(res.status, "ambiguous");
    assert.equal(res.reason, "ambiguous-package");
  });
});

describe("Hono/Nest-like fixtures", () => {
  const FRAMEWORK = {
    "node_modules/hono/package.json": JSON.stringify({
      name: "hono",
      exports: { ".": { import: "./dist/index.js", default: "./dist/index.js" } },
    }),
    "node_modules/hono/dist/index.js": `export class Hono {}\n`,
    "node_modules/@nestjs/core/package.json": JSON.stringify({
      name: "@nestjs/core",
      main: "./index.js",
    }),
    "node_modules/@nestjs/core/index.js": [
      `export function Injectable() { return (t) => t; }`,
      `export function Module(m) { return (t) => t; }`,
      ``,
    ].join("\n"),
    "app/index.ts": [
      `import { Hono } from "hono";`,
      `const app = new Hono();`,
      `export {`,
      `  app,`,
      `};`,
      `export default app;`,
      ``,
    ].join("\n"),
    "app/service.ts": [
      `import {`,
      `  Injectable,`,
      `  Module,`,
      `} from "@nestjs/core";`,
      `@Injectable()`,
      `export class Svc {}`,
      `export const mods = [Module, Svc];`,
      ``,
    ].join("\n"),
    "app/main.ts": [
      `import app from "./index";`,
      `export const main = app;`,
      ``,
    ].join("\n"),
  };

  test("multiline Nest import binds via node_modules package; new-expression caller resolves via default export", async () => {
    const graph = await build(FRAMEWORK);
    const inj = graph.resolveBinding("app/service.ts", "Injectable");
    assert.equal(inj.status, "resolved");
    assert.equal(inj.origin?.file, "node_modules/@nestjs/core/index.js");
    assert.equal(inj.origin?.name, "Injectable");

    const callers = graph.callersOfBinding("node_modules/hono/dist/index.js", "Hono");
    assert.equal(callers.length, 1);
    assert.equal(callers[0]?.file, "app/index.ts");
    assert.equal(callers[0]?.calleeKind, "new");

    const def = graph.traceExport("app/index.ts", "default");
    assert.equal(def.status, "resolved");
    assert.equal(def.origin?.file, "app/index.ts");
    assert.equal(def.origin?.name, "app");
    const viaDefault = graph.resolveBinding("app/main.ts", "app");
    assert.equal(viaDefault.status, "resolved");
    assert.equal(viaDefault.origin?.name, "app");
  });

  test("absent external package is unresolved with package-not-found, listed explicitly", async () => {
    const { "node_modules/@nestjs/core/package.json": _p, "node_modules/@nestjs/core/index.js": _j, ...rest } =
      FRAMEWORK;
    const graph = await build(rest);
    const res = graph.resolveModule("app/service.ts", "@nestjs/core");
    assert.equal(res.status, "unresolved");
    assert.equal(res.reason, "package-not-found");
    assert.ok(graph.unresolved.some((u) => u.specifier === "@nestjs/core" && u.reason === "package-not-found"));
    assert.equal(graph.resolveBinding("app/service.ts", "Module").status, "unresolved");
  });
});

describe("cycles, star conflicts and duplicates", () => {
  const CYC = {
    "cyc/a.ts": `export * from "./b";\nexport const onlyA = 1;\n`,
    "cyc/b.ts": `export * from "./a";\nexport const onlyB = 2;\nexport const shared = "b";\n`,
    "cyc/c.ts": `export const shared = "c";\n`,
    "cyc/d.ts": `export * from "./b";\nexport * from "./c";\n`,
    "cyc/e.ts": `import { onlyB } from "./d";\nexport const got = onlyB;\n`,
    "loop/x.ts": `export * from "./y";\n`,
    "loop/y.ts": `export * from "./x";\n`,
  };

  test("star cycle terminates; names resolve through one star leg", async () => {
    const graph = await build(CYC);
    const onlyB = graph.traceExport("cyc/d.ts", "onlyB");
    assert.equal(onlyB.status, "resolved");
    assert.equal(onlyB.origin?.file, "cyc/b.ts");
    const cycle = graph.traceExport("loop/x.ts", "missing");
    assert.equal(cycle.status, "unresolved");
    assert.ok(cycle.reason === "export-not-found" || cycle.reason === "export-cycle");
    assert.ok(cycle.chain.length <= 8, "cycle chain must be bounded");
  });

  test("conflicting star exports of one name are ambiguous, not guessed", async () => {
    const graph = await build(CYC);
    const shared = graph.traceExport("cyc/d.ts", "shared");
    assert.equal(shared.status, "ambiguous");
    assert.equal(shared.reason, "ambiguous-star-export");
    assert.equal(graph.resolveBinding("cyc/e.ts", "onlyB").status, "resolved");
  });

  test("duplicate local aliases and merged duplicate declarations are ambiguous", async () => {
    const graph = await build({
      "src/one.ts": `export const a = 1;\n`,
      "src/two.ts": `export const b = 2;\n`,
      "src/consumer.ts": [
        `import { a as same } from "./one";`,
        `import { b as same } from "./two";`,
        `export const r = same();`,
        ``,
      ].join("\n"),
      "src/dupdecl.ts": [
        `export interface Shape { area(): number }`,
        `export const Shape = 1;`,
        ``,
      ].join("\n"),
    });
    const dup = graph.resolveBinding("src/consumer.ts", "same");
    assert.equal(dup.status, "ambiguous");
    assert.equal(dup.reason, "duplicate-local-binding");
    assert.equal(graph.callersOfBinding("src/one.ts", "a").length, 0);
    const shape = graph.traceExport("src/dupdecl.ts", "Shape");
    assert.equal(shape.status, "ambiguous");
  });

  test("re-export of a missing name is unresolved with provenance to the source file", async () => {
    const graph = await build({
      "src/real.ts": `export const present = 1;\n`,
      "src/barrel.ts": `export { absent } from "./real";\n`,
      "src/user.ts": `import { absent } from "./barrel";\nexport const u = absent;\n`,
    });
    const trace = graph.traceExport("src/barrel.ts", "absent");
    assert.equal(trace.status, "unresolved");
    assert.equal(trace.reason, "export-not-found");
    assert.ok(trace.chain.some((s) => s.file === "src/barrel.ts"));
    assert.equal(graph.resolveBinding("src/user.ts", "absent").status, "unresolved");
    assert.ok(graph.unresolved.length >= 2);
  });
});

describe("tsconfig paths / baseUrl", () => {
  test("simple paths patterns and baseUrl resolve deterministically", async () => {
    const graph = await build({
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          baseUrl: ".",
          paths: { "@app/*": ["src/*"], "@lib": ["src/lib/index.ts"] },
        },
      }),
      "src/val.ts": `export const v = 1;\n`,
      "src/lib/index.ts": `export const w = 2;\n`,
      "src/util.ts": `export const u = 3;\n`,
      "src/main.ts": [
        `import { v } from "@app/val";`,
        `import { w } from "@lib";`,
        `import { u } from "src/util";`,
        `export const all = [v, w, u];`,
        ``,
      ].join("\n"),
    });
    assert.equal(graph.resolveModule("src/main.ts", "@app/val").targetFile, "src/val.ts");
    assert.equal(graph.resolveModule("src/main.ts", "@app/val").via, "tsconfig-paths");
    assert.equal(graph.resolveModule("src/main.ts", "@lib").targetFile, "src/lib/index.ts");
    const base = graph.resolveModule("src/main.ts", "src/util");
    assert.equal(base.targetFile, "src/util.ts");
    assert.equal(base.via, "base-url");
    assert.equal(graph.resolveBinding("src/main.ts", "v").origin?.file, "src/val.ts");
  });
});

describe("determinism and parser hygiene", () => {
  test("namespace member calls resolve by property; decoy bases do not", async () => {
    const graph = await build({
      "src/ns.ts": `export function run() { return 1; }\nexport function other() { return 2; }\n`,
      "src/user.ts": [
        `import * as ns from "./ns";`,
        `export const a = ns.run();`,
        `export const b = ns.other();`,
        `export const c = JSON.stringify({});`,
        ``,
      ].join("\n"),
    });
    const run = graph.callersOfBinding("src/ns.ts", "run");
    assert.equal(run.length, 1);
    assert.equal(run[0]?.calleeText, "ns.run");
    assert.equal(graph.callersOfBinding("src/ns.ts", "other").length, 1);
  });

  test("two builds are byte-identical and re-parse (no retained roots/caches)", async () => {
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
    const files = filesOf(VITEST);
    const g1 = await buildResolverGraph(files, { backend: counting });
    const firstParses = parses;
    const g2 = await buildResolverGraph(files, { backend: counting });
    assert.ok(parses > firstParses, "second build must re-parse, not reuse retained roots");
    const snapshot = (g: typeof g1) =>
      JSON.stringify({
        files: g.files,
        unresolved: g.unresolved,
        limits: g.limits,
        callers: g.callersOfBinding("packages/utils/src/display.ts", "stringify"),
        importers: g.importersOfBinding("packages/utils/src/display.ts", "stringify"),
      });
    assert.equal(snapshot(g1), snapshot(g2));
    assert.equal((g1 as unknown as Record<string, unknown>)["roots"], undefined);
  });

  test("local export of an imported binding follows the import (jest-matcher-utils shape)", async () => {
    const graph = await build({
      "packages/utils/package.json": JSON.stringify({
        name: "@vitest/utils",
        exports: { "./display": { __vitest_source__: "./src/display.ts", default: "./dist/display.js" } },
      }),
      "packages/utils/src/display.ts": `export function stringify(v: unknown) { return JSON.stringify(v); }\n`,
      "packages/expect/src/jest-matcher-utils.ts": [
        `import { stringify } from "@vitest/utils/display";`,
        `export { stringify };`,
        `export function render(v: unknown) { return stringify(v); }`,
        ``,
      ].join("\n"),
      "packages/expect/src/jest-extend.ts": [
        `import { stringify } from "./jest-matcher-utils";`,
        `export function decorate(v: unknown) { return stringify(v); }`,
        `export const decoy = (v: unknown) => JSON.stringify(v);`,
        ``,
      ].join("\n"),
      "src/base.ts": [
        `export class Hono { ping() { return 1; } }`,
        `export { Hono as HonoBase };`,
        ``,
      ].join("\n"),
    });
    const trace = graph.traceExport("packages/expect/src/jest-matcher-utils.ts", "stringify");
    assert.equal(trace.status, "resolved");
    assert.equal(trace.origin?.file, "packages/utils/src/display.ts");
    assert.equal(trace.origin?.name, "stringify");
    const callers = graph.callersOfBinding("packages/utils/src/display.ts", "stringify");
    const files = [...new Set(callers.map((c) => c.file))].sort();
    assert.deepEqual(files, [
      "packages/expect/src/jest-extend.ts",
      "packages/expect/src/jest-matcher-utils.ts",
    ]);
    assert.ok(callers.every((c) => c.calleeText === "stringify"), "JSON.stringify decoy must not be a caller");
    const baseTrace = graph.traceExport("src/base.ts", "HonoBase");
    assert.equal(baseTrace.status, "resolved");
    assert.equal(baseTrace.origin?.name, "Hono");
    assert.equal(baseTrace.origin?.exportedName, "HonoBase");
    // `export class Hono` also exports the name Hono itself; the alias export
    // must not shadow it, and each name traces to the same declaration.
    assert.equal(graph.traceExport("src/base.ts", "Hono").status, "resolved");
    assert.equal(graph.traceExport("src/base.ts", "Hono").origin?.exportedName, "Hono");
  });

  test("duplicate package names resolve when exactly one candidate provides the subpath", async () => {
    const graph = await build({
      "packages/vitest/package.json": JSON.stringify({
        name: "vitest",
        exports: { "./internal/browser": { __vitest_source__: "./src/public/browser.ts", default: "./dist/browser.js" } },
      }),
      "packages/vitest/src/public/browser.ts": `export { stringify } from "@vitest/utils/display";\n`,
      "packages/utils/package.json": JSON.stringify({
        name: "@vitest/utils",
        exports: { "./display": { __vitest_source__: "./src/display.ts", default: "./dist/display.js" } },
      }),
      "packages/utils/src/display.ts": `export function stringify(v: unknown) { return String(v); }\n`,
      "test/workspaces/space_3/fake-vitest/package.json": JSON.stringify({ name: "vitest", version: "0.0.0" }),
      "packages/browser/src/context.ts": [
        `import { stringify } from "vitest/internal/browser";`,
        `export function show(v: unknown) { return stringify(v); }`,
        ``,
      ].join("\n"),
    });
    const resolution = graph.resolveModule("packages/browser/src/context.ts", "vitest/internal/browser");
    assert.equal(resolution.status, "resolved");
    assert.equal(resolution.targetFile, "packages/vitest/src/public/browser.ts");
    const callers = graph.callersOfBinding("packages/utils/src/display.ts", "stringify");
    assert.deepEqual([...new Set(callers.map((c) => c.file))], ["packages/browser/src/context.ts"]);
    assert.equal(callers[0]?.via, "re-export");
  });

  test("CJS express shape: default/named exports, require() callers through index re-export", async () => {
    const graph = await build({
      "lib/router.js": [`function Router() {}`, `module.exports = Router;`, ``].join("\n"),
      "lib/application.js": [`function application() {}`, `module.exports = application;`, ``].join("\n"),
      "lib/express.js": [
        `var proto = require('./application');`,
        `exports = module.exports = createApplication;`,
        `function createApplication() { return proto; }`,
        `exports.application = proto;`,
        `exports.Router = require('./router');`,
        ``,
      ].join("\n"),
      "index.js": `module.exports = require('./lib/express');\n`,
      "test/app.js": [
        `var express = require('..');`,
        `var app = express();`,
        `const { Router } = require('../lib/express');`,
        `var router = new Router();`,
        ``,
      ].join("\n"),
    });
    const defTrace = graph.traceExport("lib/express.js", "default");
    assert.equal(defTrace.status, "resolved");
    assert.equal(defTrace.origin?.name, "createApplication");
    const idxTrace = graph.traceExport("index.js", "default");
    assert.equal(idxTrace.status, "resolved");
    assert.equal(idxTrace.origin?.file, "lib/express.js");
    const named = graph.traceExport("lib/express.js", "Router");
    assert.equal(named.status, "resolved");
    assert.equal(named.origin?.file, "lib/router.js");
    const appTrace = graph.traceExport("lib/express.js", "application");
    assert.equal(appTrace.status, "resolved");
    assert.equal(appTrace.origin?.file, "lib/application.js");
    const appCallers = graph.callersOfBinding("lib/express.js", "createApplication");
    assert.deepEqual([...new Set(appCallers.map((c) => c.file))], ["test/app.js"]);
    const routerCallers = graph.callersOfBinding("lib/router.js", "Router");
    assert.deepEqual([...new Set(routerCallers.map((c) => c.file))], ["test/app.js"]);
    assert.equal(routerCallers[0]?.calleeKind, "new");
  });

  test("createResolverGraph over supplied facts is synchronous and pure", async () => {
    const backend = await sharedBackend();
    assert.ok(backend);
    const { extractSyntaxFactsFromSource } = await import("../../../lib/code-intelligence/syntax.ts");
    const map = {
      "src/a.ts": `export const a = 1;\n`,
      "src/b.ts": `import { a } from "./a";\nexport const b = a;\n`,
    };
    const facts = new Map(
      Object.entries(map).map(([p, c]) => [p, extractSyntaxFactsFromSource(c, { path: p, backend })]),
    );
    const graph = createResolverGraph(filesOf(map), facts);
    assert.equal(graph.resolveBinding("src/b.ts", "a").origin?.file, "src/a.ts");
    assert.ok(graph.limits.length > 0, "explicit limits are always reported");
    assert.ok(graph.limits.some((l) => l.includes("dynamic")));
  });
});
