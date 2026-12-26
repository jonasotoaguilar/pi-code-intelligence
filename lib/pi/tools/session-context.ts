/**
 * The minimal shape of a tool execution context this package reads, and the session identity every
 * request context carries.
 *
 * The host supplies the real `ExtensionToolContext`; only these members are read, so a tool never
 * depends on more of the host than it uses. An absent or throwing session manager is reported as
 * the explicit `session-unknown`/`main` pair instead of an exception in the host loop.
 */

export interface ToolSessionContext {
  readonly cwd?: string;
  readonly signal?: AbortSignal;
  readonly sessionManager?: {
    getSessionId?: () => string;
    getLeafId?: () => string | null;
    /** Pi: path from the root entry to the current leaf; entries carry `id`/`parentId`. */
    getBranch?: () => readonly { readonly id?: unknown }[];
  };
}

export interface SessionIds {
  readonly sessionId: string;
  readonly branchId: string;
}

/**
 * F02/S42 identity model. Pi exposes no stable conversation-branch id:
 * `getSessionId()` is the persisted session identity, `getLeafId()` is the current leaf
 * entry (it moves on every appended entry), and `getBranch()` returns the root→leaf path.
 * The branch identity is therefore the ROOT entry id of `getBranch()` — stable while
 * appending on this branch, and separated across sessions/forks by `sessionId` (Pi mints
 * a new session id on fork). The leaf is only a fallback when `getBranch` is absent or
 * empty (test doubles); real Pi always exposes it. Branch navigation within a session
 * shares the root — the registries are cleared and their generations advanced on
 * `session_tree`, so no evidence crosses that switch (F15).
 */
export function sessionIdsOf(ctx: ToolSessionContext | undefined): SessionIds {
  try {
    const sessionId = ctx?.sessionManager?.getSessionId?.();
    let branchId: unknown;
    try {
      branchId = ctx?.sessionManager?.getBranch?.()?.[0]?.id;
    } catch {
      branchId = undefined;
    }
    if (typeof branchId !== "string" || branchId.length === 0) {
      branchId = ctx?.sessionManager?.getLeafId?.();
    }
    return {
      sessionId: typeof sessionId === "string" && sessionId.length > 0 ? sessionId : "session-unknown",
      branchId: typeof branchId === "string" && branchId.length > 0 ? branchId : "main",
    };
  } catch {
    return { sessionId: "session-unknown", branchId: "main" };
  }
}

/** The call's working directory, or `undefined` when the host reported none. */
export function cwdOf(ctx: unknown): string | undefined {
  const cwd = (ctx as { cwd?: unknown } | undefined)?.cwd;
  return typeof cwd === "string" && cwd.length > 0 ? cwd : undefined;
}
