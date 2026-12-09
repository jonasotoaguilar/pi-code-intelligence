/**
 * Vocabulary of the context-visibility registry (O05, O-05/O-11).
 *
 * [ADR-0010](../../../docs/adrs/0010-context-visibility.md) decides what a registry may claim on
 * Pi 1.8.0: a result can be *proven* to be part of Pi's pre-request transcript at one request,
 * observed before any later handler ran. That is not proof of what the model received — a later
 * `context`/`context_with_system` handler, a forced prompt, a payload rewrite or compaction can
 * remove the evidence unobservably — so every positive answer says so, and nothing here is used to
 * omit, shorten or rewrite a delivered result.
 *
 * The states are a closed set. `unknown` is a first-class answer and `visible` does not exist,
 * because "the model saw it" is exactly the claim this package cannot prove.
 */

/** The closed set of answers a registry read can give. */
export const VISIBILITY_STATES = ["present", "pending", "absent", "invalidated", "unknown"] as const;
export type VisibilityState = (typeof VISIBILITY_STATES)[number];

/**
 * Why a claim that once existed is unusable now. `compaction`, `branch-switch` and
 * `session-restart` void every claim recorded before the event; `pruning` is about one result.
 */
export const INVALIDATION_REASONS = ["compaction", "pruning", "branch-switch", "session-restart"] as const;
export type InvalidationReason = (typeof INVALIDATION_REASONS)[number];

/** Events that void the whole earlier record of a runtime; pruning is per result and excluded. */
export type SessionInvalidationReason = Exclude<InvalidationReason, "pruning">;

/** Why no state can be stated at all: each reason names missing evidence, never a guess. */
export const VISIBILITY_UNKNOWN_REASONS = ["not-recorded", "other-branch", "parallel-unattributed"] as const;
export type VisibilityUnknownReason = (typeof VISIBILITY_UNKNOWN_REASONS)[number];

/**
 * The boundary of every positive claim: the transcript Pi composed *before* the request, which
 * this package observes before any later handler has run over it.
 */
export const CLAIM_BOUNDARY = "pre-request-transcript";

export const PRESENT_NOTE =
  "Present in Pi's pre-request transcript at this request, observed before any later handler ran. " +
  "This is not proof of what the model received, and the result is delivered in full regardless.";

export const PENDING_NOTE =
  "Delivered, and no later request has been observed yet: nothing about its visibility is established.";

export const ABSENT_NOTE =
  "A later request on this branch was observed and its pre-request transcript did not contain this " +
  "result; why it is gone was not observed.";

export const NOT_RECORDED_NOTE =
  "No delivery of this result was recorded in this runtime, so nothing about its visibility is known.";

export const OTHER_BRANCH_NOTE =
  "Every request observed after the delivery was on another branch or leaf, so it says nothing about " +
  "this result.";

export const PARALLEL_UNATTRIBUTED_NOTE =
  "A parallel batch straddled a request observation, and a result cannot appear in a request that " +
  "started before it existed, so that observation cannot be attributed to this result.";

/** One note per invalidation reason, so a read never has to invent its own wording. */
export const INVALIDATION_NOTES: Readonly<Record<InvalidationReason, string>> = Object.freeze({
  compaction:
    "A compaction was announced after this result was delivered: the earlier claim describes a " +
    "transcript that no longer exists.",
  pruning:
    "Another handler removed this result between the conversation and full-transcript observations of " +
    "the same request, so its presence in that request is unproven.",
  "branch-switch":
    "The session moved to another branch after this result was delivered: a claim from the previous " +
    "branch does not carry over.",
  "session-restart":
    "The extension runtime restarted (session replacement), so every claim from the previous runtime " +
    "is void.",
});

/** How many request entries one chain may hold; the chain says it was cut and why. */
export const MAX_CHAIN_ENTRIES = 8;

/** Deliveries kept before the oldest is dropped; a dropped result reads `unknown`/`not-recorded`. */
export const MAX_TRACKED_RESULTS = 512;

/** Request observations kept, so a long session cannot grow the evidence without bound. */
export const MAX_REQUEST_OBSERVATIONS = 256;

/** The positive claim: one request whose pre-request transcript provably held the result. */
export interface PresentClaim {
  readonly state: "present";
  /** The 1-based request ordinal the caller reported for the observation. */
  readonly request: number;
  readonly branchId: string;
  readonly leafId?: string;
  /** Always `pre-request-transcript`; the field exists so no caller can read this as the payload. */
  readonly boundary: typeof CLAIM_BOUNDARY;
  readonly note: string;
}

/** Delivered, and no later request has been observed yet. */
export interface PendingState {
  readonly state: "pending";
  readonly note: string;
}

/** A later observed request on the same branch did not carry the result; the cause is unobserved. */
export interface AbsentState {
  readonly state: "absent";
  readonly request: number;
  readonly branchId: string;
  readonly note: string;
}

/** A claim existed and an observed event made it unusable. */
export interface InvalidatedState {
  readonly state: "invalidated";
  readonly reason: InvalidationReason;
  /** The request that showed the invalidation, when the event was request-shaped. */
  readonly request?: number;
  readonly note: string;
}

/** Insufficient evidence for any of the above, with the missing evidence named. */
export interface UnknownState {
  readonly state: "unknown";
  readonly reason: VisibilityUnknownReason;
  readonly note: string;
}

export type ResultVisibility = PresentClaim | PendingState | AbsentState | InvalidatedState | UnknownState;
