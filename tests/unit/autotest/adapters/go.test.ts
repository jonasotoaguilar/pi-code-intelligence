import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createGoAdapter } from "../../../../lib/autotest/adapters/go.ts";
import { makeTempDir, readFixture, writeFakeRunner, writeWorkspaceFile } from "../support.ts";

describe("go test adapter", () => {
  it("detects go.mod and reports a missing go binary", (t) => {
    const dir = makeTempDir(t);
    const fake = writeFakeRunner(dir, "go");
    writeWorkspaceFile(dir, "go.mod", "module example.com/mod\n\ngo 1.22\n");
    const available = createGoAdapter({ env: { PATH: fake.binDir } }).detect({ root: dir });
    assert.equal(available.status, "available");
    assert.equal(available.manifest, "go.mod");
    const missing = createGoAdapter({ env: { PATH: "" } }).detect({ root: dir });
    assert.equal(missing.status, "unavailable");
    assert.equal(missing.reason, "runner-not-found");

    const badDir = makeTempDir(t);
    writeWorkspaceFile(badDir, "go.mod", "");
    const bad = createGoAdapter({ env: { PATH: fake.binDir } }).detect({ root: badDir });
    assert.equal(bad.status, "unavailable");
    assert.equal(bad.reason, "unsupported-syntax");
  });

  it("statically enumerates packages, Test* functions and literal subtests", (t) => {
    const dir = makeTempDir(t);
    writeWorkspaceFile(dir, "go.mod", "module example.com/mod\n\ngo 1.22\n");
    writeWorkspaceFile(
      dir,
      "pkg/math/math_test.go",
      `package math

import "testing"

func TestAdd(t *testing.T) {
    t.Run("positive", func(t *testing.T) {})
}

func TestMul(t *testing.T) {
    t.Run("negative", func(t *testing.T) {})
}
`,
    );
    writeWorkspaceFile(
      dir,
      "integration/api_test.go",
      `package integration

import "testing"

func TestAPI(t *testing.T) {}
`,
    );
    writeWorkspaceFile(
      dir,
      "pkg/dyn/dyn_test.go",
      `package dyn

import "testing"

func TestDynamic(t *testing.T) {
    t.Run(fmt.Sprintf("case-%d", 1), func(t *testing.T) {})
    t.Run("prefix-"+t.Name(), func(t *testing.T) {})
}
`,
    );

    const result = createGoAdapter().enumerate({ root: dir });
    assert.equal(result.complete, false);
    assert.ok(result.unknowns.some((marker) => marker.includes("dynamic-subtest:pkg/dyn/dyn_test.go")));
    assert.deepEqual(
      result.tests.map((ref) => ({ file: ref.file, name: ref.name, kind: ref.kind, symbol: ref.symbol })),
      [
        { file: "integration/api_test.go", name: "TestAPI", kind: "integration", symbol: "TestAPI" },
        { file: "pkg/dyn/dyn_test.go", name: "TestDynamic", kind: "unit", symbol: "TestDynamic" },
        { file: "pkg/math/math_test.go", name: "TestAdd", kind: "unit", symbol: "TestAdd" },
        { file: "pkg/math/math_test.go", name: "TestAdd/positive", kind: "unit", symbol: "TestAdd" },
        { file: "pkg/math/math_test.go", name: "TestMul", kind: "unit", symbol: "TestMul" },
        { file: "pkg/math/math_test.go", name: "TestMul/negative", kind: "unit", symbol: "TestMul" },
      ],
    );
  });

  it("builds go test -json argv with package/file/name selection", () => {
    const adapter = createGoAdapter();
    const packages = adapter.argv({ root: "/repo", packages: ["pkg/math"], names: ["TestAdd"] });
    assert.equal(packages.command, "go");
    assert.equal(packages.args[0], "test");
    assert.ok(packages.args.includes("-json"));
    assert.ok(packages.args.includes("-count=1"));
    assert.ok(packages.args.includes("./pkg/math"));
    assert.ok(packages.args.includes("-run"));
    assert.equal(packages.args[packages.args.indexOf("-run") + 1], "^TestAdd$");
    assert.equal(packages.report.format, "go-json");
    assert.equal(packages.report.stdout, true);

    const files = adapter.argv({ root: "/repo", files: ["pkg/math/math_test.go"] });
    assert.ok(files.args.includes("./pkg/math"));
    assert.ok(!files.args.includes("-run"));

    const names = adapter.argv({ root: "/repo", names: ["TestAdd", "TestMul/positive"] });
    assert.ok(names.args.includes("-run"));
    assert.equal(names.args[names.args.indexOf("-run") + 1], "^(TestAdd|TestMul)$/^positive$");
  });

  it("parses go test JSON events including subtests, skip/fail and completeness", () => {
    const adapter = createGoAdapter();
    const parsed = adapter.parseReport({ stdout: readFixture("go-report.ndjson") });
    assert.equal(parsed.recognized, true);
    assert.equal(parsed.complete, true);
    assert.equal(parsed.tests.length, 4);
    assert.deepEqual(
      parsed.tests.map((test) => ({ package: test.package, name: test.name, outcome: test.outcome })),
      [
        { package: "example.com/mod/math", name: "TestAdd", outcome: "pass" },
        { package: "example.com/mod/math", name: "TestMul", outcome: "fail" },
        { package: "example.com/mod/math", name: "TestMul/sub", outcome: "fail" },
        { package: "example.com/mod/math", name: "TestSkip", outcome: "skip" },
      ],
    );

    const buildFailure = [
      JSON.stringify({ Action: "start", Package: "example.com/mod/broken" }),
      JSON.stringify({ Action: "build-output", Package: "example.com/mod/broken", Output: "# example.com/mod/broken\n" }),
      JSON.stringify({ Action: "build-fail", Package: "example.com/mod/broken", Output: "broken.go:1: syntax error" }),
    ].join("\n");
    const failed = adapter.parseReport({ stdout: buildFailure });
    assert.equal(failed.recognized, true);
    assert.equal(failed.complete, false);
    assert.equal(failed.tests.length, 0);
    assert.ok(failed.buildFailures.length > 0);
    assert.ok(failed.buildFailures[0]?.includes("syntax error"));

    const truncated = adapter.parseReport({
      stdout: `${JSON.stringify({ Action: "run", Package: "example.com/mod/math", Test: "TestAdd" })}\nnot json`,
    });
    assert.equal(truncated.recognized, true);
    assert.equal(truncated.complete, false);
    assert.ok(truncated.errors.length > 0);

    const unmatched = adapter.parseReport({
      stdout: readFixture("go-report.ndjson"),
      selection: { root: "/repo", packages: ["example.com/mod/missing"], names: ["TestNope"] },
    });
    assert.ok(unmatched.unmatchedFilters.includes("TestNope"));
    assert.ok(unmatched.unmatchedFilters.includes("example.com/mod/missing"));

    const noTests = adapter.parseReport({
      stdout: [
        JSON.stringify({ Action: "start", Package: "example.com/mod/empty" }),
        JSON.stringify({ Action: "output", Package: "example.com/mod/empty", Output: "?   \texample.com/mod/empty\t[no test files]\n" }),
        JSON.stringify({ Action: "skip", Package: "example.com/mod/empty", Elapsed: 0 }),
      ].join("\n"),
    });
    assert.equal(noTests.noTests, true);
    assert.equal(noTests.complete, true);
    assert.equal(adapter.parseReport({ stdout: readFixture("go-report.ndjson"), timedOut: true }).timedOut, true);
  });

  it("fingerprints go manifests and lockfiles", (t) => {
    const dir = makeTempDir(t);
    writeWorkspaceFile(dir, "go.mod", "module example.com/mod\n");
    writeWorkspaceFile(dir, "go.sum", "");
    writeWorkspaceFile(dir, "go.work", "go 1.22\n");
    writeWorkspaceFile(dir, "go.work.sum", "");
    const byPath = new Map(createGoAdapter().fingerprintInputs({ root: dir }).map((input) => [input.path, input.role]));
    assert.equal(byPath.get("go.mod"), "manifest");
    assert.equal(byPath.get("go.sum"), "lockfile");
    assert.equal(byPath.get("go.work"), "manifest");
    assert.equal(byPath.get("go.work.sum"), "lockfile");
  });
});
