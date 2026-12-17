import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { applyPatch } from "../../../benchmarks/autotest/harness.ts";
import {
  computeOverSelection,
  computeTestsSaved,
  formatRealReportMarkdown,
  loadRealMutationManifests,
  parseRealMutationManifest,
  summarizeParseErrors,
  summarizeRealReport,
  validateRealReportShape,
  type RealCaseReport,
  type RealRepoReport,
} from "../../../benchmarks/autotest/real-repos/helpers.ts";
import { createNodeTestAdapter } from "../../../lib/autotest/adapters/node.ts";
import { ensureTestMap } from "../../../lib/autotest/graph/map.ts";
import { openAutotestStore } from "../../../lib/autotest/store.ts";

function sampleCase(overrides: Partial<RealCaseReport> = {}): RealCaseReport {
  return {
    id: "sample-direct",
    repo: "sample",
    framework: "go",
    language: "go",
    category: "direct",
    description: "sample direct case",
    changedFiles: ["pkg/a.go"],
    expectedSelectionMode: "filtered",
    selectionMode: "filtered",
    wholeSuite: false,
    filtered: true,
    selectedFiles: ["pkg/a_test.go"],
    reasonCodes: [],
    gapCodes: [],
    oracleTestCount: 10,
    oracleFailingTests: ["TestA"],
    selectedTests: 2,
    executedTests: 2,
    testsSaved: 8,
    overSelection: 1,
    mapEnsureMode: "full",
    mapEnsureMs: 5,
    mapTestCount: 10,
    mapGapCount: 0,
    selectionLatencyMs: 0.5,
    oracleDurationMs: 1000,
    selectedDurationMs: 20,
    timeoutHits: 0,
    escapedFailures: 0,
    escapedTestNames: [],
    recycleHits: 0,
    recycleMisses: 0,
    parseErrors: [],
    parseErrorCount: 0,
    status: "pass",
    violations: [],
    ...overrides,
  };
}

function sampleReport(cases: readonly RealCaseReport[]): RealRepoReport {
  const metrics = summarizeRealReport(cases);
  return {
    schemaVersion: 1,
    repositories: [
      {
        repo: "sample",
        framework: "go",
        language: "go",
        runner: "go test -json",
        runnerKind: "real",
        sourcePath: "/tmp/sample",
        commit: "abc123",
        scope: "sample scope",
        scopeFilter: "none",
        manifestHashes: [{ path: "go.mod", sha256: "a".repeat(64) }],
        toolVersions: { go: "go version go1.27.5" },
        setupCommands: [{ label: "go mod download", command: "go mod download", exitCode: 0, durationMs: 10 }],
        depsCacheDir: "/tmp/cache",
        provisioned: true,
      },
    ],
    skippedRepositories: [],
    baselineOracle: [{ repo: "sample", testCount: 10, failingCount: 0, durationMs: 1000, digest: "b".repeat(64) }],
    cases,
    metrics,
    zeroEscapedFailures: metrics.totalEscapedFailures === 0,
    productFindings: [],
    limitations: ["bounded sample"],
    violations: [],
  };
}

describe("autotest real-repository harness helpers", () => {
  it("loads real-repo manifests with unique ids, frozen patches and required categories", () => {
    const manifests = loadRealMutationManifests();
    assert.deepEqual(
      manifests.map((manifest) => manifest.repo),
      ["cargo-litmus", "fastify", "ken"],
    );
    const ids = manifests.flatMap((manifest) => manifest.cases.map((entry) => entry.id));
    assert.equal(new Set(ids).size, ids.length);
    for (const manifest of manifests) {
      assert.equal(manifest.runnerKind, "real");
      assert.ok(manifest.scope.length > 0);
      const categories = new Set(manifest.cases.map((entry) => entry.category));
      for (const required of ["direct", "indirect", "test-edit", "config"]) {
        assert.ok(categories.has(required), `${manifest.repo} missing ${required}`);
      }
      assert.ok(
        categories.has("unsupported") || categories.has("no-match") || categories.has("dynamic"),
        `${manifest.repo} missing widening corpus category`,
      );
      for (const entry of manifest.cases) {
        assert.ok(entry.changedFiles.length > 0, entry.id);
        assert.ok(entry.patch.length > 0, entry.id);
        for (const op of entry.patch) {
          assert.ok(op.file.length > 0 && !op.file.startsWith("/") && !op.file.split("/").includes(".."));
          if (op.op === "replace") {
            assert.ok(op.from.length > 0 && op.from !== op.to, `${entry.id} replace must be a real change`);
          }
        }
      }
    }
    const recyclingRepos = manifests
      .filter((manifest) => manifest.cases.some((entry) => entry.category === "recycle"))
      .map((manifest) => manifest.repo);
    assert.deepEqual(recyclingRepos, ["fastify"]);
    const casesById = new Map(manifests.flatMap((manifest) => manifest.cases.map((entry) => [entry.id, entry] as const)));
    assert.equal(casesById.get("fastify-unsupported")?.expected.selectionMode, "wholeSuite");
    assert.equal(casesById.get("ken-direct")?.expected.selectionMode, "filtered");
    assert.equal(casesById.get("ken-no-match")?.expected.selectionMode, "wholeSuite");
    assert.equal(casesById.get("litmus-direct")?.expected.selectionMode, "filtered");
    assert.equal(casesById.get("litmus-config")?.expected.selectionMode, "wholeSuite");
  });

  it("rejects malformed manifests and unsafe patch files", () => {
    assert.throws(
      () =>
        parseRealMutationManifest(
          {
            repo: "x",
            framework: "f",
            language: "l",
            runner: "r",
            runnerKind: "shim",
            scope: "s",
            cases: [{ id: "a", category: "direct", description: "d", changedFiles: ["a"], expected: { selectionMode: "filtered" }, patch: [] }],
          },
          "bad.json",
        ),
      /runnerKind must be real/,
    );
    assert.throws(
      () =>
        parseRealMutationManifest(
          {
            repo: "x",
            framework: "f",
            language: "l",
            runner: "r",
            runnerKind: "real",
            scope: "s",
            cases: [],
          },
          "dup.json",
        ),
      /cases must be a non-empty array/,
    );
  });

  it("applies frozen exact-once patches through the shared patch helper", () => {
    const dir = mkdtempSync(join(tmpdir(), "autotest-real-repos-helper-"));
    try {
      writeFileSync(join(dir, "source.txt"), "value = 3\n", "utf8");
      applyPatch(dir, [{ op: "replace", file: "source.txt", from: "value = 3", to: "value = 4" }]);
      assert.equal(readFileSync(join(dir, "source.txt"), "utf8"), "value = 4\n");
      assert.throws(
        () => applyPatch(dir, [{ op: "replace", file: "source.txt", from: "value = 3", to: "value = 5" }]),
        /not found/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("computes saved/over-selection metrics and aggregates widen reasons", () => {
    assert.equal(computeTestsSaved(10, 4), 6);
    assert.equal(computeTestsSaved(4, 10), 0);
    assert.equal(computeOverSelection(3, 2), 1);
    assert.equal(computeOverSelection(1, 2), 0);
    const metrics = summarizeRealReport([
      sampleCase({ id: "a", reasonCodes: ["manifest-change", "lockfile-change"], testsSaved: 8, escapedFailures: 0 }),
      sampleCase({
        id: "b",
        category: "config",
        selectionMode: "wholeSuite",
        wholeSuite: true,
        filtered: false,
        reasonCodes: ["manifest-change"],
        oracleFailingTests: [],
        testsSaved: 0,
        overSelection: 10,
        escapedFailures: 0,
      }),
    ]);
    assert.equal(metrics.totalCases, 2);
    assert.equal(metrics.passedCases, 2);
    assert.equal(metrics.totalTestsSaved, 8);
    assert.equal(metrics.totalOverSelection, 11);
    assert.deepEqual(metrics.widenReasonCounts, { "lockfile-change": 1, "manifest-change": 2 });
    assert.deepEqual(metrics.repositories, ["sample"]);
  });

  it("validates report shape and renders deterministic markdown", () => {
    const report = sampleReport([sampleCase({ reasonCodes: ["uncertain-closure"] })]);
    assert.deepEqual(validateRealReportShape(report), []);
    const markdown = formatRealReportMarkdown(report);
    assert.match(markdown, /Zero escaped failures: yes/);
    assert.match(markdown, /\| sample \| sample-direct \| direct \| filtered \| 1 \| 2 \| 2 \| 8 \| 1 \| 0 \|/);
    assert.match(markdown, /uncertain-closure=1/);
    assert.equal(markdown, formatRealReportMarkdown(report));

    const broken = structuredClone(report) as unknown as { cases: Array<Record<string, unknown>>; schemaVersion: number };
    broken.schemaVersion = 2;
    broken.cases[0] = { ...(broken.cases[0] as Record<string, unknown>), selectionMode: "bogus" };
    const violations = validateRealReportShape(broken);
    assert.ok(violations.some((entry) => entry.includes("schemaVersion")));
    assert.ok(violations.some((entry) => entry.includes("selectionMode")));
  });

  it("caps and summarizes parse error details while keeping the total", () => {
    const errors = Array.from({ length: 25 }, (_, index) => `error ${String(index).padStart(2, "0")}`);
    const summarized = summarizeParseErrors([...errors, "error 00"], 5);
    assert.equal(summarized.total, 25);
    assert.equal(summarized.errors.length, 6);
    assert.deepEqual(summarized.errors.slice(0, 5), ["error 00", "error 01", "error 02", "error 03", "error 04"]);
    assert.equal(summarized.errors[5], "+20 more parse error(s) omitted");
    const small = summarizeParseErrors(["b", "a"], 5);
    assert.deepEqual(small, { total: 2, errors: ["a", "b"] });
  });

  it("resolves require('..') test files to fastify.js on a cached fastify copy when available", (t) => {
    const cacheRoot = join(
      process.env["HOME"] ?? "",
      ".cache",
      "pi-code-intelligence",
      "bench-repos",
      "github.com-fastify-fastify",
    );
    if (!existsSync(cacheRoot)) {
      t.skip("cached fastify source is not present");
      return;
    }
    const dir = mkdtempSync(join(tmpdir(), "autotest-fastify-cache-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const root = join(dir, "workspace");
    cpSync(cacheRoot, root, {
      recursive: true,
      filter: (sourcePath) => {
        const segments = sourcePath.split(/[\\/]/);
        return !segments.some((segment) => [".git", ".codegraph", "node_modules"].includes(segment));
      },
    });
    const opened = openAutotestStore({ databasePath: join(dir, "autotest.db") });
    assert.equal(opened.status, "opened");
    if (opened.status !== "opened") return;
    t.after(() => opened.store.close());
    const adapter = createNodeTestAdapter();
    const workspace = { id: "ws-fastify-cache", root };
    const report = ensureTestMap(workspace, [adapter], { store: opened.store, maxFiles: 20_000 });
    assert.equal(report.status, "found");
    if (report.status !== "found") return;
    const snapshot = opened.store.readTestMapSnapshot({ workspaceId: workspace.id });
    assert.equal(snapshot.status, "found");
    if (snapshot.status !== "found") return;
    const dependents = new Set(
      snapshot.value.edges.filter((edge) => edge.to === "fastify.js").map((edge) => edge.from),
    );
    assert.ok(dependents.has("test/hooks.test.js"));
    const rootRequireFiles = readdirSync(join(root, "test"), { recursive: true, encoding: "utf8" })
      .map((entry) => `test/${entry.replaceAll("\\", "/")}`)
      .filter((file) => /\.test\.[cm]?[jt]sx?$/.test(file))
      .filter((file) => /require\(\s*['"]\.\.['"]\s*\)/.test(readFileSync(join(root, file), "utf8")))
      .sort();
    assert.ok(rootRequireFiles.length >= 90, `expected many fastify require('..') tests, got ${String(rootRequireFiles.length)}`);
    const missing = rootRequireFiles.filter((file) => !dependents.has(file));
    assert.deepEqual(missing, []);
    assert.ok(
      !snapshot.value.gaps.some((gap) => gap.code === "unresolved-import" && gap.detail === ".."),
    );
  });
});
