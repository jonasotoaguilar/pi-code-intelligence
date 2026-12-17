import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createGoAdapter } from "../../../lib/autotest/adapters/go.ts";
import { createTestWorkspace, unwrapStore, writeWorkspaceFile } from "./graph-support.ts";
import { extractFileDependencies, ensureTestMap, queryAffectedTests, selectTests } from "../../../lib/autotest/index.ts";

describe("Go static dependency extraction and package selection", () => {
  it("maps test files to package files and local module imports conservatively", (t) => {
    const temp = createTestWorkspace(t, "autotest-graph-go-");
    writeWorkspaceFile(temp.root, "go.mod", "module example.com/app\n\ngo 1.22\n");
    writeWorkspaceFile(temp.root, "pkg/util/util.go", "package util\n\nfunc Add(a, b int) int { return a + b }\n");
    writeWorkspaceFile(temp.root, "pkg/util/util_test.go", "package util\n\nimport \"testing\"\n\nfunc TestAdd(t *testing.T) {}\n");
    writeWorkspaceFile(
      temp.root,
      "svc/svc.go",
      `package svc

import (
    "fmt"
    "example.com/app/pkg/util"
)

func Run() string { return fmt.Sprint(util.Add(1, 2)) }
`,
    );
    writeWorkspaceFile(temp.root, "svc/svc_test.go", "package svc\n\nimport \"testing\"\n\nfunc TestSvc(t *testing.T) {}\n");
    writeWorkspaceFile(temp.root, "svc/bad.go", "package svc\n\nimport \"example.com/app/missing\"\n");

    const utilTest = extractFileDependencies(temp.root, "pkg/util/util_test.go");
    assert.equal(utilTest.language, "go");
    assert.deepEqual(utilTest.dependencies, ["pkg/util/util.go"]);

    const svcTest = extractFileDependencies(temp.root, "svc/svc_test.go");
    assert.deepEqual(svcTest.dependencies, ["svc/bad.go", "svc/svc.go"]);
    assert.deepEqual(svcTest.gaps, []);

    const svc = extractFileDependencies(temp.root, "svc/svc.go");
    assert.deepEqual(svc.dependencies, ["pkg/util/util.go"]);
    assert.deepEqual(svc.gaps, []);

    const bad = extractFileDependencies(temp.root, "svc/bad.go");
    assert.ok(bad.gaps.some((gap) => gap.code === "unresolved-local-package"));
  });

  it("selects transitive package tests and builds go test package/name argv", (t) => {
    const temp = createTestWorkspace(t, "autotest-graph-go-sel-");
    writeWorkspaceFile(temp.root, "go.mod", "module example.com/app\n\ngo 1.22\n");
    writeWorkspaceFile(temp.root, "pkg/util/util.go", "package util\n\nfunc Add(a, b int) int { return a + b }\n");
    writeWorkspaceFile(
      temp.root,
      "pkg/util/util_test.go",
      `package util

import "testing"

func TestAdd(t *testing.T) {
    if Add(1, 2) != 3 { t.Fatal("bad") }
}
`,
    );
    writeWorkspaceFile(
      temp.root,
      "svc/svc.go",
      `package svc

import (
    "fmt"
    "example.com/app/pkg/util"
)

func Run() string { return fmt.Sprint(util.Add(1, 2)) }
`,
    );
    writeWorkspaceFile(
      temp.root,
      "svc/svc_test.go",
      `package svc

import "testing"

func TestSvc(t *testing.T) {
    if Run() != "3" { t.Fatal("bad") }
}
`,
    );
    const adapter = createGoAdapter();
    assert.equal(adapter.detect({ root: temp.root }).status, "available");
    const workspace = { id: "ws-go", root: temp.root };

    const report = unwrapStore(
      ensureTestMap(workspace, [adapter], { store: temp.store, now: () => 1_700_000_000_000 }),
      "ensure go map",
    );
    assert.equal(report.metadata.complete, true);

    const affected = unwrapStore(
      queryAffectedTests(workspace, ["pkg/util/util.go"], { store: temp.store }),
      "query go affected",
    );
    assert.equal(affected.wholeSuite, false);
    assert.deepEqual(
      affected.tests.map((test) => `${test.file}:${test.name}`).sort(),
      ["pkg/util/util_test.go:TestAdd", "svc/svc_test.go:TestSvc"],
    );

    const selection = selectTests(workspace, ["pkg/util/util.go"], { store: temp.store, adapters: [adapter] });
    assert.equal(selection.status, "selected");
    assert.equal(selection.adapterId, "go");
    assert.equal(selection.wholeSuite, false);
    assert.equal(selection.filtered, true);
    assert.deepEqual(selection.targets.map((target) => target.name).sort(), ["TestAdd", "TestSvc"]);
    assert.equal(selection.argvPlans?.length, 1);
    const plan = selection.argvPlans?.[0];
    assert.equal(plan?.command, "go");
    assert.ok(plan?.args.includes("test"));
    assert.ok(plan?.args.includes("./pkg/util"));
    assert.ok(plan?.args.includes("./svc"));
    assert.ok(plan?.args.includes("-run"));
  });

  it("scopes Go dynamic t.Run enumeration gaps to the file closure and keeps unrelated edits filtered", (t) => {
    const temp = createTestWorkspace(t, "autotest-graph-go-dynamic-");
    writeWorkspaceFile(temp.root, "go.mod", "module example.com/app\n\ngo 1.22\n");
    writeWorkspaceFile(temp.root, "pkg/dyn/dyn.go", "package dyn\n\nfunc Value() int { return 1 }\n");
    writeWorkspaceFile(
      temp.root,
      "pkg/dyn/dyn_test.go",
      `package dyn

import "testing"

func TestDynamic(t *testing.T) {
    name := "constant"
    t.Run("prefix-"+name, func(t *testing.T) {})
}
`,
    );
    writeWorkspaceFile(temp.root, "pkg/util/util.go", "package util\n\nfunc Add(a, b int) int { return a + b }\n");
    writeWorkspaceFile(
      temp.root,
      "pkg/util/util_test.go",
      `package util

import "testing"

func TestAdd(t *testing.T) {}
`,
    );
    writeWorkspaceFile(temp.root, "svc/svc.go", "package svc\n\nfunc Run() int { return 2 }\n");
    writeWorkspaceFile(
      temp.root,
      "svc/svc_test.go",
      `package svc

import "testing"

func TestSvc(t *testing.T) {}
`,
    );
    writeWorkspaceFile(temp.root, "tools/nope/main.go", "package main\n\nfunc main() {}\n");
    const adapter = createGoAdapter();
    const workspace = { id: "ws-go-dynamic", root: temp.root };
    const report = unwrapStore(
      ensureTestMap(workspace, [adapter], { store: temp.store, now: () => 1_700_000_000_000 }),
      "ensure dynamic go map",
    );
    assert.equal(report.metadata.complete, true);
    assert.ok(report.gaps.some((gap) => gap.code === "dynamic-subtest" && gap.file === "pkg/dyn/dyn_test.go"));
    assert.ok(!report.gaps.some((gap) => gap.code === "adapter-enumeration-incomplete"));

    const utilSelection = selectTests(workspace, ["pkg/util/util.go"], { store: temp.store, adapters: [adapter] });
    assert.equal(utilSelection.wholeSuite, false);
    assert.equal(utilSelection.filtered, true);
    assert.deepEqual(
      utilSelection.targets.map((target) => ({ name: target.name, uncertain: target.uncertain })).sort((left, right) => left.name.localeCompare(right.name)),
      [
        { name: "TestAdd", uncertain: false },
        { name: "TestDynamic", uncertain: true },
      ],
    );
    assert.ok(utilSelection.reasons.some((reason) => reason.code === "uncertain-closure"));
    assert.ok(!utilSelection.reasons.some((reason) => reason.code === "map-incomplete"));
    assert.ok(!utilSelection.reasons.some((reason) => reason.code === "enumerate-incomplete"));

    const svcSelection = selectTests(workspace, ["svc/svc.go"], { store: temp.store, adapters: [adapter] });
    assert.equal(svcSelection.wholeSuite, false);
    assert.equal(svcSelection.filtered, true);
    assert.deepEqual(
      svcSelection.targets.map((target) => ({ name: target.name, uncertain: target.uncertain })).sort((left, right) => left.name.localeCompare(right.name)),
      [
        { name: "TestDynamic", uncertain: true },
        { name: "TestSvc", uncertain: false },
      ],
    );

    const noMatch = selectTests(workspace, ["tools/nope/main.go"], { store: temp.store, adapters: [adapter] });
    assert.equal(noMatch.wholeSuite, true);
    assert.ok(noMatch.reasons.some((reason) => reason.code === "no-matched-tests"));
  });
});
