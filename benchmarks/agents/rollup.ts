import {
  aggregateAutoTest,
  aggregateTestCommands,
  type AutoTestAggregate,
  type TestCommandAggregate,
} from "./aggregates.ts";
import { ARGUMENT_SELECTORS, aggregateTokenSplit, zeroArgumentCounts } from "./metrics.ts";
import type { ArgumentCounts, ArgumentSelector, CellResult, ShellCommandMetrics, TaskFront, TaskTier, TokenSplit } from "./types.ts";

/**
 * The three fronts the realignment measures, per tier.
 *
 * A run already reports turn, cost, token and time totals per arm. What it could not report is the
 * question the owner actually asks — "is it faster, cheaper or better on a small task than on a large
 * one?" — because nothing grouped the cells by size or by the kind of work. This does that, and it
 * deliberately sums rather than scoring: a weighted "improvement number" across three different
 * fronts would hide which front moved.
 */
export interface TokenTotals {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly reasoning: number;
  readonly total: number;
}

export interface RollupEntry {
  /** `tier/front`, or `unclassified/…` for tasks written before the graded corpus. */
  readonly key: string;
  readonly tier: TaskTier | "unclassified";
  readonly front: TaskFront | "unclassified";
  readonly cells: number;
  readonly verified: number;
  /** Cells whose outcome was not `verified-pass`, so a caller can see what is being averaged. */
  readonly failed: number;
  readonly turns: number;
  readonly wallTimeMs: number;
  readonly costUsd: number;
  readonly tokens: TokenTotals;
  /**
   * Derived split summed over reported cells: headline `input + output` (`input` is uncached
   * input), cache tokens separate, `cacheHitRatio` over prompt tokens. Nulls when no cell in the
   * entry reported usage — unknown is never 0. `tokens` above keeps its legacy meaning.
   */
  readonly tokenSplit: TokenSplit;
  readonly toolCalls: Readonly<Record<string, number>>;
  /**
   * The argument shapes summed across the entry's cells: how often the batched and selected forms
   * were used, and which program each `bash` call started with. Present even when every counter is
   * zero, so a reader never has to treat a missing object as "not measured".
   */
  readonly argumentCounts: ArgumentCounts;
  /** Shell segmentation counters summed over the entry's cells; absent when no cell ran bash. */
  readonly shellCommands?: ShellCommandMetrics;
  /** T10 test-command counters summed over the entry's cells; absent on older records. */
  readonly testCommands?: TestCommandAggregate;
  /** T10 auto-test hook counters summed over the entry's cells; absent when no cell has them. */
  readonly autoTest?: AutoTestAggregate;
  /**
   * Mean partial credit across the cells whose answer is a file set, so a run of near misses is
   * distinguishable from a run of empty answers. Absent when no cell carries a gold set.
   */
  readonly answerScore?: { readonly recall: number; readonly precision: number; readonly scored: number };
  /**
   * The same averages, restricted to cells that passed. A failure that stops early is cheaper than a
   * success and an aggregate that mixes them rewards giving up: measured on this corpus, the package
   * looked 10% cheaper until the failed cells were removed and it was 3% cheaper instead.
   */
  readonly onSuccess?: {
    readonly cells: number;
    readonly turns: number;
    readonly wallTimeMs: number;
    readonly costUsd: number;
  };
}

const UNCLASSIFIED = "unclassified" as const;

function numeric(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** One entry while the run is being summed: the same fields a {@link RollupEntry} reports. */
interface RollupAccumulator {
  totals: CellTotals;
  tier: TaskTier | typeof UNCLASSIFIED;
  front: TaskFront | typeof UNCLASSIFIED;
  tokens: { -readonly [K in keyof TokenTotals]: number };
  scoredRecall: number;
  scoredPrecision: number;
  scored: number;
  toolCalls: Record<string, number>;
  cellList: CellResult[];
  argumentCounts: {
    reads: { calls: number; ranges: number };
    files: { calls: number; files: number };
    selectors: Record<ArgumentSelector, number>;
    commandTokens: Record<string, number>;
    commandCd: { calls: number; first: number };
  };
  shellCommands:
    | {
        segments: number;
        programs: Record<string, number>;
        opaqueCalls: number;
        mutationCalls: number;
        possibleMutationCalls: number;
      }
    | undefined;
}

/**
 * The sums every grouping shares: cells, their verdicts, and the totals whose mean is taken on the
 * cells that passed. Shared so a repetition grouping cannot grow a second, divergent copy of the
 * "a cheap failure is not a saving" rule.
 */
interface CellTotals {
  cells: number;
  verified: number;
  failed: number;
  turns: number;
  wallTimeMs: number;
  costUsd: number;
  successTurns: number;
  successWallTimeMs: number;
  successCostUsd: number;
}

function zeroTotals(): CellTotals {
  return {
    cells: 0,
    verified: 0,
    failed: 0,
    turns: 0,
    wallTimeMs: 0,
    costUsd: 0,
    successTurns: 0,
    successWallTimeMs: 0,
    successCostUsd: 0,
  };
}

function addCellTotals(totals: CellTotals, cell: CellResult): void {
  const metrics = cell.metrics;
  const usage = (metrics.usage ?? {}) as unknown as Record<string, unknown>;
  const costUsd = numeric(usage["costUsd"]);
  totals.cells += 1;
  if (cell.outcome === "verified-pass") {
    totals.verified += 1;
    totals.successTurns += numeric(metrics.turns);
    totals.successWallTimeMs += numeric(metrics.wallTimeMs);
    totals.successCostUsd += costUsd;
  } else {
    totals.failed += 1;
  }
  totals.turns += numeric(metrics.turns);
  totals.wallTimeMs += numeric(metrics.wallTimeMs);
  totals.costUsd += costUsd;
}

function onSuccessOf(totals: CellTotals): NonNullable<RollupEntry["onSuccess"]> {
  return {
    cells: totals.verified,
    turns: totals.successTurns / totals.verified,
    wallTimeMs: totals.successWallTimeMs / totals.verified,
    costUsd: totals.successCostUsd / totals.verified,
  };
}

/** One repetition's totals: the same sums, grouped by `CellResult.repetition`. */
export interface RepetitionRollup {
  readonly repetition: number;
  readonly cells: number;
  readonly verified: number;
  readonly failed: number;
  readonly turns: number;
  readonly wallTimeMs: number;
  readonly costUsd: number;
  /** Derived token split summed over this repetition's reported cells; nulls when none reported. */
  readonly tokenSplit: TokenSplit;
  /** The averages over the repetition's passing cells, with the same rule as the tier rollup. */
  readonly onSuccess?: {
    readonly cells: number;
    readonly turns: number;
    readonly wallTimeMs: number;
    readonly costUsd: number;
  };
}

/**
 * Group a finished run by tier and front. Every cell lands in exactly one entry, so the entries add
 * up to the run: a cell whose task declares no tier or front is counted as `unclassified` rather
 * than dropped, which keeps the totals honest.
 */
export function rollupByTierAndFront(cells: readonly CellResult[]): readonly RollupEntry[] {
  const entries = new Map<string, RollupAccumulator>();

  for (const cell of cells) {
    const tier = cell.tier ?? UNCLASSIFIED;
    const front = cell.front ?? UNCLASSIFIED;
    const key = `${tier}/${front}`;
    const entry: RollupAccumulator = entries.get(key) ?? {
      totals: zeroTotals(),
      tier,
      front,
      scoredRecall: 0,
      scoredPrecision: 0,
      scored: 0,
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 0 },
      toolCalls: {},
      cellList: [],
      argumentCounts: zeroArgumentCounts(),
      shellCommands: undefined,
    };

    const metrics = cell.metrics;
    const usage = (metrics.usage ?? {}) as unknown as Record<string, unknown>;
    entry.cellList.push(cell);
    addCellTotals(entry.totals, cell);
    entry.tokens = {
      input: entry.tokens.input + numeric(usage["input"]),
      output: entry.tokens.output + numeric(usage["output"]),
      cacheRead: entry.tokens.cacheRead + numeric(usage["cacheRead"]),
      cacheWrite: entry.tokens.cacheWrite + numeric(usage["cacheWrite"]),
      reasoning: entry.tokens.reasoning + numeric(usage["reasoning"]),
      total: entry.tokens.total + numeric(usage["total"]),
    };
    const score = (cell as { verifier?: { score?: { recall?: unknown; precision?: unknown } } }).verifier?.score;
    if (score !== undefined) {
      entry.scored += 1;
      entry.scoredRecall += numeric(score.recall);
      entry.scoredPrecision += numeric(score.precision);
    }
    for (const [tool, count] of Object.entries(metrics.toolCallsByName ?? {})) {
      entry.toolCalls[tool] = (entry.toolCalls[tool] ?? 0) + numeric(count);
    }
    const cellArguments = metrics.argumentCounts;
    entry.argumentCounts.reads.calls += numeric(cellArguments?.reads?.calls);
    entry.argumentCounts.reads.ranges += numeric(cellArguments?.reads?.ranges);
    entry.argumentCounts.files.calls += numeric(cellArguments?.files?.calls);
    entry.argumentCounts.files.files += numeric(cellArguments?.files?.files);
    for (const selector of ARGUMENT_SELECTORS) {
      entry.argumentCounts.selectors[selector] += numeric(cellArguments?.selectors?.[selector]);
    }
    for (const [token, count] of Object.entries(cellArguments?.commandTokens ?? {})) {
      entry.argumentCounts.commandTokens[token] = (entry.argumentCounts.commandTokens[token] ?? 0) + numeric(count);
    }
    entry.argumentCounts.commandCd.calls += numeric(cellArguments?.commandCd?.calls);
    entry.argumentCounts.commandCd.first += numeric(cellArguments?.commandCd?.first);
    const cellShell = metrics.shellCommands;
    if (cellShell !== undefined) {
      const shell = entry.shellCommands ?? {
        segments: 0,
        programs: {},
        opaqueCalls: 0,
        mutationCalls: 0,
        possibleMutationCalls: 0,
      };
      shell.segments += numeric(cellShell.segments);
      for (const [program, count] of Object.entries(cellShell.programs ?? {})) {
        shell.programs[program] = (shell.programs[program] ?? 0) + numeric(count);
      }
      shell.opaqueCalls += numeric(cellShell.opaqueCalls);
      shell.mutationCalls += numeric(cellShell.mutationCalls);
      shell.possibleMutationCalls += numeric(cellShell.possibleMutationCalls);
      entry.shellCommands = shell;
    }
    entries.set(key, entry);
  }

  return [...entries.values()]
    .map((entry) => {
      const testCommands = aggregateTestCommands(entry.cellList);
      const autoTest = aggregateAutoTest(entry.cellList);
      return {
        key: `${entry.tier}/${entry.front}`,
        tier: entry.tier,
        front: entry.front,
        cells: entry.totals.cells,
        verified: entry.totals.verified,
        ...(entry.totals.verified === 0 ? {} : { onSuccess: onSuccessOf(entry.totals) }),
        ...(entry.scored === 0
          ? {}
          : {
              answerScore: {
                recall: entry.scoredRecall / entry.scored,
                precision: entry.scoredPrecision / entry.scored,
                scored: entry.scored,
              },
            }),
        failed: entry.totals.failed,
        turns: entry.totals.turns,
        wallTimeMs: entry.totals.wallTimeMs,
        // Rounded to the micro-dollar the usage records already carry, so the file stays readable.
        costUsd: Math.round(entry.totals.costUsd * 1e6) / 1e6,
        tokens: entry.tokens,
        tokenSplit: aggregateTokenSplit(entry.cellList.map((cell) => cell.metrics)),
        toolCalls: entry.toolCalls,
        argumentCounts: entry.argumentCounts,
        ...(entry.shellCommands === undefined ? {} : { shellCommands: entry.shellCommands }),
        ...(testCommands === undefined ? {} : { testCommands }),
        ...(autoTest === undefined ? {} : { autoTest }),
      };
    })
    .sort((left, right) => left.key.localeCompare(right.key));
}

/**
 * Group a finished run by repetition index. At one repetition this is a single `0` entry, so a
 * reader always learns how many repetitions the record holds; at three it separates the repetitions
 * instead of summing them, which is what a paired read compares before it pairs the cells.
 */
export function rollupByRepetition(cells: readonly CellResult[]): readonly RepetitionRollup[] {
  const entries = new Map<number, CellTotals>();
  const cellsByRepetition = new Map<number, CellResult[]>();

  for (const cell of cells) {
    const totals = entries.get(cell.repetition) ?? zeroTotals();
    addCellTotals(totals, cell);
    entries.set(cell.repetition, totals);
    const list = cellsByRepetition.get(cell.repetition) ?? [];
    list.push(cell);
    cellsByRepetition.set(cell.repetition, list);
  }

  return [...entries.entries()]
    .sort(([left], [right]) => left - right)
    .map(([repetition, totals]) => ({
      repetition,
      cells: totals.cells,
      verified: totals.verified,
      failed: totals.failed,
      turns: totals.turns,
      wallTimeMs: totals.wallTimeMs,
      costUsd: Math.round(totals.costUsd * 1e6) / 1e6,
      tokenSplit: aggregateTokenSplit((cellsByRepetition.get(repetition) ?? []).map((cell) => cell.metrics)),
      ...(totals.verified === 0 ? {} : { onSuccess: onSuccessOf(totals) }),
    }));
}
