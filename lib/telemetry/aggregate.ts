import {
  TELEMETRY_BACKEND_OPERATIONS,
  TELEMETRY_TOOL_OPERATIONS,
  type TelemetryEvent,
  type TelemetryOperationCounters,
  type TelemetryRunSummary,
} from "../../contracts/telemetry.ts";
import { estimateTokens } from "./redaction.ts";

/**
 * Pure aggregation of recorded events into the per-run summary the pilot runner reports.
 *
 * The buckets are disjoint: a parent tool event is a direct call, a backend event is a backend
 * call, and a nested non-backend event is a nested call. Bytes and estimated tokens come from the
 * parent events only, so a provider's measurement is never added twice.
 */

const TOOL_OPERATIONS: ReadonlySet<string> = new Set(TELEMETRY_TOOL_OPERATIONS);
const BACKEND_OPERATIONS: ReadonlySet<string> = new Set(TELEMETRY_BACKEND_OPERATIONS);

function counters(): TelemetryOperationCounters {
  return { calls: 0, bytes: 0, estimatedTokens: 0, fallbacks: 0, outcomes: {} };
}

function countersFor(map: Record<string, TelemetryOperationCounters>, operation: string): TelemetryOperationCounters {
  const existing = map[operation];
  if (existing !== undefined) {
    return existing;
  }
  const created = counters();
  map[operation] = created;
  return created;
}

function bump(record: Record<string, number>, key: string, by = 1): void {
  record[key] = (record[key] ?? 0) + by;
}

export function summarizeTelemetry(events: readonly TelemetryEvent[]): TelemetryRunSummary {
  const runIds: string[] = [];
  const sessions: string[] = [];
  const tools: Record<string, TelemetryOperationCounters> = {};
  const backends: Record<string, TelemetryOperationCounters> = {};
  const summary: TelemetryRunSummary = {
    runIds,
    sessions,
    events: 0,
    directCalls: 0,
    nestedCalls: 0,
    backendCalls: 0,
    commands: 0,
    tools,
    backends,
    bytes: 0,
    backendBytes: 0,
    estimatedTokens: 0,
    backendEstimatedTokens: 0,
    fallbacks: 0,
    limitations: [],
    outcomes: {},
    shaping: {},
    recall: {},
    dropped: 0,
  };
  const limitations = new Set<string>();

  for (const event of events) {
    if (event.operation === "telemetry") {
      summary.dropped += event.dropped ?? 0;
      continue;
    }
    summary.events += 1;
    if (!runIds.includes(event.runId)) {
      runIds.push(event.runId);
    }
    if (!sessions.includes(event.sessionId)) {
      sessions.push(event.sessionId);
    }
    bump(summary.outcomes, event.outcome);
    summary.fallbacks += event.fallbacks.length;
    for (const limitation of event.limitations) {
      limitations.add(limitation);
    }
    if (event.shaping !== undefined) {
      bump(summary.shaping, event.shaping);
    }
    if (event.recall !== undefined) {
      bump(summary.recall, event.recall);
    }

    if (BACKEND_OPERATIONS.has(event.operation)) {
      summary.backendCalls += 1;
      const entry = countersFor(backends, event.operation);
      entry.calls += 1;
      entry.bytes += event.outputBytes;
      entry.estimatedTokens += event.tokenEstimate.value;
      entry.fallbacks += event.fallbacks.length;
      bump(entry.outcomes, event.outcome);
      summary.backendBytes += event.outputBytes;
      continue;
    }

    if (event.nested) {
      summary.nestedCalls += 1;
      continue;
    }

    if (!TOOL_OPERATIONS.has(event.operation)) {
      continue;
    }
    summary.directCalls += 1;
    summary.bytes += event.outputBytes;
    if (event.commandWord !== undefined) {
      summary.commands += 1;
    }
    const entry = countersFor(tools, event.operation);
    entry.calls += 1;
    entry.bytes += event.outputBytes;
    entry.estimatedTokens += event.tokenEstimate.value;
    entry.fallbacks += event.fallbacks.length;
    bump(entry.outcomes, event.outcome);
  }

  summary.limitations = [...limitations];
  // Bytes are the inputs; a token number stays the single labeled estimate derived from them.
  summary.estimatedTokens = estimateTokens(summary.bytes).value;
  summary.backendEstimatedTokens = estimateTokens(summary.backendBytes).value;
  return summary;
}
