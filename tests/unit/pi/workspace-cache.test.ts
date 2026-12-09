import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createMutationTracker, registerMutationResultHook } from "../../../lib/pi/hooks/mutation-result.ts";
import { createWorkspaceResolutionCache } from "../../../lib/pi/workspace-cache.ts";
import type { WorkspaceResolution } from "../../../lib/workspace/identity.ts";
import { createFakeHost, emit } from "./support.ts";

/**
 * The per-session workspace resolution cache is the only evidence this adapter caches, so it is
 * where an observed mutation must land: after a real change the next `explore` re-resolves instead
 * of trusting the cached view, and nothing re-indexes while the user is idle (A03).
 */

function resolved(cwd: string): WorkspaceResolution {
  return { status: "resolved", workspace: { id: `id:${cwd}`, root: cwd } };
}

interface Wiring {
  resolveCalls: string[];
  cache: ReturnType<typeof createWorkspaceResolutionCache>;
  edit(toolCallId?: string, path?: string): Promise<unknown>;
  write(toolCallId?: string, path?: string): Promise<unknown>;
  failedEdit(): Promise<unknown>;
}

function wire(): Wiring {
  const tracker = createMutationTracker();
  const host = createFakeHost();
  registerMutationResultHook(host.pi as never, tracker);
  const resolveCalls: string[] = [];
  const cache = createWorkspaceResolutionCache({
    resolve: async (cwd) => {
      resolveCalls.push(cwd);
      return resolved(cwd);
    },
    invalidated: () => tracker.take(),
  });
  const mutation = (toolName: "edit" | "write", toolCallId: string, path: string): Promise<unknown> =>
    emit(host, "tool_result", {
      type: "tool_result",
      toolName,
      toolCallId,
      input: { path },
      content: [{ type: "text", text: `Successfully wrote to ${path}` }],
      isError: false,
    });
  return {
    resolveCalls,
    cache,
    edit: (toolCallId = "edit-1", path = "src/a.ts") => mutation("edit", toolCallId, path),
    write: (toolCallId = "write-1", path = "src/b.ts") => mutation("write", toolCallId, path),
    failedEdit: () =>
      emit(host, "tool_result", {
        type: "tool_result",
        toolName: "edit",
        toolCallId: "edit-failed",
        input: { path: "src/a.ts" },
        content: [{ type: "text", text: "Could not find oldText in src/a.ts" }],
        isError: true,
      }),
  };
}

describe("workspace resolution cache", () => {
  test("one resolution per cwd is reused while nothing mutates", async () => {
    const { cache, resolveCalls } = wire();
    assert.deepEqual(await cache.resolve("/repo"), resolved("/repo"));
    await cache.resolve("/repo");
    await cache.resolve("/repo");

    assert.deepEqual(resolveCalls, ["/repo"]);
  });

  test("a successful edit invalidates the cached resolution", async () => {
    const { cache, resolveCalls, edit } = wire();
    await cache.resolve("/repo");
    await edit();
    await cache.resolve("/repo");

    assert.deepEqual(resolveCalls, ["/repo", "/repo"]);
    // The invalidation is consumed: a second call trusts the fresh resolution again.
    await cache.resolve("/repo");
    assert.deepEqual(resolveCalls, ["/repo", "/repo"]);
  });

  test("a successful write invalidates the cached resolution", async () => {
    const { cache, resolveCalls, write } = wire();
    await cache.resolve("/repo");
    await write();
    await cache.resolve("/repo");

    assert.deepEqual(resolveCalls, ["/repo", "/repo"]);
  });

  test("a failed edit invalidates nothing", async () => {
    const { cache, resolveCalls, failedEdit } = wire();
    await cache.resolve("/repo");
    await failedEdit();
    await cache.resolve("/repo");

    assert.deepEqual(resolveCalls, ["/repo"]);
  });

  test("two mutations coalesce into one re-resolution", async () => {
    const { cache, resolveCalls, edit, write } = wire();
    await cache.resolve("/repo");
    await edit("edit-1", "src/a.ts");
    await write("write-1", "src/b.ts");
    await cache.resolve("/repo");
    await cache.resolve("/repo");

    assert.deepEqual(resolveCalls, ["/repo", "/repo"]);
  });

  test("invalidate drops every cached cwd", async () => {
    const { cache, resolveCalls } = wire();
    await cache.resolve("/one");
    await cache.resolve("/two");
    cache.invalidate();
    await cache.resolve("/one");
    await cache.resolve("/two");

    assert.deepEqual(resolveCalls, ["/one", "/two", "/one", "/two"]);
  });
});
