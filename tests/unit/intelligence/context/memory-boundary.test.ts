import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  createMemoryBoundary,
  type MemoryBoundaryClient,
} from "../../../../lib/intelligence/context/memory-boundary.ts";

function fakeClient(overrides: Partial<MemoryBoundaryClient> = {}): MemoryBoundaryClient & {
  calls: string[];
} {
  const calls: string[] = [];
  const client: MemoryBoundaryClient & { calls: string[] } = {
    calls,
    context: async (input) => {
      calls.push("context");
      void input;
      return [
        { id: "1", title: "Note", content: "use the wrapper token=supersecretvalue here", project: "demo" },
      ];
    },
    search: async () => { calls.push("search"); return []; },
    save: async () => { calls.push("save"); return { id: "w1" }; },
    update: async () => { calls.push("update"); return { id: "w1" }; },
    ...overrides,
  };
  return client;
}

describe("memory boundary injection seam (slice 6)", () => {
  it("gate off: no client call at all, honest off status", async () => {
    const client = fakeClient();
    const boundary = createMemoryBoundary(client, { enabled: false });
    assert.equal(boundary.enabled, false);
    const outcome = await boundary.gather({ query: "anything" });
    assert.equal(outcome.status, "off");
    assert.equal(outcome.text, undefined);
    assert.deepEqual(client.calls, []);
  });

  it("no injected client: unavailable, never fabricated", async () => {
    const boundary = createMemoryBoundary(undefined, { enabled: true });
    assert.equal(boundary.clientInjected, false);
    const outcome = await boundary.gather({ query: "anything" });
    assert.equal(outcome.status, "unavailable");
    assert.equal(outcome.text, undefined);
  });

  it("gate on with a client: advisory reads only, secrets redacted, writes stay off", async () => {
    const client = fakeClient();
    const boundary = createMemoryBoundary(client, { enabled: true });
    assert.equal(boundary.clientInjected, true);
    assert.equal(boundary.capabilities.writesEnabled, false);
    const outcome = await boundary.gather({ query: "wrapper" });
    assert.equal(outcome.status, "applied");
    assert.match(outcome.text ?? "", /advisory/i);
    assert.ok(!(outcome.text ?? "").includes("supersecretvalue"), outcome.text);
    assert.deepEqual(client.calls, ["context"]);
    // Even an explicit write attempt through the provider stays off and never reaches the client.
    const write = await boundary.provider.rememberLearning({ project: "demo", topicKey: "k", content: "hello" });
    assert.equal(write.status, "unsupported");
    assert.ok(!client.calls.includes("save"));
    assert.ok(!client.calls.includes("update"));
  });

  it("even when the caller asks for writes, the boundary forces allowWrites off", async () => {
    const client = fakeClient();
    const boundary = createMemoryBoundary(client, { enabled: true, allowWrites: true } as never);
    assert.equal(boundary.provider.capabilities().writesEnabled, false);
    const write = await boundary.provider.rememberLearning({ project: "demo", topicKey: "k", content: "hello" });
    assert.equal(write.status, "unsupported");
    assert.deepEqual(client.calls.filter((c) => c === "save" || c === "update"), []);
  });

  it("client timeout is honest: timeout status, no text", async () => {
    const client = fakeClient({
      context: () => new Promise(() => undefined) as never,
    });
    const boundary = createMemoryBoundary(client, { enabled: true });
    const outcome = await boundary.gather({ query: "x", timeoutMs: 20 });
    assert.equal(outcome.status, "timeout");
    assert.equal(outcome.text, undefined);
  });

  it("client failure is honest: unavailable status, no text, no leaked message", async () => {
    const client = fakeClient({
      context: async () => { throw new Error("boom token=supersecretvalue"); },
    });
    const boundary = createMemoryBoundary(client, { enabled: true });
    const outcome = await boundary.gather({ query: "x" });
    assert.equal(outcome.status, "unavailable");
    assert.ok(!(outcome.detail ?? "").includes("supersecretvalue"));
  });

  it("a secret in the item TITLE is redacted before delivery, exactly like the body", async () => {
    const client = fakeClient({
      context: async () => [{ id: "1", title: "creds password=supersecretvalue here", content: "ordinary note", project: "demo" }],
    });
    const boundary = createMemoryBoundary(client, { enabled: true });
    const outcome = await boundary.gather({ query: "x" });
    assert.equal(outcome.status, "applied");
    assert.ok(!(outcome.text ?? "").includes("supersecretvalue"), outcome.text);
    assert.ok(!(outcome.items[0]?.title ?? "").includes("supersecretvalue"), outcome.items[0]?.title);
  });

  it("whitespace-only client output is omitted honestly, never applied", async () => {
    for (const items of [
      [{ id: "1", title: "Note", content: "   \n\t  ", project: "demo" }],
      [{ id: "1", content: "   ", project: "demo" }],
    ]) {
      const client = fakeClient({ context: async () => items as never });
      const boundary = createMemoryBoundary(client, { enabled: true });
      const outcome = await boundary.gather({ query: "x" });
      assert.equal(outcome.status, "omitted", JSON.stringify(items));
      assert.equal(outcome.text, undefined);
    }
  });

  it("empty result is omitted, not an empty advisory block", async () => {
    const client = fakeClient({ context: async () => [] });
    const boundary = createMemoryBoundary(client, { enabled: true });
    const outcome = await boundary.gather({ query: "x" });
    assert.equal(outcome.status, "omitted");
    assert.equal(outcome.text, undefined);
  });
});
