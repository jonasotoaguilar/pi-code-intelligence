import type { TelemetryEvent, TelemetrySink } from "../../contracts/telemetry.ts";
import type { TelemetryEventWithResponse } from "./types.ts";
import type { StorageScope, TelemetryEventInput, TelemetryRepository } from "../../contracts/ports.ts";

/**
 * Sinks the recorder can write to.
 *
 * The in-memory sink is for tests and diagnostics. The SQLite sink reuses the existing
 * `telemetry_events` repository: one bounded event becomes a few dotted rows (`explore.ok`,
 * `bash-shaping.shape.shaped`, `codegraph.ok`, `bash-shaping.limit.item-budget`), so run-level
 * counters stay in the one table the data contract already defines.
 */

export interface MemoryTelemetrySinkOptions {
  /** Retain at most this many events; the rest are counted in `omitted`, never silently lost. */
  max?: number;
}

export interface MemoryTelemetrySink extends TelemetrySink {
  readonly events: TelemetryEvent[];
  /** Writes this sink did not retain because the retention bound was reached. */
  omitted: number;
}

export function createMemoryTelemetrySink(
  options: MemoryTelemetrySinkOptions = {},
): MemoryTelemetrySink {
  const events: TelemetryEvent[] = [];
  const max = options.max;
  const sink: MemoryTelemetrySink = {
    events,
    omitted: 0,
    write(event: TelemetryEvent): void {
      if (max !== undefined && events.length >= max) {
        sink.omitted += 1;
        return;
      }
      events.push(event);
    },
  };
  return sink;
}

export interface RepositoryTelemetrySinkOptions {
  /** The workspace and session the rows belong to; omitted rows are global. */
  scope?: StorageScope;
}

const NAME_MAX = 64;
const MAX_ROWS_PER_EVENT = 32;
const SEGMENT_MAX = 24;

/** One lowercase event-name segment: separators allowed between alphanumerics, no trailing one. */
function segment(value: string): string {
  const cleaned = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, SEGMENT_MAX)
    .replace(/-+$/g, "");
  if (cleaned === "") {
    return "other";
  }
  return /^[a-z]/.test(cleaned) ? cleaned : `x-${cleaned}`;
}

/** A stable dotted name inside the repository's 64-character bound. */
function eventName(...parts: readonly string[]): string {
  const segments = parts.filter((part) => part !== "").map(segment);
  while (segments.length > 1 && segments.join(".").length > NAME_MAX) {
    segments.pop();
  }
  const name = segments.join(".").replace(/[.-]+$/g, "");
  return (name === "" ? "telemetry.event" : name).slice(0, NAME_MAX).replace(/[.-]+$/g, "");
}

function rowsOf(event: TelemetryEvent, scope: StorageScope | undefined): TelemetryEventInput[] {
  const recordedAt = event.recordedAt;
  const base = {
    ...(scope === undefined ? {} : { scope }),
    callId: event.callId,
    recordedAt,
  };
  const rows: TelemetryEventInput[] = [
    {
      ...base,
      event: eventName(event.operation, event.outcome),
      count: 1,
      bytes: event.outputBytes,
      durationMs: event.durationMs,
    },
  ];
  const add = (name: string, count: number, bytes?: number): void => {
    if (count <= 0) {
      return;
    }
    rows.push({ ...base, event: name, count, ...(bytes === undefined ? {} : { bytes }) });
  };

  if (event.shaping !== undefined) {
    add(eventName(event.operation, "shape", event.shaping), 1);
  }
  if (event.recall !== undefined) {
    add(eventName(event.operation, "recall", event.recall), 1);
  }
  for (const limitation of event.limitations) {
    add(eventName(event.operation, "limit", limitation), 1);
  }
  for (const fallback of event.fallbacks) {
    add(eventName(event.operation, "fallback", fallback), 1);
  }
  if (event.commandWord !== undefined) {
    add(eventName(event.operation, "command", event.commandWord), 1);
    add(eventName(event.operation, "command", "arguments"), event.argumentCount ?? 0);
    add(eventName(event.operation, "command", "redacted"), event.redactedArgumentCount ?? 0);
  }
  if (event.dropped !== undefined) {
    add(eventName(event.operation, "dropped"), event.dropped);
  }
  // Provider-response rows: token counts and timing fit the integer columns; a float dollar
  // total never does, so cost persists as a per-source presence row. Exact totals stay with
  // the session's retained events, which is where `doctor` reads them.
  const response = event as TelemetryEventWithResponse;
  const usage = response.providerUsage;
  if (usage !== undefined) {
    add(eventName(event.operation, "tokens", "input"), usage.input ?? 0);
    add(eventName(event.operation, "tokens", "output"), usage.output ?? 0);
    add(eventName(event.operation, "tokens", "cache-read"), usage.cacheRead ?? 0);
    add(eventName(event.operation, "tokens", "cache-write"), usage.cacheWrite ?? 0);
    add(eventName(event.operation, "tokens", "cache-write-1h"), usage.cacheWrite1h ?? 0);
    add(eventName(event.operation, "tokens", "reasoning"), usage.reasoning ?? 0);
    add(eventName(event.operation, "tokens", "total"), usage.totalTokens ?? 0);
    add(eventName(event.operation, "cost", usage.costSource), 1);
  }
  if (response.ttftMs !== undefined) {
    rows.push({ ...base, event: eventName(event.operation, "ttft"), count: 1, durationMs: response.ttftMs });
  }
  if (response.turnDurationMs !== undefined) {
    rows.push({ ...base, event: eventName(event.operation, "turn-duration"), count: 1, durationMs: response.turnDurationMs });
  }
  for (const provider of event.nonCode?.providers ?? []) {
    const kind = provider.contentKind;
    add(eventName(provider.provider, "calls", kind), provider.calls);
    add(eventName(provider.provider, "units", kind), provider.units);
    add(eventName(provider.provider, "extraction", "structured", kind), provider.extraction.structured);
    add(eventName(provider.provider, "extraction", "fallback", kind), provider.extraction.fallback);
    add(eventName(provider.provider, "conflicts", kind), provider.conflicts);
    add(eventName(provider.provider, "index", "hits", kind), provider.indexHits);
    add(eventName(provider.provider, "index", "misses", kind), provider.indexMisses);
    for (const decision of provider.decisions) {
      add(eventName(provider.provider, "decision", decision.decision, decision.reason, kind), decision.count);
    }
  }
  return rows.slice(0, MAX_ROWS_PER_EVENT);
}

export function createRepositoryTelemetrySink(
  repository: TelemetryRepository,
  options: RepositoryTelemetrySinkOptions = {},
): TelemetrySink {
  return {
    write(event: TelemetryEvent): void {
      try {
        for (const row of rowsOf(event, options.scope)) {
          repository.append(row);
        }
      } catch {
        // A closed store or a rejected row is a lost measurement, never a failed tool call.
      }
    },
  };
}
