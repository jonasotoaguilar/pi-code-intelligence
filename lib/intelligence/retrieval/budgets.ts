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
  /** Whole-call bound, further capped by the request deadline. */
  readonly deadlineMs: number;
  /** Bound of the one permitted lazy index creation. */
  readonly lazyInitMs: number;
  /** Query terms looked up; a long natural-language query never fans out. */
  readonly maxTerms: number;
  /** Knowledge resources one call may extract, after discovery returned their locations. */
  readonly knowledgeCandidates: number;
  /**
   * Answer items reserved for each selected knowledge kind, so a pool of code matches can never
   * outvote the documented constraint or configuration setting that was asked for.
   */
  readonly knowledgeSlots: number;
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
  deadlineMs: 30_000,
  lazyInitMs: 20_000,
  maxTerms: 2,
  knowledgeCandidates: 3,
  knowledgeSlots: 2,
});

/** Estimated model-visible tokens of one location line, when no source text is shown. */
export const LOCATION_TOKEN_COST = 8;

export function mergeBudgets(overrides: Partial<ExploreBudgets> | undefined): ExploreBudgets {
  return { ...DEFAULT_EXPLORE_BUDGETS, ...(overrides ?? {}) };
}

/**
 * The budgets a query needs, given what it asks for.
 *
 * `initialCandidates: 50` and `perGroupLimit: 8` are right for a lookup that asks where one thing is:
 * they bound a relevance answer. They are wrong for a question that asks for a set, and measurably so:
 * a 28-file enumeration came back as 8 files, because the answer was cut before ranking mattered
 * (odd/tasks/explore-capability.md, L5-L6). An enumeration question widens the three caps that cut the
 * set and keeps the two that bound cost, so the tokens and the deadline a caller pays stay theirs.
 */
const ENUMERATION_PATTERN = /\b(which|list|all|every|each|how many)\b/i;

/**
 * The relation shapes, which ask for a set too and in none of the enumeration words: `explore` owns
 * callers, impact, flow and complete sets (odd/tasks/tool-surface.md, S4), and "who calls X" is the
 * canonical structural question. It was answered with the lookup caps and truncated for exactly that
 * reason. A bare identifier is still a lookup: these are phrases, not a word list a symbol matches.
 */
const RELATION_PATTERN = /\b(who calls|who uses|callers of|what breaks|depends on|references)\b/i;

/** Keep every explicitly named file in a multi-file request inside the lookup window. */
export function widenForExplicitPaths(explicitPaths: readonly string[], budgets: ExploreBudgets): ExploreBudgets {
  const required = Math.min(5, new Set(explicitPaths).size);
  if (required <= budgets.maxTerms) {
    return budgets;
  }
  return { ...budgets, maxTerms: required };
}

/** A question explicitly asking for test evidence, distinct from a bare symbol named `tests`. */
const TEST_DEMAND_PATTERN = new RegExp(
  [
    // Interrogatives may name one test (`which test covers X`); action verbs need the plural so
    // a symbol lookup like `find spec` is not reclassified as a tests request.
    String.raw`\b(?:which|what)\s+(?:(?:the|any|all|regression|existing|relevant)\s+)*(?:tests?|specs?)\b`,
    String.raw`\b(?:list|find|show|give)\s+(?:(?:the|any|all|regression|existing|relevant)\s+)*(?:tests|specs)\b`,
    String.raw`\bwhere\s+(?:are|is)\s+(?:(?:the|any|all)\s+)*(?:tests|specs)\b`,
    String.raw`\b(?:tests?|specs?|test\s+(?:cases?|files?|suites?))\s+(?:that|which|cover(?:ing|s)?|exercise(?:s)?|test(?:s)?|verify|verifies|check(?:s)?|for|of)\b`,
    String.raw`\b(?:test\s+coverage|covered\s+by\s+(?:tests?|specs?)|regression\s+tests?)\b`,
  ].join("|"),
  "i",
);

/** Whether the question asks for tests, so test candidates deserve bounded priority. */
export function asksForTests(query: string): boolean {
  return TEST_DEMAND_PATTERN.test(query);
}

/** Whether the question asks for a set of files rather than the location of one thing. */
export function asksForASet(query: string): boolean {
  return ENUMERATION_PATTERN.test(query) || RELATION_PATTERN.test(query);
}

/** Widened caps for a set question; a lookup, or a caller's own wider budget, passes through. */
export function widenForEnumeration(query: string, budgets: ExploreBudgets): ExploreBudgets {
  if (!asksForASet(query)) {
    return budgets;
  }
  const widened: ExploreBudgets = {
    ...budgets,
    initialCandidates: Math.max(budgets.initialCandidates, 400),
    perGroupLimit: Math.max(budgets.perGroupLimit, 60),
    maxItems: Math.max(budgets.maxItems, 120),
  };
  const unchanged =
    widened.initialCandidates === budgets.initialCandidates &&
    widened.perGroupLimit === budgets.perGroupLimit &&
    widened.maxItems === budgets.maxItems;
  return unchanged ? budgets : widened;
}
