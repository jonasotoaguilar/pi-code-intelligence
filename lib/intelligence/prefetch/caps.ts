/**
 * The documented bounds of the scoped task prefetch (E03).
 *
 * Every bound is a constant of this module rather than a per-call surprise, and each one is
 * counted where it bites so a bounded gather can never present itself as a complete one:
 *
 * - `maxPaths` / `maxSymbols`: names read out of one task text. A long prompt never fans out.
 * - `maxQueries`: provider queries the whole arm may spend for a task, whatever it named.
 * - `maxCandidates`: candidates one provider call may return (passed to the retrieval budgets).
 * - `maxItems`: locations the published evidence block may carry.
 * - `maxBytes`: bytes of the published evidence block; the prompt section bound is larger than
 *   this, so the block this module renders always fits the section it is appended to.
 * - `deadlineMs`: wall clock of the whole arm, further capped by the caller's request deadline.
 * - `maxTaskTextChars`: characters of the task text the name extractor reads.
 *
 * The arm runs once per task, before the first model request, so its budget is deliberately
 * smaller than one `explore` call: a slow gather delays the turn it was meant to help.
 */

export interface PrefetchCaps {
  readonly maxPaths: number;
  readonly maxSymbols: number;
  readonly maxQueries: number;
  readonly maxCandidates: number;
  readonly maxItems: number;
  readonly maxBytes: number;
  readonly deadlineMs: number;
  readonly maxTaskTextChars: number;
}

export const DEFAULT_PREFETCH_CAPS: PrefetchCaps = Object.freeze({
  maxPaths: 3,
  maxSymbols: 3,
  maxQueries: 3,
  maxCandidates: 10,
  maxItems: 5,
  maxBytes: 1024,
  deadlineMs: 1_500,
  maxTaskTextChars: 8_192,
});

/** Caps with caller overrides; an absent override keeps the documented default. */
export function mergePrefetchCaps(overrides: Partial<PrefetchCaps> | undefined): PrefetchCaps {
  return { ...DEFAULT_PREFETCH_CAPS, ...(overrides ?? {}) };
}
