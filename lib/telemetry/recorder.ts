import {
  TELEMETRY_MAX_CODES,
  TELEMETRY_SCHEMA_VERSION,
  type NonCodeCounters,
  type TelemetryCorrelation,
  type TelemetryEvent,
  type TelemetryOutcome,
  type TelemetryRecallOutcome,
  type TelemetryShapingOutcome,
  type TelemetrySink,
  type TokenLedgerEntry,
} from "../../contracts/telemetry.ts";
import { sanitizeTokenLedger } from "./ledger.ts";
import {
  boundTelemetryText,
  estimateTokens,
  sanitizeDurationMs,
  sanitizeProviderUsage,
  shapeCommand,
  telemetryCode,
  telemetryCodes,
  workspaceRelativePath,
} from "./redaction.ts";
import type {
  ProviderUsage,
  TelemetryEventWithResponse,
  TelemetryOperationWithResponse,
} from "./types.ts";

/**
 * The local telemetry recorder.
 *
 * A tool call opens one span: it times the call, buffers the provider/backend calls made under it
 * and emits exactly one parent event plus one event per child, correlated by `callId` and
 * `parentCallId`. The recorder is injected, never a global, and every public entry point is total:
 * the `telemetry.enabled` switch makes it a no-op, a full queue drops with a counted marker, and
 * a failing sink changes no tool result.
 */

export const DEFAULT_TELEMETRY_QUEUE = 256;
export const MAX_TELEMETRY_EVENT_BYTES = 4096;

export interface TelemetryRecorderOptions {
  sink: TelemetrySink;
  /** The run this recorder measures; a Pi session is one run. */
  runId: string;
  sessionId: string;
  /** From `telemetry.enabled`; when false nothing is timed, built or written. */
  enabled?: boolean;
  /** From `telemetry.includeSource`; source text is read only when this is on. */
  includeSource?: boolean;
  /** From `telemetry.includePrompts`; the call query is kept only when this is on. */
  includePrompts?: boolean;
  /** Turns an absolute scope into a workspace-relative path. */
  workspaceRoot?: string;
  now?: () => number;
  maxQueue?: number;
  maxEventBytes?: number;
}

export interface TelemetryCallStart {
  operation: TelemetryOperationWithResponse;
  /** The host call id, so the event correlates with the tool call it measured. */
  callId?: string;
  /** Set for a call the host reports as nested (for example a delegated bash call). */
  parentCallId?: string;
  /** Workspace-relative or absolute scope; only a safe relative path is recorded. */
  scope?: string;
  /** The user query, kept only when prompts are opted in. */
  prompt?: string;
}

export interface TelemetryChildEnd {
  operation: TelemetryOperationWithResponse;
  outcome: TelemetryOutcome;
  durationMs?: number;
  outputBytes?: number;
  fallbacks?: readonly string[];
  limitations?: readonly string[];
}

export interface TelemetryCallEnd {
  outcome: TelemetryOutcome;
  outputBytes?: number;
  fallbacks?: readonly string[];
  limitations?: readonly string[];
  shaping?: TelemetryShapingOutcome;
  recall?: TelemetryRecallOutcome;
  scope?: string;
  /** The raw command line; the recorder keeps only a redacted shape of it. */
  command?: string;
  nonCode?: NonCodeCounters;
  /** Slice 5 additive token-ledger entries; sanitized/bounded at the edge, never enforced. */
  tokenLedger?: readonly TokenLedgerEntry[];
  /** Source text supplier; called only when `includeSource` is on. */
  source?: () => string;
  /** Host-reported assistant usage (pinned Pi `Usage`); sanitized to allow-listed numbers only. */
  providerUsage?: unknown;
  /** Request/turn start to the first observable content update, when streamed. */
  ttftMs?: unknown;
  /** Turn start to response end, only when a turn start was observed. */
  turnDurationMs?: unknown;
}

export interface TelemetryFlushReport {
  written: number;
  dropped: number;
  failed: number;
}

export interface TelemetrySpan {
  /** False for the no-op span a disabled recorder hands out. */
  readonly recording: boolean;
  readonly correlation: TelemetryCorrelation;
  /** Records one provider/backend call under this span. */
  child(end: TelemetryChildEnd): void;
  /** Emits the parent event and writes the buffered events to the sink. */
  end(end: TelemetryCallEnd): TelemetryFlushReport;
  /** Drops the span without emitting anything (for example a result it could not read). */
  discard(): void;
}

export interface TelemetryRecorder {
  readonly enabled: boolean;
  /** The clock the recorder was given, for callers that time provider calls. */
  now(): number;
  begin(input: TelemetryCallStart): TelemetrySpan;
  flush(): TelemetryFlushReport;
}

const ZERO_REPORT: TelemetryFlushReport = { written: 0, dropped: 0, failed: 0 };

const NOOP_SPAN: TelemetrySpan = {
  recording: false,
  correlation: { runId: "", sessionId: "", callId: "", nested: false },
  child(): void {},
  end(): TelemetryFlushReport {
    return ZERO_REPORT;
  },
  discard(): void {},
};

interface EventFields {
  correlation: TelemetryCorrelation;
  operation: TelemetryOperationWithResponse;
  outcome: TelemetryOutcome;
  durationMs: number;
  outputBytes: number;
  recordedAt: string;
  fallbacks?: readonly string[];
  limitations?: readonly string[];
  shaping?: TelemetryShapingOutcome;
  recall?: TelemetryRecallOutcome;
  scope?: string;
  prompt?: string;
  source?: string;
  command?: string;
  nonCode?: NonCodeCounters;
  tokenLedger?: readonly TokenLedgerEntry[];
  dropped?: number;
  providerUsage?: ProviderUsage;
  ttftMs?: number;
  turnDurationMs?: number;
}

function count(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function nonEmptyOr(value: string, fallback: string): string {
  return typeof value === "string" && value.trim() !== "" ? value : fallback;
}

const WORD_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;

function commandWordOf(word: string): string {
  const lower = word.toLowerCase();
  return WORD_PATTERN.test(lower) ? lower : "unknown";
}

/** A provider or content-kind name reduced to a bounded lowercase code. */
function nameCode(value: string): string {
  const code = telemetryCode(value);
  return code === "redacted" ? "other" : code;
}

function nonCodeCounters(input: NonCodeCounters | undefined): NonCodeCounters | undefined {
  if (input === undefined) {
    return undefined;
  }
  return {
    providers: input.providers.slice(0, 8).map((entry) => ({
      provider: nameCode(entry.provider),
      contentKind: nameCode(entry.contentKind),
      calls: count(entry.calls),
      units: count(entry.units),
      extraction: {
        structured: count(entry.extraction.structured),
        fallback: count(entry.extraction.fallback),
      },
      decisions: entry.decisions.slice(0, 8).map((decision) => ({
        decision: decision.decision,
        reason: nameCode(decision.reason),
        count: count(decision.count),
      })),
      conflicts: count(entry.conflicts),
      indexHits: count(entry.indexHits),
      indexMisses: count(entry.indexMisses),
    })),
  };
}

export function createTelemetryRecorder(options: TelemetryRecorderOptions): TelemetryRecorder {
  const enabled = options.enabled !== false;
  const includeSource = options.includeSource === true;
  const includePrompts = options.includePrompts === true;
  const runId = nonEmptyOr(options.runId, "run-unknown");
  const sessionId = nonEmptyOr(options.sessionId, "session-unknown");
  const workspaceRoot = options.workspaceRoot;
  const now = options.now ?? Date.now;
  const maxQueue = Math.max(1, Math.floor(options.maxQueue ?? DEFAULT_TELEMETRY_QUEUE));
  const maxEventBytes = Math.max(1, Math.floor(options.maxEventBytes ?? MAX_TELEMETRY_EVENT_BYTES));

  let queue: TelemetryEventWithResponse[] = [];
  let dropped = 0;
  let sequence = 0;

  function eventFor(fields: EventFields): TelemetryEventWithResponse {
    const outputBytes = count(fields.outputBytes);
    const limitations = telemetryCodes(fields.limitations ?? [], TELEMETRY_MAX_CODES);
    const fallbacks = telemetryCodes(
      [...(fields.fallbacks ?? []), ...limitations.filter((code) => code.includes("fallback"))],
      8,
    );
    const event: TelemetryEventWithResponse = {
      schemaVersion: TELEMETRY_SCHEMA_VERSION,
      runId,
      sessionId,
      callId: fields.correlation.callId,
      ...(fields.correlation.parentCallId === undefined
        ? {}
        : { parentCallId: fields.correlation.parentCallId }),
      nested: fields.correlation.nested,
      operation: fields.operation,
      outcome: fields.outcome,
      durationMs: count(fields.durationMs),
      outputBytes,
      tokenEstimate: estimateTokens(outputBytes),
      recordedAt: fields.recordedAt,
      fallbacks,
      limitations,
      ...(fields.shaping === undefined ? {} : { shaping: fields.shaping }),
      ...(fields.recall === undefined ? {} : { recall: fields.recall }),
      ...(fields.scope === undefined ? {} : { scope: fields.scope }),
      ...(fields.prompt === undefined || fields.prompt.length === 0 ? {} : { prompt: fields.prompt }),
      ...(fields.source === undefined || fields.source.length === 0 ? {} : { source: fields.source }),
      ...(fields.dropped === undefined || fields.dropped <= 0 ? {} : { dropped: fields.dropped }),
      ...(fields.nonCode === undefined ? {} : { nonCode: fields.nonCode }),
      ...(fields.tokenLedger === undefined || fields.tokenLedger.length === 0 ? {} : { tokenLedger: [...fields.tokenLedger] }),
      ...(fields.providerUsage === undefined ? {} : { providerUsage: fields.providerUsage }),
      ...(fields.ttftMs === undefined ? {} : { ttftMs: fields.ttftMs }),
      ...(fields.turnDurationMs === undefined ? {} : { turnDurationMs: fields.turnDurationMs }),
    };
    if (fields.command !== undefined) {
      const shape = shapeCommand(fields.command);
      event.commandWord = commandWordOf(shape.word);
      event.argumentCount = shape.argumentCount;
      event.redactedArgumentCount = shape.redactedArgumentCount;
    }
    return event;
  }

  function withinBound(event: TelemetryEventWithResponse): boolean {
    try {
      return Buffer.byteLength(JSON.stringify(event), "utf8") <= maxEventBytes;
    } catch {
      return false;
    }
  }

  /** Bounded queue: the newest child is dropped, the parent evicts the oldest child to survive. */
  function enqueue(event: TelemetryEventWithResponse, evictOldest: boolean): void {
    if (!withinBound(event)) {
      dropped += 1;
      return;
    }
    if (queue.length >= maxQueue) {
      dropped += 1;
      if (!evictOldest) {
        return;
      }
      queue.shift();
    }
    queue.push(event);
  }

  function markerEvent(droppedCount: number): TelemetryEventWithResponse {
    return eventFor({
      correlation: { runId, sessionId, callId: `telemetry-${String(++sequence)}`, nested: false },
      operation: "telemetry",
      outcome: "partial",
      durationMs: 0,
      outputBytes: 0,
      recordedAt: new Date(now()).toISOString(),
      dropped: droppedCount,
    });
  }

  function flush(): TelemetryFlushReport {
    if (!enabled) {
      return ZERO_REPORT;
    }
    try {
      const pending = queue;
      queue = [];
      const droppedCount = dropped;
      dropped = 0;
      const events = droppedCount > 0 ? [...pending, markerEvent(droppedCount)] : pending;
      let written = 0;
      let failed = 0;
      for (const event of events) {
        try {
          // The sink port speaks the base contract; extended fields ride along on the object.
          options.sink.write(event as TelemetryEvent);
          written += 1;
        } catch {
          failed += 1;
        }
      }
      return { written, dropped: droppedCount, failed };
    } catch {
      return ZERO_REPORT;
    }
  }

  function begin(input: TelemetryCallStart): TelemetrySpan {
    if (!enabled) {
      return NOOP_SPAN;
    }
    try {
      const callId = nonEmptyOr(input.callId ?? "", `${input.operation}-${String(++sequence)}`);
      const startedAt = now();
      const correlation: TelemetryCorrelation = {
        runId,
        sessionId,
        callId,
        ...(input.parentCallId === undefined ? {} : { parentCallId: input.parentCallId }),
        nested: input.parentCallId !== undefined,
      };
      const startScope = workspaceRelativePath(input.scope, workspaceRoot);
      const prompt =
        includePrompts && input.prompt !== undefined ? boundTelemetryText(input.prompt) : undefined;
      const children: TelemetryEventWithResponse[] = [];
      let childCount = 0;
      let open = true;

      return {
        recording: true,
        correlation,
        child(end: TelemetryChildEnd): void {
          if (!open) {
            return;
          }
          try {
            childCount += 1;
            children.push(
              eventFor({
                correlation: {
                  ...correlation,
                  callId: `${callId}:child:${String(childCount)}`,
                  parentCallId: callId,
                  nested: true,
                },
                operation: end.operation,
                outcome: end.outcome,
                durationMs: count(end.durationMs),
                outputBytes: count(end.outputBytes),
                recordedAt: new Date(now()).toISOString(),
                ...(end.fallbacks === undefined ? {} : { fallbacks: end.fallbacks }),
                ...(end.limitations === undefined ? {} : { limitations: end.limitations }),
              }),
            );
          } catch {
            // A child that cannot be recorded never breaks the observable call.
          }
        },
        end(end: TelemetryCallEnd): TelemetryFlushReport {
          if (!open) {
            return ZERO_REPORT;
          }
          open = false;
          try {
            for (const child of children) {
              enqueue(child, false);
            }
            let source: string | undefined;
            if (includeSource && end.source !== undefined) {
              try {
                source = boundTelemetryText(end.source());
              } catch {
                source = undefined;
              }
            }
            const scope = workspaceRelativePath(end.scope, workspaceRoot) ?? startScope;
            enqueue(
              eventFor({
                correlation,
                operation: input.operation,
                outcome: end.outcome,
                durationMs: Math.max(0, Math.round(now() - startedAt)),
                outputBytes: count(end.outputBytes),
                recordedAt: new Date(now()).toISOString(),
                ...(end.fallbacks === undefined ? {} : { fallbacks: end.fallbacks }),
                ...(end.limitations === undefined ? {} : { limitations: end.limitations }),
                ...(end.shaping === undefined ? {} : { shaping: end.shaping }),
                ...(end.recall === undefined ? {} : { recall: end.recall }),
                ...(scope === undefined ? {} : { scope }),
                ...(prompt === undefined ? {} : { prompt }),
                ...(source === undefined ? {} : { source }),
                ...(end.command === undefined ? {} : { command: end.command }),
                ...(end.nonCode === undefined ? {} : { nonCode: nonCodeCounters(end.nonCode) }),
                ...(end.tokenLedger === undefined ? {} : { tokenLedger: sanitizeTokenLedger(end.tokenLedger) }),
                providerUsage: sanitizeProviderUsage(end.providerUsage),
                ttftMs: sanitizeDurationMs(end.ttftMs),
                turnDurationMs: sanitizeDurationMs(end.turnDurationMs),
              }),
              true,
            );
          } catch {
            // The parent event is best effort; the call it measured already finished.
          }
          return flush();
        },
        discard(): void {
          open = false;
        },
      };
    } catch {
      return NOOP_SPAN;
    }
  }

  return {
    enabled,
    now,
    begin,
    flush,
  };
}
