import type { Confidence, ContentKind, Freshness } from "../../../contracts/evidence.ts";
import type { ExploreItemKind } from "../../../contracts/tools.ts";

/**
 * One retrieval candidate before grouping and shaping.
 *
 * Candidates come from one provider call each, keep their provider's rank, and are fused before
 * they are displayed. `depth` records whether the candidate is initial evidence or the result of
 * bounded expansion, so expansion can never displace the direct answer.
 */

export type RelationDirection = "callers" | "callees";

export interface Candidate {
  readonly id: string;
  readonly provider: string;
  readonly operation: string;
  readonly kind: ExploreItemKind;
  readonly relativePath: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly symbol?: string;
  /** Graph symbol kind (`function`, `interface`, ...) when the provider reported one. */
  readonly symbolKind?: string;
  readonly signature?: string;
  readonly relatedSymbol?: string;
  readonly relation?: "calls" | "references";
  readonly direction?: RelationDirection;
  /** One-line text preview for a text match; the exact line, never a summary. */
  readonly preview?: string;
  readonly confidence: Confidence;
  readonly freshness: Freshness;
  readonly contentHash: string;
  /**
   * Content kind of a non-code candidate; absent means code, exactly as an absent `contentKind`
   * on a source ref does. It selects the candidate's own pool and group label, nothing else.
   */
  readonly contentKind?: ContentKind;
  /** Zero-based rank inside the provider list this candidate came from. */
  readonly rank: number;
  /** Position in the fused order; when present it drives display order across providers. */
  readonly order?: number;
  /** Zero for direct retrieval, one or two for bounded expansion. */
  readonly depth: number;
}

/** The last segment of a qualified symbol name, for matching against a query term. */
export function bareSymbolName(symbol: string | undefined): string | undefined {
  if (symbol === undefined) {
    return undefined;
  }
  const parts = symbol.split(/\.|::/);
  const last = parts[parts.length - 1];
  return last === undefined || last.length === 0 ? undefined : last;
}
