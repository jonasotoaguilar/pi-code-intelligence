import type { TestOutcome } from "./types.ts";

/**
 * Conservative pass-recycling decision.
 *
 * A stored PASS is recyclable only when it came from a complete, unfiltered,
 * hermetic run and every current content/env/runner/config fingerprint is
 * identical. Anything else must run again.
 */

export type RecycleReason =
  | "recyclable"
  | "no-record"
  | "later-failure"
  | "outcome-fail"
  | "outcome-error"
  | "outcome-skip"
  | "outcome-flaky"
  | "incomplete-run"
  | "filtered-run"
  | "non-hermetic"
  | "changed-test-file"
  | "changed-dependencies"
  | "changed-env"
  | "changed-runner"
  | "changed-config"
  | "uncertain-closure";

export interface RecycleRecordedState {
  readonly outcome: TestOutcome;
  readonly complete: boolean;
  readonly filtered: boolean;
  readonly hermetic: boolean;
  readonly testFileDigest: string;
  readonly dependencyDigest: string;
  readonly envFingerprint: string;
  readonly runnerFingerprint: string;
  readonly configFingerprint: string;
}

export interface RecycleCurrentState {
  readonly testFileDigest: string;
  readonly dependencyDigest: string;
  readonly envFingerprint: string;
  readonly runnerFingerprint: string;
  readonly configFingerprint: string;
}

export interface RecycleDecision {
  readonly recyclable: boolean;
  readonly reason: RecycleReason;
}

export function decideRecyclable(
  recorded: RecycleRecordedState | undefined,
  current: RecycleCurrentState,
  options: { readonly laterFailure?: boolean } = {},
): RecycleDecision {
  if (recorded === undefined) return { recyclable: false, reason: "no-record" };
  if (options.laterFailure === true) return { recyclable: false, reason: "later-failure" };
  if (recorded.outcome !== "pass") {
    return { recyclable: false, reason: `outcome-${recorded.outcome}` };
  }
  if (!recorded.complete) return { recyclable: false, reason: "incomplete-run" };
  if (recorded.filtered) return { recyclable: false, reason: "filtered-run" };
  if (!recorded.hermetic) return { recyclable: false, reason: "non-hermetic" };
  if (recorded.testFileDigest !== current.testFileDigest) {
    return { recyclable: false, reason: "changed-test-file" };
  }
  if (recorded.dependencyDigest !== current.dependencyDigest) {
    return { recyclable: false, reason: "changed-dependencies" };
  }
  if (recorded.envFingerprint !== current.envFingerprint) {
    return { recyclable: false, reason: "changed-env" };
  }
  if (recorded.runnerFingerprint !== current.runnerFingerprint) {
    return { recyclable: false, reason: "changed-runner" };
  }
  if (recorded.configFingerprint !== current.configFingerprint) {
    return { recyclable: false, reason: "changed-config" };
  }
  return { recyclable: true, reason: "recyclable" };
}
