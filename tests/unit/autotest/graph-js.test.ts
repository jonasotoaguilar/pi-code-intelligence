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
