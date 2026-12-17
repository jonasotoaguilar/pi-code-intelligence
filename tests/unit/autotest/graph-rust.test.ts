import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createRustAdapter } from "../../../lib/autotest/adapters/rust.ts";
import { createTestWorkspace, unwrapStore, writeWorkspaceFile } from "./graph-support.ts";
import { extractFileDependencies, ensureTestMap, queryAffectedTests, selectTests } from "../../../lib/autotest/index.ts";

describe("Rust static dependency extraction", () => {
  it("resolves module trees, #[path] modules, same-file tests, include assets and gaps", (t) => {
    const temp = createTestWorkspace(t, "autotest-graph-rust-");
    writeWorkspaceFile(temp.root, "Cargo.toml", "[package]\nname = \"demo\"\nversion = \"0.1.0\"\n");
    writeWorkspaceFile(
      temp.root,
      "src/lib.rs",
      `pub mod foo;
#[path = "custom.rs"]
mod c;

#[cfg(test)]
mod tests {
    #[test]
    fn lib_works() {}
}
`,
    );
    writeWorkspaceFile(temp.root, "src/foo.rs", "mod nested;\npub fn foo() {}\n");
    writeWorkspaceFile(temp.root, "src/foo/nested.rs", "pub fn nested() {}\n");
    writeWorkspaceFile(temp.root, "src/custom.rs", "pub fn custom() {}\n");
    writeWorkspaceFile(temp.root, "src/bar.rs", "#[cfg(test)]\nmod tests {\n    #[test]\n    fn bar_works() {}\n}\n");
    writeWorkspaceFile(temp.root, "fixtures/data.txt", "hello\n");
    writeWorkspaceFile(
      temp.root,
      "src/reader.rs",
      `pub const DATA: &str = include_str!("../fixtures/data.txt");
pub const BYTES: &[u8] = include_bytes!("../fixtures/data.txt");
`,
    );
    writeWorkspaceFile(temp.root, "src/broken.rs", `pub const DATA: &str = include_str!("../fixtures/missing.txt");\n`);
    writeWorkspaceFile(temp.root, "src/badmod.rs", "mod missing;\n");
    writeWorkspaceFile(temp.root, "tests/api.rs", "#[test]\nfn it_works() {}\n");
    writeWorkspaceFile(
      temp.root,
      "src/stringly.rs",
      `pub const SNIPPET: &str = r#"
include!("missing.rs");
#[test]
fn ghost() {}
"#;
`,
    );

    const lib = extractFileDependencies(temp.root, "src/lib.rs");
    assert.equal(lib.language, "rust");
    assert.deepEqual(lib.dependencies, ["src/custom.rs", "src/foo.rs"]);

    const foo = extractFileDependencies(temp.root, "src/foo.rs");
    assert.deepEqual(foo.dependencies, ["src/foo/nested.rs"]);

    const reader = extractFileDependencies(temp.root, "src/reader.rs");
    assert.deepEqual(reader.dependencies, ["fixtures/data.txt"]);

    const integration = extractFileDependencies(temp.root, "tests/api.rs");
    assert.ok(integration.dependencies.includes("src/lib.rs"));
    assert.ok(integration.dependencies.includes("src/foo.rs"));
    assert.ok(integration.dependencies.includes("src/bar.rs"));

    const broken = extractFileDependencies(temp.root, "src/broken.rs");
    assert.ok(broken.gaps.some((gap) => gap.code === "rust-include-unresolved"));

    const badmod = extractFileDependencies(temp.root, "src/badmod.rs");
    assert.ok(badmod.gaps.some((gap) => gap.code === "rust-module-unresolved"));

    const stringly = extractFileDependencies(temp.root, "src/stringly.rs");
    assert.deepEqual(stringly.gaps, []);
    assert.deepEqual(stringly.dependencies, []);
  });

  it("selects same-file and crate integration tests and builds cargo argv", (t) => {
    const temp = createTestWorkspace(t, "autotest-graph-rust-sel-");
    writeWorkspaceFile(temp.root, "Cargo.toml", "[package]\nname = \"demo\"\nversion = \"0.1.0\"\n");
    writeWorkspaceFile(
      temp.root,
      "src/lib.rs",
      `pub mod foo;

#[cfg(test)]
mod tests {
    #[test]
    fn lib_works() {}
}
`,
    );
    writeWorkspaceFile(
      temp.root,
      "src/foo.rs",
      `pub fn foo() -> i32 { 1 }

#[cfg(test)]
mod tests {
    #[test]
    fn foo_works() { assert_eq!(super::foo(), 1); }
}
`,
    );
    writeWorkspaceFile(temp.root, "tests/api.rs", "#[test]\nfn it_works() {}\n");

    const adapter = createRustAdapter();
    assert.equal(adapter.detect({ root: temp.root }).status, "available");
    const workspace = { id: "ws-rust", root: temp.root };
    const report = unwrapStore(
      ensureTestMap(workspace, [adapter], { store: temp.store }),
      "ensure rust map",
    );
    assert.equal(report.metadata.complete, true);

    const affected = unwrapStore(
      queryAffectedTests(workspace, ["src/foo.rs"], { store: temp.store }),
      "query rust affected",
    );
    assert.equal(affected.wholeSuite, false);
    assert.deepEqual(
      affected.tests.map((test) => `${test.file}:${test.name}`).sort(),
      ["src/foo.rs:foo::tests::foo_works", "src/lib.rs:tests::lib_works", "tests/api.rs:it_works"],
    );

    const selection = selectTests(workspace, ["src/foo.rs"], { store: temp.store, adapters: [adapter] });
    assert.equal(selection.status, "selected");
    assert.equal(selection.adapterId, "rust");
    assert.equal(selection.wholeSuite, false);
    assert.equal(selection.filtered, true);
    assert.equal(selection.targets.length, 3);
    const plan = selection.argvPlans?.[0];
    assert.equal(plan?.command, "cargo");
    assert.ok(plan?.args.includes("test"));
    assert.ok(plan?.args.includes("--test"));
    assert.ok(plan?.args.includes("foo::tests::foo_works"));
  });

  it("selects mixed unit+integration targets without dropping unit tests and splits doctest plans", (t) => {
    const mixedTemp = createTestWorkspace(t, "autotest-graph-rust-mixed-");
    writeWorkspaceFile(mixedTemp.root, "Cargo.toml", "[package]\nname = \"pgr-like\"\nversion = \"0.1.0\"\n");
    writeWorkspaceFile(mixedTemp.root, "src/main.rs", "mod ranking;\nfn main() {}\n");
    writeWorkspaceFile(
      mixedTemp.root,
      "src/ranking.rs",
      `pub fn rank() -> i32 { 1 }

#[cfg(test)]
mod tests {
    #[test]
    fn unit_works() {}
}
`,
    );
    writeWorkspaceFile(mixedTemp.root, "tests/mcp_integration.rs", "#[test]\nfn integration_works() {}\n");
    const mixedAdapter = createRustAdapter();
    const mixedWorkspace = { id: "ws-rust-mixed", root: mixedTemp.root };
    unwrapStore(
      ensureTestMap(mixedWorkspace, [mixedAdapter], { store: mixedTemp.store }),
      "ensure mixed rust map",
    );
    const mixedSelection = selectTests(mixedWorkspace, ["src/ranking.rs"], {
      store: mixedTemp.store,
      adapters: [mixedAdapter],
    });
    assert.equal(mixedSelection.wholeSuite, false);
    assert.equal(mixedSelection.filtered, true);
    assert.deepEqual(mixedSelection.targets.map((target) => target.name).sort(), [
      "integration_works",
      "ranking::tests::unit_works",
    ]);
    assert.equal(mixedSelection.argvPlans.length, 1);
    const mixedArgs = mixedSelection.argvPlans[0]?.args ?? [];
    assert.ok(mixedArgs.includes("--bins"));
    assert.ok(mixedArgs.includes("--test"));
    assert.ok(mixedArgs.includes("mcp_integration"));
    assert.ok(mixedArgs.includes("ranking::tests::unit_works"));
    assert.ok(mixedArgs.includes("integration_works"));

    const docTemp = createTestWorkspace(t, "autotest-graph-rust-doctest-");
    writeWorkspaceFile(docTemp.root, "Cargo.toml", "[package]\nname = \"doc-demo\"\nversion = \"0.1.0\"\n");
    writeWorkspaceFile(
      docTemp.root,
      "src/lib.rs",
      [
        "//! Demo crate.",
        "//!",
        "//! ```no_run",
        "//! fn main() {}",
        "//! ```",
        "pub fn value() -> i32 { 1 }",
      ].join("\n") + "\n",
    );
    writeWorkspaceFile(docTemp.root, "tests/integration/main.rs", "mod nested;\n");
    writeWorkspaceFile(docTemp.root, "tests/integration/nested.rs", "#[test]\nfn nested_works() {}\n");
    const docAdapter = createRustAdapter();
    const docWorkspace = { id: "ws-rust-doc", root: docTemp.root };
    unwrapStore(ensureTestMap(docWorkspace, [docAdapter], { store: docTemp.store }), "ensure doctest map");
    const docSelection = selectTests(docWorkspace, ["src/lib.rs"], {
      store: docTemp.store,
      adapters: [docAdapter],
    });
    assert.equal(docSelection.wholeSuite, false);
    assert.deepEqual(
      docSelection.targets.map((target) => ({ file: target.file, name: target.name })).sort((left, right) => left.name.localeCompare(right.name)),
      [
        { file: "tests/integration/nested.rs", name: "nested::nested_works" },
        { file: "src/lib.rs", name: "src/lib.rs - (line 3)" },
      ],
    );
    assert.equal(docSelection.argvPlans.length, 2);
    const docPlan = docSelection.argvPlans.find((plan) => plan.args.includes("--doc"));
    const normalPlan = docSelection.argvPlans.find((plan) => !plan.args.includes("--doc"));
    assert.ok(docPlan?.args.includes("src/lib.rs - (line 3)"));
    assert.ok(normalPlan?.args.includes("--test"));
    assert.ok(normalPlan?.args.includes("integration"));
    assert.ok(normalPlan?.args.includes("nested::nested_works"));
  });
});
