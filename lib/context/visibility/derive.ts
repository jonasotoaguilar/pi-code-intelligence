import {
  ABSENT_NOTE,
  CLAIM_BOUNDARY,
  INVALIDATION_NOTES,
  MAX_CHAIN_ENTRIES,
  NOT_RECORDED_NOTE,
  OTHER_BRANCH_NOTE,
  PARALLEL_UNATTRIBUTED_NOTE,
  PENDING_NOTE,
  PRESENT_NOTE,
  type ResultVisibility,
  type SessionInvalidationReason,
} from "./states.ts";

/**
 * Derivation of the two reads over recorded evidence: the current state of one result and the
 * chain of requests that provably carried it.
 *
 * Both are one ordered walk of the same evidence, so they cannot disagree. Each recorded observation
 * becomes exactly one point, in sequence order:
 *
 * - `other-branch`: the transcript was another branch or leaf, so it says nothing about this result.
 * - `unattributed`: a sibling of the same parallel batch arrived after the observation. A result
 *   cannot appear in a request that started before it existed, so this observation cannot be
 *   attributed either way ([ADR-0010](../../../docs/adrs/0010-context-visibility.md) (d)).
 * - `pruned`: the package's own `context` observation of this request carried the result and its own
 *   `context_with_system` observation of the same request did not. That is the only pruning this
 *   package can see; a later `context_with_system` handler is invisible, which is why a claim here
 *   is never presented as what the model received.
 * - `present` / `absent`: the pre-request transcript did / did not carry it.
 *
 * Session invalidations (compaction, branch switch, session restart) are points too, so a claim
 * recorded before one loses to it and a claim recorded after one wins: a switch back to the
 * original branch restores evidence, exactly as the probe observed.
 */

/** One captured result this runtime delivered, with the batch its siblings share. */
export interface DeliveryEvidence {
  readonly seq: number;
  readonly recordId: string;
  readonly callId: string;
  readonly toolName: string;
  readonly branchId: string;
  readonly leafId?: string;
  /** Results of one parallel batch share this id; a lone call is its own batch. */
  readonly batchId: string;
}

/** One observation of a pre-request transcript (`context_with_system`) for one request. */
export interface RequestObservation {
  readonly seq: number;
  /** 1-based request ordinal as the caller reported it; never derived from the registry's own count. */
  readonly request: number;
  readonly branchId: string;
  readonly leafId?: string;
  /** Tool call ids of the tool results the transcript carried. */
  readonly toolCallIds: ReadonlySet<string>;
  /** The same request's conversation list (`context`), used only to detect in-request pruning. */
  readonly contextToolCallIds?: ReadonlySet<string>;
}

/** One announced event that voids earlier claims for the whole runtime. */
export interface InvalidationEvidence {
  readonly seq: number;
  readonly kind: SessionInvalidationReason;
  readonly request?: number;
}

/** Everything the derivation may look at for one result; the registry builds it per read. */
export interface ChainEvidence {
  readonly delivery: DeliveryEvidence;
  readonly observations: readonly RequestObservation[];
  readonly invalidations: readonly InvalidationEvidence[];
  /** Delivery sequence numbers of every result of the same parallel batch, this one included. */
  readonly batchDeliverySeqs: readonly number[];
}

/** One request whose pre-request transcript provably carried the result. */
export interface ChainEntry {
  readonly request: number;
  readonly branchId: string;
  readonly leafId?: string;
}

/** Why the chain stops where it does. */
export const CHAIN_STOP_REASONS = [
  "absent",
  "pruning",
  "compaction",
  "branch-switch",
  "session-restart",
  "parallel-unattributed",
  "other-branch",
  "entry-bound",
  "no-later-request",
] as const;
export type ChainStopReason = (typeof CHAIN_STOP_REASONS)[number];

/** Why nothing at all could be reconstructed. */
export const CHAIN_UNRECONSTRUCTABLE_REASONS = ["not-recorded", "no-observation-after-delivery"] as const;
export type ChainUnreconstructableReason = (typeof CHAIN_UNRECONSTRUCTABLE_REASONS)[number];

/**
 * The requests that carried one result, in order. `entries` is bounded by
 * {@link MAX_CHAIN_ENTRIES}; `stoppedBy` names the boundary that ended it, so a short chain is
 * never mistaken for the whole history.
 */
export type VisibilityChain =
  | {
      readonly kind: "chain";
      readonly recordId: string;
      readonly entries: readonly ChainEntry[];
      /** True exactly when more provable entries existed than the bound allows. */
      readonly truncated: boolean;
      readonly stoppedBy: ChainStopReason;
    }
  | {
      readonly kind: "unreconstructable";
      readonly recordId: string;
      readonly reason: ChainUnreconstructableReason;
    };

type ObservationPoint =
  | { readonly kind: "present"; readonly seq: number; readonly observation: RequestObservation }
  | { readonly kind: "absent"; readonly seq: number; readonly observation: RequestObservation }
  | { readonly kind: "pruned"; readonly seq: number; readonly observation: RequestObservation }
  | { readonly kind: "unattributed"; readonly seq: number }
  | { readonly kind: "other-branch"; readonly seq: number }
  | { readonly kind: "invalidated"; readonly seq: number; readonly reason: SessionInvalidationReason; readonly request?: number };

/** A leaf is compared only when both sides name one: an unstated leaf is no evidence either way. */
function sameBranchLeaf(observation: RequestObservation, delivery: DeliveryEvidence): boolean {
  if (observation.branchId !== delivery.branchId) {
    return false;
  }
  if (delivery.leafId === undefined || observation.leafId === undefined) {
    return true;
  }
  return delivery.leafId === observation.leafId;
}

/** True when a sibling of this result's parallel batch arrived after the observation started. */
function straddles(observation: RequestObservation, delivery: DeliveryEvidence, batchDeliverySeqs: readonly number[]): boolean {
  return batchDeliverySeqs.some((seq) => seq !== delivery.seq && seq > observation.seq);
}

function observationPoint(
  observation: RequestObservation,
  evidence: ChainEvidence,
): ObservationPoint {
  if (!sameBranchLeaf(observation, evidence.delivery)) {
    return { kind: "other-branch", seq: observation.seq };
  }
  // A transcript that names the call id is positive evidence whatever else happened: a
  // transcript cannot carry a result that did not exist yet.
  if (observation.toolCallIds.has(evidence.delivery.callId)) {
    return { kind: "present", seq: observation.seq, observation };
  }
  if (observation.contextToolCallIds?.has(evidence.delivery.callId) === true) {
    return { kind: "pruned", seq: observation.seq, observation };
  }
  if (straddles(observation, evidence.delivery, evidence.batchDeliverySeqs)) {
    return { kind: "unattributed", seq: observation.seq };
  }
  return { kind: "absent", seq: observation.seq, observation };
}

/** Every point recorded after the delivery, in sequence order. */
function pointsOf(evidence: ChainEvidence): ObservationPoint[] {
  const points: ObservationPoint[] = [];
  for (const observation of evidence.observations) {
    if (observation.seq <= evidence.delivery.seq) {
      continue;
    }
    points.push(observationPoint(observation, evidence));
  }
  for (const invalidation of evidence.invalidations) {
    if (invalidation.seq <= evidence.delivery.seq) {
      continue;
    }
    points.push({
      kind: "invalidated",
      seq: invalidation.seq,
      reason: invalidation.kind,
      ...(invalidation.request === undefined ? {} : { request: invalidation.request }),
    });
  }
  return points.sort((left, right) => left.seq - right.seq);
}

const UNKNOWN_NOTES = {
  "not-recorded": NOT_RECORDED_NOTE,
  "other-branch": OTHER_BRANCH_NOTE,
  "parallel-unattributed": PARALLEL_UNATTRIBUTED_NOTE,
} as const;

/**
 * The state of one result now: the latest definitive point wins, so an old claim never outranks a
 * newer observation or a newer invalidation. A point that proves nothing (`other-branch`,
 * `unattributed`) is skipped while a definitive one exists.
 */
export function deriveState(evidence: ChainEvidence | undefined): ResultVisibility {
  if (evidence === undefined) {
    return { state: "unknown", reason: "not-recorded", note: UNKNOWN_NOTES["not-recorded"] };
  }

  const points = pointsOf(evidence);
  for (let index = points.length - 1; index >= 0; index -= 1) {
    const point = points[index];
    if (point === undefined) {
      continue;
    }
    switch (point.kind) {
      case "present":
        return {
          state: "present",
          request: point.observation.request,
          branchId: point.observation.branchId,
          ...(point.observation.leafId === undefined ? {} : { leafId: point.observation.leafId }),
          boundary: CLAIM_BOUNDARY,
          note: PRESENT_NOTE,
        };
      case "absent":
        return {
          state: "absent",
          request: point.observation.request,
          branchId: point.observation.branchId,
          note: ABSENT_NOTE,
        };
      case "pruned":
        return {
          state: "invalidated",
          reason: "pruning",
          request: point.observation.request,
          note: INVALIDATION_NOTES.pruning,
        };
      case "invalidated":
        return {
          state: "invalidated",
          reason: point.reason,
          ...(point.request === undefined ? {} : { request: point.request }),
          note: INVALIDATION_NOTES[point.reason],
        };
      case "other-branch":
      case "unattributed":
        continue;
    }
  }

  const last = points[points.length - 1];
  if (last === undefined) {
    return { state: "pending", note: PENDING_NOTE };
  }
  const reason = last.kind === "other-branch" ? "other-branch" : "parallel-unattributed";
  return { state: "unknown", reason, note: UNKNOWN_NOTES[reason] };
}

/**
 * The chain of requests that provably carried one result, with the boundary that ended it.
 * Only a `present` point becomes an entry; the first definitive stop ends the walk, because
 * anything after it is no longer the same continuous chain.
 */
export function reconstructChain(recordId: string, evidence: ChainEvidence | undefined): VisibilityChain {
  if (evidence === undefined) {
    return { kind: "unreconstructable", recordId, reason: "not-recorded" };
  }

  const points = pointsOf(evidence);
  if (points.length === 0) {
    return { kind: "unreconstructable", recordId, reason: "no-observation-after-delivery" };
  }

  const entries: ChainEntry[] = [];
  let stoppedBy: ChainStopReason = "no-later-request";
  let truncated = false;
  let sawOtherBranch = false;

  for (const point of points) {
    switch (point.kind) {
      case "other-branch":
        // Another branch's transcript is not this chain's business; keep walking this branch's.
        sawOtherBranch = true;
        continue;
      case "unattributed":
        stoppedBy = "parallel-unattributed";
        break;
      case "present":
        if (entries.length >= MAX_CHAIN_ENTRIES) {
          truncated = true;
          stoppedBy = "entry-bound";
          break;
        }
        entries.push({
          request: point.observation.request,
          branchId: point.observation.branchId,
          ...(point.observation.leafId === undefined ? {} : { leafId: point.observation.leafId }),
        });
        continue;
      case "absent":
        stoppedBy = "absent";
        break;
      case "pruned":
        stoppedBy = "pruning";
        break;
      case "invalidated":
        stoppedBy = point.reason;
        break;
    }
    break;
  }

  if (entries.length === 0 && stoppedBy === "no-later-request" && sawOtherBranch) {
    stoppedBy = "other-branch";
  }

  return { kind: "chain", recordId, entries, truncated, stoppedBy };
}
