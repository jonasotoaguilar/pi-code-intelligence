import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  createVisibilityRegistry,
  type VisibilityRegistry,
} from "../../../../lib/context/visibility/registry.ts";
import type { ResultVisibility } from "../../../../lib/context/visibility/states.ts";
import { registerVisibilityHook, type VisibilityRegistration } from "../../../../lib/pi/hooks/visibility.ts";
import { createFakeHost, emit, type FakeHost } from "../support.ts";

const SCOPE = { branchId: "branch-1" };

interface Observer {
  host: FakeHost;
  registry: VisibilityRegistry;
  registration: VisibilityRegistration;
}

function setup(options: { registry?: VisibilityRegistry } = {}): Observer {
  const host = createFakeHost();
  const registry = options.registry ?? createVisibilityRegistry();
  const registration = registerVisibilityHook(host.pi as never, {
    registry: () => registry,
    scope: () => SCOPE,
  });
  return { host, registry, registration };
}

function toolResult(callId: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: "tool_result",
    toolName: "bash",
    toolCallId: callId,
    input: { command: "seq 1 3" },
    content: [{ type: "text", text: "1\n2\n3\n" }],
    isError: false,
    ...extra,
  };
}

/** One message list with a user turn and the tool results named by the caller. */
function transcript(...callIds: string[]): Array<Record<string, unknown>> {
  return [
    { role: "user", content: "run it" },
    ...callIds.map((callId) => ({ role: "toolResult", toolCallId: callId, content: [{ type: "text", text: "1\n2\n3\n" }] })),
  ];
}

/** The state of one result, with the assertion narrowing done once. */
function stateOf(registry: VisibilityRegistry, id: string): ResultVisibility {
  return registry.state(id);
}

describe("visibility observer", () => {
  test("registers one observer per host event it needs and nothing else", () => {
    const { host } = setup();

    assert.deepEqual(
      [...host.handlers.keys()].sort(),
      ["context", "context_with_system", "session_compact", "session_start", "session_tree", "tool_result"],
    );
    for (const event of ["context", "context_with_system", "session_compact", "session_start", "session_tree", "tool_result"]) {
      assert.equal(host.handlers.get(event)?.length, 1, event);
    }
  });

  test("records a delivered result and the request observation that carried it", async () => {
    const { host, registry } = setup();
    const ctx = {};

    assert.equal(await emit(host, "tool_result", toolResult("call-alpha"), ctx), undefined);
    assert.equal(await emit(host, "context", { type: "context", messages: transcript("call-alpha") }, ctx), undefined);
    assert.equal(
      await emit(host, "context_with_system", { type: "context_with_system", messages: transcript("call-alpha") }, ctx),
      undefined,
    );

    assert.equal(registry.holdings().deliveries, 1);
    assert.equal(registry.holdings().observations, 1);
    const state = stateOf(registry, "call-alpha");
    assert.equal(state.state, "present");
    if (state.state !== "present") return;
    assert.equal(state.request, 1);
    assert.equal(state.branchId, "branch-1");
    assert.equal(state.leafId, undefined);
  });

  test("a session without the observer records nothing and returns the same host values", async () => {
    const unobserved = createFakeHost();
    const registry = createVisibilityRegistry();
    const ctx = {};

    // No hook registered: the host still sees the same pass-through answer, and nothing is recorded.
    assert.equal(await emit(unobserved, "tool_result", toolResult("call-alpha"), ctx), undefined);
    assert.equal(await emit(unobserved, "context", { type: "context", messages: transcript("call-alpha") }, ctx), undefined);
    assert.deepEqual([...unobserved.handlers.keys()], []);
    assert.deepEqual(registry.holdings(), { deliveries: 0, observations: 0, invalidations: 0 });

    const observed = setup();
    assert.equal(await emit(observed.host, "tool_result", toolResult("call-alpha"), ctx), undefined);
    assert.equal(observed.registry.holdings().deliveries, 1);
  });

  test("a compaction invalidates the claim and a session start voids the previous runtime", async () => {
    const { host, registry } = setup();
    const ctx = {};

    await emit(host, "tool_result", toolResult("call-alpha"), ctx);
    await emit(host, "context_with_system", { type: "context_with_system", messages: transcript("call-alpha") }, ctx);
    assert.equal(stateOf(registry, "call-alpha").state, "present");

    assert.equal(await emit(host, "session_compact", { type: "session_compact", reason: "manual" }, ctx), undefined);
    const compacted = stateOf(registry, "call-alpha");
    assert.equal(compacted.state, "invalidated");
    if (compacted.state === "invalidated") {
      assert.equal(compacted.reason, "compaction");
    }

    await emit(host, "session_start", { type: "session_start", reason: "fork" }, ctx);
    const forked = stateOf(registry, "call-alpha");
    assert.equal(forked.state, "invalidated");
    if (forked.state === "invalidated") {
      assert.equal(forked.reason, "branch-switch");
    }

    await emit(host, "tool_result", toolResult("call-beta"), ctx);
    await emit(host, "context_with_system", { type: "context_with_system", messages: transcript("call-beta") }, ctx);
    await emit(host, "session_start", { type: "session_start", reason: "resume" }, ctx);
    const resumed = stateOf(registry, "call-beta");
    assert.equal(resumed.state, "invalidated");
    if (resumed.state === "invalidated") {
      assert.equal(resumed.reason, "session-restart");
    }
  });

  test("uses the conversation the host exposes when it never emits context_with_system", async () => {
    const { host, registry } = setup();
    const ctx = {};

    await emit(host, "tool_result", toolResult("call-alpha"), ctx);
    await emit(host, "context", { type: "context", messages: transcript("call-alpha") }, ctx);
    // The request is still open: the conversation may grow before the next one starts.
    assert.equal(registry.holdings().observations, 0);

    await emit(host, "context", { type: "context", messages: transcript("call-alpha", "call-beta") }, ctx);
    assert.equal(registry.holdings().observations, 1);
    const state = stateOf(registry, "call-alpha");
    assert.equal(state.state, "present");
    if (state.state === "present") {
      assert.equal(state.request, 1);
    }
  });

  test("sees in-request pruning when the transcript drops what the conversation carried", async () => {
    const { host, registry } = setup();
    const ctx = {};

    await emit(host, "tool_result", toolResult("call-alpha"), ctx);
    await emit(host, "context", { type: "context", messages: transcript("call-alpha") }, ctx);
    await emit(host, "context_with_system", { type: "context_with_system", messages: transcript() }, ctx);

    const state = stateOf(registry, "call-alpha");
    assert.equal(state.state, "invalidated");
    if (state.state === "invalidated") {
      assert.equal(state.reason, "pruning");
      assert.equal(state.request, 1);
    }
  });

  test("skips a nested call result, which is not its own transcript entry", async () => {
    const { host, registry } = setup();
    await emit(host, "tool_result", toolResult("inner-1", { parentToolCallId: "call-alpha" }), {});

    assert.equal(registry.holdings().deliveries, 0);
  });

  test("a registry that throws is reported and never reaches the host", async () => {
    const exploding: VisibilityRegistry = {
      delivered() {
        throw new Error("registry exploded");
      },
      observed() {
        throw new Error("registry exploded");
      },
      invalidated() {
        throw new Error("registry exploded");
      },
      state() {
        throw new Error("registry exploded");
      },
      chain() {
        throw new Error("registry exploded");
      },
      holdings() {
        throw new Error("registry exploded");
      },
    };
    const { host, registration } = setup({ registry: exploding });
    const ctx = {};

    assert.equal(await emit(host, "tool_result", toolResult("call-alpha"), ctx), undefined);
    assert.equal(await emit(host, "context", { type: "context", messages: transcript("call-alpha") }, ctx), undefined);
    // The second request closes the first, so every following step asks the registry to record.
    assert.equal(await emit(host, "context", { type: "context", messages: transcript("call-alpha") }, ctx), undefined);
    assert.equal(
      await emit(host, "context_with_system", { type: "context_with_system", messages: transcript("call-alpha") }, ctx),
      undefined,
    );
    assert.equal(await emit(host, "session_compact", { type: "session_compact", reason: "manual" }, ctx), undefined);
    assert.equal(await emit(host, "session_start", { type: "session_start", reason: "resume" }, ctx), undefined);

    // Every recording step was attempted and refused; not one failure reached the host.
    assert.equal(registration.failures(), 5);
  });

  test("branch navigation discards pending visibility state instead of reviving it", async () => {
    const { host, registry } = setup();
    const ctx = {};

    await emit(host, "tool_result", toolResult("call-alpha"), ctx);
    await emit(host, "context", { type: "context", messages: transcript("call-alpha") }, ctx);
    await emit(host, "session_tree", { type: "session_tree" }, ctx);
    await emit(host, "context_with_system", { type: "context_with_system", messages: transcript() }, ctx);

    const state = stateOf(registry, "call-alpha");
    assert.notEqual(state.state, "present");
  });

  test("a host payload the observer does not recognise changes nothing", async () => {
    const { host, registry } = setup();

    assert.equal(await emit(host, "tool_result", { toolName: "bash" }, {}), undefined);
    assert.equal(await emit(host, "context", { messages: "not a list" }, {}), undefined);
    assert.equal(await emit(host, "context_with_system", undefined, {}), undefined);
    assert.equal(await emit(host, "session_compact", null, {}), undefined);

    assert.deepEqual(registry.holdings(), { deliveries: 0, observations: 0, invalidations: 1 });
  });
});
