/**
 * What one task's prefetch decided, and the reason text every diagnostic prints.
 *
 * `gathers` is the count of gathers this task paid for, so a later turn can be reported as a reuse
 * without re-reading anything; `queries` is what the gather actually spent. The decision is one of
 * two states — injected or skipped — and a skip always carries a reason code from the closed union
 * below, so "nothing to prefetch" and "prefetch failed" can never be confused.
 */

import type { PrefetchGatherResult } from "./gather.ts";

export const PREFETCH_SKIP_REASONS = [
  "feature-off",
  "prompt-forced",
  "not-a-user-task",
  "role-excluded",
  "nothing-named",
  "path-only",
  "empty-result",
  "weak-match",
  "over-bound",
  "failed",
] as const;
export type PrefetchSkipReason = (typeof PREFETCH_SKIP_REASONS)[number];

export type PrefetchDecision =
  | { readonly status: "injected"; readonly items: number; readonly bytes: number; readonly text: string }
  | { readonly status: "skipped"; readonly reason: PrefetchSkipReason; readonly detail?: string };

export interface PrefetchOutcome {
  readonly decision: PrefetchDecision;
  /** Gathers the task paid for: at most one, and zero on a later turn of the same task. */
  readonly gathers: number;
  /** Provider queries the gather spent. */
  readonly queries: number;
  /** True when this turn reused the evidence gathered for the same task. */
  readonly reused: boolean;
}

/** One human clause per reason; `doctor` prints these, so a reason is never a bare code. */
export const PREFETCH_SKIP_REASON_TEXT: Readonly<Record<PrefetchSkipReason, string>> = {
  "feature-off": "features.prefetch is off",
  "prompt-forced": "another extension replaced the system prompt",
  "not-a-user-task": "the run did not start from a user prompt",
  "role-excluded": "the resolved role does not focus prefetch",
  "nothing-named": "nothing to prefetch: the task names no path or symbol",
  "path-only": "nothing to prefetch: the task names only paths",
  "empty-result": "nothing to prefetch: the named symbols resolved to no location",
  "weak-match": "nothing to prefetch: the only matches are configuration or documentation",
  "over-bound": "nothing to prefetch: the evidence did not fit the prompt section bound",
  failed: "prefetch failed",
};

/** A skip that spent no query and no gather. */
export function skippedPrefetch(reason: PrefetchSkipReason, detail?: string): PrefetchOutcome {
  return {
    decision: { status: "skipped", reason, ...(detail === undefined ? {} : { detail }) },
    gathers: 0,
    queries: 0,
    reused: false,
  };
}

/** What a gathered result means for the prompt: an appended block, or the reason there is none. */
export function outcomeOfGather(result: PrefetchGatherResult, gathers: number): PrefetchOutcome {
  const base = { gathers, queries: result.queries, reused: false } as const;
  if (result.status === "found" && result.text !== undefined) {
    return {
      ...base,
      decision: { status: "injected", items: result.items.length, bytes: result.bytes, text: result.text },
    };
  }
  const reason: PrefetchSkipReason =
    result.status === "found"
      ? "empty-result"
      : result.status === "nothing-named"
        ? "nothing-named"
        : result.status === "path-only"
          ? "path-only"
          : result.status === "weak"
            ? "weak-match"
            : result.status === "failed"
              ? "failed"
              : "empty-result";
  return {
    ...base,
    decision: { status: "skipped", reason, ...(result.reason === undefined ? {} : { detail: result.reason }) },
  };
}

/** The same outcome, reported as the reuse it is: no gather, no query, same decision. */
export function reusedOutcome(previous: PrefetchOutcome): PrefetchOutcome {
  return { ...previous, reused: true };
}
