import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildPerfReport,
  formatPerfMarkdown,
  resolveRepoFixtures,
  runBoundedPhase,
  summarizeSamples,
  summarizeSpawnOpportunity,
  validatePerfReportShape,
  type PerfBaselineReport,
  type RepoFixtureSpec,
} from "../../../benchmarks/autotest/perf-helpers.ts";

test("summarizeSamples computes nearest-rank p50/p95 and bounds over unsorted samples", () => {
  const summary = summarizeSamples([5, 1, 4, 2, 3]);
  assert.deepEqual(summary, { count: 5, min: 1, p50: 3, p95: 5, max: 5, mean: 3 });
  assert.deepEqual(summarizeSamples([]), { count: 0, min: 0, p50: 0, p95: 0, max: 0, mean: 0 });
  assert.deepEqual(summarizeSamples([7]), { count: 1, min: 7, p50: 7, p95: 7, max: 7, mean: 7 });
});

test("runBoundedPhase returns ok values and clears its timeout", async () => {
  const result = await runBoundedPhase("sample", async () => 42, { timeoutMs: 1_000 });
  assert.equal(result.status, "ok");
  assert.equal(result.label, "sample");
  assert.equal(result.status === "ok" ? result.value : undefined, 42);
  assert.equal(typeof result.elapsedMs, "number");
  assert.ok(result.elapsedMs >= 0);
});

test("runBoundedPhase reports timeout with label, budget and reason instead of hanging", async () => {
  let observedSignal: AbortSignal | undefined;
  const result = await runBoundedPhase(
    "slow-phase",
    async ({ signal }) => {
      observedSignal = signal;
      await new Promise<never>(() => undefined);
    },
    { timeoutMs: 20 },
  );
  assert.equal(result.status, "timeout");
  assert.equal(result.label, "slow-phase");
  assert.equal(result.timeoutMs, 20);
  assert.match(result.reason, /slow-phase.*20ms/);
  assert.equal(observedSignal?.aborted, true);
});

test("runBoundedPhase reports operation errors without throwing", async () => {
  const result = await runBoundedPhase("failing-phase", async () => {
    throw new Error("boom");
  }, { timeoutMs: 100 });
  assert.equal(result.status, "error");
  assert.equal(result.label, "failing-phase");
  assert.match(result.error, /boom/);
});

test("resolveRepoFixtures derives explicit skip reasons for absent cached and local repos", () => {
  const specs: readonly RepoFixtureSpec[] = [
    { id: "express", kind: "cached", cacheDirName: "github.com-expressjs-express", description: "cached express" },
    { id: "missing", kind: "cached", cacheDirName: "github.com-missing-repo", description: "cached missing" },
    { id: "self", kind: "local", description: "this repository copy" },
  ];
  const present = new Set(["/cache/github.com-expressjs-express", "/repo"]);
  const resolved = resolveRepoFixtures(specs, {
    cacheRoot: "/cache",
    selfRoot: "/repo",
    exists: (path) => present.has(path),
  });
  assert.deepEqual(
    resolved.fixtures.map((fixture) => ({ id: fixture.id, sourcePath: fixture.sourcePath, copy: fixture.copy })),
    [
      { id: "express", sourcePath: "/cache/github.com-expressjs-express", copy: true },
      { id: "self", sourcePath: "/repo", copy: true },
    ],
  );
  assert.equal(resolved.skipped.length, 1);
  assert.equal(resolved.skipped[0]?.repo, "missing");
  assert.match(resolved.skipped[0]?.reason ?? "", /github\.com-missing-repo.*absent/i);
});

test("resolveRepoFixtures reports an absent local source instead of silently dropping it", () => {
  const resolved = resolveRepoFixtures(
    [{ id: "self", kind: "local", description: "this repository copy" }],
    { cacheRoot: "/cache", selfRoot: "/missing/repo", exists: () => false },
  );
  assert.deepEqual(resolved.fixtures, []);
  assert.equal(resolved.skipped.length, 1);
  assert.equal(resolved.skipped[0]?.repo, "self");
  assert.match(resolved.skipped[0]?.reason ?? "", /local repository.*absent/i);
});

test("summarizeSpawnOpportunity separates status spawns from query spawns", () => {
  const opportunity = summarizeSpawnOpportunity([
    { command: "codegraph", args: ["status", "--json", "/repo"], durationMs: 30 },
    { command: "codegraph", args: ["query", "term", "-j", "-p", "/repo"], durationMs: 100 },
    { command: "codegraph", args: ["status", "--json", "/repo"], durationMs: 40 },
    { command: "codegraph", args: ["callers", "x", "-j", "-p", "/repo"], durationMs: 80 },
  ]);
  assert.deepEqual(opportunity, {
    totalSpawns: 4,
    totalMs: 250,
    statusSpawns: 2,
    statusMs: 70,
    querySpawns: 2,
    queryMs: 180,
    statusCacheSavedSpawns: 1,
    statusCacheSavedMs: 40,
  });
  assert.deepEqual(summarizeSpawnOpportunity([]), {
    totalSpawns: 0,
    totalMs: 0,
    statusSpawns: 0,
    statusMs: 0,
    querySpawns: 0,
    queryMs: 0,
    statusCacheSavedSpawns: 0,
    statusCacheSavedMs: 0,
  });
});

function minimalReport(): PerfBaselineReport {
  return buildPerfReport({
    mode: "quick",
    iterations: { incremental: 2, warmQuery: 3, hookSteady: 1 },
    environment: { node: "v22.0.0", platform: "linux", arch: "x64", codegraphAvailable: true },
    repos: [
      {
        id: "self",
        description: "this repository copy",
        status: "measured",
        skipReason: null,
        sourceFileCount: 10,
        map: {
          coldFull: { durationMs: 100, filesWalked: 10, filesHashed: 10, filesExtracted: 10, testsEnumerated: 4, rowsWritten: { files: 10, edges: 2, gaps: 0, tests: 4 } },
          incremental: summarizeSamples([10, 12]),
          queryAffected: summarizeSamples([1, 2]),
          selectTests: summarizeSamples([2, 3]),
          recycle: { status: "measured", snapshotReloadMs: summarizeSamples([3]), snapshotRows: { files: 10, edges: 2, gaps: 0, tests: 4 }, queryPlanMs: summarizeSamples([1]), note: "full snapshot reload" },
        },
        hook: {
          status: "measured",
          skipReason: null,
          adapterIds: ["node-test"],
          coldFirstEdit: { totalMs: 50, phases: { detectMs: 1, enumerateMs: 2, configFingerprintMs: 1, mapEnsureMs: 10, selectionQueryMs: 1, runnerMs: 20, parseMs: 1, storeWriteMs: 2, storeOtherMs: 1 }, outcome: "completed" },
          steadyEdit: { total: summarizeSamples([30, 31]), phases: { detectMs: 1, enumerateMs: 2, configFingerprintMs: 1, mapEnsureMs: 5, selectionQueryMs: 1, runnerMs: 15, parseMs: 1, storeWriteMs: 2, storeOtherMs: 1 }, outcome: "completed" },
          testFileEdit: { total: summarizeSamples([20, 21]), phases: { detectMs: 1, enumerateMs: 1, configFingerprintMs: 1, mapEnsureMs: 0, selectionQueryMs: 0, runnerMs: 15, parseMs: 1, storeWriteMs: 2, storeOtherMs: 0 }, outcome: "completed" },
          timeouts: [],
        },
        structural: {
          status: "measured",
          skipReason: null,
          indexInit: { status: "built", durationMs: 100, detail: "initialized" },
          statusSpawnMs: summarizeSamples([10]),
          searchMs: summarizeSamples([20]),
          relationshipsMs: summarizeSamples([25]),
          impactMs: summarizeSamples([22]),
          exploreLikeMs: summarizeSamples([80]),
          spawns: summarizeSpawnOpportunity([]),
          timeoutHits: 0,
        },
      },
    ],
    skippedRepos: [{ repo: "missing", reason: "cached repo missing is absent under the benchmark cache" }],
    oracle: { status: "loaded", source: "benchmarks/autotest/reports/oracle-matrix.json", totalCases: 54, passedCases: 54, failedCases: 0, zeroEscapedFailures: true, testsSaved: 72, selectionLatencyMaxMs: 6, selectionLatencyAvgMs: 2.6 },
    notes: ["quick mode"],
  });
}

test("buildPerfReport and validatePerfReportShape accept the baseline report contract", () => {
  const report = minimalReport();
  assert.equal(report.schemaVersion, 1);
  assert.equal(report.mode, "quick");
  assert.deepEqual(validatePerfReportShape(report), []);
  assert.equal(report.repos[0]?.map.coldFull.filesHashed, 10);
});

test("validatePerfReportShape reports concrete missing or malformed fields", () => {
  const report = minimalReport() as unknown as Record<string, unknown>;
  const broken = {
    ...report,
    mode: "turbo",
    repos: [
      {
        ...(report["repos"] as Array<Record<string, unknown>>)[0],
        skipReason: "",
      },
    ],
  };
  const violations = validatePerfReportShape(broken);
  assert.ok(violations.some((entry) => entry.includes("mode")));
  assert.ok(violations.some((entry) => entry.includes("skipReason")));
});

test("formatPerfMarkdown renders measured repos, skips and oracle summary deterministically", () => {
  const markdown = formatPerfMarkdown(minimalReport());
  assert.match(markdown, /^# Autotest real-repository timing baseline/);
  assert.match(markdown, /Mode: quick/);
  assert.match(markdown, /\| self \| measured \| 100\.00 \|/);
  assert.match(markdown, /missing: cached repo missing is absent under the benchmark cache/);
  assert.match(markdown, /Oracle: loaded/);
  assert.match(markdown, /54\/54/);
});
