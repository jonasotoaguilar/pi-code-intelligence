import type { StorageScope, ToolResultRecord } from "../../../../contracts/ports.ts";
import { createRecallIdAllocator } from "../../../../lib/context/recall/ids.ts";
import {
  createRecallService,
  type CaptureLevels,
  type CaptureRequest,
  type RecallService,
} from "../../../../lib/context/recall/service.ts";
import type { DeliveryInput, RequestObservationInput } from "../../../../lib/context/visibility/registry.ts";
import { createFakeBlobs, createFakeToolResults, createMemoryLabels, type FakeBlobs, type FakeToolResults } from "../recall/support.ts";

/**
 * Fixtures for the visibility tests: real captures through the recall service over the in-memory
 * repositories of the recall suite, so a stored result here is the same row and blob a captured
 * tool result produces. Nothing is re-implemented that the recall suite already fakes.
 */

export { createFakeBlobs, createFakeToolResults };
export type { FakeBlobs, FakeToolResults };

export const SCOPE: StorageScope = { workspaceId: "ws-alpha", sessionId: "session-a" };
export const OTHER_SCOPE: StorageScope = { workspaceId: "ws-alpha", sessionId: "session-b" };

export interface CaptureHarness {
  toolResults: FakeToolResults;
  blobs: FakeBlobs;
  service: RecallService;
}

/** A recall service over fresh fakes, with a deterministic id token. */
export function captureHarness(): CaptureHarness {
  const toolResults = createFakeToolResults();
  const blobs = createFakeBlobs();
  const service = createRecallService({
    scope: SCOPE,
    storage: toolResults.repository,
    blobs,
    labels: createMemoryLabels(),
    ids: createRecallIdAllocator({ random: () => Uint8Array.of(11, 12, 13, 14) }),
  });
  return { toolResults, blobs, service };
}

/** One captured result: its id and the row the store kept. */
export interface Captured {
  id: string;
  record: ToolResultRecord;
}

/**
 * Captures one complete result. `levels` produces the normalized and rendered snapshots, which
 * only results the pipeline shaped carry.
 */
export function capture(
  harness: CaptureHarness,
  outputText: string,
  overrides: Omit<Partial<CaptureRequest>, "levels"> & { levels?: CaptureLevels } = {},
): Captured {
  const { levels, ...rest } = overrides;
  const request: CaptureRequest = {
    branchId: "branch-1",
    callId: "call-1",
    toolName: "bash",
    command: "seq 1 2500",
    outputText,
    exitCode: 0,
    captureLevel: "host-received",
    completeness: "complete",
    receivedAt: "2026-12-08T10:00:00.000Z",
    ...(levels === undefined ? {} : { levels: () => levels }),
    ...rest,
  };
  const outcome = harness.service.capture(request);
  if (outcome.status === "unavailable") {
    throw new Error(`capture failed: ${outcome.reason}`);
  }
  return { id: outcome.id, record: outcome.record };
}

/** Newlines the way a captured command output has them, for "the whole payload" assertions. */
export function lines(count: number): string {
  return Array.from({ length: count }, (_unused, index) => `line ${String(index + 1)}`).join("\n") + "\n";
}

/**
 * Removes one stored blob, as an evicted or expired snapshot would be. The key format is the one
 * the recall suite's fake blob store uses: scope ids and content hash joined by NUL.
 */
export function retireBlob(blobs: FakeBlobs, contentHash: string, scope: StorageScope = SCOPE): boolean {
  return blobs.entries.delete(`${scope.workspaceId}\u0000${scope.sessionId}\u0000${contentHash}`);
}

/** One delivery input; every field a test does not name keeps this value. */
export function delivery(overrides: Partial<DeliveryInput> = {}): DeliveryInput {
  return {
    recordId: "R000000-001",
    callId: "call-alpha",
    toolName: "bash",
    branchId: "branch-1",
    ...overrides,
  };
}

/** One request observation; `toolCallIds` is empty unless the test names it. */
export function observation(overrides: Partial<RequestObservationInput> = {}): RequestObservationInput {
  return {
    request: 2,
    branchId: "branch-1",
    toolCallIds: [],
    ...overrides,
  };
}
