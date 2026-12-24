import {
  TELEMETRY_BACKEND_OPERATIONS,
  TELEMETRY_TOOL_OPERATIONS,
  type TelemetryEvent,
  type TelemetryOperationCounters,
  type TelemetryRunSummary,
} from "../../contracts/telemetry.ts";
import { summarizeTokenLedger, type TokenLedgerSummary } from "./ledger.ts";
import { estimateTokens } from "./redaction.ts";
import {
  PROVIDER_COST_SOURCES,
  TELEMETRY_RESPONSE_OPERATION,
  type ProviderTelemetryTotals,
  type TelemetryEventWithResponse,
} from "./types.ts";

/** The run summary plus the provider-response block `doctor` reports. */
export type TelemetryRunSummaryWithResponses = TelemetryRunSummary & {
  responses: ProviderTelemetryTotals;
  /** Slice 5 token ledger over the same events (telemetry-only, never a cutoff). */
  ledger: TokenLedgerSummary;
};

function emptyProviderTotals(): ProviderTelemetryTotals {
  return {
    responses: 0,
    reported: 0,
    unreported: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    cacheWrite1hTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
    tokenReports: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, reasoning: 0, totalTokens: 0 },
    cost: {
      "provider-reported": { responses: 0, totalsReported: 0, totalUsd: 0 },
      "catalog-estimated": { responses: 0, totalsReported: 0, totalUsd: 0 },
      unknown: { responses: 0, totalsReported: 0, totalUsd: 0 },
    },
    ttft: { count: 0, totalMs: 0, maxMs: 0 },
    turnDuration: { count: 0, totalMs: 0, maxMs: 0 },
  };
}

function sample(samples: { count: number; totalMs: number; maxMs: number }, value: number | undefined): void {
  if (value === undefined || !Number.isFinite(value) || value < 0) {
    return;
  }
  samples.count += 1;
  samples.totalMs += value;
  samples.maxMs = Math.max(samples.maxMs, value);
}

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

export function summarizeTelemetry(
  events: readonly (TelemetryEvent | TelemetryEventWithResponse)[],
): TelemetryRunSummaryWithResponses {
  const runIds: string[] = [];
  const sessions: string[] = [];
  const tools: Record<string, TelemetryOperationCounters> = {};
  const backends: Record<string, TelemetryOperationCounters> = {};
  const summary: TelemetryRunSummaryWithResponses = {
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
    responses: emptyProviderTotals(),
    ledger: summarizeTokenLedger(events),
  };
  const limitations = new Set<string>();

  for (const rawEvent of events) {
    const event = rawEvent as TelemetryEventWithResponse;
    const isResponse =
      event.operation === TELEMETRY_RESPONSE_OPERATION ||
      event.providerUsage !== undefined ||
      event.ttftMs !== undefined ||
      event.turnDurationMs !== undefined;
    if (event.operation === "telemetry" && !isResponse) {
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

    if (isResponse) {
      const totals = summary.responses;
      const usage = event.providerUsage;
      totals.responses += 1;
      if (usage === undefined) {
        totals.unreported += 1;
        totals.cost.unknown.responses += 1;
      } else {
        totals.reported += 1;
        const addToken = (field: keyof ProviderTelemetryTotals["tokenReports"], value: number | undefined, total: (value: number) => void): void => {
          if (value !== undefined && Number.isFinite(value) && value >= 0) {
            totals.tokenReports[field] += 1;
            total(value);
          }
        };
        addToken("input", usage.input, (v) => { totals.inputTokens += v; });
        addToken("output", usage.output, (v) => { totals.outputTokens += v; });
        addToken("cacheRead", usage.cacheRead, (v) => { totals.cacheReadTokens += v; });
        addToken("cacheWrite", usage.cacheWrite, (v) => { totals.cacheWriteTokens += v; });
        addToken("cacheWrite1h", usage.cacheWrite1h, (v) => { totals.cacheWrite1hTokens += v; });
        addToken("reasoning", usage.reasoning, (v) => { totals.reasoningTokens += v; });
        addToken("totalTokens", usage.totalTokens, (v) => { totals.totalTokens += v; });
        const source = PROVIDER_COST_SOURCES.includes(usage.costSource) ? usage.costSource : "unknown";
        const bucket = totals.cost[source];
        bucket.responses += 1;
        if (usage.cost?.total !== undefined && Number.isFinite(usage.cost.total) && usage.cost.total >= 0) {
          bucket.totalsReported += 1;
          bucket.totalUsd += usage.cost.total;
        }
      }
      sample(totals.ttft, event.ttftMs);
      sample(totals.turnDuration, event.turnDurationMs);
      continue;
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
