import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createGoAdapter } from "../../../lib/autotest/adapters/go.ts";
import { createJestAdapter } from "../../../lib/autotest/adapters/jest.ts";
import { createNodeTestAdapter } from "../../../lib/autotest/adapters/node.ts";
import { createRustAdapter } from "../../../lib/autotest/adapters/rust.ts";
import { createVitestAdapter } from "../../../lib/autotest/adapters/vitest.ts";
import { buildTargetArgvPlans, type SelectionTarget } from "../../../lib/autotest/selection.ts";
import { makeTempDir, readFixture, writeWorkspaceFile } from "./support.ts";

describe("oracle-found production regressions", () => {
  it("omits file-path name filters for file-level node/vitest/jest selection targets", () => {
    const file = "tests/math.test.mjs";
    const adapters = [createNodeTestAdapter(), createVitestAdapter(), createJestAdapter()];
    for (const adapter of adapters) {
      const target: SelectionTarget = {
        testId: `${adapter.id}|${file}|${file}`,
        id: `${adapter.id}|${file}|${file}`,
        adapterId: adapter.id,
        adapter: adapter.id,
        file,
        name: file,
        kind: "unit",
        granularity: "file",
      };
      const plans = buildTargetArgvPlans("/repo", [target], [adapter]);
      assert.equal(plans.length, 1);
      const args = plans[0]?.plan.args ?? [];
      assert.ok(!args.some((arg) => arg.startsWith("--test-name-pattern")), adapter.id);
      assert.ok(!args.includes("-t"), `${adapter.id}: ${JSON.stringify(args)}`);
      assert.deepEqual(plans[0]?.plan.selection.names, [], adapter.id);
      assert.deepEqual(plans[0]?.plan.selection.files, [file], adapter.id);
    }
  });

  it("builds go selection plans without file paths the JSON report cannot attribute", () => {
    const target: SelectionTarget = {
      testId: "go|pkg/math/math_test.go|TestAdd",
      id: "go|pkg/math/math_test.go|TestAdd",
      adapterId: "go",
      adapter: "go",
      file: "pkg/math/math_test.go",
      name: "TestAdd",
      symbol: "TestAdd",
      kind: "unit",
      granularity: "symbol",
    };
    const plans = buildTargetArgvPlans("/repo", [target], [createGoAdapter()]);
    assert.equal(plans.length, 1);
    const plan = plans[0]?.plan;
    assert.ok(plan?.args.includes("./pkg/math"));
    assert.deepEqual(plan?.selection.files, []);
    assert.deepEqual(plan?.selection.names, ["TestAdd"]);
  });

  it("matches relative go package selectors against reported import paths", () => {
    const parsed = createGoAdapter().parseReport({
      stdout: readFixture("go-report.ndjson"),
      workspaceRoot: "/workspace",
      selection: { root: "/workspace", packages: ["./math"] },
    });
    assert.equal(parsed.recognized, true);
    assert.deepEqual(parsed.unmatchedFilters, []);
  });

  it("parses multiple libtest summaries in one cargo test output", () => {
    const output = [
      "running 1 test",
      "test tests::adds ... ok",
      "",
      "test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s",
      "",
      "running 1 test",
      "test it_works ... ok",
      "",
      "test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s",
      "",
    ].join("\n");
    const parsed = createRustAdapter().parseReport({ stdout: output });
    assert.equal(parsed.recognized, true);
    assert.equal(parsed.complete, true);
    assert.equal(parsed.completeness, "complete");
    assert.equal(parsed.tests.length, 2);
  });

  it("qualifies same-file rust tests with their crate module path", (t) => {
    const dir = makeTempDir(t, "autotest-rust-prefix-");
    writeWorkspaceFile(dir, "Cargo.toml", '[package]\nname = "demo"\nversion = "0.1.0"\n');
    writeWorkspaceFile(dir, "src/lib.rs", "pub mod foo;\n");
    writeWorkspaceFile(
      dir,
      "src/foo.rs",
      `pub fn value() -> i32 { 1 }

#[cfg(test)]
mod tests {
    #[test]
    fn foo_works() { assert_eq!(super::value(), 1); }
}
`,
    );
    const result = createRustAdapter().enumerate({ root: dir });
    assert.deepEqual(result.tests.map((entry) => entry.name), ["foo::tests::foo_works"]);
  });
});
