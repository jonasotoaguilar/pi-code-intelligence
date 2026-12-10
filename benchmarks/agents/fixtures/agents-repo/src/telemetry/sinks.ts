/** Sinks the telemetry layer can write to. The list is repeated in `docs/operations.md`. */
export const SINK_NAMES = ["stdout", "file"] as const;

/** Lines one sink buffers before it flushes; the runbook repeats this number. */
export const SINK_BUFFER_LINES = 256;

/** Whether `name` is a sink this build can write to. */
export function sinkEnabled(name: string): boolean {
  return (SINK_NAMES as readonly string[]).includes(name);
}
