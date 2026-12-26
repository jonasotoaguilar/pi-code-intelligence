import type { GoldRange, GoldRelation, RetrievedItem } from "./types.ts";

/**
 * Pure retrieval metrics (BENCHMARKS §5).
 *
 * File level and range level are computed separately, an item counts for a gold range when the
 * two ranges overlap in the same file, and the token-budgeted variant walks the arm's own order
 * until the shared budget is spent. Nothing here is arm-specific.
 */

export interface LevelScore {
  readonly recallAt5: number;
  readonly recallAt10: number;
  readonly recallAtBudget: number;
  readonly precisionAt10: number;
  readonly mrr: number;
}

/**
 * Span-level line metrics, all dimensionless ratios in [0, 1] whose unit is LINES
 * (inclusive line counts), not ranges: recall = covered gold lines / gold lines,
 * precision = covered gold lines / returned lines in files that have gold, and
 * f1 = harmonic mean of the two. Unlike {@link overlapsGold} they credit partial
 * coverage proportionally, so a 1-line hit on a 30-line gold range recalls 1/30.
 */
export interface SpanLineScore {
  readonly recall: number;
  readonly precision: number;
  readonly f1: number;
}

export interface QueryScore {
  readonly files: LevelScore;
  readonly ranges: LevelScore;
  /** Line-level span score over the first 10 items; see {@link SpanLineScore}. */
  readonly spanLines: SpanLineScore;
  /** Recall milestones reported by BENCHMARKS §5 as diagnostics, not as the headline. */
  readonly recallAt24: number;
  readonly rangeRecallAt24: number;
}

/** Estimated model-visible tokens: bytes/4, labeled an estimate wherever it is shown. */
export function estimateTokens(text: string): number {
  return Math.ceil(Buffer.byteLength(text, "utf8") / 4);
}

function sameFile(item: RetrievedItem, range: GoldRange): boolean {
  return item.file === range.file;
}

/** Inclusive overlap in one file: a symbol body and a one-line text hit both match. */
export function overlapsGold(item: RetrievedItem, range: GoldRange): boolean {
  return sameFile(item, range) && item.startLine <= range.endLine && item.endLine >= range.startLine;
}

export function matchedRanges(item: RetrievedItem, gold: readonly GoldRange[]): GoldRange[] {
  return gold.filter((range) => overlapsGold(item, range));
}

export function matchedFiles(item: RetrievedItem, gold: readonly GoldRange[]): string[] {
  return gold.filter((range) => sameFile(item, range)).map((range) => range.file);
}

/**
 * Empty-gold recall convention for THIS harness: 0. A no-gold query has no denominator; its
 * outcome is scored separately by {@link abstentionOutcome}, and recall 0 reads as "nothing
 * relevant was retrieved". Deliberately NOT the CIE harness convention
 * (`benchmarks/cie/compare.ts` `setMetrics`, empty expected => recall 1, vacuous set equality):
 * never compare a raw recall across the two harnesses when the gold/expected set is empty.
 */
export const EMPTY_GOLD_RECALL = 0;

/**
 * The one deterministic, agent-achievable arm-A output: the first (identifier) extraction.
 * Selecting between extractions by gold recall@10 (the former `pickBestA`) is an oracle no real
 * agent has; both fixed extractions are still reported separately (`A/identifier`, `A/literal`).
 */
export function deterministicArmA<T>(variants: readonly T[]): T {
  const first = variants[0];
  if (first === undefined) {
    throw new Error("arm A produced no output");
  }
  return first;
}

/** `relevant gold items in top k / total gold` at file level. */
export function recallFiles(items: readonly RetrievedItem[], gold: readonly GoldRange[], k: number): number {
  const total = new Set(gold.map((range) => range.file)).size;
  if (total === 0) {
    return EMPTY_GOLD_RECALL;
  }
  const found = new Set<string>();
  for (const item of items.slice(0, k)) {
    for (const file of matchedFiles(item, gold)) {
      found.add(file);
    }
  }
  return found.size / total;
}

/** `relevant gold items in top k / total gold` at range level. */
export function recallRanges(items: readonly RetrievedItem[], gold: readonly GoldRange[], k: number): number {
  if (gold.length === 0) {
    return EMPTY_GOLD_RECALL;
  }
  let found = 0;
  for (const range of gold) {
    const hit = items.slice(0, k).some((item) => overlapsGold(item, range));
    if (hit) {
      found += 1;
    }
  }
  return found / gold.length;
}

/** `relevant retrieved / retrieved count` at range level, over the first k items. */
export function precisionRanges(items: readonly RetrievedItem[], gold: readonly GoldRange[], k: number): number {
  const considered = items.slice(0, k);
  if (considered.length === 0) {
    return 0;
  }
  const relevant = considered.filter((item) => matchedRanges(item, gold).length > 0).length;
  return relevant / considered.length;
}

/** Total lines in the union of inclusive [start, end] intervals (overlaps counted once). */
function unionLineCount(intervals: readonly { readonly start: number; readonly end: number }[]): number {
  if (intervals.length === 0) return 0;
  const sorted = [...intervals].sort((a, b) => a.start - b.start || a.end - b.end);
  let total = 0;
  let curStart = sorted[0]?.start ?? 0;
  let curEnd = sorted[0]?.end ?? 0;
  for (const iv of sorted.slice(1)) {
    if (iv.start <= curEnd + 1) {
      curEnd = Math.max(curEnd, iv.end);
    } else {
      total += curEnd - curStart + 1;
      curStart = iv.start;
      curEnd = iv.end;
    }
  }
  return total + (curEnd - curStart + 1);
}

/**
 * Line counts behind {@link SpanLineScore} over the first k items, in LINES: gold lines
 * are the union of gold ranges per file, covered lines the union of their intersections
 * with returned ranges, and returned lines the union of returned ranges in gold files.
 */
function spanLineCounts(
  items: readonly RetrievedItem[],
  gold: readonly GoldRange[],
  k: number,
): { readonly goldLines: number; readonly coveredLines: number; readonly returnedLines: number } {
  const considered = items.slice(0, k);
  const goldFiles = new Set(gold.map((r) => r.file));
  // Lines are only comparable within one file, so every union is taken per file and summed.
  const byFile = (intervals: readonly { readonly file: string; readonly start: number; readonly end: number }[]): number => {
    const grouped = new Map<string, { start: number; end: number }[]>();
    for (const iv of intervals) grouped.set(iv.file, [...(grouped.get(iv.file) ?? []), iv]);
    return [...grouped.values()].reduce((sum, list) => sum + unionLineCount(list), 0);
  };
  const goldLines = byFile(gold.map((r) => ({ file: r.file, start: r.startLine, end: r.endLine })));
  const intersections: { file: string; start: number; end: number }[] = [];
  for (const range of gold) {
    for (const item of considered) {
      if (item.file !== range.file) continue;
      const start = Math.max(item.startLine, range.startLine);
      const end = Math.min(item.endLine, range.endLine);
      if (start <= end) intersections.push({ file: range.file, start, end });
    }
  }
  const returnedLines = byFile(
    considered.filter((item) => goldFiles.has(item.file)).map((item) => ({ file: item.file, start: item.startLine, end: item.endLine })),
  );
  return { goldLines, coveredLines: byFile(intersections), returnedLines };
}

/** Line recall over the first k items: covered gold lines / gold lines (LINES). Empty gold: {@link EMPTY_GOLD_RECALL}. */
export function lineRecall(items: readonly RetrievedItem[], gold: readonly GoldRange[], k: number): number {
  const { goldLines, coveredLines } = spanLineCounts(items, gold, k);
  return goldLines === 0 ? EMPTY_GOLD_RECALL : coveredLines / goldLines;
}

/** Line precision over the first k items: covered gold lines / returned lines in gold files (LINES). */
export function linePrecision(items: readonly RetrievedItem[], gold: readonly GoldRange[], k: number): number {
  const { coveredLines, returnedLines } = spanLineCounts(items, gold, k);
  return returnedLines === 0 ? 0 : coveredLines / returnedLines;
}

/** Harmonic mean of {@link lineRecall} and {@link linePrecision}; 0 when both are 0. */
export function lineF1(items: readonly RetrievedItem[], gold: readonly GoldRange[], k: number): number {
  const recall = lineRecall(items, gold, k);
  const precision = linePrecision(items, gold, k);
  return recall + precision === 0 ? 0 : (2 * recall * precision) / (recall + precision);
}

/** The three span-level line metrics together over the first k items. */
export function spanLineScore(items: readonly RetrievedItem[], gold: readonly GoldRange[], k: number): SpanLineScore {
  const { goldLines, coveredLines, returnedLines } = spanLineCounts(items, gold, k);
  const recall = goldLines === 0 ? EMPTY_GOLD_RECALL : coveredLines / goldLines;
  const precision = returnedLines === 0 ? 0 : coveredLines / returnedLines;
  return { recall, precision, f1: recall + precision === 0 ? 0 : (2 * recall * precision) / (recall + precision) };
}

/** `relevant retrieved / retrieved count` at file level, over distinct files in the first k items. */
export function precisionFiles(items: readonly RetrievedItem[], gold: readonly GoldRange[], k: number): number {
  const files: string[] = [];
  for (const item of items.slice(0, k)) {
    if (!files.includes(item.file)) {
      files.push(item.file);
    }
  }
  if (files.length === 0) {
    return 0;
  }
  const goldFiles = new Set(gold.map((range) => range.file));
  return files.filter((file) => goldFiles.has(file)).length / files.length;
}

/** Mean reciprocal rank of the first item that matches any gold evidence; 0 when none does. */
export function reciprocalRank(items: readonly RetrievedItem[], gold: readonly GoldRange[], level: "file" | "range"): number {
  for (const [index, item] of items.entries()) {
    const hit = level === "file" ? matchedFiles(item, gold).length > 0 : matchedRanges(item, gold).length > 0;
    if (hit) {
      return 1 / (index + 1);
    }
  }
  return 0;
}

/** The prefix of the arm's order whose cumulative estimated cost stays inside the budget. */
export function budgetedPrefix(items: readonly RetrievedItem[], budget: number): RetrievedItem[] {
  const kept: RetrievedItem[] = [];
  let spent = 0;
  for (const item of items) {
    if (kept.length > 0 && spent + item.cost > budget) {
      break;
    }
    spent += item.cost;
    kept.push(item);
  }
  return kept;
}

function levelScore(items: readonly RetrievedItem[], gold: readonly GoldRange[], budget: number, level: "file" | "range"): LevelScore {
  const recall = level === "file" ? recallFiles : recallRanges;
  const precision = level === "file" ? precisionFiles : precisionRanges;
  const budgeted = budgetedPrefix(items, budget);
  return {
    recallAt5: recall(items, gold, 5),
    recallAt10: recall(items, gold, 10),
    recallAtBudget: recall(budgeted, gold, budgeted.length),
    precisionAt10: precision(items, gold, 10),
    mrr: reciprocalRank(items, gold, level),
  };
}

export function scoreQuery(
  items: readonly RetrievedItem[],
  gold: readonly GoldRange[],
  budget: number,
): QueryScore {
  return {
    files: levelScore(items, gold, budget, "file"),
    ranges: levelScore(items, gold, budget, "range"),
    spanLines: spanLineScore(items, gold, 10),
    recallAt24: recallFiles(items, gold, 24),
    rangeRecallAt24: recallRanges(items, gold, 24),
  };
}

/**
 * Relation precision: of the relation-typed items an arm returned, how many name a verified
 * caller/callee pair. An arm that returns no relation-typed evidence is reported as `undefined`
 * instead of a fabricated zero.
 */
export function relationPrecision(
  items: readonly RetrievedItem[],
  relations: readonly GoldRelation[],
): { readonly returned: number; readonly correct: number; readonly precision: number | undefined } {
  const relationItems = items.filter((item) => item.relation !== undefined);
  if (relationItems.length === 0) {
    return { returned: 0, correct: 0, precision: undefined };
  }
  const correct = relationItems.filter((item) =>
    relations.some(
      (relation) =>
        relation.callerFile === item.file &&
        item.startLine <= relation.callerEndLine &&
        item.endLine >= relation.callerStartLine &&
        (item.symbol === undefined || item.symbol === relation.callerSymbol),
    ),
  ).length;
  return { returned: relationItems.length, correct, precision: correct / relationItems.length };
}

export function relationRecall(
  items: readonly RetrievedItem[],
  relations: readonly GoldRelation[],
): number {
  if (relations.length === 0) {
    return 0;
  }
  const found = relations.filter((relation) =>
    items.some(
      (item) =>
        item.relation !== undefined &&
        relation.callerFile === item.file &&
        item.startLine <= relation.callerEndLine &&
        item.endLine >= relation.callerStartLine &&
        (item.symbol === undefined || item.symbol === relation.callerSymbol),
    ),
  ).length;
  return found / relations.length;
}

/** Items that name a declared near-miss symbol (for example the deprecated duplicate). */
export function distractorHits(items: readonly RetrievedItem[], distractors: readonly string[]): number {
  return items.filter((item) => item.symbol !== undefined && distractors.includes(item.symbol)).length;
}

/**
 * Abstention scoring (BENCHMARKS §5: "for no-gold assess correct abstention separately").
 * A gold query that returns nothing is a miss, not an abstention, so it is `not-applicable`.
 */
export function abstentionOutcome(
  expectAbstain: boolean,
  returnedItems: number,
): "correct" | "false-abstention" | "false-positive" | "not-applicable" {
  if (!expectAbstain) {
    return returnedItems === 0 ? "false-abstention" : "not-applicable";
  }
  return returnedItems === 0 ? "correct" : "false-positive";
}

export function average(values: readonly number[]): number {
  if (values.length === 0) {
    return 0;
  }
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

export function percentile(values: readonly number[], fraction: number): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return sorted[index] ?? 0;
}

/**
 * Mean of repeated scorings of the same query and arm.
 *
 * The textual baseline is scored once per repetition because ripgrep's parallel traversal order
 * changes which hits fill the first k slots; the reported figure is the mean over those runs, not
 * one lucky ordering.
 */
export function meanScores(scores: readonly QueryScore[]): QueryScore {
  const meanOf = (pick: (score: QueryScore) => number): number => average(scores.map(pick));
  return {
    files: {
      recallAt5: meanOf((score) => score.files.recallAt5),
      recallAt10: meanOf((score) => score.files.recallAt10),
      recallAtBudget: meanOf((score) => score.files.recallAtBudget),
      precisionAt10: meanOf((score) => score.files.precisionAt10),
      mrr: meanOf((score) => score.files.mrr),
    },
    ranges: {
      recallAt5: meanOf((score) => score.ranges.recallAt5),
      recallAt10: meanOf((score) => score.ranges.recallAt10),
      recallAtBudget: meanOf((score) => score.ranges.recallAtBudget),
      precisionAt10: meanOf((score) => score.ranges.precisionAt10),
      mrr: meanOf((score) => score.ranges.mrr),
    },
    spanLines: {
      recall: meanOf((score) => score.spanLines.recall),
      precision: meanOf((score) => score.spanLines.precision),
      f1: meanOf((score) => score.spanLines.f1),
    },
    recallAt24: meanOf((score) => score.recallAt24),
    rangeRecallAt24: meanOf((score) => score.rangeRecallAt24),
  };
}
