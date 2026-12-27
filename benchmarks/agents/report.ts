import {
  aggregateAutoTest,
  aggregateTestCommands,
  type AutoTestAggregate,
  type TestCommandAggregate,
} from "./aggregates.ts";
import { aggregateTokenSplit, aggregateTokensIO, tokenSplitForCell, tokensIoForCell } from "./metrics.ts";
import { DEFAULT_RUN_SEED } from "./types.ts";
import type { ArmId, CellOutcome, CellResult, TaskFront, TaskTier } from "./types.ts";

/**
 * Arm-aware paired report for one run (BENCHMARKS §5–§6.2).
 *
 * The tier rollup sums; this report compares. Outcomes stay in their own buckets instead of one
 * `failed` count, distributions are restricted to verified-pass cells, and arm differences use only
 * pairs sharing `(taskId, repetition)`. Incomplete pairs are discarded and counted. The paired
 * pass/not-pass table carries an exact two-sided McNemar p-value, and every metric difference gets a
 * 95% percentile interval from a task-clustered bootstrap whose PRNG (`mulberry32`) and seed are
 * recorded so the same cells always produce the same report.
 */

/** The deterministic bootstrap seed; `RunPlan.seed` defaults to it. */
export const REPORT_BOOTSTRAP_SEED = DEFAULT_RUN_SEED;
export const REPORT_BOOTSTRAP_RESAMPLES = 2_000;
export const REPORT_PRNG = "mulberry32";
export const REPORT_SCHEMA_VERSION = 1;

export const CELL_OUTCOMES: readonly CellOutcome[] = [
  "verified-pass",
  "verified-fail",
  "turn-limit",
  "wall-clock-limit",
  "inactivity-timeout",
  "aborted",
  "error",
];

export type OutcomeCounts = Readonly<Record<CellOutcome, number>>;

export interface Distribution {
  readonly median: number;
  readonly p95: number;
}

export interface PassStats {
  /** Number of verified-pass cells these distributions describe. */
  readonly count: number;
  readonly turns: Distribution;
  readonly tokens: Distribution;
  readonly costUsd: Distribution;
  readonly wallTimeMs: Distribution;
}

/**
 * Pass-cell distributions of the derived token split (see `TokenSplit`): headline
 * `input + output` (`input` is uncached input; `reasoning` is inside `output`, never added
 * again), cache tokens separate, hit ratio per cell. Each distribution is null when no pass
 * cell reported usage — unknown is never 0. Sibling of `passStats`, whose `tokens.total`
 * keeps its legacy meaning.
 */
export interface TokenSplitDistributions {
  readonly inputOutputTokens: Distribution | null;
  /**
   * Strict GXP §8 metric (input + output per complete request, cache excluded), sibling of
   * `inputOutputTokens`: that legacy field zero-defaults reported usage, this one never
   * rebuilds input from total and is null/partial per the cell's completeness counts.
   */
  readonly tokensIO: Distribution | null;
  readonly cacheRead: Distribution | null;
  readonly cacheWrite: Distribution | null;
  readonly cacheHitRatio: Distribution | null;
}

export interface ArmTaskSummary {
  readonly armId: ArmId;
  readonly taskId: string;
  /** True for a known-hard floor task; those cells also appear in the separate `floor` bucket. */
  readonly floor: boolean;
  readonly cells: number;
  readonly outcomes: OutcomeCounts;
  readonly passStats: PassStats;
  readonly tokenSplit: TokenSplitDistributions;
}

export interface ArmTierFrontSummary {
  readonly armId: ArmId;
  readonly key: string;
  readonly tier: TaskTier | "unclassified";
  readonly front: TaskFront | "unclassified";
  readonly cells: number;
  readonly outcomes: OutcomeCounts;
  readonly passStats: PassStats;
  readonly tokenSplit: TokenSplitDistributions;
}

export interface PartialScoreSummary {
  /** Cells in this arm that carried a numeric partialScore. */
  readonly cells: number;
  /** Median partialScore over those cells; null when none carried one. */
  readonly medianAll: number | null;
  /** Non-passing cells in this arm that carried a partialScore. */
  readonly failures: number;
  /** Median partialScore over those failures; null when none carried one. */
  readonly medianFailures: number | null;
}

export interface ArmSummary {
  readonly armId: ArmId;
  readonly cells: number;
  readonly outcomes: OutcomeCounts;
  readonly verifiedSuccesses: number;
  /** Sum of every attempt's cost, failures included (BENCHMARKS §5). */
  readonly totalCostUsd: number;
  /** Total cost over verified successes; null when there are zero successes. */
  readonly costPerVerifiedSuccessUsd: number | null;
  /**
   * S19 primary metric: host-reported quota summed over every attempt (failures included,
   * like `totalCostUsd`) per verified success. Null — never zero — when quota is unreported
   * on any cell or there are no successes; `quotaProvenance` carries reported/partial/unknown.
   */
  readonly quotaPerVerifiedSuccess: number | null;
  /** Sum of reported quota over all cells; null when no cell reported quota. */
  readonly totalQuota: number | null;
  readonly quotaProvenance: "reported" | "partial" | "unknown";
  /** Partial-credit distribution, so a near miss is distinguishable from an empty answer. */
  readonly partialScore: PartialScoreSummary;
  /** T10 test-command counters summed over this arm's cells; absent on older records. */
  readonly testCommands?: TestCommandAggregate;
  /** T10 auto-test hook counters summed over this arm's cells; absent when no cell has the DB. */
  readonly autoTest?: AutoTestAggregate;
  /** Search-adoption and token diagnostics summed over this arm's cells (see AdoptionSummary). */
  readonly adoption: AdoptionSummary;
}

/**
 * Per-arm adoption diagnostics: whether the model reached for `search`, what it resolved to,
 * and what the arm spent. Totals sum every cell (failures included, like `totalCostUsd`);
 * `searchShareOfDiscovery` and the pre-mutation totals are `null` when their denominator is
 * absent, never a fabricated zero. Cells recorded before search-adoption instrumentation fall
 * back to their `toolCallsByName` search count with every such call unreported by mode.
 * Retries are structurally absent — the runner never retries a cell — so no retry counter is
 * invented here; attempt/budget stops are recorded on the aggregate instead.
 */
export interface AdoptionSummary {
  readonly cells: number;
  readonly verifiedPass: number;
  readonly turns: number;
  readonly tokens: {
    readonly input: number;
    readonly output: number;
    readonly cacheRead: number;
    readonly cacheWrite: number;
    readonly total: number;
    /**
     * Headline spend summed over reported cells: `input + output` (`input` is uncached input;
     * `reasoning` is inside `output`, never added again). Null when no cell reported usage.
     */
    readonly inputOutputTokens: number | null;
    /** Strict GXP §8 `tokensIO` summed over cells (partial sums kept); null when unknown everywhere. */
    readonly tokensIO: number | null;
    /** False when any summed request was incomplete or coverage was unverified (legacy cells). */
    readonly tokensIoComplete: boolean;
    /** Requests summed into the arm-level coverage that were incomplete. */
    readonly tokensIoIncompleteRequests: number;
    /** `cacheRead / (input + cacheRead + cacheWrite)` over reported cells; null when unknown. */
    readonly cacheHitRatio: number | null;
  };
  readonly costUsd: number;
  readonly searchCalls: number;
  readonly discoveryCalls: number;
  readonly bashDiscoveryCalls: number;
  /** `searchCalls / discoveryCalls` over the arm; null when no discovery call was made. */
  readonly searchShareOfDiscovery: number | null;
  readonly searchByResolvedMode: Readonly<Record<string, number>>;
  readonly searchByArgMode: Readonly<Record<string, number>>;
  readonly searchByCommand: Readonly<Record<string, number>>;
  readonly searchMultiIntentCalls: number;
  readonly searchResolvedUnreported: number;
  /** `activity_search` calls summed from `toolCallsByName`; zero on arms that never select it. */
  readonly activitySearchCalls: number;
  /** `activity_get` calls summed from `toolCallsByName`; zero on arms that never select it. */
  readonly activityGetCalls: number;
  readonly preMutationCells: number;
  /** Summed pre-mutation tokens over cells that mutated; null when no cell did. */
  readonly preMutationTokens: number | null;
  readonly preMutationCostUsd: number | null;
}

const ADOPTION_DISCOVERY_TOOLS = ["search", "explore", "grep", "find", "ls", "bash_exploring"] as const;

function addCounts(target: Record<string, number>, source: Readonly<Record<string, number>> | undefined): void {
  for (const [key, value] of Object.entries(source ?? {})) {
    target[key] = (target[key] ?? 0) + numeric(value);
  }
}

/** The adoption summary for one arm's cells; exported so a report reader need not rebuild it. */
export function adoptionSummaryForCells(cells: readonly CellResult[]): AdoptionSummary {
  const byResolvedMode: Record<string, number> = {};
  const byArgMode: Record<string, number> = {};
  const byCommand: Record<string, number> = {};
  let searchCalls = 0;
  let discoveryCalls = 0;
  let bashDiscoveryCalls = 0;
  let multiIntent = 0;
  let unreported = 0;
  let costUsd = 0;
  let turns = 0;
  let verifiedPass = 0;
  const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
  let preMutationCells = 0;
  let preMutationTokens = 0;
  let preMutationCostUsd = 0;
  let activitySearchCalls = 0;
  let activityGetCalls = 0;
  for (const cell of cells) {
    const metrics = cell.metrics;
    if (cell.outcome === "verified-pass") verifiedPass += 1;
    turns += numeric(metrics.turns);
    costUsd += numeric(metrics.usage?.costUsd);
    tokens.input += numeric(metrics.usage?.input);
    tokens.output += numeric(metrics.usage?.output);
    tokens.cacheRead += numeric(metrics.usage?.cacheRead);
    tokens.cacheWrite += numeric(metrics.usage?.cacheWrite);
    tokens.total += numeric(metrics.usage?.total);
    activitySearchCalls += numeric(metrics.toolCallsByName?.["activity_search"]);
    activityGetCalls += numeric(metrics.toolCallsByName?.["activity_get"]);
    const adoption = metrics.searchAdoption;
    if (adoption !== undefined) {
      searchCalls += numeric(adoption.searchCalls);
      discoveryCalls += numeric(adoption.discoveryCalls);
      bashDiscoveryCalls += numeric(adoption.bashDiscoveryCalls);
      multiIntent += numeric(adoption.searchMultiIntentCalls);
      unreported += numeric(adoption.searchResolvedUnreported);
      addCounts(byResolvedMode, adoption.searchByResolvedMode);
      addCounts(byArgMode, adoption.searchByArgMode);
      addCounts(byCommand, adoption.searchByCommand);
    } else {
      const calls = metrics.toolCallsByName ?? {};
      const fallbackSearch = numeric(calls["search"]);
      searchCalls += fallbackSearch;
      unreported += fallbackSearch;
      for (const tool of ADOPTION_DISCOVERY_TOOLS) discoveryCalls += numeric(calls[tool]);
    }
    if (metrics.preMutation !== undefined) {
      preMutationCells += 1;
      preMutationTokens += numeric(metrics.preMutation.usage.total);
      preMutationCostUsd += numeric(metrics.preMutation.usage.costUsd);
    }
  }
  const split = aggregateTokenSplit(cells.map((cell) => cell.metrics));
  const tokensIo = aggregateTokensIO(cells.map((cell) => cell.metrics));
  return {
    cells: cells.length,
    verifiedPass,
    turns,
    tokens: {
      ...tokens,
      inputOutputTokens: split.inputOutputTokens,
      tokensIO: tokensIo.tokensIO,
      tokensIoComplete: tokensIo.tokensIoComplete,
      tokensIoIncompleteRequests: tokensIo.tokensIoIncompleteRequests,
      cacheHitRatio: split.cacheHitRatio,
    },
    costUsd: Math.round(costUsd * 1e6) / 1e6,
    searchCalls,
    discoveryCalls,
    bashDiscoveryCalls,
    searchShareOfDiscovery: discoveryCalls > 0 ? searchCalls / discoveryCalls : null,
    searchByResolvedMode: byResolvedMode,
    searchByArgMode: byArgMode,
    searchByCommand: byCommand,
    searchMultiIntentCalls: multiIntent,
    searchResolvedUnreported: unreported,
    activitySearchCalls,
    activityGetCalls,
    preMutationCells,
    preMutationTokens: preMutationCells === 0 ? null : preMutationTokens,
    preMutationCostUsd: preMutationCells === 0 ? null : Math.round(preMutationCostUsd * 1e6) / 1e6,
  };
}

export interface PairedDifference {
  /** Mean of `armB - armA` over complete pairs; null when there are no complete pairs. */
  readonly mean: number | null;
  readonly median: number | null;
  readonly ci95: {
    readonly lower: number | null;
    readonly upper: number | null;
  };
}

export interface PairedDifferences {
  readonly passRate: PairedDifference;
  readonly turns: PairedDifference;
  readonly tokens: PairedDifference;
  readonly costUsd: PairedDifference;
  readonly wallTimeMs: PairedDifference;
  // Optional pre-first-successful-mutation diffs; absent when neither cell in the pair mutated.
  readonly preMutationTimeToFirstSuccessfulMutationMs?: PairedDifference;
  readonly preMutationToolCalls?: PairedDifference;
  readonly preMutationSourceExposureBytes?: PairedDifference;
  readonly preMutationTokens?: PairedDifference;
  readonly preMutationCostUsd?: PairedDifference;
  // Optional T10 instrumentation diffs; absent when neither cell in the pair carries the field.
  readonly testCommandsTotal?: PairedDifference;
  readonly testCommandsFull?: PairedDifference;
  readonly testCommandsFiltered?: PairedDifference;
  readonly testCommandsUnknown?: PairedDifference;
  readonly testCommandTurns?: PairedDifference;
  readonly testCommandWallMs?: PairedDifference;
  readonly testCommandsAfterEdit?: PairedDifference;
  readonly testCommandsSameTurnAfterEdit?: PairedDifference;
  readonly repeatedTestCommands?: PairedDifference;
  readonly autoTestHookRuns?: PairedDifference;
  readonly autoTestRecycledTests?: PairedDifference;
  readonly autoTestExecutedTests?: PairedDifference;
  readonly autoTestHookDurationMs?: PairedDifference;
}

export interface PairedVerdict {
  readonly completePairs: number;
  /** `(taskId, repetition)` slots where one arm has a cell and the other does not. */
  readonly incompletePairs: number;
  readonly outcomes: {
    readonly bothPass: number;
    readonly onlyA: number;
    readonly onlyB: number;
    readonly bothNotPass: number;
  };
  /** Exact two-sided McNemar test on the discordant paired pass/not-pass results. */
  readonly mcnemar: {
    readonly onlyA: number;
    readonly onlyB: number;
    readonly discordant: number;
    readonly pValue: number;
  };
  /** `armB - armA`; positive means armB is larger. */
  readonly pairedDifferences: PairedDifferences;
}

export interface ArmPairReport extends PairedVerdict {
  readonly armA: ArmId;
  readonly armB: ArmId;
  /** The same verdict over every task, including floor tasks. Top-level fields mirror this one. */
  readonly allTasks: PairedVerdict;
  /** The verdict over non-floor tasks: the decision denominator. */
  readonly decision: PairedVerdict;
}

export interface BenchmarkReport {
  readonly schemaVersion: number;
  readonly bootstrap: {
    readonly prng: string;
    readonly seed: number;
    readonly resamples: number;
    readonly confidence: number;
    readonly cluster: "taskId";
  };
  readonly arms: readonly ArmSummary[];
  readonly byArmAndTask: readonly ArmTaskSummary[];
  readonly byArmAndTierFront: readonly ArmTierFrontSummary[];
  /** Floor-task cells, kept out of the decision denominators and reported in their own bucket. */
  readonly floor: readonly ArmTaskSummary[];
  readonly pairs: readonly ArmPairReport[];
}

export interface BuildReportOptions {
  /** Bootstrap seed; defaults to {@link REPORT_BOOTSTRAP_SEED}. */
  readonly seed?: number;
  readonly resamples?: number;
}

const UNCLASSIFIED = "unclassified" as const;

function numeric(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** The documented deterministic PRNG for the clustered bootstrap. */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function sortedNumbers(values: readonly number[]): number[] {
  return [...values].sort((left, right) => left - right);
}

function medianOf(values: readonly number[]): number | null {
  if (values.length === 0) {
    return null;
  }
  const sorted = sortedNumbers(values);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[middle] ?? null;
  }
  const left = sorted[middle - 1] ?? 0;
  const right = sorted[middle] ?? 0;
  return (left + right) / 2;
}

/** Nearest-rank p95: the value at index `ceil(0.95 * n) - 1` of the sorted sample. */
function p95Of(sorted: readonly number[]): number {
  if (sorted.length === 0) {
    return 0;
  }
  const rank = Math.max(1, Math.ceil(0.95 * sorted.length));
  return sorted[Math.min(rank - 1, sorted.length - 1)] ?? 0;
}

function distributionOf(values: readonly number[]): Distribution {
  const sorted = sortedNumbers(values);
  return {
    median: medianOf(sorted) ?? 0,
    p95: p95Of(sorted),
  };
}

/** Linear-interpolated percentile of an ascending sample (used for bootstrap intervals). */
function percentileOf(sorted: readonly number[], probability: number): number | null {
  if (sorted.length === 0) {
    return null;
  }
  if (sorted.length === 1) {
    return sorted[0] ?? null;
  }
  const position = (sorted.length - 1) * probability;
  const lowerIndex = Math.floor(position);
  const upperIndex = Math.ceil(position);
  const lower = sorted[lowerIndex] ?? 0;
  const upper = sorted[upperIndex] ?? lower;
  return lower + (upper - lower) * (position - lowerIndex);
}

function zeroOutcomes(): Record<CellOutcome, number> {
  return {
    "verified-pass": 0,
    "verified-fail": 0,
    "turn-limit": 0,
    "wall-clock-limit": 0,
    "inactivity-timeout": 0,
    aborted: 0,
    error: 0,
  };
}

function countOutcomes(cells: readonly CellResult[]): OutcomeCounts {
  const outcomes = zeroOutcomes();
  for (const cell of cells) {
    if (CELL_OUTCOMES.includes(cell.outcome)) {
      outcomes[cell.outcome] += 1;
    }
  }
  return outcomes;
}

function passStatsOf(cells: readonly CellResult[]): PassStats {
  const passes = cells.filter((cell) => cell.outcome === "verified-pass");
  return {
    count: passes.length,
    turns: distributionOf(passes.map((cell) => numeric(cell.metrics.turns))),
    tokens: distributionOf(passes.map((cell) => numeric(cell.metrics.usage.total))),
    costUsd: distributionOf(passes.map((cell) => numeric(cell.metrics.usage.costUsd))),
    wallTimeMs: distributionOf(passes.map((cell) => numeric(cell.metrics.wallTimeMs))),
  };
}

function tokenSplitDistributionsOf(cells: readonly CellResult[]): TokenSplitDistributions {
  const splits = cells
    .filter((cell) => cell.outcome === "verified-pass")
    .map((cell) => tokenSplitForCell(cell.metrics));
  const distribution = (pick: (split: ReturnType<typeof tokenSplitForCell>) => number | null): Distribution | null => {
    const values = splits.map(pick).filter((value): value is number => value !== null);
    return values.length === 0 ? null : distributionOf(values);
  };
  const tokensIoValues = cells
    .filter((cell) => cell.outcome === "verified-pass")
    .map((cell) => tokensIoForCell(cell.metrics).tokensIO)
    .filter((value): value is number => value !== null);
  return {
    tokensIO: tokensIoValues.length === 0 ? null : distributionOf(tokensIoValues),
    inputOutputTokens: distribution((split) => split.inputOutputTokens),
    cacheRead: distribution((split) => split.cacheRead),
    cacheWrite: distribution((split) => split.cacheWrite),
    cacheHitRatio: distribution((split) => split.cacheHitRatio),
  };
}

function totalCostOf(cells: readonly CellResult[]): number {
  return cells.reduce((sum, cell) => sum + numeric(cell.metrics.usage.costUsd), 0);
}

function partialScoreOf(cells: readonly CellResult[]): PartialScoreSummary {
  const scored = cells
    .map((cell) => cell.partialScore)
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  const failureScores = cells
    .filter((cell) => cell.outcome !== "verified-pass")
    .map((cell) => cell.partialScore)
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  return {
    cells: scored.length,
    medianAll: medianOf(scored),
    failures: failureScores.length,
    medianFailures: medianOf(failureScores),
  };
}

/** Exact two-sided McNemar p-value for discordant counts (binomial, no continuity correction). */
export function exactMcNemarPValue(onlyA: number, onlyB: number): number {
  const total = onlyA + onlyB;
  if (total === 0) {
    return 1;
  }
  const lower = Math.min(onlyA, onlyB);
  // 0.5 ** total is a normal double up to 1022; above that the direct recurrence slips into
  // subnormals and then underflows to zero. Keep the exact recurrence where it is precise and use
  // a log-space, max-term-scaled recurrence for larger counts.
  if (total <= 1022) {
    let term = 0.5 ** total;
    let tail = term;
    for (let k = 0; k < lower; k += 1) {
      term *= (total - k) / (k + 1);
      tail += term;
    }
    return Math.min(1, 2 * tail);
  }
  let logTerm = -total * Math.LN2;
  for (let k = 0; k < lower; k += 1) {
    logTerm += Math.log((total - k) / (k + 1));
  }
  // The binomial terms increase up to `lower` (<= total/2), so the largest term is at `lower`.
  let term = 1;
  let relativeTail = 1;
  for (let k = lower - 1; k >= 0; k -= 1) {
    term *= (k + 1) / (total - k);
    relativeTail += term;
  }
  return Math.min(1, 2 * Math.exp(logTerm) * relativeTail);
}

interface PairObservation {
  readonly taskId: string;
  readonly repetition: number;
  readonly a: CellResult;
  readonly b: CellResult;
}

interface MetricDiff {
  readonly passRate: number[];
  readonly turns: number[];
  readonly tokens: number[];
  readonly costUsd: number[];
  readonly wallTimeMs: number[];
}

interface PairedExtraDefinition {
  readonly key: string;
  readonly read: (cell: CellResult) => number | undefined;
}

const PAIRED_EXTRA_DEFINITIONS: readonly PairedExtraDefinition[] = [
  { key: "preMutationTimeToFirstSuccessfulMutationMs", read: (cell) => cell.metrics.preMutation?.timeToFirstSuccessfulMutationMs },
  { key: "preMutationToolCalls", read: (cell) => cell.metrics.preMutation?.toolCallsBeforeMutation },
  { key: "preMutationSourceExposureBytes", read: (cell) => cell.metrics.preMutation?.sourceExposureBytes },
  { key: "preMutationTokens", read: (cell) => cell.metrics.preMutation?.usage.total },
  { key: "preMutationCostUsd", read: (cell) => cell.metrics.preMutation?.usage.costUsd },
  { key: "testCommandsTotal", read: (cell) => cell.metrics.testCommandsTotal },
  { key: "testCommandsFull", read: (cell) => cell.metrics.testCommandsFull },
  { key: "testCommandsFiltered", read: (cell) => cell.metrics.testCommandsFiltered },
  { key: "testCommandsUnknown", read: (cell) => cell.metrics.testCommandsUnknown },
  { key: "testCommandTurns", read: (cell) => cell.metrics.testCommandTurns },
  { key: "testCommandWallMs", read: (cell) => cell.metrics.testCommandWallMs },
  { key: "testCommandsAfterEdit", read: (cell) => cell.metrics.testCommandsAfterEdit },
  { key: "testCommandsSameTurnAfterEdit", read: (cell) => cell.metrics.testCommandsSameTurnAfterEdit },
  { key: "repeatedTestCommands", read: (cell) => cell.metrics.repeatedTestCommands },
  { key: "autoTestHookRuns", read: (cell) => cell.metrics.autoTest?.hookRuns },
  { key: "autoTestRecycledTests", read: (cell) => cell.metrics.autoTest?.recycledTests },
  { key: "autoTestExecutedTests", read: (cell) => cell.metrics.autoTest?.executedTests },
  { key: "autoTestHookDurationMs", read: (cell) => cell.metrics.autoTest?.hookDurationSumMs },
];

function diffOf(a: CellResult, b: CellResult): {
  readonly passRate: number;
  readonly turns: number;
  readonly tokens: number;
  readonly costUsd: number;
  readonly wallTimeMs: number;
} {
  const pass = (cell: CellResult): number => (cell.outcome === "verified-pass" ? 1 : 0);
  return {
    passRate: pass(b) - pass(a),
    turns: numeric(b.metrics.turns) - numeric(a.metrics.turns),
    tokens: numeric(b.metrics.usage.total) - numeric(a.metrics.usage.total),
    costUsd: numeric(b.metrics.usage.costUsd) - numeric(a.metrics.usage.costUsd),
    wallTimeMs: numeric(b.metrics.wallTimeMs) - numeric(a.metrics.wallTimeMs),
  };
}

function pairedDifference(
  point: readonly number[],
  samples: readonly number[],
): PairedDifference {
  const sortedSamples = sortedNumbers(samples);
  return {
    mean: point.length === 0 ? null : point.reduce((sum, value) => sum + value, 0) / point.length,
    median: medianOf(point),
    ci95: {
      lower: percentileOf(sortedSamples, 0.025),
      upper: percentileOf(sortedSamples, 0.975),
    },
  };
}

function computePairedVerdict(
  complete: readonly PairObservation[],
  incompletePairs: number,
  seed: number,
  resamples: number,
): PairedVerdict {
  let bothPass = 0;
  let onlyA = 0;
  let onlyB = 0;
  let bothNotPass = 0;
  const diffs: MetricDiff = { passRate: [], turns: [], tokens: [], costUsd: [], wallTimeMs: [] };
  const activeExtras = PAIRED_EXTRA_DEFINITIONS.filter((definition) =>
    complete.some(
      (pair) => definition.read(pair.a) !== undefined || definition.read(pair.b) !== undefined,
    ),
  );
  const extraDiffs = new Map<string, number[]>();
  const extraSamples = new Map<string, number[]>();
  for (const definition of activeExtras) {
    extraDiffs.set(definition.key, []);
    extraSamples.set(definition.key, []);
  }

  for (const pair of complete) {
    const aPass = pair.a.outcome === "verified-pass";
    const bPass = pair.b.outcome === "verified-pass";
    if (aPass && bPass) {
      bothPass += 1;
    } else if (aPass) {
      onlyA += 1;
    } else if (bPass) {
      onlyB += 1;
    } else {
      bothNotPass += 1;
    }
    const diff = diffOf(pair.a, pair.b);
    diffs.passRate.push(diff.passRate);
    diffs.turns.push(diff.turns);
    diffs.tokens.push(diff.tokens);
    diffs.costUsd.push(diff.costUsd);
    diffs.wallTimeMs.push(diff.wallTimeMs);
    for (const definition of activeExtras) {
      const a = definition.read(pair.a) ?? 0;
      const b = definition.read(pair.b) ?? 0;
      extraDiffs.get(definition.key)?.push(b - a);
    }
  }

  const clusters = new Map<string, PairObservation[]>();
  for (const pair of complete) {
    const list = clusters.get(pair.taskId) ?? [];
    list.push(pair);
    clusters.set(pair.taskId, list);
  }
  const clusterLists = [...clusters.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([, list]) => list);

  const samples: MetricDiff = { passRate: [], turns: [], tokens: [], costUsd: [], wallTimeMs: [] };
  if (clusterLists.length > 0 && resamples > 0) {
    const random = mulberry32(seed);
    for (let draw = 0; draw < resamples; draw += 1) {
      let count = 0;
      let passRate = 0;
      let turns = 0;
      let tokens = 0;
      let costUsd = 0;
      let wallTimeMs = 0;
      const extraSums = new Map<string, number>();
      for (const definition of activeExtras) extraSums.set(definition.key, 0);
      for (let slot = 0; slot < clusterLists.length; slot += 1) {
        const index = Math.floor(random() * clusterLists.length);
        const cluster = clusterLists[Math.min(index, clusterLists.length - 1)] ?? [];
        for (const pair of cluster) {
          const diff = diffOf(pair.a, pair.b);
          count += 1;
          passRate += diff.passRate;
          turns += diff.turns;
          tokens += diff.tokens;
          costUsd += diff.costUsd;
          wallTimeMs += diff.wallTimeMs;
          for (const definition of activeExtras) {
            const a = definition.read(pair.a) ?? 0;
            const b = definition.read(pair.b) ?? 0;
            extraSums.set(definition.key, (extraSums.get(definition.key) ?? 0) + (b - a));
          }
        }
      }
      if (count > 0) {
        samples.passRate.push(passRate / count);
        samples.turns.push(turns / count);
        samples.tokens.push(tokens / count);
        samples.costUsd.push(costUsd / count);
        samples.wallTimeMs.push(wallTimeMs / count);
        for (const definition of activeExtras) {
          extraSamples.get(definition.key)?.push((extraSums.get(definition.key) ?? 0) / count);
        }
      }
    }
  }

  const pairedDifferences: Record<string, unknown> = {
    passRate: pairedDifference(diffs.passRate, samples.passRate),
    turns: pairedDifference(diffs.turns, samples.turns),
    tokens: pairedDifference(diffs.tokens, samples.tokens),
    costUsd: pairedDifference(diffs.costUsd, samples.costUsd),
    wallTimeMs: pairedDifference(diffs.wallTimeMs, samples.wallTimeMs),
  };
  for (const definition of activeExtras) {
    pairedDifferences[definition.key] = pairedDifference(
      extraDiffs.get(definition.key) ?? [],
      extraSamples.get(definition.key) ?? [],
    );
  }
  return {
    completePairs: complete.length,
    incompletePairs,
    outcomes: { bothPass, onlyA, onlyB, bothNotPass },
    mcnemar: {
      onlyA,
      onlyB,
      discordant: onlyA + onlyB,
      pValue: exactMcNemarPValue(onlyA, onlyB),
    },
    pairedDifferences: pairedDifferences as unknown as PairedDifferences,
  };
}

function buildPairReport(
  armA: ArmId,
  armB: ArmId,
  completeAll: readonly PairObservation[],
  incompleteAll: number,
  completeDecision: readonly PairObservation[],
  incompleteDecision: number,
  seed: number,
  resamples: number,
): ArmPairReport {
  const allTasks = computePairedVerdict(completeAll, incompleteAll, seed, resamples);
  const decision = computePairedVerdict(completeDecision, incompleteDecision, seed, resamples);
  return {
    armA,
    armB,
    ...allTasks,
    allTasks,
    decision,
  };
}

export function buildReport(
  cells: readonly CellResult[],
  options: BuildReportOptions = {},
): BenchmarkReport {
  const seed = options.seed ?? REPORT_BOOTSTRAP_SEED;
  const resamples = options.resamples ?? REPORT_BOOTSTRAP_RESAMPLES;

  const arms: ArmSummary[] = [...new Set(cells.map((cell) => cell.armId))]
    .sort((left, right) => left.localeCompare(right))
    .map((armId) => {
      const armCells = cells.filter((cell) => cell.armId === armId);
      const armOutcomes = countOutcomes(armCells);
      const armCost = totalCostOf(armCells);
      const testCommands = aggregateTestCommands(armCells);
      const autoTest = aggregateAutoTest(armCells);
      return {
        armId,
        cells: armCells.length,
        outcomes: armOutcomes,
        verifiedSuccesses: armOutcomes["verified-pass"],
        totalCostUsd: armCost,
        costPerVerifiedSuccessUsd:
          armOutcomes["verified-pass"] === 0 ? null : armCost / armOutcomes["verified-pass"],
        ...quotaSummaryOf(armCells, armOutcomes["verified-pass"]),
        partialScore: partialScoreOf(armCells),
        ...(testCommands === undefined ? {} : { testCommands }),
        ...(autoTest === undefined ? {} : { autoTest }),
        adoption: adoptionSummaryForCells(armCells),
      };
    });

  const taskGroups = new Map<string, CellResult[]>();
  const tierFrontGroups = new Map<string, CellResult[]>();
  for (const cell of cells) {
    const taskKey = `${cell.armId}\u0000${cell.taskId}`;
    const taskList = taskGroups.get(taskKey) ?? [];
    taskList.push(cell);
    taskGroups.set(taskKey, taskList);
    const tier = cell.tier ?? UNCLASSIFIED;
    const front = cell.front ?? UNCLASSIFIED;
    const groupKey = `${cell.armId}\u0000${tier}/${front}`;
    const groupList = tierFrontGroups.get(groupKey) ?? [];
    groupList.push(cell);
    tierFrontGroups.set(groupKey, groupList);
  }

  const byArmAndTask: ArmTaskSummary[] = [...taskGroups.entries()]
    .map(([key, groupCells]) => {
      const [armId, taskId] = key.split("\u0000") as [ArmId, string];
      return {
        armId,
        taskId,
        floor: groupCells.some((cell) => cell.floor === true),
        cells: groupCells.length,
        outcomes: countOutcomes(groupCells),
        passStats: passStatsOf(groupCells),
        tokenSplit: tokenSplitDistributionsOf(groupCells),
      };
    })
    .sort((left, right) => left.armId.localeCompare(right.armId) || left.taskId.localeCompare(right.taskId));
  const floor = byArmAndTask.filter((entry) => entry.floor);

  const byArmAndTierFront: ArmTierFrontSummary[] = [...tierFrontGroups.entries()]
    .map(([key, groupCells]) => {
      const [armId, groupKey] = key.split("\u0000") as [ArmId, string];
      const [tier, front] = groupKey.split("/") as [TaskTier | typeof UNCLASSIFIED, TaskFront | typeof UNCLASSIFIED];
      return {
        armId,
        key: `${tier}/${front}`,
        tier,
        front,
        cells: groupCells.length,
        outcomes: countOutcomes(groupCells),
        passStats: passStatsOf(groupCells),
        tokenSplit: tokenSplitDistributionsOf(groupCells),
      };
    })
    .sort((left, right) => left.armId.localeCompare(right.armId) || left.key.localeCompare(right.key));

  const armIds = arms.map((arm) => arm.armId);
  const byArmTaskRep = new Map<ArmId, Map<string, CellResult>>();
  for (const armId of armIds) {
    byArmTaskRep.set(armId, new Map());
  }
  for (const cell of cells) {
    const map = byArmTaskRep.get(cell.armId);
    if (map !== undefined) {
      map.set(`${cell.taskId}\u0000${cell.repetition}`, cell);
    }
  }

  const pairs: ArmPairReport[] = [];
  for (let left = 0; left < armIds.length; left += 1) {
    for (let right = left + 1; right < armIds.length; right += 1) {
      const armA = armIds[left];
      const armB = armIds[right];
      if (armA === undefined || armB === undefined) {
        continue;
      }
      const mapA = byArmTaskRep.get(armA) ?? new Map<string, CellResult>();
      const mapB = byArmTaskRep.get(armB) ?? new Map<string, CellResult>();
      const keys = [...new Set([...mapA.keys(), ...mapB.keys()])].sort((a, b) => a.localeCompare(b));
      const complete: PairObservation[] = [];
      const completeDecision: PairObservation[] = [];
      let incompletePairs = 0;
      let incompleteDecision = 0;
      for (const key of keys) {
        const cellA = mapA.get(key);
        const cellB = mapB.get(key);
        if (cellA === undefined || cellB === undefined) {
          incompletePairs += 1;
          if ((cellA ?? cellB)?.floor !== true) {
            incompleteDecision += 1;
          }
          continue;
        }
        const [taskId, repetitionText] = key.split("\u0000");
        const observation: PairObservation = {
          taskId: taskId ?? cellA.taskId,
          repetition: Number(repetitionText ?? cellA.repetition),
          a: cellA,
          b: cellB,
        };
        complete.push(observation);
        if (cellA.floor !== true && cellB.floor !== true) {
          completeDecision.push(observation);
        }
      }
      pairs.push(
        buildPairReport(
          armA,
          armB,
          complete,
          incompletePairs,
          completeDecision,
          incompleteDecision,
          seed,
          resamples,
        ),
      );
    }
  }

  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    bootstrap: {
      prng: REPORT_PRNG,
      seed,
      resamples,
      confidence: 0.95,
      cluster: "taskId",
    },
    arms,
    byArmAndTask,
    byArmAndTierFront,
    floor,
    pairs,
  };
}

function quotaSummaryOf(cells: readonly CellResult[], successes: number): Pick<ArmSummary, "quotaPerVerifiedSuccess" | "totalQuota" | "quotaProvenance"> {
  const reported = cells.filter((c) => c.quota?.quotaUsd !== undefined);
  if (reported.length === 0) return { quotaPerVerifiedSuccess: null, totalQuota: null, quotaProvenance: "unknown" };
  const totalQuota = reported.reduce((sum, c) => sum + (c.quota?.quotaUsd ?? 0), 0);
  const complete = reported.length === cells.length;
  return {
    totalQuota,
    quotaPerVerifiedSuccess: complete && successes > 0 ? totalQuota / successes : null,
    quotaProvenance: complete ? "reported" : "partial",
  };
}

export function formatReportSummary(report: BenchmarkReport): string {
  if (report.arms.length === 0) {
    return "report: no cells";
  }
  const arms = report.arms
    .map((arm) => {
      const cost =
        arm.costPerVerifiedSuccessUsd === null
          ? "$null"
          : `$${arm.costPerVerifiedSuccessUsd.toFixed(6)}`;
      const quota = arm.quotaPerVerifiedSuccess === null ? "quota $null/success" : `quota ${arm.quotaPerVerifiedSuccess.toFixed(6)}/success`;
      const { inputOutputTokens, tokensIO, tokensIoComplete, cacheHitRatio } = arm.adoption.tokens;
      return `${arm.armId} ${arm.verifiedSuccesses}/${arm.cells} verified ${cost}/success ${quota} (${arm.quotaProvenance}) inputOutputTokens=${inputOutputTokens ?? "null"} tokensIO=${tokensIO ?? "null"} tokensIoComplete=${tokensIoComplete} cacheRead=${arm.adoption.tokens.cacheRead} cacheWrite=${arm.adoption.tokens.cacheWrite} cacheHitRatio=${cacheHitRatio === null ? "null" : cacheHitRatio.toFixed(6)}`;
    })
    .join(", ");
  if (report.pairs.length === 0) {
    return `report: ${arms}`;
  }
  const pairs = report.pairs
    .map((pair) => {
      const all = `${pair.allTasks.completePairs} complete, ${pair.allTasks.incompletePairs} incomplete`;
      const decision = `${pair.decision.completePairs} complete, ${pair.decision.incompletePairs} incomplete`;
      return `${pair.armA}-${pair.armB} ${all} (allTasks); ${pair.armA}-${pair.armB} ${decision} (decision)`;
    })
    .join(", ");
  return `report: ${arms}; pairs: ${pairs}`;
}
