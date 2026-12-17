import { performance } from "node:perf_hooks";
import { join } from "node:path";

/**
 * Pure helpers for the real-repository timing baseline (`perf.ts`).
 *
 * Everything here is deterministic and side-effect free except `runBoundedPhase`, which only
 * owns a timer and an AbortSignal. Tests cover sample aggregation, bounded phases, fixture
 * skip reasons and the committed report shape.
 */

export interface SampleSummary {
  readonly count: number;
  readonly min: number;
  readonly p50: number;
  readonly p95: number;
  readonly max: number;
  readonly mean: number;
}

/** Nearest-rank percentiles over unsorted samples; empty input summarizes to zeros. */
export function summarizeSamples(samples: readonly number[]): SampleSummary {
  if (samples.length === 0) {
    return { count: 0, min: 0, p50: 0, p95: 0, max: 0, mean: 0 };
  }
  const sorted = [...samples].sort((left, right) => left - right);
  const percentile = (fraction: number): number => {
    const rank = Math.ceil(fraction * sorted.length);
    const index = Math.min(sorted.length - 1, Math.max(0, rank - 1));
    return sorted[index] as number;
  };
  const total = sorted.reduce((sum, value) => sum + value, 0);
  return {
    count: sorted.length,
    min: sorted[0] as number,
    p50: percentile(0.5),
    p95: percentile(0.95),
    max: sorted[sorted.length - 1] as number,
    mean: total / sorted.length,
  };
}

export type BoundedPhaseResult<T> =
  | { readonly status: "ok"; readonly label: string; readonly value: T; readonly elapsedMs: number }
  | {
      readonly status: "timeout";
      readonly label: string;
      readonly timeoutMs: number;
      readonly elapsedMs: number;
      readonly reason: string;
    }
  | { readonly status: "error"; readonly label: string; readonly elapsedMs: number; readonly error: string };

export interface BoundedPhaseOptions {
  readonly timeoutMs: number;
  readonly now?: () => number;
}

/**
 * Runs an async phase under a wall-clock budget. Never throws and never leaves the
 * caller waiting past the budget: timeout aborts the signal and resolves with a
 * structured timeout result.
 */
export async function runBoundedPhase<T>(
  label: string,
  operation: (context: { readonly signal: AbortSignal; readonly timeoutMs: number }) => Promise<T> | T,
  options: BoundedPhaseOptions,
): Promise<BoundedPhaseResult<T>> {
  const now = options.now ?? (() => performance.now());
  const startedAt = now();
  const timeoutMs = Math.max(1, Math.floor(options.timeoutMs));
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let settled = false;

  const operationPromise = Promise.resolve()
    .then(() => operation({ signal: controller.signal, timeoutMs }))
    .then(
      (value): BoundedPhaseResult<T> => ({
        status: "ok",
        label,
        value,
        elapsedMs: Math.max(0, now() - startedAt),
      }),
      (error: unknown): BoundedPhaseResult<T> => ({
        status: "error",
        label,
        elapsedMs: Math.max(0, now() - startedAt),
        error: error instanceof Error ? error.message : String(error),
      }),
    );

  const timeoutPromise = new Promise<BoundedPhaseResult<T>>((resolve) => {
    timer = setTimeout(() => {
      if (settled) return;
      controller.abort();
      resolve({
        status: "timeout",
        label,
        timeoutMs,
        elapsedMs: Math.max(0, now() - startedAt),
        reason: `${label} exceeded the ${timeoutMs}ms budget`,
      });
    }, timeoutMs);
  });

  const winner = await Promise.race([operationPromise, timeoutPromise]);
  settled = true;
  if (timer !== undefined) clearTimeout(timer);
  return winner;
}

export interface RepoFixtureSpec {
  readonly id: string;
  readonly kind: "cached" | "local";
  readonly cacheDirName?: string;
  readonly description: string;
}

export interface ResolvedRepoFixture {
  readonly id: string;
  readonly kind: "cached" | "local";
  readonly description: string;
  readonly sourcePath: string;
  readonly copy: true;
}

export interface SkippedRepoFixture {
  readonly repo: string;
  readonly reason: string;
}

export interface RepoFixtureResolution {
  readonly fixtures: readonly ResolvedRepoFixture[];
  readonly skipped: readonly SkippedRepoFixture[];
}

export interface RepoFixtureResolveOptions {
  readonly cacheRoot: string;
  readonly selfRoot: string;
  readonly exists: (path: string) => boolean;
}

/**
 * Maps declared repository fixtures to temp-copy sources. Cached repos never fail the run:
 * an absent cache entry becomes an explicit skip reason. The local repo is copied too, so no
 * phase can modify the working tree.
 */
export function resolveRepoFixtures(
  specs: readonly RepoFixtureSpec[],
  options: RepoFixtureResolveOptions,
): RepoFixtureResolution {
  const fixtures: ResolvedRepoFixture[] = [];
  const skipped: SkippedRepoFixture[] = [];
  for (const spec of specs) {
    if (spec.kind === "local") {
      if (!options.exists(options.selfRoot)) {
        skipped.push({
          repo: spec.id,
          reason: `local repository source ${options.selfRoot} is absent`,
        });
        continue;
      }
      fixtures.push({
        id: spec.id,
        kind: spec.kind,
        description: spec.description,
        sourcePath: options.selfRoot,
        copy: true,
      });
      continue;
    }
    const cacheDirName = spec.cacheDirName ?? spec.id;
    const sourcePath = join(options.cacheRoot, cacheDirName);
    if (!options.exists(sourcePath)) {
      skipped.push({
        repo: spec.id,
        reason: `cached repo ${cacheDirName} is absent under the benchmark cache`,
      });
      continue;
    }
    fixtures.push({
      id: spec.id,
      kind: spec.kind,
      description: spec.description,
      sourcePath,
      copy: true,
    });
  }
  return { fixtures, skipped };
}

export interface SpawnRecord {
  readonly command: string;
  readonly args: readonly string[];
  readonly durationMs: number;
}

export interface SpawnOpportunitySummary {
  readonly totalSpawns: number;
  readonly totalMs: number;
  readonly statusSpawns: number;
  readonly statusMs: number;
  readonly querySpawns: number;
  readonly queryMs: number;
  readonly statusCacheSavedSpawns: number;
  readonly statusCacheSavedMs: number;
}

/**
 * Splits observed CodeGraph CLI spawns into `status --json` probes and real queries and
 * estimates what a status cache could avoid: every probe after the first. This is a
 * measurement-based opportunity estimate, not a provider change.
 */
export function summarizeSpawnOpportunity(spawns: readonly SpawnRecord[]): SpawnOpportunitySummary {
  let totalMs = 0;
  let statusSpawns = 0;
  let statusMs = 0;
  let firstStatusMs: number | undefined;
  for (const spawn of spawns) {
    const duration = Math.max(0, spawn.durationMs);
    totalMs += duration;
    if (spawn.args[0] === "status") {
      statusSpawns += 1;
      statusMs += duration;
      if (firstStatusMs === undefined) firstStatusMs = duration;
    }
  }
  const querySpawns = spawns.length - statusSpawns;
  return {
    totalSpawns: spawns.length,
    totalMs,
    statusSpawns,
    statusMs,
    querySpawns,
    queryMs: totalMs - statusMs,
    statusCacheSavedSpawns: statusSpawns > 0 ? statusSpawns - 1 : 0,
    statusCacheSavedMs: statusSpawns > 0 && firstStatusMs !== undefined ? statusMs - firstStatusMs : 0,
  };
}

export interface PhaseTotals {
  readonly detectMs: number;
  readonly enumerateMs: number;
  readonly configFingerprintMs: number;
  readonly mapEnsureMs: number;
  readonly selectionQueryMs: number;
  readonly runnerMs: number;
  readonly parseMs: number;
  readonly storeWriteMs: number;
  readonly storeOtherMs: number;
}

export interface HookSampleScenario {
  readonly total: SampleSummary;
  readonly phases: PhaseTotals;
  readonly outcome: string;
}

export interface HookScenario {
  readonly totalMs: number;
  readonly phases: PhaseTotals;
  readonly outcome: string;
}

export interface MapRows {
  readonly files: number;
  readonly edges: number;
  readonly gaps: number;
  readonly tests: number;
}

export interface GapState {
  readonly total: number;
  readonly global: number;
  readonly local: number;
  readonly uncertainTests: number;
  readonly complete: boolean;
}

export interface RecycleReport {
  readonly status: string;
  readonly snapshotReloadMs: SampleSummary;
  readonly snapshotRows: MapRows;
  readonly queryPlanMs: SampleSummary;
  readonly targetedReadMs?: SampleSummary;
  readonly note: string;
}

export interface MapReport {
  readonly coldFull: {
    readonly durationMs: number;
    readonly filesWalked: number;
    readonly filesHashed: number;
    readonly filesExtracted: number;
    readonly testsEnumerated: number;
    readonly rowsWritten: MapRows;
  };
  readonly incremental: SampleSummary;
  readonly queryAffected: SampleSummary;
  readonly selectTests: SampleSummary;
  readonly recycle: RecycleReport;
  readonly gapState?: GapState;
  readonly incrementalMode?: string;
  readonly incrementalRows?: MapRows;
}

export interface HookReport {
  readonly status: "measured" | "skipped";
  readonly skipReason: string | null;
  readonly adapterIds: readonly string[];
  readonly coldFirstEdit: HookScenario;
  readonly steadyEdit: HookSampleScenario;
  readonly testFileEdit: HookSampleScenario;
  readonly timeouts: readonly string[];
}

export interface StructuralReport {
  readonly status: "measured" | "skipped";
  readonly skipReason: string | null;
  readonly indexInit: { readonly status: string; readonly durationMs: number; readonly detail: string };
  readonly statusSpawnMs: SampleSummary;
  readonly searchMs: SampleSummary;
  readonly relationshipsMs: SampleSummary;
  readonly impactMs: SampleSummary;
  readonly exploreLikeMs: SampleSummary;
  readonly spawns: SpawnOpportunitySummary;
  readonly timeoutHits: number;
}

export interface RepoPerfReport {
  readonly id: string;
  readonly description: string;
  readonly status: "measured" | "skipped";
  readonly skipReason: string | null;
  readonly sourceFileCount: number;
  readonly map: MapReport;
  readonly hook: HookReport;
  readonly structural: StructuralReport;
}

export interface OracleReportSummary {
  readonly status: string;
  readonly source: string;
  readonly totalCases: number;
  readonly passedCases: number;
  readonly failedCases: number;
  readonly zeroEscapedFailures: boolean;
  readonly testsSaved: number;
  readonly selectionLatencyMaxMs: number;
  readonly selectionLatencyAvgMs: number;
}

export interface PerfBaselineReport {
  readonly schemaVersion: number;
  readonly mode: "quick" | "full";
  readonly iterations: {
    readonly incremental: number;
    readonly warmQuery: number;
    readonly hookSteady: number;
  };
  readonly environment: {
    readonly node: string;
    readonly platform: string;
    readonly arch: string;
    readonly codegraphAvailable: boolean;
  };
  readonly repos: readonly RepoPerfReport[];
  readonly skippedRepos: readonly SkippedRepoFixture[];
  readonly oracle: OracleReportSummary;
  readonly notes: readonly string[];
}

export type PerfBaselineReportInput = Omit<PerfBaselineReport, "schemaVersion">;

export function buildPerfReport(input: PerfBaselineReportInput): PerfBaselineReport {
  return { schemaVersion: 1, ...input };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function validatePerfReportShape(input: unknown): string[] {
  const violations: string[] = [];
  if (!isRecord(input)) return ["report must be an object"];
  if (input["schemaVersion"] !== 1) violations.push("schemaVersion must be 1");
  if (input["mode"] !== "quick" && input["mode"] !== "full") violations.push("mode must be quick or full");
  const iterations = input["iterations"];
  if (!isRecord(iterations)) {
    violations.push("iterations must be an object");
  } else {
    for (const key of ["incremental", "warmQuery", "hookSteady"]) {
      if (!isNumber(iterations[key]) || (iterations[key] as number) < 1) {
        violations.push(`iterations.${key} must be a positive number`);
      }
    }
  }
  const environment = input["environment"];
  if (!isRecord(environment)) {
    violations.push("environment must be an object");
  } else {
    for (const key of ["node", "platform", "arch"]) {
      if (!isNonEmptyString(environment[key])) violations.push(`environment.${key} must be a non-empty string`);
    }
    if (typeof environment["codegraphAvailable"] !== "boolean") {
      violations.push("environment.codegraphAvailable must be a boolean");
    }
  }
  const repos = input["repos"];
  if (!Array.isArray(repos)) {
    violations.push("repos must be an array");
  } else {
    for (const [index, repo] of repos.entries()) {
      const prefix = `repos[${String(index)}]`;
      if (!isRecord(repo)) {
        violations.push(`${prefix} must be an object`);
        continue;
      }
      if (!isNonEmptyString(repo["id"])) violations.push(`${prefix}.id must be a non-empty string`);
      if (!isNonEmptyString(repo["description"])) violations.push(`${prefix}.description must be a non-empty string`);
      if (repo["status"] !== "measured" && repo["status"] !== "skipped") {
        violations.push(`${prefix}.status must be measured or skipped`);
      }
      const skipReason = repo["skipReason"];
      if (skipReason !== null && !isNonEmptyString(skipReason)) {
        violations.push(`${prefix}.skipReason must be null or a non-empty string`);
      }
      if (!isNumber(repo["sourceFileCount"]) || (repo["sourceFileCount"] as number) < 0) {
        violations.push(`${prefix}.sourceFileCount must be a non-negative number`);
      }
      if (repo["status"] === "skipped") {
        if (!isNonEmptyString(skipReason)) violations.push(`${prefix}.skipReason must explain the skip`);
        continue;
      }
      const map = repo["map"];
      if (!isRecord(map)) {
        violations.push(`${prefix}.map must be an object`);
      } else {
        const cold = map["coldFull"];
        if (!isRecord(cold) || !isNumber(cold["durationMs"])) {
          violations.push(`${prefix}.map.coldFull.durationMs must be a number`);
        }
        for (const key of ["incremental", "queryAffected", "selectTests"]) {
          if (!isRecord(map[key]) || !isNumber((map[key] as Record<string, unknown>)["p50"])) {
            violations.push(`${prefix}.map.${key} must include numeric p50`);
          }
        }
        if (!isRecord(map["recycle"])) violations.push(`${prefix}.map.recycle must be an object`);
      }
      const hook = repo["hook"];
      if (!isRecord(hook)) {
        violations.push(`${prefix}.hook must be an object`);
      } else {
        if (hook["status"] !== "measured" && hook["status"] !== "skipped") {
          violations.push(`${prefix}.hook.status must be measured or skipped`);
        }
        if (!Array.isArray(hook["timeouts"])) violations.push(`${prefix}.hook.timeouts must be an array`);
      }
      const structural = repo["structural"];
      if (!isRecord(structural)) {
        violations.push(`${prefix}.structural must be an object`);
      } else if (structural["status"] !== "measured" && structural["status"] !== "skipped") {
        violations.push(`${prefix}.structural.status must be measured or skipped`);
      }
    }
  }
  const skippedRepos = input["skippedRepos"];
  if (!Array.isArray(skippedRepos)) {
    violations.push("skippedRepos must be an array");
  } else {
    for (const [index, entry] of skippedRepos.entries()) {
      if (!isRecord(entry) || !isNonEmptyString(entry["repo"]) || !isNonEmptyString(entry["reason"])) {
        violations.push(`skippedRepos[${String(index)}] must include repo and reason`);
      }
    }
  }
  const oracle = input["oracle"];
  if (!isRecord(oracle)) {
    violations.push("oracle must be an object");
  } else {
    if (!isNonEmptyString(oracle["status"])) violations.push("oracle.status must be a non-empty string");
    if (!isNonEmptyString(oracle["source"])) violations.push("oracle.source must be a non-empty string");
  }
  const notes = input["notes"];
  if (!Array.isArray(notes) || !notes.every((note) => typeof note === "string")) {
    violations.push("notes must be a string array");
  }
  return violations;
}

function ms(summary: SampleSummary): string {
  return summary.count === 0 ? "n/a" : `${summary.p50.toFixed(2)} (p95 ${summary.p95.toFixed(2)}, n=${String(summary.count)})`;
}

function singleMs(value: number): string {
  return value.toFixed(2);
}

function mdCell(value: string): string {
  return value.replaceAll("|", "\\|").replaceAll("\n", " ");
}

export function formatPerfMarkdown(report: PerfBaselineReport): string {
  const lines: string[] = [];
  lines.push("# Autotest real-repository timing baseline");
  lines.push("");
  lines.push("Generated by `npm run autotest:perf` on temp copies of cached/repository sources.");
  lines.push("");
  lines.push(`- Mode: ${report.mode}`);
  lines.push(
    `- Iterations: incremental=${String(report.iterations.incremental)}, warm query/select=${String(report.iterations.warmQuery)}, steady hook=${String(report.iterations.hookSteady)}`,
  );
  lines.push(
    `- Environment: node ${report.environment.node}, ${report.environment.platform}/${report.environment.arch}, codegraph ${report.environment.codegraphAvailable ? "available" : "unavailable"}`,
  );
  lines.push(
    `- Oracle: ${report.oracle.status} (${String(report.oracle.passedCases)}/${String(report.oracle.totalCases)} cases, under ${report.oracle.source}; ${report.oracle.zeroEscapedFailures ? "zero escaped failures" : "escaped failures present"}; selection max ${report.oracle.selectionLatencyMaxMs.toFixed(2)} ms, avg ${report.oracle.selectionLatencyAvgMs.toFixed(2)} ms)`,
  );
  if (report.skippedRepos.length === 0) {
    lines.push("- Skipped repositories: none");
  } else {
    lines.push(`- Skipped repositories: ${report.skippedRepos.map((entry) => `${entry.repo} (${entry.reason})`).join("; ")}`);
  }
  lines.push("");
  lines.push("## Summary");
  lines.push("");
  lines.push(
    "| Repo | Status | Cold map ms | Inc p50 ms | Warm affected p50 ms | Warm select p50 ms | Hook cold first edit ms | Hook steady p50 ms | Hook test-edit p50 ms |",
  );
  lines.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const repo of report.repos) {
    lines.push(
      `| ${repo.id} | ${repo.status} | ${singleMs(repo.map.coldFull.durationMs)} | ${repo.map.incremental.p50.toFixed(2)} | ${repo.map.queryAffected.p50.toFixed(2)} | ${repo.map.selectTests.p50.toFixed(2)} | ${singleMs(repo.hook.coldFirstEdit.totalMs)} | ${repo.hook.steadyEdit.total.p50.toFixed(2)} | ${repo.hook.testFileEdit.total.p50.toFixed(2)} |`,
    );
  }
  lines.push("");
  lines.push("## Map and selection details");
  lines.push("");
  lines.push(
    "| Repo | Files | Walked | Hashed | Extracted | Tests | Rows written (files/edges/gaps/tests) | Incremental | Affected query | selectTests | Gaps (total/global/local/uncertain) | Complete | Incremental mode |",
  );
  lines.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const repo of report.repos) {
    const cold = repo.map.coldFull;
    const rows = cold.rowsWritten;
    const gapState = repo.map.gapState;
    const gapCell =
      gapState === undefined
        ? "-"
        : `${String(gapState.total)}/${String(gapState.global)}/${String(gapState.local)}/${String(gapState.uncertainTests)}`;
    const completeCell = gapState === undefined ? "-" : gapState.complete ? "yes" : "no";
    lines.push(
      `| ${repo.id} | ${String(repo.sourceFileCount)} | ${String(cold.filesWalked)} | ${String(cold.filesHashed)} | ${String(cold.filesExtracted)} | ${String(cold.testsEnumerated)} | ${String(rows.files)}/${String(rows.edges)}/${String(rows.gaps)}/${String(rows.tests)} | ${ms(repo.map.incremental)} | ${ms(repo.map.queryAffected)} | ${ms(repo.map.selectTests)} | ${gapCell} | ${completeCell} | ${mdCell(repo.map.incrementalMode ?? "-")} |`,
    );
  }
  lines.push("");
  lines.push("## Hook phase breakdown");
  lines.push("");
  lines.push(
    "| Repo | Scenario | Outcome | Total ms | Detect | Enumerate | Config fp | Map ensure | Selection query | Runner | Parse | Store writes | Store other |",
  );
  lines.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const repo of report.repos) {
    if (repo.hook.status === "skipped") {
      lines.push(`| ${repo.id} | skipped | ${mdCell(repo.hook.skipReason ?? "unknown")} | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 |`);
      continue;
    }
    const scenarios: Array<{ name: string; totalMs: number; outcome: string; phases: PhaseTotals }> = [
      {
        name: "cold-first-edit",
        totalMs: repo.hook.coldFirstEdit.totalMs,
        outcome: repo.hook.coldFirstEdit.outcome,
        phases: repo.hook.coldFirstEdit.phases,
      },
      {
        name: "steady-edit-p50",
        totalMs: repo.hook.steadyEdit.total.p50,
        outcome: repo.hook.steadyEdit.outcome,
        phases: repo.hook.steadyEdit.phases,
      },
      {
        name: "test-file-edit-p50",
        totalMs: repo.hook.testFileEdit.total.p50,
        outcome: repo.hook.testFileEdit.outcome,
        phases: repo.hook.testFileEdit.phases,
      },
    ];
    for (const scenario of scenarios) {
      const phases = scenario.phases;
      lines.push(
        `| ${repo.id} | ${scenario.name} | ${mdCell(scenario.outcome)} | ${singleMs(scenario.totalMs)} | ${singleMs(phases.detectMs)} | ${singleMs(phases.enumerateMs)} | ${singleMs(phases.configFingerprintMs)} | ${singleMs(phases.mapEnsureMs)} | ${singleMs(phases.selectionQueryMs)} | ${singleMs(phases.runnerMs)} | ${singleMs(phases.parseMs)} | ${singleMs(phases.storeWriteMs)} | ${singleMs(phases.storeOtherMs)} |`,
      );
    }
  }
  lines.push("");
  lines.push("## Recycle path");
  lines.push("");
  lines.push("| Repo | Status | Snapshot reload p50 ms | Targeted read p50 ms | Snapshot rows (files/edges/gaps/tests) | Query plan p50 ms | Note |");
  lines.push("| --- | --- | --- | --- | --- | --- | --- |");
  for (const repo of report.repos) {
    const recycle = repo.map.recycle;
    const targeted = recycle.targetedReadMs === undefined ? "-" : recycle.targetedReadMs.p50.toFixed(2);
    lines.push(
      `| ${repo.id} | ${recycle.status} | ${recycle.snapshotReloadMs.p50.toFixed(2)} | ${targeted} | ${String(recycle.snapshotRows.files)}/${String(recycle.snapshotRows.edges)}/${String(recycle.snapshotRows.gaps)}/${String(recycle.snapshotRows.tests)} | ${recycle.queryPlanMs.p50.toFixed(2)} | ${mdCell(recycle.note)} |`,
    );
  }
  lines.push("");
  lines.push("## Structural CLI (codegraph provider)");
  lines.push("");
  lines.push(
    "| Repo | Status | Init | Open/status p50 ms | Search p50 ms | Relationships p50 ms | Impact p50 ms | Explore-like p50 ms | Spawns | Status spawns | Status-cache saved spawns/ms | Query spawns | Timeouts |",
  );
  lines.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const repo of report.repos) {
    const structural = repo.structural;
    lines.push(
      `| ${repo.id} | ${structural.status} | ${structural.indexInit.status} (${singleMs(structural.indexInit.durationMs)} ms) | ${ms(structural.statusSpawnMs)} | ${ms(structural.searchMs)} | ${ms(structural.relationshipsMs)} | ${ms(structural.impactMs)} | ${ms(structural.exploreLikeMs)} | ${String(structural.spawns.totalSpawns)} | ${String(structural.spawns.statusSpawns)} | ${String(structural.spawns.statusCacheSavedSpawns)}/${structural.spawns.statusCacheSavedMs.toFixed(2)} | ${String(structural.spawns.querySpawns)} | ${String(structural.timeoutHits)} |`,
    );
  }
  lines.push("");
  if (report.skippedRepos.length > 0) {
    lines.push("## Skipped repositories");
    lines.push("");
    for (const skipped of report.skippedRepos) lines.push(`- ${skipped.repo}: ${skipped.reason}`);
    lines.push("");
  }
  if (report.notes.length > 0) {
    lines.push("## Notes");
    lines.push("");
    for (const note of report.notes) lines.push(`- ${note}`);
    lines.push("");
  }
  return lines.join("\n");
}
