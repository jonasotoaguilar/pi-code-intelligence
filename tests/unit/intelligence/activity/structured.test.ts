import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  createGhStructuredAdapter,
  parseGhItem,
} from "../../../../lib/intelligence/activity/structured.ts";
import { createFakeRunner } from "./support.ts";

const GH_ISSUE = {
  number: 42,
  title: "Refresh token expires too early",
  body: "Sessions die after one hour.",
  state: "OPEN",
  createdAt: "2025-12-20T09:00:00Z",
  updatedAt: "2025-12-21T09:00:00Z",
  url: "https://example.test/org/repo/issues/42",
  author: { login: "ada" },
  labels: [{ name: "auth" }],
};

describe("parseGhItem", () => {
  test("maps structured gh JSON to a normalized item with state labels", () => {
    const item = parseGhItem(GH_ISSUE, "issue");
    assert.ok(item);
    assert.equal(item.id, "42");
    assert.equal(item.type, "issue");
    assert.equal(item.state, "open");
    assert.equal(item.createdAt, "2025-12-20T09:00:00Z");
    assert.equal(item.author, "ada");
    assert.deepEqual(item.labels, ["auth"]);
  });

  test("maps pull-request states including merged and draft", () => {
    const base = { ...GH_ISSUE, number: 7 };
    assert.equal(parseGhItem({ ...base, state: "MERGED" }, "pull-request")?.state, "merged");
    assert.equal(parseGhItem({ ...base, state: "DRAFT" }, "pull-request")?.state, "draft");
    assert.equal(parseGhItem({ ...base, state: "CLOSED" }, "pull-request")?.state, "closed");
    assert.equal(parseGhItem(base, "pull-request")?.state, "open");
  });

  test("malformed structured records are refused, never guessed", () => {
    assert.equal(parseGhItem({ title: "no number" }, "issue"), undefined);
    assert.equal(parseGhItem(null, "issue"), undefined);
    assert.equal(parseGhItem({ ...GH_ISSUE, number: "42" }, "issue"), undefined);
    assert.equal(parseGhItem({ ...GH_ISSUE, title: "" }, "issue"), undefined);
  });
});

describe("createGhStructuredAdapter", () => {
  test("search uses structured argv JSON output per requested type, no shell", async () => {
    const { runner, calls } = createFakeRunner((call) => {
      if (call.args[0] === "issue") return { stdout: JSON.stringify([GH_ISSUE]) };
      if (call.args[0] === "pr") return { stdout: JSON.stringify([{ ...GH_ISSUE, number: 9, state: "MERGED" }]) };
      return undefined;
    });
    const adapter = createGhStructuredAdapter(runner);
    const outcome = await adapter.search({
      query: "refresh token",
      types: ["issue", "pull-request"],
      limit: 5,
      workdir: "/repo",
    });
    assert.equal(outcome.status, "ok");
    if (outcome.status !== "ok") return;
    assert.equal(outcome.items.length, 2);
    assert.equal(outcome.items[1]?.type, "pull-request");
    for (const call of calls) {
      assert.equal(call.command, "gh");
      assert.ok(call.args.includes("--json"));
      assert.equal(call.cwd, "/repo");
      assert.ok(call.timeoutMs > 0);
    }
    const issueCall = calls.find((c) => c.args[0] === "issue");
    assert.ok(issueCall);
    assert.ok(issueCall.args.includes("--search"));
    assert.ok(issueCall.args.includes("refresh token"));
  });

  test("adapter failure or absence is named unavailable, nothing fabricated", async () => {
    const missing = createFakeRunner(() => ({ exitCode: null, spawnErrorCode: "ENOENT", stderr: "" }));
    const outcome = await createGhStructuredAdapter(missing.runner).search({
      types: ["issue"],
      limit: 5,
      workdir: "/repo",
    });
    assert.equal(outcome.status, "unavailable");
    assert.match(outcome.detail, /ENOENT|gh/);

    const broken = createFakeRunner(() => ({ stdout: "not json at all" }));
    const bad = await createGhStructuredAdapter(broken.runner).search({
      types: ["issue"],
      limit: 5,
      workdir: "/repo",
    });
    assert.equal(bad.status, "unavailable");
    assert.match(bad.detail, /malformed|not valid JSON/i);
  });

  test("get validates the numeric ref before any process runs", async () => {
    const { runner, calls } = createFakeRunner(() => ({ stdout: JSON.stringify(GH_ISSUE) }));
    const adapter = createGhStructuredAdapter(runner);
    const invalid = await adapter.get("issue:../etc", { workdir: "/repo" });
    assert.equal(invalid.status, "invalid");
    assert.equal(calls.length, 0);

    const ok = await adapter.get("issue:42", { workdir: "/repo" });
    assert.equal(ok.status, "ok");
    assert.ok(calls[0]?.args.includes("view"));
    assert.ok(calls[0]?.args.includes("42"));
  });
});
