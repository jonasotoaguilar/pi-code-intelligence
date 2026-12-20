import Type from "typebox";
import Value from "typebox/value";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { readBashFacts } from "./bash-result.ts";
import { readMutationFactsList } from "./mutation-result.ts";

/**
 * Bounded adaptive retry-loop guidance (T1, adaptive-retry-guidance S1–S3).
 *
 * Pure per-registration state plus its host wiring, modeled on `verification-nudge.ts`: only
 * direct (no `parentToolCallId`) `bash` results read through `readBashFacts` count, and only
 * failures the host reported with a numeric exit code (`exitCode !== undefined && !== 0`).
 * Commands are normalized by trim and kept as a single-entry streak `{command, failures}`:
 * alternating commands start a new streak, and the third consecutive identical failure arms one
 * episode. On a completed `turn_end` with no tool results, an armed episode earns at most one
 * hidden continuation; the spent attempt stays spent for that episode, so consecutive completed
 * turns never loop. The episode resets — and may fire again on a later streak — only on a
 * same-command success, any successful direct mutation (`edit`/`write`/`rewrite`, read exactly
 * as the mutation observer reads them), `before_agent_start`/`agent_start`, or the composition's
 * session reset (`session_start`/`session_compact`/`session_shutdown`). Nothing here rewrites a
 * tool result, blocks a call, quotes the command, names a tool, or appends a global prompt.
 */

export const RETRY_NUDGE_CUSTOM_TYPE = "pi-code-intelligence-retry-nudge";
export const RETRY_NUDGE_TEXT =
  "Retry check: the same command has failed repeatedly in a row. Before repeating it, inspect the " +
  "first failure, confirm the cause, and change your approach; do not rerun it unchanged expecting " +
  "a different result.";
export const RETRY_NUDGE_THRESHOLD = 3;

/** The host's `turn_end` boundary result, in the shape the extension API accepts. */
export interface RetryTurnEndResult {
  entries: Array<Record<string, unknown>>;
  continue: boolean;
}

export interface RetryNudgeState {
  /** True while an armed streak still waits for its one hint. */
  pending(): boolean;
  /** Attempts spent on the current episode (0 or 1). */
  nudgesUsed(): number;
  /** Failures in the current streak (0 when no streak is open). */
  failures(): number;
  /** Clears streak and episode (agent start, session reset). */
  reset(): void;
  /**
   * Evaluates one `turn_end` event: returns the chained proposal plus the hint, or `undefined`
   * for every non-completed, tool-bearing, unarmed, spent or malformed turn.
   */
  evaluateTurnEnd(event: unknown): RetryTurnEndResult | undefined;
  /** Observes one `tool_result` event; nested, unknown-exit, malformed and unrelated results change nothing. */
  observeToolResult(event: unknown): void;
}

/** True when the host event carries no nested parent: a nested result is not its own transcript entry. */
function isDirect(event: unknown): boolean {
  if (typeof event !== "object" || event === null) {
    return false;
  }
  const parent = (event as Record<string, unknown>)["parentToolCallId"];
  return parent === undefined || parent === "";
}

const TurnEndShapeSchema = Type.Object({
  outcome: Type.Union([Type.Literal("completed"), Type.Literal("aborted"), Type.Literal("error")]),
  toolResults: Type.Array(Type.Unknown()),
  entries: Type.Array(Type.Unknown()),
});

interface TurnEndShape {
  outcome: "completed" | "aborted" | "error";
  toolResults: readonly unknown[];
  entries: readonly unknown[];
}

export function createRetryNudgeState(): RetryNudgeState {
  let streak: { command: string; failures: number } | undefined;
  let hinted = false;

  function reset(): void {
    streak = undefined;
    hinted = false;
  }

  return {
    pending: (): boolean => streak !== undefined && streak.failures >= RETRY_NUDGE_THRESHOLD && !hinted,
    nudgesUsed: (): number => (hinted ? 1 : 0),
    failures: (): number => streak?.failures ?? 0,
    reset,
    evaluateTurnEnd(event: unknown): RetryTurnEndResult | undefined {
      try {
        if (!Value.Check(TurnEndShapeSchema, event)) {
          return undefined;
        }
        const shape = event as TurnEndShape;
        if (shape.outcome !== "completed" || shape.toolResults.length > 0) {
          return undefined;
        }
        if (streak === undefined || streak.failures < RETRY_NUDGE_THRESHOLD || hinted) {
          return undefined;
        }
        const alreadyProposed = shape.entries.some(
          (entry) =>
            typeof entry === "object" &&
            entry !== null &&
            (entry as Record<string, unknown>)["customType"] === RETRY_NUDGE_CUSTOM_TYPE,
        );
        if (alreadyProposed) {
          hinted = true;
          return undefined;
        }
        hinted = true;
        return {
          entries: [
            ...(shape.entries as Array<Record<string, unknown>>),
            {
              type: "custom_message",
              customType: RETRY_NUDGE_CUSTOM_TYPE,
              content: RETRY_NUDGE_TEXT,
              display: false,
            },
          ],
          continue: true,
        };
      } catch {
        return undefined;
      }
    },
    observeToolResult(event: unknown): void {
      try {
        if (!isDirect(event)) {
          return;
        }
        if (readMutationFactsList(event).length > 0) {
          // Any successful direct mutation breaks the loop: fresh bytes, fresh episode.
          reset();
          return;
        }
        const facts = readBashFacts(event);
        if (facts === undefined) {
          return;
        }
        const command = facts.command.trim();
        if (command === "") {
          return;
        }
        if (facts.exitCode === undefined) {
          // Aborted, timed out or otherwise unreported: neither a failure nor a success.
          return;
        }
        if (facts.exitCode === 0) {
          if (streak !== undefined && streak.command === command) {
            reset();
          }
          return;
        }
        if (streak !== undefined && streak.command === command) {
          streak = { command, failures: streak.failures + 1 };
        } else {
          // Alternating commands start a new streak; a spent episode stays spent until a
          // reset condition above, so rotation alone can never re-arm the hint.
          streak = { command, failures: 1 };
        }
      } catch {
        // An unreadable result changes nothing.
      }
    },
  };
}

export interface RetryNudgeRegistration {
  registered: boolean;
}

/**
 * Registers the observers and the `turn_end` boundary. The composition calls this lazily, once,
 * from `session_start` when the augmentation arm is on, so loading the package adds no hook for
 * this arm and an augmentation-off session never sees one. The handlers read `enabled` live:
 * after a reload turns the arm off they stay registered but inert, exactly like the lazy guidance
 * reset. No `session_start` handler is added here; the composition resets the state from its own
 * session handlers.
 */
export function registerRetryNudgeHook(
  pi: Pick<ExtensionAPI, "on">,
  state: RetryNudgeState,
  enabled: () => boolean,
): RetryNudgeRegistration {
  pi.on("tool_result", (event: unknown) => {
    try {
      if (enabled()) {
        state.observeToolResult(event);
      }
    } catch {
      // Observation never changes the result the host already has.
    }
    return undefined;
  });
  pi.on("before_agent_start", (event: unknown) => {
    void event;
    try {
      if (enabled()) {
        state.reset();
      }
    } catch {
      // A failed flag read resets nothing.
    }
    return undefined;
  });
  pi.on("agent_start", (event: unknown) => {
    void event;
    try {
      if (enabled()) {
        state.reset();
      }
    } catch {
      // A failed flag read resets nothing.
    }
    return undefined;
  });
  pi.on("turn_end", (event: unknown) => {
    try {
      if (!enabled()) {
        return undefined;
      }
      return state.evaluateTurnEnd(event) as never;
    } catch {
      return undefined;
    }
  });
  return { registered: true };
}
