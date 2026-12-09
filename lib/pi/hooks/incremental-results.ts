import type { OutputProfile } from "../../output/profile.ts";
import type { Completeness, ExecutionOutcome, RecallReference } from "../../../contracts/results.ts";
import type { OutputRecord } from "../../output/adapters/records.ts";
import { compareCaptureDetail, type ComparisonDetail } from "../../output/comparison.ts";
import { operationFingerprint } from "../../output/fingerprint.ts";
import {
  renderIncrementalResult,
  type IncrementalBaseline,
  type IncrementalComparison,
} from "../../output/incremental.ts";
import type { IncrementalRefusal } from "../../output/profile.ts";

/**
 * The incremental arm of the bash hook (O06): the session's own record of which operation
 * fingerprints it has already rendered, and the delta or full render that follows.
 *
 * The record is in memory and bounded. It holds the normalized capture this session delivered for
 * one fingerprint — the only baseline this package can honestly compare against. The store's delta
 * rows are *not* read here: `ResultDeltaRepository.latest` names a snapshot id, and no injected
 * port exposes that snapshot's normalized content, so using it as a baseline would mean inventing
 * a content read this package does not have. A capture that fell out of the bounded record has no
 * baseline, and the next call renders in full.
 *
 * Nothing here executes, stores or rewrites a capture: the delta is a presentation of the capture
 * the pipeline already produced, and the complete stored form is always the `recall` id it names.
 * A step that throws is counted and swallowed, so the host keeps the result it already has.
 *
 * Two arms read this one record. The incremental arm renders from it; E04's failure arm asks it for
 * the `ComparisonDetail` of the same operation (`comparison`) and then advances it (`remember`). The
 * record is therefore read before it is advanced, and both arms of one call compare against the same
 * previous capture. The failure arm is not gated by `features.incrementalResults`: it has its own
 * reason to compare, and the flag only decides whether a delta may be rendered.
 */

/** Operations tracked per session; beyond this the oldest is dropped and reads as no baseline. */
export const MAX_TRACKED_OPERATIONS = 128;

export interface IncrementalSettings {
  /** `features.incrementalResults`; off means no delta is ever computed. */
  enabled(): boolean;
  /** Workspace root and the call's cwd, for the operation fingerprint (O04). */
  workspace(): { root: string; cwd: string } | undefined;
  /** The resolved `output` profile: its mode and retention bounds decide what may be rendered. */
  profile(): OutputProfile | undefined;
  scope(): { workspaceId: string; sessionId: string; branchId: string };
}

export interface IncrementalRenderRequest {
  /** The command the host reported; hashed into the fingerprint, never stored. */
  command: string;
  record: OutputRecord;
  execution: ExecutionOutcome;
  completeness: Completeness;
  /** False when the capture may be incomplete: no delta is possible. */
  exhaustive: boolean;
  /** The full form of this call, as the pipeline rendered it: the fallback and cost bound. */
  fullText: string;
  /** This capture's recovery reference; a delta is never emitted without one. */
  recall: RecallReference;
}

export type IncrementalRenderRefusal = IncrementalRefusal | "disabled" | "no-workspace" | "no-profile";

export interface IncrementalRenderResult {
  readonly comparison: IncrementalComparison;
  /** Present exactly when a delta replaced the full form. */
  readonly text?: string;
  /** Present exactly when the full form was kept, naming the missing proof. */
  readonly refusal?: IncrementalRenderRefusal;
}

export interface IncrementalHoldings {
  readonly operations: number;
  readonly deltas: number;
  readonly fulls: number;
  readonly failures: number;
}

/** The facts one capture contributes to the record: its operation, its content and its honesty. */
export interface IncrementalComparisonRequest {
  /** The command the host reported; hashed into the fingerprint, never stored. */
  command: string;
  record: OutputRecord;
  execution: ExecutionOutcome;
  completeness: Completeness;
  /** False when the capture may be incomplete: a comparison of it proves nothing. */
  exhaustive: boolean;
  /**
   * The capture's recovery reference, when this call has one. A baseline recorded without one cannot
   * be named in a delta, so the incremental arm treats it as no baseline instead of citing an empty
   * id; the failure arm still compares against it.
   */
  recall?: RecallReference;
}

export interface IncrementalResults {
  /** Renders one capture against this session's baseline for its fingerprint. */
  render(request: IncrementalRenderRequest): IncrementalRenderResult;
  /**
   * The comparison of one capture against the baseline recorded for its operation, or `undefined`
   * when this session recorded none. Read-only: the record is advanced by `remember`, so a caller
   * that compares and then renders still compares against the same previous capture.
   */
  comparison(request: IncrementalComparisonRequest): ComparisonDetail | undefined;
  /**
   * Records one capture as the baseline of its operation, keeping the render counters. Idempotent
   * with `render`: a capture the incremental arm already recorded is recorded identically here, so
   * the failure arm can advance the record without disturbing the delta chain.
   */
  remember(request: IncrementalComparisonRequest): void;
  holdings(): IncrementalHoldings;
}

interface TrackedOperation {
  /** The capture this operation was last rendered from; the baseline of the next call. */
  readonly baseline: IncrementalBaseline;
  /** Renders of this fingerprint this session has recorded, before the current call. */
  renders: number;
  /** Consecutive deltas since the last full render, so the configured bound can force a refresh. */
  chain: number;
}

export function createIncrementalResults(settings: IncrementalSettings): IncrementalResults {
  const operations = new Map<string, TrackedOperation>();
  let deltas = 0;
  let fulls = 0;
  let failures = 0;

  /** Records the delivered capture as the baseline; recency is insertion order, bounded. */
  function track(fingerprint: string, operation: TrackedOperation): void {
    operations.delete(fingerprint);
    operations.set(fingerprint, operation);
    while (operations.size > MAX_TRACKED_OPERATIONS) {
      const oldest = operations.keys().next();
      if (oldest.done === true) {
        break;
      }
      operations.delete(oldest.value);
    }
  }

  /** The operation fingerprint of one capture, from the same identity every comparison uses. */
  function operationHash(command: string, workspace: { root: string; cwd: string }): string {
    const scope = settings.scope();
    return operationFingerprint({
      workspaceRoot: workspace.root,
      workspaceId: scope.workspaceId,
      sessionId: scope.sessionId,
      branchId: scope.branchId,
      toolName: "bash",
      cwd: workspace.cwd,
      command,
    }).hash;
  }

  function comparison(request: IncrementalComparisonRequest): ComparisonDetail | undefined {
    try {
      const workspace = settings.workspace();
      if (workspace === undefined) {
        return undefined;
      }
      const hash = operationHash(request.command, workspace);
      const tracked = operations.get(hash);
      if (tracked === undefined) {
        return undefined;
      }
      return compareCaptureDetail(
        {
          fingerprint: tracked.baseline.fingerprint,
          record: tracked.baseline.record,
          execution: tracked.baseline.execution,
          completeness: tracked.baseline.completeness,
          exhaustive: tracked.baseline.exhaustive,
        },
        {
          fingerprint: hash,
          record: request.record,
          execution: request.execution,
          completeness: request.completeness,
          exhaustive: request.exhaustive,
        },
      );
    } catch {
      failures += 1;
      return undefined;
    }
  }

  function remember(request: IncrementalComparisonRequest): void {
    try {
      const workspace = settings.workspace();
      if (workspace === undefined) {
        return;
      }
      const hash = operationHash(request.command, workspace);
      const tracked = operations.get(hash);
      track(hash, {
        baseline: {
          fingerprint: hash,
          id: request.recall?.id ?? "",
          record: request.record,
          execution: request.execution,
          completeness: request.completeness,
          exhaustive: request.exhaustive,
        },
        renders: tracked?.renders ?? 0,
        chain: tracked?.chain ?? 0,
      });
    } catch {
      failures += 1;
    }
  }

  function render(request: IncrementalRenderRequest): IncrementalRenderResult {
    try {
      if (!settings.enabled()) {
        return { comparison: "none", refusal: "disabled" };
      }
      const workspace = settings.workspace();
      if (workspace === undefined) {
        return { comparison: "none", refusal: "no-workspace" };
      }
      const profile = settings.profile();
      if (profile === undefined) {
        return { comparison: "none", refusal: "no-profile" };
      }
      const hash = operationHash(request.command, workspace);
      // A baseline recorded without a recovery reference cannot be named in a delta, so this arm
      // treats that operation as having no baseline instead of citing an empty id.
      const recorded = operations.get(hash);
      const tracked = recorded !== undefined && recorded.baseline.id !== "" ? recorded : undefined;
      const baseline: IncrementalBaseline = {
        fingerprint: hash,
        id: request.recall.id,
        record: request.record,
        execution: request.execution,
        completeness: request.completeness,
        exhaustive: request.exhaustive,
      };
      const outcome = renderIncrementalResult({
        fingerprint: hash,
        record: request.record,
        execution: request.execution,
        completeness: request.completeness,
        exhaustive: request.exhaustive,
        fullText: request.fullText,
        recall: request.recall,
        ...(tracked === undefined ? {} : { baseline: tracked.baseline }),
        sessionRenders: tracked?.renders ?? 0,
        chain: tracked?.chain ?? 0,
        profile,
      });

      if (outcome.kind === "delta") {
        deltas += 1;
        track(hash, { baseline, renders: (tracked?.renders ?? 0) + 1, chain: outcome.chain });
        return { comparison: outcome.delta.state, text: outcome.result.text };
      }

      // A full render is the delivered form, so it becomes the baseline the next call compares
      // against, and it starts a fresh delta chain.
      fulls += 1;
      track(hash, { baseline, renders: (tracked?.renders ?? 0) + 1, chain: 0 });
      return { comparison: outcome.comparison, refusal: outcome.reason };
    } catch {
      failures += 1;
      return { comparison: "unknown", refusal: "integrity" };
    }
  }

  return {
    render,
    comparison,
    remember,
    holdings: () => ({
      operations: operations.size,
      deltas,
      fulls,
      failures,
    }),
  };
}
