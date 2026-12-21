import assert from "node:assert/strict";
import { test } from "node:test";

import {
  createEngramKnowledgeProvider,
  EngramClientError,
  type EngramKnowledgeClient,
  type EngramObservation,
  type EngramObservationSummary,
} from "../../../../lib/intelligence/context/engram.ts";

const SECRET = "sk-live-1234567890abcdefSECRET";

interface RecordedCalls {
  context: unknown[];
  search: unknown[];
  get: unknown[];
  save: unknown[];
  update: unknown[];
}

function calls(): RecordedCalls {
  return { context: [], search: [], get: [], save: [], update: [] };
}

function obs(over: Partial<EngramObservationSummary> = {}): EngramObservationSummary {
  return {
    id: 42,
    title: "Retry policy",
    content: "snippet about retries",
    topicKey: "decision/retry",
    project: "pi-code-intelligence",
    scope: "project",
    type: "decision",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-02T00:00:00Z",
    revision: 3,
    ...over,
  };
}

function fakeClient(
  recorded: RecordedCalls,
  over: Partial<EngramKnowledgeClient> = {},
): EngramKnowledgeClient {
  return {
    async context(input) {
      recorded.context.push(input);
      return [obs()];
    },
    async search(input) {
      recorded.search.push(input);
      return [obs()];
    },
    async getObservation(input) {
      recorded.get.push(input);
      return { ...obs(), content: "FULL retry content decided." } satisfies EngramObservation;
    },
    async save(input) {
      recorded.save.push(input);
      return { id: 99 };
    },
    async update(input) {
      recorded.update.push(input);
      return { id: input.id };
    },
    ...over,
  };
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

test("search maps fields, fetches full observation, labels advisory knowledge", async () => {
  const recorded = calls();
  const provider = createEngramKnowledgeProvider(fakeClient(recorded), {
    defaultProject: "pi-code-intelligence",
  });
  const out = await provider.searchKnowledge("retry policy");
  assert.equal(out.status, "available");
  if (out.status !== "available") return;
  assert.equal(out.items.length, 1);
  const item = out.items[0]!;
  assert.equal(item.id, "42");
  assert.equal(item.content, "FULL retry content decided.");
  assert.equal(item.contentKind, "full");
  assert.equal(item.topicKey, "decision/retry");
  assert.equal(item.project, "pi-code-intelligence");
  assert.equal(item.scope, "project");
  assert.equal(item.type, "decision");
  assert.equal(item.revision, "3");
  assert.equal(item.createdAt, "2026-01-01T00:00:00Z");
  assert.equal(item.updatedAt, "2026-01-02T00:00:00Z");
  assert.equal(item.source, "engram");
  assert.equal(item.advisory, true);
  assert.equal(item.isCodeTruth, false);
  assert.equal(item.provenance.provider, "engram");
  assert.equal(item.provenance.operation, "search");
  assert.ok(!JSON.stringify(out).includes('"verified"'));
  assert.equal(recorded.search.length, 1);
  assert.equal(recorded.get.length, 1);
  const searchInput = recorded.search[0] as { project?: string; limit?: number; signal?: unknown };
  assert.equal(searchInput.project, "pi-code-intelligence");
  assert.ok(searchInput.signal instanceof AbortSignal);
  assert.equal(recorded.save.length + recorded.update.length, 0);
});

test("search passes project/scope/type filters and drops out-of-scope rows client-side", async () => {
  const recorded = calls();
  const client = fakeClient(recorded, {
    async search(input) {
      recorded.search.push(input);
      return [
        obs({ id: 1, project: "p1", scope: "project", type: "decision" }),
        obs({ id: 2, project: "other", scope: "project", type: "decision" }),
        obs({ id: 3, project: "p1", scope: "session", type: "decision" }),
        obs({ id: 4, project: "p1", scope: "project", type: "pattern" }),
      ];
    },
    async getObservation(input) {
      recorded.get.push(input);
      return obs({ id: input.id, project: "p1", scope: "project", type: "decision" });
    },
  });
  const provider = createEngramKnowledgeProvider(client, {});
  const out = await provider.searchKnowledge("q", { project: "p1", scope: "project", type: "decision" });
  assert.equal(out.status, "partial"); // rows were filtered out
  if (!("items" in out)) assert.fail("expected items");
  assert.deepEqual(out.items.map((i) => i.id), ["1"]);
  const input = recorded.search[0] as Record<string, unknown>;
  assert.equal(input.project, "p1");
  assert.equal(input.scope, "project");
  assert.equal(input.type, "decision");
});

test("snake_case client fields are normalized conservatively", async () => {
  const recorded = calls();
  const client = fakeClient(recorded, {
    async search() {
      return [obs({ topicKey: undefined, topic_key: "x/y", createdAt: undefined, created_at: "2026-02-01", project: "p1" })];
    },
    async getObservation() {
      return {
        id: 7,
        topic_key: "x/y",
        created_at: "2026-02-01",
        updated_at: "2026-02-02",
        content: "body",
        project: "p1",
      };
    },
  });
  const out = await createEngramKnowledgeProvider(client, {}).searchKnowledge("q", { project: "p1" });
  assert.equal(out.status, "available");
  if (out.status !== "available") return;
  assert.equal(out.items[0]!.topicKey, "x/y");
  assert.equal(out.items[0]!.createdAt, "2026-02-01");
  assert.equal(out.items[0]!.updatedAt, "2026-02-02");
});

test("caps: result limit, content bytes and total truncation are partial with limits", async () => {
  const recorded = calls();
  const client = fakeClient(recorded, {
    async search() {
      return [obs({ id: 1, project: "p1" }), obs({ id: 2, project: "p1" }), obs({ id: 3, project: "p1" })];
    },
    async getObservation(input) {
      return { ...obs({ id: input.id, project: "p1" }), content: "x".repeat(100) };
    },
  });
  const provider = createEngramKnowledgeProvider(client, { maxContentBytes: 16, maxTotalBytes: 24 });
  const out = await provider.searchKnowledge("q", { project: "p1", limit: 2 });
  assert.equal(out.status, "partial");
  if (!("items" in out)) assert.fail("expected items");
  assert.equal(out.items.length, 2);
  const bytes = (s: string) => Buffer.byteLength(s, "utf8");
  assert.ok(out.items.every((i) => bytes(i.content) <= 16));
  assert.ok(out.items.some((i) => i.truncated));
  assert.ok(out.limits.length > 0);
});

test("empty vs unavailable: [] is empty, null/missing method is unavailable", async () => {
  const rec1 = calls();
  const emptyClient = fakeClient(rec1, { async search() { return []; } });
  const empty = await createEngramKnowledgeProvider(emptyClient, {}).searchKnowledge("q");
  assert.equal(empty.status, "empty");

  const noClient = createEngramKnowledgeProvider(null, {});
  const outNull = await noClient.searchKnowledge("q");
  assert.equal(outNull.status, "unavailable");
  if (outNull.status === "unavailable") assert.equal(outNull.reason, "client-unavailable");

  const noMethod = createEngramKnowledgeProvider({}, {});
  const outMissing = await noMethod.searchKnowledge("q");
  assert.equal(outMissing.status, "unavailable");
  if (outMissing.status === "unavailable") assert.equal(outMissing.reason, "method-unavailable");

  const caps = await noMethod.getKnowledge("1");
  assert.equal(caps.status, "unavailable");
});

test("required project: missing project is unavailable and client is not called", async () => {
  const recorded = calls();
  const provider = createEngramKnowledgeProvider(fakeClient(recorded), { requiredProject: true });
  const out = await provider.searchKnowledge("q");
  assert.equal(out.status, "unavailable");
  if (out.status === "unavailable") assert.equal(out.reason, "invalid-request");
  assert.equal(recorded.search.length, 0);
});

test("invalid query (empty / oversized) never reaches the client", async () => {
  const recorded = calls();
  const provider = createEngramKnowledgeProvider(fakeClient(recorded), { maxQueryChars: 5 });
  assert.equal((await provider.searchKnowledge("")).status, "unavailable");
  assert.equal((await provider.searchKnowledge("123456")).status, "unavailable");
  assert.equal(recorded.search.length, 0);
});

test("client errors, timeouts and cancellation map honestly without leaking messages", async () => {
  const logged: string[] = [];
  const orig = { log: console.log, warn: console.warn, error: console.error };
  console.log = (...a: unknown[]) => void logged.push(a.join(" "));
  console.warn = (...a: unknown[]) => void logged.push(a.join(" "));
  console.error = (...a: unknown[]) => void logged.push(a.join(" "));
  try {
    const failing = createEngramKnowledgeProvider(
      { async search() { throw new EngramClientError("unavailable", `boom api_key=${SECRET}`); } },
      {},
    );
    const failed = await failing.searchKnowledge("q");
    assert.equal(failed.status, "unavailable");
    assert.ok(!JSON.stringify(failed).includes(SECRET));

    const hanging = createEngramKnowledgeProvider(
      { search: () => new Promise(() => {}) },
      { timeoutMs: 20 },
    );
    const timed = await hanging.searchKnowledge("q");
    assert.equal(timed.status, "timeout");

    const recorded = calls();
    const provider = createEngramKnowledgeProvider(fakeClient(recorded), {});
    const ac = new AbortController();
    ac.abort();
    const cancelled = await provider.searchKnowledge("q", { signal: ac.signal });
    assert.equal(cancelled.status, "cancelled");
    assert.equal(recorded.search.length, 0);
  } finally {
    console.log = orig.log; console.warn = orig.warn; console.error = orig.error;
  }
  assert.deepEqual(logged, []);
});

test("mixed outcomes: client rejection kinds timeout/cancelled are honored", async () => {
  const timeoutClient = createEngramKnowledgeProvider(
    { async search() { throw new EngramClientError("timeout"); } }, {},
  );
  assert.equal((await timeoutClient.searchKnowledge("q")).status, "timeout");
  const abortClient = createEngramKnowledgeProvider(
    { async search() { throw new EngramClientError("cancelled"); } }, {},
  );
  assert.equal((await abortClient.searchKnowledge("q")).status, "cancelled");
});

test("getKnowledge returns full observation; not-found is empty; project mismatch is hidden", async () => {
  const recorded = calls();
  const provider = createEngramKnowledgeProvider(fakeClient(recorded), { defaultProject: "pi-code-intelligence" });
  const got = await provider.getKnowledge(42);
  assert.equal(got.status, "available");
  if (got.status === "available") {
    assert.equal(got.items[0]!.contentKind, "full");
    assert.equal(got.items[0]!.provenance.operation, "get");
  }

  const missing = createEngramKnowledgeProvider(
    { async getObservation() { return null; } }, {},
  );
  const notFound = await missing.getKnowledge("9");
  assert.equal(notFound.status, "empty");

  const foreign = createEngramKnowledgeProvider(
    { async getObservation() { return { ...obs(), project: "other" }; } }, {},
  );
  const hidden = await foreign.getKnowledge("42", { project: "p1" });
  assert.equal(hidden.status, "empty");
  assert.ok(!JSON.stringify(hidden).includes("snippet about retries"));
});

test("snippet-only when getObservation is absent or fails: labeled, partial, never full", async () => {
  const noGet = createEngramKnowledgeProvider({ async search() { return [obs()]; } }, {});
  const a = await noGet.searchKnowledge("q", { project: "pi-code-intelligence" });
  assert.equal(a.status, "partial");
  if (!("items" in a)) assert.fail("expected items");
  assert.equal(a.items[0]!.contentKind, "snippet");
  assert.ok(a.unresolved.some((u) => u.includes("full")));

  const failingGet = createEngramKnowledgeProvider(
    {
      async search() { return [obs()]; },
      async getObservation() { throw new Error("down"); },
    }, {},
  );
  const b = await failingGet.searchKnowledge("q");
  assert.equal(b.status, "partial");
  if (!("items" in b)) assert.fail("expected items");
  assert.equal(b.items[0]!.contentKind, "snippet");
});

test("client truncated flag propagates to item and outcome", async () => {
  const client = createEngramKnowledgeProvider(
    {
      async search() { return [obs({ truncated: true })]; },
      async getObservation() { return { ...obs(), content: "full", truncated: true }; },
    }, {},
  );
  const out = await client.searchKnowledge("q");
  assert.equal(out.status, "partial");
  if (!("items" in out)) assert.fail("expected items");
  assert.equal(out.items[0]!.truncated, true);
});

test("context retrieval: array, text payload, and missing method", async () => {
  const recorded = calls();
  const provider = createEngramKnowledgeProvider(fakeClient(recorded), { defaultProject: "pi-code-intelligence" });
  const out = await provider.getContext({ query: "recent decisions" });
  assert.equal(out.status, "available");
  assert.equal(recorded.context.length, 1);
  assert.equal(recorded.save.length + recorded.update.length, 0);

  const textProvider = createEngramKnowledgeProvider(
    { async context() { return "plain context text"; } }, {},
  );
  const textOut = await textProvider.getContext({});
  assert.equal(textOut.status, "available");
  if (textOut.status !== "available") return;
  assert.equal(textOut.items[0]!.content, "plain context text");
  assert.equal(textOut.items[0]!.contentKind, "snippet");

  const none = await createEngramKnowledgeProvider({}, {}).getContext({});
  assert.equal(none.status, "unavailable");
});

test("read operations never write, even when writes are enabled", async () => {
  const recorded = calls();
  const provider = createEngramKnowledgeProvider(fakeClient(recorded), { allowWrites: true });
  await provider.searchKnowledge("q");
  await provider.getKnowledge("42");
  await provider.getContext({});
  assert.equal(recorded.save.length, 0);
  assert.equal(recorded.update.length, 0);
});

test("secret-like content is redacted on reads and flagged, never logged", async () => {
  const recorded = calls();
  const client = fakeClient(recorded, {
    async search() { return [obs({ content: `use api_key=${SECRET} and password=hunter2secret here` })]; },
    async getObservation() {
      return { ...obs(), content: `Authorization: Bearer ${SECRET} token` };
    },
  });
  const out = await createEngramKnowledgeProvider(client, {}).searchKnowledge("q");
  assert.equal(out.status, "partial");
  if (!("items" in out)) assert.fail("expected items");
  const json = JSON.stringify(out);
  assert.ok(!json.includes(SECRET));
  assert.ok(!json.includes("hunter2secret"));
  assert.ok(json.includes("[redacted]"));
  assert.equal(out.items[0]!.redacted, true);
  assert.equal(out.items[0]!.secretFlagged, true);
});

test("explicit rememberLearning requires project/topicKey/content and allowWrites", async () => {
  const recorded = calls();
  const client = fakeClient(recorded);
  const off = createEngramKnowledgeProvider(client, {});
  const denied = await off.rememberLearning({ project: "p1", topicKey: "a/b", content: "learning" });
  assert.equal(denied.status, "unsupported");
  assert.equal(recorded.save.length, 0);

  const provider = createEngramKnowledgeProvider(client, { allowWrites: true });
  for (const bad of [
    { project: "", topicKey: "a/b", content: "x" },
    { project: "p1", topicKey: " ", content: "x" },
    { project: "p1", topicKey: "a/b", content: "  " },
    { project: "p1", topicKey: "a/b", content: `api_key=${SECRET}` },
    { project: "p1", topicKey: "bad key with spaces", content: "x" },
  ]) {
    const res = await provider.rememberLearning(bad);
    assert.equal(res.status, "failure", JSON.stringify(bad));
  }
  assert.equal(recorded.save.length, 0);

  const ok = await provider.rememberLearning({ project: "p1", topicKey: "a/b", content: "learning", type: "pattern" });
  assert.equal(ok.status, "saved");
  if (ok.status === "saved") assert.equal(ok.id, "99");
  assert.equal(recorded.save.length, 1);
  const saved = recorded.save[0] as Record<string, unknown>;
  assert.equal(saved.project, "p1");
  assert.equal(saved.topicKey, "a/b");
});

test("explicit updateLearning requires id and matching project; mismatch never calls client", async () => {
  const recorded = calls();
  const provider = createEngramKnowledgeProvider(fakeClient(recorded), { allowWrites: true });
  const mismatch = await provider.updateLearning({
    id: "42", project: "p1", expectedProject: "p2", topicKey: "a/b", content: "new",
  });
  assert.equal(mismatch.status, "failure");
  if (mismatch.status === "failure") assert.equal(mismatch.reason, "project-mismatch");
  assert.equal(recorded.update.length, 0);

  const noId = await provider.updateLearning({ project: "p1", topicKey: "a/b", content: "new" } as never);
  assert.equal(noId.status, "failure");
  assert.equal(recorded.update.length, 0);

  const ok = await provider.updateLearning({
    id: 42, project: "p1", topicKey: "a/b", content: "still-valid facts plus new",
  });
  assert.equal(ok.status, "saved");
  const sent = recorded.update[0] as Record<string, unknown>;
  assert.equal(sent.id, "42");
  assert.equal(sent.expectedProject, "p1");
});

test("writes: missing client method is unsupported; oversized content is refused pre-call", async () => {
  const provider = createEngramKnowledgeProvider({}, { allowWrites: true });
  const res = await provider.rememberLearning({ project: "p1", topicKey: "a/b", content: "x" });
  assert.equal(res.status, "unsupported");

  const recorded = calls();
  const small = createEngramKnowledgeProvider(fakeClient(recorded), { allowWrites: true, maxWriteBytes: 4 });
  const big = await small.rememberLearning({ project: "p1", topicKey: "a/b", content: "12345" });
  assert.equal(big.status, "failure");
  assert.equal(recorded.save.length, 0);
});

test("dedupe by id, deterministic repeat, and no mutation of client data", async () => {
  const recorded = calls();
  const rows = deepFreeze([obs({ id: 2 }), obs({ id: 1 }), obs({ id: 2, title: "dup" })]);
  const client = fakeClient(recorded, {
    async search() { return rows; },
    async getObservation(input) { return { ...obs({ id: input.id }), content: `body-${input.id}` }; },
  });
  const provider = createEngramKnowledgeProvider(client, {});
  const a = await provider.searchKnowledge("q");
  const b = await provider.searchKnowledge("q");
  assert.deepEqual(a, b);
  if (!("items" in a)) assert.fail("expected items");
  assert.deepEqual(a.items.map((i) => i.id), ["2", "1"]);
  assert.equal(rows.length, 3);
});

test("capabilities reflect injected client without implying availability", () => {
  const caps = createEngramKnowledgeProvider({ async search() { return []; } }, {}).capabilities();
  assert.deepEqual(caps, { search: true, context: false, get: false, save: false, update: false, writesEnabled: false });
  const withWrites = createEngramKnowledgeProvider(fakeClient(calls()), { allowWrites: true }).capabilities();
  assert.equal(withWrites.writesEnabled, true);
  assert.equal(withWrites.save, true);
});

test("malformed client rows are skipped as partial, valid rows still returned", async () => {
  const client = createEngramKnowledgeProvider(
    {
      async search() { return [obs({ id: 1 }), { title: "no id" } as never, null as never]; },
      async getObservation(input) { return { ...obs({ id: input.id }), content: "ok" }; },
    }, {},
  );
  const out = await client.searchKnowledge("q");
  assert.equal(out.status, "partial");
  if (!("items" in out)) assert.fail("expected items");
  assert.deepEqual(out.items.map((i) => i.id), ["1"]);
  assert.ok(out.unresolved.some((u) => u.includes("skipped")));
});
