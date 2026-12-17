import type { CellResult } from "./types.ts";

/**
 * Aggregate views of the T10 instrumentation counters. Both report and rollup use these helpers so
 * their per-arm sums cannot drift; when no cell carries the new optional fields they return
 * `undefined` and the serialized report/rollup keeps its previous shape.
 */

export interface TestCommandAggregate {
  readonly cellsWithTestCommands: number;
  readonly testCommandsTotal: number;
  readonly testCommandsFull: number;
  readonly testCommandsFiltered: number;
  readonly testCommandsUnknown: number;
  readonly testCommandTurns: number;
  readonly testCommandWallMs: number;
  readonly testCommandsAfterEdit: number;
  readonly testCommandsSameTurnAfterEdit: number;
  readonly repeatedTestCommands: number;
}

export interface AutoTestAggregate {
  readonly cellsWithAutoTest: number;
  readonly runsTotal: number;
  readonly runsBySource: Readonly<Record<"hook" | "bash" | "unknown", number>>;
  readonly hookRuns: number;
  readonly completeRuns: number;
  readonly filteredRuns: number;
  readonly hookCompleteRuns: number;
  readonly hookFilteredRuns: number;
  readonly recycledTests: number;
  readonly recycledRuns: number;
  readonly widenRuns: number;
  readonly widenReasons: Readonly<Record<string, number>>;
  readonly timeoutRuns: number;
  readonly timeoutReasons: Readonly<Record<string, number>>;
  readonly failureReasons: Readonly<Record<string, number>>;
  readonly selectedTests: number;
  readonly executedTests: number;
  readonly hookSelectedTests: number;
  readonly hookExecutedTests: number;
  readonly hookDurationSumMs: number;
  readonly hookDurationMaxMs: number;
  readonly hookDurationSamples: number;
  readonly summaries: {
    readonly total: number;
    readonly transitive: number;
    readonly testChanged: number;
    readonly passed: number;
    readonly failed: number;
    readonly recycledTests: number;
  };
}

function numeric(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function mergeReasons(target: Record<string, number>, source: Readonly<Record<string, number>>): void {
  for (const [key, value] of Object.entries(source)) {
    target[key] = (target[key] ?? 0) + numeric(value);
  }
}

export function aggregateTestCommands(cells: readonly CellResult[]): TestCommandAggregate | undefined {
  const relevant = cells.filter((cell) => cell.metrics.testCommandsTotal !== undefined);
  if (relevant.length === 0) return undefined;
  const sum = (pick: (cell: CellResult) => unknown): number =>
    relevant.reduce((total, cell) => total + numeric(pick(cell)), 0);
  return {
    cellsWithTestCommands: relevant.length,
    testCommandsTotal: sum((cell) => cell.metrics.testCommandsTotal),
    testCommandsFull: sum((cell) => cell.metrics.testCommandsFull),
    testCommandsFiltered: sum((cell) => cell.metrics.testCommandsFiltered),
    testCommandsUnknown: sum((cell) => cell.metrics.testCommandsUnknown),
    testCommandTurns: sum((cell) => cell.metrics.testCommandTurns),
    testCommandWallMs: sum((cell) => cell.metrics.testCommandWallMs),
    testCommandsAfterEdit: sum((cell) => cell.metrics.testCommandsAfterEdit),
    testCommandsSameTurnAfterEdit: sum((cell) => cell.metrics.testCommandsSameTurnAfterEdit),
    repeatedTestCommands: sum((cell) => cell.metrics.repeatedTestCommands),
  };
}

export function aggregateAutoTest(cells: readonly CellResult[]): AutoTestAggregate | undefined {
  const relevant = cells
    .map((cell) => cell.metrics.autoTest)
    .filter((value): value is NonNullable<typeof value> => value !== undefined);
  if (relevant.length === 0) return undefined;
  const runsBySource = { hook: 0, bash: 0, unknown: 0 };
  const widenReasons: Record<string, number> = {};
  const timeoutReasons: Record<string, number> = {};
  const failureReasons: Record<string, number> = {};
  const summaries = { total: 0, transitive: 0, testChanged: 0, passed: 0, failed: 0, recycledTests: 0 };
  let runsTotal = 0;
  let hookRuns = 0;
  let completeRuns = 0;
  let filteredRuns = 0;
  let hookCompleteRuns = 0;
  let hookFilteredRuns = 0;
  let recycledTests = 0;
  let recycledRuns = 0;
  let widenRuns = 0;
  let timeoutRuns = 0;
  let hookDurationSumMs = 0;
  let hookDurationMaxMs = 0;
  let hookDurationSamples = 0;
  for (const metrics of relevant) {
    runsTotal += metrics.runsTotal;
    runsBySource.hook += metrics.runsBySource.hook;
    runsBySource.bash += metrics.runsBySource.bash;
    runsBySource.unknown += metrics.runsBySource.unknown;
    hookRuns += metrics.hookRuns;
    completeRuns += metrics.completeRuns;
    filteredRuns += metrics.filteredRuns;
    hookCompleteRuns += metrics.hookCompleteRuns;
    hookFilteredRuns += metrics.hookFilteredRuns;
    recycledTests += metrics.recycledTests;
    recycledRuns += metrics.recycledRuns;
    widenRuns += metrics.widenRuns;
    timeoutRuns += metrics.timeoutRuns;
    mergeReasons(widenReasons, metrics.widenReasons);
    mergeReasons(timeoutReasons, metrics.timeoutReasons);
    mergeReasons(failureReasons, metrics.failureReasons);
    hookDurationSumMs += metrics.hookDurationSumMs;
    hookDurationMaxMs = Math.max(hookDurationMaxMs, metrics.hookDurationMaxMs);
    hookDurationSamples += metrics.hookDurationSamples;
    summaries.total += metrics.summaries.total;
    summaries.transitive += metrics.summaries.transitive;
    summaries.testChanged += metrics.summaries.testChanged;
    summaries.passed += metrics.summaries.passed;
    summaries.failed += metrics.summaries.failed;
    summaries.recycledTests += metrics.summaries.recycledTests;
  }
  const sum = (pick: (metrics: (typeof relevant)[number]) => number): number =>
    relevant.reduce((total, metrics) => total + pick(metrics), 0);
  return {
    cellsWithAutoTest: relevant.length,
    runsTotal,
    runsBySource,
    hookRuns,
    completeRuns,
    filteredRuns,
    hookCompleteRuns,
    hookFilteredRuns,
    recycledTests,
    recycledRuns,
    widenRuns,
    widenReasons,
    timeoutRuns,
    timeoutReasons,
    failureReasons,
    selectedTests: sum((metrics) => metrics.selectedTests),
    executedTests: sum((metrics) => metrics.executedTests),
    hookSelectedTests: sum((metrics) => metrics.hookSelectedTests),
    hookExecutedTests: sum((metrics) => metrics.hookExecutedTests),
    hookDurationSumMs,
    hookDurationMaxMs,
    hookDurationSamples,
    summaries,
  };
}
