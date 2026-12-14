import { ARGUMENT_SELECTORS, zeroArgumentCounts } from "./metrics.ts";
import type { ArgumentCounts, ArgumentSelector, CellResult, TaskFront, TaskTier } from "./types.ts";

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
  readonly toolCalls: Readonly<Record<string, number>>;
  /**
   * The argument shapes summed across the entry's cells: how often the batched and selected forms
   * were used, and which program each `bash` call started with. Present even when every counter is
   * zero, so a reader never has to treat a missing object as "not measured".
   */
  readonly argumentCounts: ArgumentCounts;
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
  tier: TaskTier | typeof UNCLASSIFIED;
  front: TaskFront | typeof UNCLASSIFIED;
  cells: number;
  verified: number;
  successTurns: number;
  successWallTimeMs: number;
  successCostUsd: number;
  scoredRecall: number;
  scoredPrecision: number;
  scored: number;
  failed: number;
  turns: number;
  wallTimeMs: number;
  costUsd: number;
  tokens: { -readonly [K in keyof TokenTotals]: number };
  toolCalls: Record<string, number>;
  argumentCounts: {
    reads: { calls: number; ranges: number };
    files: { calls: number; files: number };
    selectors: Record<ArgumentSelector, number>;
    commandTokens: Record<string, number>;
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
      tier,
      front,
      cells: 0,
      verified: 0,
      successTurns: 0,
      successWallTimeMs: 0,
      successCostUsd: 0,
      scoredRecall: 0,
      scoredPrecision: 0,
      scored: 0,
      failed: 0,
      turns: 0,
      wallTimeMs: 0,
      costUsd: 0,
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 0 },
      toolCalls: {},
      argumentCounts: zeroArgumentCounts(),
    };

    const metrics = cell.metrics;
    const usage = (metrics.usage ?? {}) as unknown as Record<string, unknown>;
    entry.cells += 1;
    if (cell.outcome === "verified-pass") {
      entry.verified += 1;
      entry.successTurns += numeric(metrics.turns);
      entry.successWallTimeMs += numeric(metrics.wallTimeMs);
      entry.successCostUsd += numeric(usage["costUsd"]);
    } else {
      entry.failed += 1;
    }
    entry.turns += numeric(metrics.turns);
    entry.wallTimeMs += numeric(metrics.wallTimeMs);
    entry.costUsd += numeric(usage["costUsd"]);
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
    entries.set(key, entry);
  }

  return [...entries.values()]
    .map((entry) => ({
      key: `${entry.tier}/${entry.front}`,
      tier: entry.tier,
      front: entry.front,
      cells: entry.cells,
      verified: entry.verified,
      ...(entry.verified === 0
        ? {}
        : {
            onSuccess: {
              cells: entry.verified,
              turns: entry.successTurns / entry.verified,
              wallTimeMs: entry.successWallTimeMs / entry.verified,
              costUsd: entry.successCostUsd / entry.verified,
            },
          }),
      ...(entry.scored === 0
        ? {}
        : {
            answerScore: {
              recall: entry.scoredRecall / entry.scored,
              precision: entry.scoredPrecision / entry.scored,
              scored: entry.scored,
            },
          }),
      failed: entry.failed,
      turns: entry.turns,
      wallTimeMs: entry.wallTimeMs,
      // Rounded to the micro-dollar the usage records already carry, so the file stays readable.
      costUsd: Math.round(entry.costUsd * 1e6) / 1e6,
      tokens: entry.tokens,
      toolCalls: entry.toolCalls,
      argumentCounts: entry.argumentCounts,
    }))
    .sort((left, right) => left.key.localeCompare(right.key));
}
