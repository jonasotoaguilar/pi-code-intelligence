/**
 * The once-per-task rule, in one place.
 *
 * A task is one user prompt in one session: the hook runs before the run is prepared, so the same
 * text emitted again is the same task and may not gather a second time. A different prompt is a
 * genuinely new task and may. The entry is one slot with the session id and the normalized task
 * text beside the outcome, so:
 *
 * - a later turn of the same task reuses the decision without touching a provider;
 * - a new task replaces the entry, because the old one can no longer be reached;
 * - a different session never matches, so nothing is cached across sessions;
 * - memory is bounded by one entry, whatever the session length.
 */

import { reusedOutcome, type PrefetchOutcome } from "./outcome.ts";

/** Characters of the task text a key keeps; a longer prompt hashes to the same readable prefix. */
const TASK_KEY_CHARS = 512;

export interface PrefetchTracker {
  /** The decision already made for this task, reported as a reuse; `undefined` means gather. */
  reuse(sessionId: string, taskText: string): PrefetchOutcome | undefined;
  record(sessionId: string, taskText: string, outcome: PrefetchOutcome): void;
  /** Drops the entry, as a session boundary does. */
  reset(): void;
}

interface Entry {
  readonly sessionId: string;
  readonly taskKey: string;
  readonly outcome: PrefetchOutcome;
}

/** The task key: whitespace collapsed so the same prompt wrapped differently is the same task. */
export function taskKeyOf(taskText: string): string {
  return taskText.replace(/\s+/gu, " ").trim().slice(0, TASK_KEY_CHARS);
}

export function createPrefetchTracker(): PrefetchTracker {
  let entry: Entry | undefined;
  return {
    reuse(sessionId: string, taskText: string): PrefetchOutcome | undefined {
      const current = entry;
      if (current === undefined) {
        return undefined;
      }
      if (current.sessionId !== sessionId || current.taskKey !== taskKeyOf(taskText)) {
        return undefined;
      }
      return reusedOutcome(current.outcome);
    },
    record(sessionId: string, taskText: string, outcome: PrefetchOutcome): void {
      entry = { sessionId, taskKey: taskKeyOf(taskText), outcome };
    },
    reset(): void {
      entry = undefined;
    },
  };
}
