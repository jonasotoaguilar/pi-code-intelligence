/**
 * Pure metrics for the slice-0 `buildContext` arm (§9).
 *
 * Conventions (documented so a baseline number can be re-derived):
 * - Range level is primary: a delivered item matches a gold range when the
 *   file is the same (case-sensitive, repo-relative) and the inclusive line
 *   ranges overlap. This reuses the overlap rule of
 *   `benchmarks/retrieval/metrics.ts`.
 * - Precision = matched delivered / delivered (0 when nothing was delivered,
 *   matching the retrieval harness), recall = matched gold / gold (0 when
 *   gold is empty; abstention queries are scored by abstention instead),
 *   F1 = harmonic mean, 0 when precision + recall = 0.
 * - Utilization is a gold-use proxy, NOT an observed agent trace: the share
 *   of gold-matched delivered items that match the case's `goldUsed` ranges
 *   (default: all gold). A live agent's actually-used set is unmeasured here.
 * - Tokens are the bytes/4 estimate of the delivered evidence JSON, plus the
 *   facade's own budget accounting; both are labelled estimates.
 * - Duplicated = extra delivered items beyond the first per (file,start,end)
 *   key. Stale = freshness !== "current" or a contentHash that does not match
 *   the case file bytes supplied by the harness.
 */

import type { ContextBundle } from "../../lib/intelligence/context/engine.ts";
import type { GoldRangeLike } from "./corpus.ts";
import { estimateTokens } from "../retrieval/metrics.ts";
import { sha256 } from "./provider.ts";

export interface DeliveredItem {
  readonly file: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly id: string;
  readonly freshness: string;
  readonly contentHash: string;
}

export function deliveredItems(bundle: ContextBundle): DeliveredItem[] {
  const items: DeliveredItem[] = [];
  for (const evidence of bundle.codeEvidence) {
    const ref = evidence.refs[0];
    if (ref === undefined) continue;
    items.push({
      file: ref.relativePath,
      startLine: ref.startLine,
      endLine: ref.endLine,
      id: evidence.id,
      freshness: evidence.freshness,
      contentHash: ref.contentHash,
    });
  }
  return items;
}

export function overlaps(item: DeliveredItem, range: GoldRangeLike): boolean {
  return item.file === range.file && item.startLine <= range.endLine && item.endLine >= range.startLine;
}

export type AbstentionOutcome = "correct" | "false-abstention" | "false-positive" | "not-applicable";

export function abstentionOutcome(expectAbstain: boolean, delivered: number): AbstentionOutcome {
  if (!expectAbstain) return delivered === 0 ? "false-abstention" : "not-applicable";
  return delivered === 0 ? "correct" : "false-positive";
}

export interface CaseScore {
  readonly id: string;
  readonly delivered: number;
  readonly goldTotal: number;
  readonly matchedDelivered: number;
  readonly matchedGold: number;
  readonly precision: number;
  readonly recall: number;
  readonly f1: number;
  readonly filePrecision: number;
  readonly fileRecall: number;
  readonly utilization: number;
  readonly abstention: AbstentionOutcome;
  readonly estimatedTokens: number;
  readonly bundleTokens: number;
  readonly duplicated: number;
  readonly stale: number;
  readonly latencyMs: number;
  readonly stopReason: string;
  readonly coverageStatus: string;
}

export interface ScoreInput {
  readonly id: string;
  readonly gold: readonly GoldRangeLike[];
  readonly goldUsed?: readonly GoldRangeLike[];
  readonly expectAbstain: boolean;
  readonly bundle: ContextBundle;
  readonly latencyMs: number;
  /** Current file bytes by repo-relative path, for stale-hash detection. */
  readonly fileHashes?: Readonly<Record<string, string>>;
  /** Raw file contents; hashes are derived when `fileHashes` is absent. */
  readonly files?: Readonly<Record<string, string>>;
}

export function scoreCase(input: ScoreInput): CaseScore {
  const items = deliveredItems(input.bundle);
  const gold = input.gold;
  const goldUsed = input.goldUsed ?? gold;

  const matchedDelivered = items.filter((item) => gold.some((range) => overlaps(item, range))).length;
  const matchedGold = gold.filter((range) => items.some((item) => overlaps(item, range))).length;
  const precision = items.length === 0 ? 0 : matchedDelivered / items.length;
  const recall = gold.length === 0 ? 0 : matchedGold / gold.length;
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);

  const goldFiles = new Set(gold.map((range) => range.file));
  const deliveredFiles = [...new Set(items.map((item) => item.file))];
  const filePrecision =
    deliveredFiles.length === 0 ? 0 : deliveredFiles.filter((f) => goldFiles.has(f)).length / deliveredFiles.length;
  const fileRecall =
    goldFiles.size === 0 ? 0 : [...goldFiles].filter((f) => deliveredFiles.includes(f)).length / goldFiles.size;

  const matchedGoldDelivered = items.filter((item) => gold.some((range) => overlaps(item, range)));
  const usedMatched = matchedGoldDelivered.filter((item) =>
    goldUsed.some((range) => overlaps(item, range)),
  ).length;
  const utilization = matchedGoldDelivered.length === 0 ? 0 : usedMatched / matchedGoldDelivered.length;

  const keys = new Set<string>();
  let duplicated = 0;
  for (const item of items) {
    const key = `${item.file}:${item.startLine}:${item.endLine}`;
    if (keys.has(key)) duplicated += 1;
    else keys.add(key);
  }

  const hashes: Readonly<Record<string, string>> =
    input.fileHashes ?? Object.fromEntries(Object.entries(input.files ?? {}).map(([p, c]) => [p, sha256(c)]));
  const stale = items.filter(
    (item) => item.freshness !== "current" || (hashes[item.file] !== undefined && hashes[item.file] !== item.contentHash),
  ).length;

  return {
    id: input.id,
    delivered: items.length,
    goldTotal: gold.length,
    matchedDelivered,
    matchedGold,
    precision,
    recall,
    f1,
    filePrecision,
    fileRecall,
    utilization,
    abstention: abstentionOutcome(input.expectAbstain, items.length),
    estimatedTokens: estimateTokens(JSON.stringify(input.bundle.codeEvidence)),
    bundleTokens: input.bundle.budget.estimatedTokens,
    duplicated,
    stale,
    latencyMs: input.latencyMs,
    stopReason: input.bundle.stopReason,
    coverageStatus: input.bundle.coverage.status,
  };
}

/* ------------------------------------------------------------------ */
/* Stratified aggregation                                              */
/* ------------------------------------------------------------------ */

export interface StratumKey {
  readonly language: string;
  readonly family: string;
  readonly tier: string;
  readonly corpus: string;
}

export interface StratumScore extends StratumKey {
  readonly n: number;
  readonly goldQueries: number;
  readonly abstentionQueries: number;
  readonly abstentionCorrect: number;
  /** Micro (pooled TP/FP/FN) range precision/recall/F1 over gold-bearing cases. */
  readonly precisionMicro: number;
  readonly recallMicro: number;
  readonly f1Micro: number;
  /** Macro (mean per-query) range precision/recall/F1 over gold-bearing cases. */
  readonly precisionMacro: number;
  readonly recallMacro: number;
  readonly f1Macro: number;
  readonly utilization: number;
  readonly meanDelivered: number;
  readonly meanEstimatedTokens: number;
  readonly latencyP50Ms: number;
  readonly latencyP95Ms: number;
  readonly duplicated: number;
  readonly stale: number;
}

export function percentile(values: readonly number[], fraction: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return sorted[index] ?? 0;
}

function mean(values: readonly number[]): number {
  return values.length === 0 ? 0 : values.reduce((sum, v) => sum + v, 0) / values.length;
}

export function aggregateStratum(key: StratumKey, scores: readonly CaseScore[]): StratumScore {
  const goldBearing = scores.filter((s) => s.goldTotal > 0);
  const abstaining = scores.filter((s) => s.abstention === "correct" || s.abstention === "false-positive");
  const tp = goldBearing.reduce((sum, s) => sum + s.matchedDelivered, 0);
  const deliveredGold = goldBearing.reduce((sum, s) => sum + s.delivered, 0);
  const matchedGold = goldBearing.reduce((sum, s) => sum + s.matchedGold, 0);
  const goldTotal = goldBearing.reduce((sum, s) => sum + s.goldTotal, 0);
  const precisionMicro = deliveredGold === 0 ? 0 : tp / deliveredGold;
  const recallMicro = goldTotal === 0 ? 0 : matchedGold / goldTotal;
  const f1Micro =
    precisionMicro + recallMicro === 0 ? 0 : (2 * precisionMicro * recallMicro) / (precisionMicro + recallMicro);
  return {
    ...key,
    n: scores.length,
    goldQueries: goldBearing.length,
    abstentionQueries: abstaining.length,
    abstentionCorrect: abstaining.filter((s) => s.abstention === "correct").length,
    precisionMicro,
    recallMicro,
    f1Micro,
    precisionMacro: mean(goldBearing.map((s) => s.precision)),
    recallMacro: mean(goldBearing.map((s) => s.recall)),
    f1Macro: mean(goldBearing.map((s) => s.f1)),
    utilization: mean(scores.map((s) => s.utilization)),
    meanDelivered: mean(scores.map((s) => s.delivered)),
    meanEstimatedTokens: mean(scores.map((s) => s.estimatedTokens)),
    latencyP50Ms: percentile(scores.map((s) => s.latencyMs), 0.5),
    latencyP95Ms: percentile(scores.map((s) => s.latencyMs), 0.95),
    duplicated: scores.reduce((sum, s) => sum + s.duplicated, 0),
    stale: scores.reduce((sum, s) => sum + s.stale, 0),
  };
}

export function stratify(
  cases: readonly { readonly score: CaseScore; readonly key: StratumKey }[],
  pick: (key: StratumKey) => string,
): Map<string, StratumScore> {
  const groups = new Map<string, { key: StratumKey; scores: CaseScore[] }>();
  for (const entry of cases) {
    const groupKey = pick(entry.key);
    const group = groups.get(groupKey) ?? { key: entry.key, scores: [] };
    group.scores.push(entry.score);
    groups.set(groupKey, group);
  }
  const out = new Map<string, StratumScore>();
  for (const [groupKey, group] of [...groups.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    out.set(groupKey, aggregateStratum(group.key, group.scores));
  }
  return out;
}

export function fmt(value: number, digits = 3): string {
  return value.toFixed(digits);
}
