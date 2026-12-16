/** One log line: an event name and whatever fields the event carries. */
export interface LogEvent {
  readonly event: string;
  readonly [field: string]: unknown;
}

/** The lines the process has emitted. A deployment forwards these; the process keeps the last ones. */
const LINES: LogEvent[] = [];

/** Emits one line. The caller decides which fields belong to the event. */
export function logEvent(event: LogEvent): void {
  LINES.push(event);
}

/** The lines emitted so far, oldest first. */
export function emitted(): readonly LogEvent[] {
  return LINES;
}
