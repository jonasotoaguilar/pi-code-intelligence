import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  applyPatch,
  formatOracleMarkdown,
  loadMutationManifests,
  loadFixtureMatrix,
  type OracleMatrixReport,
} from "../../../benchmarks/autotest/harness.ts";

function makeScratch(t: { after(fn: () => void): void }): string {
  const dir = mkdtempSync(join(tmpdir(), "autotest-oracle-helper-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

describe("autotest oracle harness helpers", () => {
  it("loads a unique, frozen mutation corpus covering the six-framework matrix", () => {
    const fixtures = loadFixtureMatrix();
    assert.equal(fixtures.length, 6);
    assert.deepEqual(
      [...new Set(fixtures.map((fixture) => fixture.framework))].sort(),
      ["go", "jest", "node-test", "pytest", "rust", "vitest"],
    );
    assert.deepEqual(
      [...new Set(fixtures.map((fixture) => fixture.language))].sort(),
      ["go", "javascript", "python", "rust"],
    );
    const runnerKinds = new Map(fixtures.map((fixture) => [fixture.id, fixture.runnerKind]));
    assert.equal(runnerKinds.get("node"), "real");
    assert.equal(runnerKinds.get("go"), "real");
    assert.equal(runnerKinds.get("rust"), "real");
    assert.equal(runnerKinds.get("vitest"), "shim");
    assert.equal(runnerKinds.get("jest"), "shim");
    assert.equal(runnerKinds.get("pytest"), "shim");

    const manifests = loadMutationManifests();
    assert.equal(manifests.length, 6);
    const ids = manifests.flatMap((manifest) => manifest.cases.map((entry) => entry.id));
    assert.equal(new Set(ids).size, ids.length, "mutation case ids must be unique");
    assert.ok(ids.length >= 48, `expected at least 8 cases per fixture, got ${ids.length}`);
    for (const manifest of manifests) {
      assert.ok(manifest.fixture.length > 0);
      assert.ok(manifest.cases.length >= 8, `${manifest.fixture} has too few cases`);
      for (const entry of manifest.cases) {
        assert.ok(entry.changedFiles.length > 0, entry.id);
        assert.ok(entry.expected.selectionMode === "filtered" || entry.expected.selectionMode === "wholeSuite");
        assert.ok(Array.isArray(entry.patch), entry.id);
        if (entry.category !== "recycle") {
          assert.ok(entry.patch.length > 0, `${entry.id} must carry frozen patch ops`);
        }
        assert.ok(entry.expected.oracleFailing !== undefined, `${entry.id} must declare oracle expectations`);
      }
      const categories = new Set(manifest.cases.map((entry) => entry.category));
      for (const category of [
        "direct",
        "indirect",
        "test-edit",
        "config",
        "dynamic",
        "e2e",
        "no-match",
        "unsupported",
        "recycle",
      ]) {
        assert.ok(categories.has(category), `${manifest.fixture} misses category ${category}`);
      }
    }
  });

  it("applies frozen patch writes and unique replacements deterministically", (t) => {
    const dir = makeScratch(t);
    const touched = applyPatch(dir, [
      { op: "write", file: "nested/new.txt", content: "new\n" },
      { op: "write", file: "a.txt", content: "value = 3\n" },
      { op: "replace", file: "a.txt", from: "value = 3", to: "value = 4" },
    ]);
    assert.deepEqual(touched, ["a.txt", "nested/new.txt"]);
    assert.equal(readFileSync(join(dir, "a.txt"), "utf8"), "value = 4\n");
    assert.equal(readFileSync(join(dir, "nested/new.txt"), "utf8"), "new\n");

    assert.throws(
      () => applyPatch(dir, [{ op: "replace", file: "a.txt", from: "missing", to: "x" }]),
      /not found/,
    );
    applyPatch(dir, [{ op: "write", file: "dup.txt", content: "x x\n" }]);
    assert.throws(
      () => applyPatch(dir, [{ op: "replace", file: "dup.txt", from: "x", to: "y" }]),
      /not unique/,
    );
  });

  it("renders a deterministic markdown table from a report", () => {
    const report: OracleMatrixReport = {
      schemaVersion: 1,
      fixtures: [
        {
          id: "node",
          framework: "node-test",
          language: "javascript",
          runnerKind: "real",
          runner: "node --test",
          command: "node --test",
          description: "real node fixture",
        },
      ],
      cases: [
        {
          id: "node-direct",
          fixture: "node",
          framework: "node-test",
          language: "javascript",
          category: "direct",
          description: "direct mutation",
          changedFiles: ["src/math.mjs"],
          expectedSelectionMode: "filtered",
          selectionMode: "filtered",
          wholeSuite: false,
          filtered: true,
          selectedFiles: ["tests/unit/math.test.mjs"],
          reasonCodes: [],
          gapCodes: [],
          oracleTests: ["math adds direct"],
          oracleFailingTests: ["math adds direct"],
          oracleTestCount: 1,
          selectedTests: 1,
          executedTests: 1,
          testsSaved: 0,
          overSelection: 0,
          selectionLatencyMs: 1,
          escapedFailures: 0,
          escapedTestNames: [],
          recycleHits: 0,
          recycleMisses: 0,
          status: "pass",
          violations: [],
        },
      ],
      metrics: {
        totalCases: 1,
        passedCases: 1,
        failedCases: 0,
        totalOracleTests: 1,
        totalOracleFailingTests: 1,
        totalSelectedTests: 1,
        totalExecutedTests: 1,
        totalTestsSaved: 0,
        totalOverSelection: 0,
        totalEscapedFailures: 0,
        maxSelectionLatencyMs: 1,
        avgSelectionLatencyMs: 1,
        recycleHits: 0,
        recycleMisses: 0,
        frameworks: ["node-test"],
        languages: ["javascript"],
      },
      zeroEscapedFailures: true,
      violations: [],
    };
    const markdown = formatOracleMarkdown(report);
    assert.match(markdown, /node-direct/);
    assert.match(markdown, /zero escaped failures/i);
    assert.match(markdown, /node --test/);
  });
});
