import {
  deriveState,
  reconstructChain,
  type ChainEvidence,
  type DeliveryEvidence,
  type InvalidationEvidence,
  type RequestObservation,
  type VisibilityChain,
} from "./derive.ts";
import {
  MAX_REQUEST_OBSERVATIONS,
  MAX_TRACKED_RESULTS,
  type ResultVisibility,
  type SessionInvalidationReason,
} from "./states.ts";

/**
 * The context-visibility registry (O05): for each captured tool result, what this package can
 * *prove* about it, on the bounded terms [ADR-0010](../../../docs/adrs/0010-context-visibility.md)
 * set. It records four kinds of evidence and nothing else:
 *
 * 1. `delivered` — the host reported a tool result this package captured (`tool_result`).
 * 2. `observed` — one request's pre-request transcript, from `context_with_system`, plus the same
 *    request's conversation list from `context` so in-request pruning is visible.
 * 3. `invalidated` — an announced event that voids earlier claims: `session_compact`,
 *    `session_start` reason `fork`/`resume`/`new`, or the extension-factory restart a session
 *    replacement causes.
 * 4. nothing else. Session entries are not evidence: after compaction the branch still stores tool
 *    results the request no longer carries (ADR-0010, observed).
 *
 * What it never does: omit a result, shorten one, rewrite delivered content, or answer "the model
 * saw it". Recording is append-only over a bounded window ({@link MAX_TRACKED_RESULTS} deliveries,
 * {@link MAX_REQUEST_OBSERVATIONS} observations), and a result that fell out of the window reads
 * `unknown`/`not-recorded` instead of a stale claim.
 *
 * The registry is deliberately in memory. A claim is about one runtime's request transcript, and a
 * session replacement re-creates the runtime, so a persisted claim could only be read by a runtime
 * that never observed it.
 */

/** One captured result as the host delivered it; `batchId` groups parallel calls. */
export interface DeliveryInput {
  /**
   * The captured result id (`tool_results` id), when the caller has it. Absent, the host call id
   * identifies the delivery, which is all a `tool_result` observer can know: recall keeps the row,
   * not the reverse.
   */
  readonly recordId?: string;
  /** The host's tool call id, which is what a transcript can prove. */
  readonly callId: string;
  readonly toolName: string;
  readonly branchId: string;
  readonly leafId?: string;
  /**
   * Results of one parallel batch share it. A result cannot appear in a request that started
   * before it existed, so an observation made between two deliveries of one batch is
   * unattributable; a lone call is its own batch.
   */
  readonly batchId?: string;
}

/** One observed request: the transcript Pi would send, and this package's view of the conversation. */
export interface RequestObservationInput {
  /** 1-based request ordinal the caller already tracks (never re-derived here). */
  readonly request: number;
  readonly branchId: string;
  readonly leafId?: string;
  /** Tool call ids of the tool results in the pre-request transcript (`context_with_system`). */
  readonly toolCallIds: readonly string[];
  /** The same request's conversation list (`context`), used only to detect pruning. */
  readonly contextToolCallIds?: readonly string[];
}

/** An announced event that voids claims recorded before it. */
export interface InvalidationInput {
  readonly kind: SessionInvalidationReason;
  /** The request that showed the change, when the caller knows it. */
  readonly request?: number;
}

export interface RegistryHoldings {
  readonly deliveries: number;
  readonly observations: number;
  readonly invalidations: number;
  /** The newest delivery and what is provable about it now; absent when none was recorded. */
  readonly latest?: { readonly id: string; readonly state: ResultVisibility };
}

export interface VisibilityRegistry {
  /** Records that one captured result was delivered. A repeated identity is ignored, not rewritten. */
  delivered(input: DeliveryInput): void;
  /** Records one observed request. Observations of a request already recorded are kept in order. */
  observed(input: RequestObservationInput): void;
  /** Records an invalidation; everything recorded before it stops being a claim. */
  invalidated(input: InvalidationInput): void;
  /** What is provable about one result now, by captured result id or by host tool call id. */
  state(id: string): ResultVisibility;
  /** The requests that provably carried one result, in order, bounded. */
  chain(id: string): VisibilityChain;
  /** Bounded sizes and the newest claim, for diagnostics; nothing here grows without a bound. */
  holdings(): RegistryHoldings;
}

export function createVisibilityRegistry(): VisibilityRegistry {
  const deliveries: DeliveryEvidence[] = [];
  const observations: RequestObservation[] = [];
  const invalidations: InvalidationEvidence[] = [];
  /** Parallel batches, by delivery sequence, so a straddled observation is detectable. */
  const batches = new Map<string, number[]>();
  let seq = 0;

  function nextSeq(): number {
    seq += 1;
    return seq;
  }

  function dropDelivery(delivery: DeliveryEvidence): void {
    const batch = batches.get(delivery.batchId);
    if (batch === undefined) {
      return;
    }
    const index = batch.indexOf(delivery.seq);
    if (index >= 0) {
      batch.splice(index, 1);
    }
    if (batch.length === 0) {
      batches.delete(delivery.batchId);
    }
  }

  function delivered(input: DeliveryInput): void {
    const recordId = input.recordId ?? input.callId;
    if (deliveries.some((delivery) => delivery.recordId === recordId)) {
      // The same capture reaching the registry twice is one delivery; a second row would lie.
      return;
    }
    const batchId = input.batchId ?? input.callId;
    const delivery: DeliveryEvidence = {
      seq: nextSeq(),
      recordId,
      callId: input.callId,
      toolName: input.toolName,
      branchId: input.branchId,
      ...(input.leafId === undefined ? {} : { leafId: input.leafId }),
      batchId,
    };
    deliveries.push(delivery);
    const batch = batches.get(batchId);
    if (batch === undefined) {
      batches.set(batchId, [delivery.seq]);
    } else {
      batch.push(delivery.seq);
    }

    while (deliveries.length > MAX_TRACKED_RESULTS) {
      const dropped = deliveries.shift();
      if (dropped === undefined) {
        break;
      }
      dropDelivery(dropped);
    }
  }

  function observed(input: RequestObservationInput): void {
    observations.push({
      seq: nextSeq(),
      request: input.request,
      branchId: input.branchId,
      ...(input.leafId === undefined ? {} : { leafId: input.leafId }),
      toolCallIds: new Set(input.toolCallIds),
      ...(input.contextToolCallIds === undefined
        ? {}
        : { contextToolCallIds: new Set(input.contextToolCallIds) }),
    });
    while (observations.length > MAX_REQUEST_OBSERVATIONS) {
      observations.shift();
    }
  }

  function invalidated(input: InvalidationInput): void {
    invalidations.push({
      seq: nextSeq(),
      kind: input.kind,
      ...(input.request === undefined ? {} : { request: input.request }),
    });
    while (invalidations.length > MAX_REQUEST_OBSERVATIONS) {
      invalidations.shift();
    }
  }

  function find(id: string): DeliveryEvidence | undefined {
    for (let index = deliveries.length - 1; index >= 0; index -= 1) {
      const delivery = deliveries[index];
      if (delivery !== undefined && delivery.recordId === id) {
        return delivery;
      }
    }
    for (let index = deliveries.length - 1; index >= 0; index -= 1) {
      const delivery = deliveries[index];
      if (delivery !== undefined && delivery.callId === id) {
        return delivery;
      }
    }
    return undefined;
  }

  function evidenceFor(delivery: DeliveryEvidence): ChainEvidence {
    return {
      delivery,
      observations,
      invalidations,
      batchDeliverySeqs: [...(batches.get(delivery.batchId) ?? [delivery.seq])],
    };
  }

  function state(id: string): ResultVisibility {
    const delivery = find(id);
    return deriveState(delivery === undefined ? undefined : evidenceFor(delivery));
  }

  function chain(id: string): VisibilityChain {
    const delivery = find(id);
    return reconstructChain(id, delivery === undefined ? undefined : evidenceFor(delivery));
  }

  return {
    delivered,
    observed,
    invalidated,
    state,
    chain,
    holdings: () => {
      const newest = deliveries[deliveries.length - 1];
      return {
        deliveries: deliveries.length,
        observations: observations.length,
        invalidations: invalidations.length,
        ...(newest === undefined ? {} : { latest: { id: newest.recordId, state: state(newest.recordId) } }),
      };
    },
  };
}
