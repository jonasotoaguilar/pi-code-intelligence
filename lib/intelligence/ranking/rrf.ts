/**
 * Reciprocal rank fusion.
 *
 * Providers return rankings whose raw scores are not comparable (a structural match score is not a
 * ripgrep match order), so only positions are fused: `1 / (k + rank)` with a tunable constant.
 * The result is a deterministic total order with no confidence percentages.
 */

export const DEFAULT_RRF_K = 60;

export interface RankedInput {
  readonly source: string;
  /** Ids in rank order, best first. */
  readonly ids: readonly string[];
}

export interface FusedRank {
  readonly id: string;
  readonly score: number;
  readonly sources: ReadonlyArray<{ readonly source: string; readonly rank: number }>;
}

export function reciprocalRankFusion(lists: readonly RankedInput[], k: number = DEFAULT_RRF_K): FusedRank[] {
  const constant = k > 0 ? k : DEFAULT_RRF_K;
  const scores = new Map<string, number>();
  const sources = new Map<string, Array<{ source: string; rank: number }>>();

  for (const list of lists) {
    const seen = new Set<string>();
    for (const [index, id] of list.ids.entries()) {
      if (seen.has(id)) {
        continue;
      }
      seen.add(id);
      const rank = index + 1;
      scores.set(id, (scores.get(id) ?? 0) + 1 / (constant + rank));
      const entry = sources.get(id) ?? [];
      entry.push({ source: list.source, rank });
      sources.set(id, entry);
    }
  }

  return [...scores.entries()]
    .map(([id, score]) => ({ id, score, sources: sources.get(id) ?? [] }))
    .sort((left, right) => (right.score - left.score) || left.id.localeCompare(right.id));
}
