import type { DeltaState, DeltaUnknownReason, ResultDelta } from "../../contracts/comparison.ts";
import type { Completeness, ExecutionOutcome, RecallReference, RenderedResult } from "../../contracts/results.ts";
import type { OutputRecord } from "./adapters/records.ts";
import { compareCaptureDetail, type ComparisonDetail } from "./comparison.ts";
import { validateIncrementalResult } from "./integrity.ts";
import {
  capturePhrase,
  currentTotals,
  deltaCounts,
  executionChangeLine,
  executionLine,
  notOmittedLine,
  recallLine,
  recoveryLine,
  repetitionLine,
} from "./labels.ts";
import { resolveIncrementalPolicy, type IncrementalRefusal, type OutputProfile } from "./profile.ts";
import { byteLength } from "./rendering.ts";

/**
 * Incremental rendering (O06, requirements 1-4): one capture rendered against the stored baseline
 * of the same operation fingerprint.
 *
 * What a delta may say is bounded by three independent questions, and this module answers each
 * one separately, never collapsing them:
 *
 * - **execution** — the call ran, with the status the host reported (`Execution:` line always).
 * - **capture completeness** — what this capture actually holds (`capture <completeness>` always;
 *   a partial or unknown capture is never rendered as complete).
 * - **comparison state** — `unchanged`, `changed` or `unknown` against a named baseline. A
 *   comparison this package cannot prove is not rendered as a delta at all: the caller's full
 *   form stands (`kind: "full"` with the missing proof named).
 *
 * Omission stays disabled ([ADR-0010](../../../docs/adrs/0010-context-visibility.md)): a delta
 * lists what changed, states that everything else is unchanged, and says explicitly that unlisted
 * content is not absent — the complete captured form is always one `recall` call away, and the
 * delta cannot be emitted at all without that reference.
 */

/** The capture this session rendered earlier for the same operation fingerprint. */
export interface IncrementalBaseline {
  /** The fingerprint the baseline belongs to; a different one is not compared. */
  readonly fingerprint: string;
  /** The recall id of the baseline capture; it is what the delta names. */
  readonly id: string;
  readonly record: OutputRecord;
  readonly execution: ExecutionOutcome;
  readonly completeness: Completeness;
  readonly exhaustive: boolean;
}

export interface IncrementalInput {
  /** The operation fingerprint of both captures (O04). */
  readonly fingerprint: string;
  readonly record: OutputRecord;
  readonly execution: ExecutionOutcome;
  readonly completeness: Completeness;
  /** False when the capture may be incomplete: no delta is possible then. */
  readonly exhaustive: boolean;
  /** The full form of this call, already produced by the pipeline: the fallback and cost bound. */
  readonly fullText: string;
  /** The recovery reference of this capture; without one no delta is emitted. */
  readonly recall: RecallReference;
  /** Absent when this session rendered no earlier capture of this operation. */
  readonly baseline?: IncrementalBaseline | undefined;
  /** Renders of this fingerprint already recorded in this session, before this call. */
  readonly sessionRenders: number;
  /** Consecutive deltas since the last full render of this fingerprint. */
  readonly chain: number;
  readonly profile: OutputProfile;
}

/** The comparison state as a caller sees it; `none` means no baseline was available to compare. */
export type IncrementalComparison = DeltaState | "none";

export type IncrementalOutcome =
  | {
      readonly kind: "delta";
      readonly result: RenderedResult;
      readonly delta: ResultDelta;
      readonly detail: ComparisonDetail;
      /** The chain position after this render, for the caller's session record. */
      readonly chain: number;
    }
  | {
      readonly kind: "full";
      readonly reason: IncrementalRefusal;
      readonly comparison: IncrementalComparison;
      /** The comparison's own reason, when a comparison was attempted and refused. */
      readonly detail?: DeltaUnknownReason;
    };

function full(reason: IncrementalRefusal, comparison: IncrementalComparison, detail?: DeltaUnknownReason): IncrementalOutcome {
  return { kind: "full", reason, comparison, ...(detail === undefined ? {} : { detail }) };
}

/** The changed items of a delta, in the order the record holds them. */
function changedLines(detail: ComparisonDetail, baselineId: string, windowSize: number | undefined): string[] {
  const lines: string[] = [];
  const family = detail.family;
  if (detail.added.length > 0) {
    lines.push(family === "failures" ? `New failures (${detail.added.length}):` : `New (${detail.added.length}):`);
    for (const item of detail.added) {
      lines.push(item.label, item.value);
    }
  }
  if (detail.modified.length > 0) {
    lines.push(
      family === "failures"
        ? `Modified failures (${detail.modified.length}):`
        : `Modified (${detail.modified.length}):`,
    );
    for (const item of detail.modified) {
      lines.push(item.label, item.value);
    }
  }
  const delta = detail.delta;
  if (delta.removed > 0) {
    // Named only when every departure is attributed; a window departure stays a count.
    const attributed = detail.removed.length === delta.removed;
    lines.push(
      family === "failures"
        ? `Resolved failures (${delta.removed}): present in ${baselineId} and absent from this capture; why is not observed.`
        : `Removed (${delta.removed}): present in ${baselineId} and absent from this capture; why is not observed.`,
    );
    if (attributed) {
      for (const item of detail.removed) {
        lines.push(item.label);
      }
    }
  }
  if (detail.outsideWindow !== undefined && detail.outsideWindow > 0) {
    const window = windowSize === undefined ? "the requested window" : `the requested window of ${windowSize}`;
    lines.push(
      `Window: ${detail.outsideWindow} ${detail.outsideWindow === 1 ? "departure is" : "departures are"} consistent with ${window}; which one left is not attributed.`,
    );
  }
  return lines;
}

/** Statements about changes that are not item movements. */
function changeNotes(
  baseline: IncrementalBaseline,
  execution: ExecutionOutcome,
  delta: ResultDelta,
): string[] {
  const notes: string[] = [];
  const executionChanged =
    baseline.execution.executed !== execution.executed ||
    baseline.execution.status !== execution.status ||
    baseline.execution.exitCode !== execution.exitCode;
  if (executionChanged) {
    notes.push(executionChangeLine(baseline.execution, execution));
  }
  if (delta.changes.includes("counts")) {
    notes.push(`Counts: the aggregate counts differ from ${baseline.id}.`);
  }
  if (delta.changes.includes("branch")) {
    notes.push(`Branch: the captured branch line differs from ${baseline.id}.`);
  }
  if (delta.changes.includes("order")) {
    notes.push("Order: the same items are present in a different order.");
  }
  return notes;
}

function deltaText(input: {
  record: OutputRecord;
  execution: ExecutionOutcome;
  completeness: Completeness;
  baseline: IncrementalBaseline;
  delta: ResultDelta;
  detail: ComparisonDetail;
  exhaustive: boolean;
  recall: RecallReference;
  sessionRenders: number;
  durable: boolean;
  retentionDays: number | undefined;
}): string {
  const lines: string[] = [executionLine(input.execution)];
  const counters = deltaCounts(input.delta, input.detail.family);
  const prefix =
    input.delta.state === "unchanged"
      ? `Result: UNCHANGED — the command ran again; identical to ${input.baseline.id}`
      : `Result: CHANGED compared with ${input.baseline.id}`;
  lines.push(`${prefix} (${capturePhrase(input.completeness)}; ${counters}).`);

  lines.push(...changeNotes(input.baseline, input.execution, input.delta));
  const totals = input.exhaustive ? currentTotals(input.record) : undefined;
  if (totals !== undefined) {
    lines.push(`Current: ${totals}.`);
  }
  lines.push(...changedLines(input.detail, input.baseline.id, input.detail.windowSize));
  lines.push(notOmittedLine(input.delta.unchanged, input.recall.id));
  if (input.sessionRenders > 0) {
    lines.push(repetitionLine(input.sessionRenders));
  }
  lines.push(recoveryLine(input.durable, input.retentionDays));
  lines.push(recallLine(input.recall));
  return `${lines.join("\n")}\n`;
}

/**
 * Render one capture incrementally, or refuse and let the caller keep the full form. Every
 * refusal is a proof that is missing, never a degraded result.
 */
export function renderIncrementalResult(input: IncrementalInput): IncrementalOutcome {
  const policy = resolveIncrementalPolicy(input.profile);
  if (!policy.allowed) {
    return full(policy.reason, input.baseline === undefined ? "none" : "unknown");
  }
  const baseline = input.baseline;
  if (baseline === undefined) {
    return full("no-baseline", "none");
  }
  if (input.chain >= policy.maxDeltaChain) {
    // The configured bound is a periodic full refresh, not a warning: the full form is delivered.
    return full("delta-chain-exhausted", "unknown");
  }

  const detail = compareCaptureDetail(
    {
      fingerprint: baseline.fingerprint,
      record: baseline.record,
      execution: baseline.execution,
      completeness: baseline.completeness,
      exhaustive: baseline.exhaustive,
    },
    {
      fingerprint: input.fingerprint,
      record: input.record,
      execution: input.execution,
      completeness: input.completeness,
      exhaustive: input.exhaustive,
    },
  );
  if (detail.delta.state === "unknown") {
    return full("comparison-unknown", "unknown", detail.delta.reason);
  }

  const text = deltaText({
    record: input.record,
    execution: input.execution,
    completeness: input.completeness,
    baseline,
    delta: detail.delta,
    detail,
    exhaustive: input.exhaustive,
    recall: input.recall,
    sessionRenders: input.sessionRenders,
    durable: policy.recovery.durable,
    retentionDays: policy.recovery.retentionDays,
  });
  const result: RenderedResult = {
    text,
    execution: input.execution,
    contentState: detail.delta.state,
    completeness: input.completeness,
    attribution: "format-recognized",
    limitations: [
      `delta against ${baseline.id}: only the changes are listed, and unchanged items are not absent`,
    ],
    recall: input.recall,
  };

  const problems = validateIncrementalResult({
    rendered: result,
    record: input.record,
    delta: detail.delta,
    detail,
    exhaustive: input.exhaustive,
    baselineId: baseline.id,
  });
  if (problems.length > 0) {
    return full("integrity", detail.delta.state);
  }

  // Token cost is approximate but monotone in bytes: the delta must be cheaper than the full form
  // of the same capture, otherwise the full form is what the model receives.
  if (byteLength(text) >= byteLength(input.fullText)) {
    return full("not-smaller-than-full", detail.delta.state);
  }

  return {
    kind: "delta",
    result,
    delta: detail.delta,
    detail,
    chain: input.chain + 1,
  };
}
