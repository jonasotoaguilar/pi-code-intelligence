import Type from "typebox";
import Value from "typebox/value";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import type { VisibilityRegistry } from "../../context/visibility/registry.ts";
import type { SessionInvalidationReason } from "../../context/visibility/states.ts";

/**
 * Context-visibility observer (O05): it feeds the registry exactly the host events
 * [ADR-0010](../../../docs/adrs/0010-context-visibility.md) allows, and nothing else.
 *
 * - `tool_result` — a result this runtime delivered; the host call id is what a transcript can prove.
 * - `context` / `context_with_system` — the pre-request transcript of one model request. `context`
 *   runs first on the conversation, `context_with_system` after it on the full transcript, so the
 *   pair of the same request is what makes in-request pruning visible. A host that emits only
 *   `context` still yields one observation per request: the previous request's conversation is
 *   recorded when the next one begins, because only then is it complete evidence.
 * - `session_compact` — compaction was announced, so earlier claims describe a transcript that no
 *   longer exists.
 * - `session_tree` — branch navigation: pending visibility state is discarded and claims invalidated.
 * - `session_start` — a session replacement: `fork` is a branch change, everything else a restart.
 *
 * Observation only. Every handler returns `undefined`, so the host keeps the tool result, details,
 * structured content, `isError` and usage it produced; nothing is omitted, shortened or rewritten.
 * A registry that throws, or is absent, is counted and swallowed: a failed observation is reported
 * by the registration, never raised into a host event.
 */

/** Something with a tool call id; a tool result is the message that carries one. */
const MessageSchema = Type.Object({ toolCallId: Type.Optional(Type.String()) });

const MessagesEventSchema = Type.Object({ messages: Type.Array(Type.Unknown()) });

const ToolResultEventSchema = Type.Object({
  toolName: Type.String({ minLength: 1 }),
  toolCallId: Type.String({ minLength: 1 }),
  parentToolCallId: Type.Optional(Type.String()),
});

export interface VisibilityHookDeps {
  /** The registry this runtime records into; absent means the observer records nothing. */
  registry(): VisibilityRegistry | undefined;
  /**
   * The branch the session runs on. The leaf is deliberately unstated: Pi's leaf advances with
   * every message, so an equality on it would read as "another branch" for the whole session.
   */
  scope(): { branchId: string };
}

export interface VisibilityRegistration {
  /** Recording steps the registry rejected. Reported by `doctor`; never raised into the host. */
  failures(): number;
}

/** The tool call ids a message list carries, in order; unreadable messages contribute nothing. */
function toolCallIds(messages: readonly unknown[]): string[] {
  const ids: string[] = [];
  for (const message of messages) {
    if (!Value.Check(MessageSchema, message)) {
      continue;
    }
    const callId = (message as { toolCallId?: unknown }).toolCallId;
    if (typeof callId === "string" && callId.length > 0) {
      ids.push(callId);
    }
  }
  return ids;
}

/** The `reason` a `session_start` payload names, when it names one. */
function startReason(event: unknown): string | undefined {
  if (typeof event !== "object" || event === null) {
    return undefined;
  }
  const reason = (event as { reason?: unknown }).reason;
  return typeof reason === "string" ? reason : undefined;
}

/** A fork moves the session to another branch; every other replacement starts a new runtime. */
function invalidationFor(reason: string | undefined): SessionInvalidationReason {
  return reason === "fork" ? "branch-switch" : "session-restart";
}

/** Registers the observers. Registration only: no I/O, no provider, no store. */
export function registerVisibilityHook(
  pi: Pick<ExtensionAPI, "on">,
  deps: VisibilityHookDeps,
): VisibilityRegistration {
  let failures = 0;
  /** Requests this runtime has observed, as the 1-based ordinal a claim cites. */
  let requests = 0;
  /** The conversation of the request that is still open, waiting for its transcript observation. */
  let pending: { request: number; callIds: readonly string[] } | undefined;

  /**
   * One recording step. The registry may be absent for a session that has none, and any failure is
   * the registration's to report: the host event goes on with the result it already has.
   */
  function observe(step: (registry: VisibilityRegistry, branchId: string) => void): void {
    try {
      const registry = deps.registry();
      if (registry === undefined) {
        return;
      }
      step(registry, deps.scope().branchId);
    } catch {
      failures += 1;
    }
  }

  /** Records the open request's conversation once it can no longer grow. */
  function recordPending(registry: VisibilityRegistry, branchId: string): void {
    const open = pending;
    pending = undefined;
    if (open === undefined) {
      return;
    }
    registry.observed({ request: open.request, branchId, toolCallIds: open.callIds });
  }

  pi.on("tool_result", (event: unknown) => {
    if (!Value.Check(ToolResultEventSchema, event)) {
      return undefined;
    }
    const result = event as { toolName: string; toolCallId: string; parentToolCallId?: string };
    // A nested call's result is not its own transcript entry: the parent result is.
    if (result.parentToolCallId !== undefined) {
      return undefined;
    }
    observe((registry, branchId) => {
      registry.delivered({ callId: result.toolCallId, toolName: result.toolName, branchId });
    });
    return undefined;
  });

  pi.on("context", (event: unknown) => {
    if (!Value.Check(MessagesEventSchema, event)) {
      return undefined;
    }
    const callIds = toolCallIds((event as { messages: readonly unknown[] }).messages);
    observe((registry, branchId) => {
      // The previous request is complete now; the new one becomes the open request.
      recordPending(registry, branchId);
      requests += 1;
      pending = { request: requests, callIds };
    });
    return undefined;
  });

  pi.on("context_with_system", (event: unknown) => {
    if (!Value.Check(MessagesEventSchema, event)) {
      return undefined;
    }
    const callIds = toolCallIds((event as { messages: readonly unknown[] }).messages);
    observe((registry, branchId) => {
      const conversation = pending;
      pending = undefined;
      registry.observed({
        request: conversation?.request ?? (requests += 1),
        branchId,
        toolCallIds: callIds,
        ...(conversation === undefined ? {} : { contextToolCallIds: conversation.callIds }),
      });
    });
    return undefined;
  });

  pi.on("session_compact", () => {
    // Compaction announces itself; its payload is not evidence, so nothing about it is guessed at.
    observe((registry) => {
      pending = undefined;
      registry.invalidated({ kind: "compaction" });
    });
    return undefined;
  });

  pi.on("session_tree", () => {
    // Branch navigation voids pending visibility claims: recording the old request on the
    // next context event would otherwise resurrect a claim from the abandoned branch.
    observe((registry) => {
      pending = undefined;
      registry.invalidated({ kind: "branch-switch" });
    });
    return undefined;
  });

  pi.on("session_start", (event: unknown) => {
    const reason = startReason(event);
    observe((registry) => {
      pending = undefined;
      registry.invalidated({ kind: invalidationFor(reason) });
    });
    return undefined;
  });

  return { failures: () => failures };
}
