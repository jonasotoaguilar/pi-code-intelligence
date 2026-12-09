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
  };
}

export interface SessionIds {
  readonly sessionId: string;
  readonly branchId: string;
}

export function sessionIdsOf(ctx: ToolSessionContext | undefined): SessionIds {
  try {
    const sessionId = ctx?.sessionManager?.getSessionId?.();
    const branchId = ctx?.sessionManager?.getLeafId?.();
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
