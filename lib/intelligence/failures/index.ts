/**
 * E04 failure-aware retrieval: from a captured test or compiler report the output pipeline already
 * parsed, to the exact current source of the failures the stored comparison called *new* or
 * *modified*.
 *
 * The entry point is `retrieveFailures`:
 *
 * ```ts
 * const failures = await retrieveFailures(
 *   { comparison, record, ctx },
 *   { enabled: () => config.features.failureRetrieval },
 * );
 * ```
 *
 * - `comparison` is the O04 comparison (`compareCaptureDetail`) of the current capture against the
 *   baseline of the same operation fingerprint. It is the only authority on which failures are new;
 *   when it is `unknown`, nothing is derived. Fixed failures and unchanged failures retrieve
 *   nothing, and unchanged ones are never repeated.
 * - `record` is the normalized record the comparison compared (the current capture). It supplies
 *   each anchor's identity, its captured diagnostic and the location that diagnostic printed.
 * - `ctx` is the caller's own request context, so every read goes through the same authorized scope
 *   and current-byte verification as `explore`. A span that does not verify is reported in `stale`
 *   and never returned.
 *
 * Nothing in this slice executes a command, a test or a compiler, and nothing rewrites a capture:
 * the reads are the only I/O. `features.failureRetrieval` gates the whole path — off means no
 * derivation, no read and no comparison consulted.
 *
 * Bounds, all documented constants rather than per-call surprises: `DEFAULT_MAX_FAILURE_ANCHORS`
 * failures derived and `DEFAULT_MAX_FAILURE_SPANS` spans read, each reported as a coverage limit
 * (`failure-anchors-limit:<n>`, `failure-spans-limit:<n>`) when it bites, plus the call's own
 * `ctx.deadlineMs` (`failure-time-budget:exhausted:<n>ms`) and `ctx.signal`.
 *
 * This module is composed by the Bash result hook (`lib/pi/hooks/bash-result.ts`): a capture the
 * output pipeline already parsed as a failure report is compared against this session's record of
 * the same operation, and the verified spans, the limits and the unresolved locations are published
 * in the additive E02 annotation block. It requires `features.outputShaping` (the record comes from
 * the pipeline's own parse, never a second one) and it is gated by `features.failureRetrieval`
 * alone, so with that key off nothing is compared, read or appended.
 */

export {
  DEFAULT_MAX_FAILURE_ANCHORS,
  FAILURE_CHANGES,
  FAILURE_KINDS,
  FAILURE_REFUSALS,
  FAILURE_REPORT_ADAPTERS,
  deriveFailures,
  isFailureReportAdapter,
  type FailureAnchor,
  type FailureChange,
  type FailureComparison,
  type FailureCounts,
  type FailureDerivation,
  type FailureDerivationInput,
  type FailureDerivationOptions,
  type FailureKind,
  type FailureRefusal,
} from "./derive.ts";
export { failureAnnotationBlock, failureAnnotationLines } from "./annotation.ts";
export {
  DEFAULT_MAX_FAILURE_SPANS,
  retrieveFailures,
  type FailureRetrievalRequest,
  type FailureRetrievalResult,
  type FailureRetrievalSettings,
  type FailureSpan,
} from "./retrieve.ts";
