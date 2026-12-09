import type { TelemetryEvent, TelemetrySink } from "../../../contracts/telemetry.ts";
import { createMemoryTelemetrySink } from "../../../lib/telemetry/sinks.ts";

/** A memory sink that can start failing after `failFrom` writes, to test isolation. */
export interface RecordingSink extends TelemetrySink {
  readonly events: TelemetryEvent[];
  /** Number of writes the sink rejected with an exception. */
  rejected: number;
  failFrom: number | undefined;
}

export function createRecordingSink(options: { failFrom?: number } = {}): RecordingSink {
  const memory = createMemoryTelemetrySink();
  const sink: RecordingSink = {
    events: memory.events,
    rejected: 0,
    failFrom: options.failFrom,
    write(event: TelemetryEvent): void {
      if (sink.failFrom !== undefined && memory.events.length >= sink.failFrom) {
        sink.rejected += 1;
        throw new Error("sink is closed");
      }
      memory.write(event);
    },
  };
  return sink;
}

/** A clock that returns a fixed step per read, so durations are deterministic. */
export function steppedClock(stepMs = 1, start = 1_000): () => number {
  let current = start;
  return () => {
    const value = current;
    current += stepMs;
    return value;
  };
}
