import Type from "typebox";
import Value from "typebox/value";

/**
 * One-shot latch for runtime steering guidance (T1, anti-pattern-guidance S1–S4).
 *
 * A literal `bash` capture is annotated once per lane within a user task/session slice.
 * The latch is set only when an annotation is actually appended, and it is cleared only by
 * evidence that the lane's structured job was done directly: a successful, direct
 * (non-nested) result from the tool that answers the lane. A failed or cancelled result, a
 * nested result, a repeated `bash` capture and unrelated tools (`edit`, `write`, previews,
 * generic commands) never clear it. A new user prompt (`before_agent_start`, the host event
 * that opens a turn) or a `session_start` clears every lane.
 *
 * Pure per-registration state: no I/O, no host access beyond the plain event shapes valued
 * here, and a malformed event clears nothing (fail closed for rearm, fail open for results:
 * the hook that consults the latch never rewrites a result the latch refuses to annotate).
 */

/** The literal jobs a `bash` capture may be annotated for, one latch lane each. */
export const GUIDANCE_LANES = ["search", "path-search", "read", "ranged-read"] as const;
export type GuidanceLane = (typeof GUIDANCE_LANES)[number];

/** The direct tool result that re-arms each lane: the tool that does the lane's job itself. */
const REARM_BY_TOOL: Readonly<Record<string, readonly GuidanceLane[]>> = {
  search: ["search"],
  grep: ["search"],
  find: ["path-search"],
  ls: ["path-search"],
  read: ["read", "ranged-read"],
};

/** The lanes a successful direct result of `toolName` re-arms; empty for every other tool. */
export function rearmLanesForTool(toolName: string): readonly GuidanceLane[] {
  return REARM_BY_TOOL[toolName] ?? [];
}

const ToolResultEventSchema = Type.Object({
  toolName: Type.String({ minLength: 1 }),
  toolCallId: Type.String({ minLength: 1 }),
  parentToolCallId: Type.Optional(Type.String()),
  isError: Type.Boolean(),
});

/**
 * Whether `event` is a successful direct (non-nested) tool result, and if so which tool it
 * was. A nested call's result is not its own transcript entry, and `isError` covers the
 * host's failed and cancelled reporting alike, so anything but a clean direct success is
 * refused here. `structuredContent` is not required: the native `find`/`ls` results carry
 * none, and requiring it would make their rearm unreachable in the host that reports them.
 */
export function successfulDirectToolName(event: unknown): string | undefined {
  if (!Value.Check(ToolResultEventSchema, event)) {
    return undefined;
  }
  const record = event as { toolName: string; parentToolCallId?: string; isError: boolean };
  if (record.parentToolCallId !== undefined || record.isError !== false) {
    return undefined;
  }
  return record.toolName;
}

export interface GuidanceLatch {
  /** True when this lane was already annotated in the current task/session slice. */
  isLatched(lane: GuidanceLane): boolean;
  /** Sets the lane's latch. Call only once the annotation is actually appended. */
  acquire(lane: GuidanceLane): void;
  /** Clears one lane (a direct successful result of the lane's own tool). */
  release(lane: GuidanceLane): void;
  /** Clears every lane (a new user prompt or a session start). */
  reset(): void;
}

/** A fresh latch with every lane open. One per hook registration, never shared. */
export function createGuidanceLatch(): GuidanceLatch {
  const latched = new Set<GuidanceLane>();
  return {
    isLatched: (lane) => latched.has(lane),
    acquire: (lane) => {
      latched.add(lane);
    },
    release: (lane) => {
      latched.delete(lane);
    },
    reset: () => {
      latched.clear();
    },
  };
}

/**
 * Re-arms the lanes a successful direct result answers. Returns the lanes cleared, so a
 * caller can observe the transition without reaching into the latch. Anything else —
 * failed, cancelled, nested, malformed or unrelated — clears nothing.
 */
export function rearmLatchForResultEvent(latch: GuidanceLatch, event: unknown): readonly GuidanceLane[] {
  const toolName = successfulDirectToolName(event);
  if (toolName === undefined) {
    return [];
  }
  const lanes = rearmLanesForTool(toolName);
  for (const lane of lanes) {
    latch.release(lane);
  }
  return lanes;
}
