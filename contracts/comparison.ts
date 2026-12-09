import type { Completeness } from "./results.ts";

/**
 * Semantic comparison of two captures of the same operation (O04, O-02..O-04).
 *
 * A delta never restates the result: it records how the current capture differs from a baseline
 * capture of the *same* operation. `unchanged` is only reported when every comparison the adapter
 * can make agrees; anything that cannot be proven — a partial capture, another operation, another
 * format — is `unknown` with a reason, never `unchanged`. The current normalized record is stored
 * with the current snapshot, so a delta carries counters and change kinds, not copies of records.
 */

/**
 * Every change a comparison can observe. A comparison reports all of them, so "counts changed"
 * and "three failures were fixed" are two facts about one delta instead of a single exclusive label.
 */
export const DELTA_CHANGE_KINDS = [
  /** The reported execution outcome differs (for example exit 1 became exit 0). */
  "execution",
  /** One or both captures may be incomplete, so the comparison claims nothing. */
  "completeness",
  /** Aggregate counts differ while the item sets do not. */
  "counts",
  /** The captured branch line differs. */
  "branch",
  /** The same items are present in a different order. */
  "order",
  /** A full git log window explains departed commits instead of a rewrite or deletion. */
  "window",
  "new-failures",
  "fixed-failures",
  "modified-failures",
  "items-added",
  "items-removed",
  "items-modified",
] as const;
export type DeltaChangeKind = (typeof DELTA_CHANGE_KINDS)[number];

/**
 * The conservative summary. `unchanged` is the plan's "identical": nothing observable differs.
 * `full` and `reused` from the proposed contract belong to the no-baseline and deduplication
 * paths (O05/O06), which do not exist yet, so no code here produces them.
 */
export const DELTA_STATES = ["unchanged", "changed", "unknown"] as const;
export type DeltaState = (typeof DELTA_STATES)[number];

/** Why a comparison could not be made. Only `unknown` deltas carry one. */
export const DELTA_UNKNOWN_REASONS = [
  "fingerprint-mismatch",
  "record-kind-mismatch",
  "format-mismatch",
  "capture-not-exhaustive",
] as const;
export type DeltaUnknownReason = (typeof DELTA_UNKNOWN_REASONS)[number];

export interface ResultDelta {
  state: DeltaState;
  /** Observed changes, in the order of `DELTA_CHANGE_KINDS`; empty exactly when unchanged. */
  changes: readonly DeltaChangeKind[];
  /** Present exactly when `state` is `unknown`. */
  reason?: DeltaUnknownReason;
  /** Items the current capture holds, when the comparison may count them. */
  total?: number;
  /** Items present now and absent before. */
  added: number;
  /** Items absent now that were present before; never a claim about *why* they are gone. */
  removed: number;
  /** Items present on both sides whose content changed. */
  modified: number;
  /** Items present on both sides with identical content. */
  unchanged: number;
  /**
   * Departures a full git log window explains: a full window can push out at most one commit per
   * arrival, so those departures are window movements and are not counted in `removed`. It is
   * never proof that history was untouched.
   */
  outsideWindow?: number;
  /** The weaker completeness of the two captures. */
  completeness: Completeness;
}
