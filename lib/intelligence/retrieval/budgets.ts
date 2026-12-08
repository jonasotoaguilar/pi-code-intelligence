/**
 * Retrieval budgets for one `explore` call (TECHNICAL_SPEC §3, "proposed starting budgets").
 *
 * They are internal: the public tool exposes one query and one optional scope. Every bound is
 * soft for an explicit location and hard for expansion, and hitting one is reported as a limit
 * instead of being hidden.
 */

export interface ExploreBudgets {
  /** Candidate bound per provider call. */
  readonly initialCandidates: number;
  /** Model-visible tokens allowed in the answer, estimated as bytes/4. */
  readonly maxModelTokens: number;
  /** Locations the answer may contain in total. */
  readonly maxItems: number;
  /** Lines of source included for one primary item. */
  readonly snippetMaxLines: number;
  /** Primary items that carry source text. */
  readonly snippetMaxItems: number;
  /** Reserved slots for production definitions of the matched symbol. */
  readonly primarySlots: number;
  /** Items kept per evidence group. */
  readonly perGroupLimit: number;
  /** Definitions whose callers are expanded at depth one. */
  readonly expansionTargets: number;
  /** Bound of one relationship call. */
  readonly expansionLimit: number;
  /** Extra time expansion may take after the initial retrieval. */
  readonly extraRetrievalMs: number;
  /** Whole-call bound, further capped by the request deadline. */
  readonly deadlineMs: number;
  /** Bound of the one permitted lazy index creation. */
  readonly lazyInitMs: number;
  /** Query terms looked up; a long natural-language query never fans out. */
  readonly maxTerms: number;
}

export const DEFAULT_EXPLORE_BUDGETS: ExploreBudgets = Object.freeze({
  initialCandidates: 50,
  maxModelTokens: 2_000,
  maxItems: 24,
  snippetMaxLines: 40,
  snippetMaxItems: 3,
  primarySlots: 3,
  perGroupLimit: 8,
  expansionTargets: 2,
  expansionLimit: 10,
  extraRetrievalMs: 1_500,
  deadlineMs: 30_000,
  lazyInitMs: 20_000,
  maxTerms: 2,
});

/** Estimated model-visible tokens of one location line, when no source text is shown. */
export const LOCATION_TOKEN_COST = 8;

export function mergeBudgets(overrides: Partial<ExploreBudgets> | undefined): ExploreBudgets {
  return { ...DEFAULT_EXPLORE_BUDGETS, ...(overrides ?? {}) };
}
