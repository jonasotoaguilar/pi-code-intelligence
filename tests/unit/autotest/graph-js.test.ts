import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { extractFileDependencies } from "../../../lib/autotest/graph/index.ts";
import { createTestWorkspace, writeWorkspaceFile } from "./graph-support.ts";

describe("JS/TS static dependency extraction", () => {
  it("resolves static imports, re-exports, requires, literal dynamic imports, extensions and tsconfig aliases", (t) => {
    const temp = createTestWorkspace(t, "autotest-graph-js-");
    writeWorkspaceFile(
      temp.root,
      "tsconfig.json",
      `{
  // package-internal aliases are cheaply parseable
  "compilerOptions": {
    "baseUrl": ".",
    "paths": { "@app/*": ["src/*"], },
  },
}
`,
    );
    writeWorkspaceFile(temp.root, "src/math.ts", "export const add = (a: number, b: number) => a + b;\n");
    writeWorkspaceFile(temp.root, "src/util/index.ts", "export const util = 1;\n");
    writeWorkspaceFile(temp.root, "src/c.js", "module.exports = { c: 1 };\n");
    writeWorkspaceFile(temp.root, "src/lazy.ts", "export const lazy = 1;\n");
    writeWorkspaceFile(temp.root, "src/a.ts", `import { add } from "./math";
export { util } from "./util";
const c = require("./c");
const lazy = import("./lazy");
const aliased = import("@app/math");
export const total = add(1, 2) + c.c + lazy.lazy + aliased.add(0, 0);
`);

    const result = extractFileDependencies(temp.root, "src/a.ts");
    assert.equal(result.language, "js");
    assert.equal(result.supported, true);
    assert.deepEqual(result.dependencies, ["src/c.js", "src/lazy.ts", "src/math.ts", "src/util/index.ts"]);
    assert.deepEqual(result.gaps, []);
  });

  it("ignores import/from/require text inside strings, template strings and comments", (t) => {
    const temp = createTestWorkspace(t, "autotest-graph-js-");
    writeWorkspaceFile(temp.root, "src/real.ts", "export const real = 1;\n");
    writeWorkspaceFile(temp.root, "src/lazy.ts", "export const lazy = 1;\n");
    writeWorkspaceFile(temp.root, "src/decoy.ts", "export const decoy = 1;\n");
    writeWorkspaceFile(
      temp.root,
      "src/text.ts",
      `import { real } from "./real";
// import { hidden } from "./decoy";
/* const hidden = require("./decoy"); import("./decoy"); */
const template = \`
  import { Hono } from './decoy'
  const lazy = import('./decoy')
  const req = require('./decoy')
\`;
const interpolated = \`prefix \${real} from './decoy'\`;
const message = "from './decoy'";
const call = 'import("./decoy")';
const realLazy = import("./lazy");
export const value = [real, template, interpolated, message, call, realLazy];
`,
    );

    const result = extractFileDependencies(temp.root, "src/text.ts");
    assert.deepEqual(result.dependencies, ["src/lazy.ts", "src/real.ts"]);
    assert.deepEqual(result.gaps, []);
  });

  it("keeps real imports inside template expressions", (t) => {
    const temp = createTestWorkspace(t, "autotest-graph-js-");
    writeWorkspaceFile(temp.root, "src/lazy.ts", "export const lazy = 1;\n");
    writeWorkspaceFile(
      temp.root,
      "src/interpolated.ts",
      `export async function load() {
  const view = \`result: \${await import("./lazy")}\`;
  return view;
}
`,
    );

    const result = extractFileDependencies(temp.root, "src/interpolated.ts");
    assert.deepEqual(result.dependencies, ["src/lazy.ts"]);
    assert.deepEqual(result.gaps, []);
  });

  it("ignores type-position import() expressions in TS while keeping runtime dynamic imports", (t) => {
    const temp = createTestWorkspace(t, "autotest-graph-js-");
    writeWorkspaceFile(temp.root, "src/lazy.ts", "export const lazy = 1;\n");
    writeWorkspaceFile(temp.root, "src/type-only.ts", "export interface Loaded { value: string }\n");
    writeWorkspaceFile(
      temp.root,
      "src/types.ts",
      `type Loaded = import("./type-only").Loaded;
type ModuleShape = typeof import("./type-only");
interface Shape {
  value: import("./type-only").Loaded;
  nested: Map<string, import("./type-only").Loaded>;
}
declare function importOriginal<T>(): Promise<T>;
export function accepts(value: import("./type-only").Loaded): import("./type-only").Loaded {
  return value;
}
export async function load(): Promise<Loaded> {
  const real = await import("./lazy");
  void (await importOriginal<typeof import("./type-only")>());
  return real as unknown as Loaded;
}
`,
    );

    const result = extractFileDependencies(temp.root, "src/types.ts");
    assert.deepEqual(result.dependencies, ["src/lazy.ts"]);
    assert.deepEqual(result.gaps, []);

    writeWorkspaceFile(
      temp.root,
      "src/runtime.ts",
      `export const runtimeObject = { lazy: import("./lazy") };
export const runtimeTernary = true ? null : import("./lazy");
export const runtimeChain = import("./lazy").then(() => undefined);
`,
    );
    const runtime = extractFileDependencies(temp.root, "src/runtime.ts");
    assert.deepEqual(runtime.dependencies, ["src/lazy.ts"]);
    assert.deepEqual(runtime.gaps, []);
  });

  it("resolves relative directory and package entry points and gaps unresolvable directories", (t) => {
    const temp = createTestWorkspace(t, "autotest-graph-js-dir-");
    writeWorkspaceFile(temp.root, "package.json", JSON.stringify({ name: "fastify-like", main: "fastify.js" }));
    writeWorkspaceFile(temp.root, "fastify.js", "module.exports = function fastify() {};\n");
    writeWorkspaceFile(temp.root, "lib/plain/index.js", "module.exports = { plain: true };\n");
    writeWorkspaceFile(temp.root, "lib/esm/index.mjs", "export const esm = true;\n");
    writeWorkspaceFile(temp.root, "lib/pkg-main/package.json", JSON.stringify({ main: "entry.js" }));
    writeWorkspaceFile(temp.root, "lib/pkg-main/entry.js", "module.exports = 1;\n");
    writeWorkspaceFile(temp.root, "lib/pkg-module/package.json", JSON.stringify({ module: "entry.mjs" }));
    writeWorkspaceFile(temp.root, "lib/pkg-module/entry.mjs", "export const value = 1;\n");
    writeWorkspaceFile(
      temp.root,
      "lib/pkg-exports/package.json",
      JSON.stringify({ exports: { ".": { import: "./esm.mjs", require: "./cjs.cjs" } } }),
    );
    writeWorkspaceFile(temp.root, "lib/pkg-exports/esm.mjs", "export const value = 1;\n");
    writeWorkspaceFile(temp.root, "lib/pkg-exports/cjs.cjs", "module.exports = 1;\n");
    writeWorkspaceFile(temp.root, "lib/bad-package/package.json", "{not json");
    writeWorkspaceFile(
      temp.root,
      "test/root.test.js",
      `const Fastify = require('..')
const plain = require('../lib/plain')
const esm = import('../lib/esm')
const pkgMain = require('../lib/pkg-main')
const pkgModule = import('../lib/pkg-module')
const pkgExports = import('../lib/pkg-exports')
export default [Fastify, plain, esm, pkgMain, pkgModule, pkgExports]
`,
    );
    writeWorkspaceFile(temp.root, "self.test.js", "module.exports = require('.')\n");
    writeWorkspaceFile(
      temp.root,
      "test/unresolved.test.js",
      `require('../missing-dir')
require('../lib/bad-package')
`,
    );

    const rootTest = extractFileDependencies(temp.root, "test/root.test.js");
    assert.equal(rootTest.language, "js");
    assert.equal(rootTest.supported, true);
    assert.deepEqual(rootTest.dependencies, [
      "fastify.js",
      "lib/esm/index.mjs",
      "lib/pkg-exports/cjs.cjs",
      "lib/pkg-exports/esm.mjs",
      "lib/pkg-main/entry.js",
      "lib/pkg-module/entry.mjs",
      "lib/plain/index.js",
    ]);
    assert.deepEqual(rootTest.gaps, []);

    const selfTest = extractFileDependencies(temp.root, "self.test.js");
    assert.deepEqual(selfTest.dependencies, ["fastify.js"]);
    assert.deepEqual(selfTest.gaps, []);

    const unresolved = extractFileDependencies(temp.root, "test/unresolved.test.js");
    const unresolvedGaps = unresolved.gaps.filter((gap) => gap.code === "unresolved-import");
    assert.deepEqual(
      unresolvedGaps.map((gap) => gap.detail).sort(),
      ["../lib/bad-package", "../missing-dir"],
    );
  });

  it("records parse gaps for dynamic/computed calls and unresolved relative/alias imports", (t) => {
    const temp = createTestWorkspace(t, "autotest-graph-js-");
    writeWorkspaceFile(
      temp.root,
      "tsconfig.json",
      JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@app/*": ["src/*"] } } }),
    );
    writeWorkspaceFile(temp.root, "src/math.ts", "export const x = 1;\n");
    writeWorkspaceFile(
      temp.root,
      "src/dynamic.ts",
      `const name = "./math";
import(name);
require(name);
import(\`./lazy\${name}\`);
`,
    );
    writeWorkspaceFile(
      temp.root,
      "src/unresolved.ts",
      `import { x } from "./missing";
import { y } from "@app/nope";
import { z } from "some-external-package";
`,
    );
    writeWorkspaceFile(temp.root, "scripts/helper.rb", "puts 'hello'\n");

    const dynamic = extractFileDependencies(temp.root, "src/dynamic.ts");
    const dynamicCodes = new Set(dynamic.gaps.map((gap) => gap.code));
    assert.ok(dynamicCodes.has("dynamic-import"), [...dynamicCodes].join(","));
    assert.ok(dynamicCodes.has("dynamic-require"), [...dynamicCodes].join(","));
    assert.ok(dynamic.gaps.filter((gap) => gap.file === "src/dynamic.ts").length >= 3);

    const unresolved = extractFileDependencies(temp.root, "src/unresolved.ts");
    const unresolvedCodes = new Set(unresolved.gaps.map((gap) => gap.code));
    assert.ok(unresolvedCodes.has("unresolved-import"));
    assert.ok(unresolvedCodes.has("unresolved-path-alias"));
    assert.ok(unresolved.dependencies.includes("src/math.ts") === false);
    assert.ok(!unresolvedCodes.has("unresolved-import") || unresolved.gaps.some((gap) => gap.detail.includes("some-external-package")) === false);

    const unsupported = extractFileDependencies(temp.root, "scripts/helper.rb");
    assert.equal(unsupported.language, "unknown");
    assert.equal(unsupported.supported, false);
    assert.ok(unsupported.gaps.some((gap) => gap.code === "unsupported-language"));
  });
});
