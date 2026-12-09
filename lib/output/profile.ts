import type { Config } from "../../contracts/config.ts";

/**
 * Output profile policies (O06, requirement 5): the one place where `output.mode` and the
 * retention bounds already in configuration decide what may be rendered incrementally.
 *
 * The mapping, in the order it applies:
 *
 * 1. `mode: "raw"` never renders incrementally. Raw mode delivers the captured bytes; a delta is
 *    a rendering, so it is not available there at all.
 * 2. `maxDeltaChain: 0` never renders incrementally: the configured bound is the number of
 *    consecutive deltas allowed before a full render refreshes the baseline, and zero forbids any.
 * 3. `mode: "safe"` allows a delta only for a comparison this package can prove, and the render
 *    layer enforces that separately: a partial or unknown capture, a different record kind or an
 *    unprovable item match renders the full form instead.
 * 4. `mode: "adaptive"` is admitted under exactly the same rules. No adaptive incremental
 *    transformation is validated today, so admitting one would need an observation this package
 *    does not have; when it exists, this file is the only place that changes.
 * 5. `retainRaw` and `retentionDays` decide what the recovery reference may claim: with raw
 *    retention on, the complete captured form survives for `retentionDays`; with it off, it is
 *    available for this session only. `maxStoreMiB` bounds the bytes either way, so a capture the
 *    store refused has no baseline and no delta — the render layer's `no-baseline` case.
 *
 * Nothing else may decide this: no caller re-derives a condition from `output.mode`, and the
 * chain bound travels with the policy instead of being read a second time.
 */

export type OutputProfile = Config["output"];

/**
 * Why an incremental render was not emitted. A refusal always means "deliver the full form",
 * never "deliver less": the reasons name the missing proof, not a degraded result.
 */
export type IncrementalRefusal =
  | "mode:raw"
  | "delta-chain:0"
  | "delta-chain-exhausted"
  | "no-baseline"
  | "no-recovery-reference"
  | "comparison-unknown"
  | "not-smaller-than-full"
  | "integrity";

/** What the recovery reference may claim about the complete stored form. */
export interface IncrementalRecovery {
  readonly durable: boolean;
  readonly retentionDays?: number;
}

export type IncrementalPolicy =
  | {
      readonly allowed: true;
      readonly mode: "safe" | "adaptive";
      /** Consecutive delta renders allowed before a full render refreshes the baseline. */
      readonly maxDeltaChain: number;
      readonly recovery: IncrementalRecovery;
    }
  | { readonly allowed: false; readonly reason: IncrementalRefusal };

export function resolveIncrementalPolicy(profile: OutputProfile): IncrementalPolicy {
  if (profile.mode === "raw") {
    return { allowed: false, reason: "mode:raw" };
  }
  if (profile.maxDeltaChain <= 0) {
    return { allowed: false, reason: "delta-chain:0" };
  }
  return {
    allowed: true,
    mode: profile.mode,
    maxDeltaChain: profile.maxDeltaChain,
    recovery: profile.retainRaw
      ? { durable: true, retentionDays: profile.retentionDays }
      : { durable: false },
  };
}
