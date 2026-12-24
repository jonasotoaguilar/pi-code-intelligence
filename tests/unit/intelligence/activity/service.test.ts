import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createActivityService } from "../../../../lib/intelligence/activity/service.ts";
import type { StructuredActivityProvider } from "../../../../lib/intelligence/activity/structured.ts";
import { CUTOFF_ISO, createFakeRunner, createSampleGitRunner } from "./support.ts";

function fakeStructured(
  items: Extract<Awaited<ReturnType<StructuredActivityProvider["search"]>>, { status: "ok" }>["items"] = [],
): StructuredActivityProvider {
  return {
    async search() {
      return { status: "ok", items };
    },
    async get() {
      return { status: "not-found", detail: "no such item" };
    },
  };
}

const STRUCTURED_ITEMS = [
  {
    id: "42",
    type: "issue" as const,
    title: "Refresh token expires too early",
    body: "Sessions die after one hour.",
    state: "open" as const,
    createdAt: "2025-12-20T09:00:00Z",
    updatedAt: "2025-12-21T09:00:00Z",
    author: "ada",
    labels: ["auth"],
    paths: [],
  },
  {
    id: "77",
    type: "pull-request" as const,
    title: "Rotate refresh tokens",
    body: "Implements rotation.",
    state: "merged" as const,
    createdAt: "2026-01-05T09:00:00Z",
    updatedAt: "2026-01-06T09:00:00Z",
    author: "ben",
    labels: [],
    paths: ["lib/auth/token.ts"],
  },
];

describe("activity search over local commits", () => {
  test("lexical query ranks subject matches first with provenance and handles", async () => {
    const { runner } = createSampleGitRunner({});
    const service = createActivityService({ runner, defaultWorkdir: "/repo" });
    const outcome = await service.search({ query: "refresh token rotation" });
    assert.equal(outcome.status, "ok");
    if (outcome.status !== "ok" && outcome.status !== "partial") return;
    assert.ok(outcome.items.length >= 2);
    const first = outcome.items[0];
    assert.ok(first);
    assert.equal(first.type, "commit");
    assert.match(first.title, /rotation/);
    assert.equal(first.provenance, "local-history");
    assert.equal(first.ref, `commit:${"a".repeat(40)}`);
    assert.equal(first.state, "committed");
    assert.ok(first.timestamp);
    assert.ok((first.score ?? 0) > 0);
  });

  test("camelCase query tokens match changed symbols from the injected extractor", async () => {
    const { runner } = createSampleGitRunner({});
    const service = createActivityService({
      runner,
      defaultWorkdir: "/repo",
      changedSymbols: (commit) => (commit.shortSha === "aaaaaaa" ? ["rotateTokensNow"] : []),
    });
    const outcome = await service.search({ query: "rotateTokensNow" });
    assert.equal(outcome.status, "ok");
    if (outcome.status !== "ok" && outcome.status !== "partial") return;
    assert.match(outcome.items[0]?.title ?? "", /rotation/);
  });

  test("type/state/include filters and limit/offset pagination are bounded and named", async () => {
    const { runner } = createSampleGitRunner({});
    const service = createActivityService({ runner, defaultWorkdir: "/repo" });

    const byPath = await service.search({ include: ["lib/auth"] });
    assert.equal(byPath.status, "ok");
    if (byPath.status === "ok" || byPath.status === "partial") {
      assert.ok(byPath.items.length >= 1);
      assert.ok(byPath.items.every((i) => i.paths.some((p) => p.startsWith("lib/auth"))));
    }

    const wrongState = await service.search({ state: "open" });
    assert.equal(wrongState.status, "ok");
    if (wrongState.status === "ok" || wrongState.status === "partial") {
      assert.equal(wrongState.total, 0);
    }

    const page1 = await service.search({ limit: 2, offset: 0 });
    assert.equal(page1.status, "ok");
    if (page1.status !== "ok" && page1.status !== "partial") return;
    assert.equal(page1.items.length, 2);
    assert.equal(page1.total, 4);
    assert.equal(page1.nextOffset, 2);
    const page2 = await service.search({ limit: 2, offset: page1.nextOffset });
    if (page2.status !== "ok" && page2.status !== "partial") return;
    assert.equal(page2.items.length, 2);
    assert.equal(page2.nextOffset, undefined);
    const refs = new Set([...page1.items, ...page2.items].map((i) => i.ref));
    assert.equal(refs.size, 4);
  });

  test("grouped results are presented per type", async () => {
    const { runner } = createSampleGitRunner({});
    const service = createActivityService({
      runner,
      defaultWorkdir: "/repo",
      structured: fakeStructured(STRUCTURED_ITEMS),
    });
    const outcome = await service.search({ query: "refresh token" });
    assert.ok(outcome.status === "ok" || outcome.status === "partial");
    if (outcome.status !== "ok" && outcome.status !== "partial") return;
    const types = outcome.groups.map((g) => g.type);
    assert.ok(types.includes("commit"));
    assert.ok(types.includes("issue"));
    const issue = outcome.groups.find((g) => g.type === "issue")?.items[0];
    assert.equal(issue?.provenance, "host-adapter");
    assert.equal(issue?.ref, "issue:42");
    assert.equal(issue?.state, "open");
    // Explicit #42 reference from matching commits is labelled explicit, never inferred.
    const commit42 = outcome.items.find((i) => i.type === "commit" && i.explicitRefs?.includes("#42"));
    assert.ok(commit42);
    assert.equal(commit42?.linkProvenance, "explicit");
  });

  test("an over-limit request is clamped with a named limit, invalid input refused without runner calls", async () => {
    const { runner, calls } = createSampleGitRunner({});
    const service = createActivityService({ runner, defaultWorkdir: "/repo" });
    const clamped = await service.search({ limit: 500 } as never);
    assert.ok(clamped.status === "ok" || clamped.status === "partial");
    if (clamped.status === "ok" || clamped.status === "partial") {
      assert.ok(clamped.limits.some((l) => l.startsWith("limit:")), clamped.limits.join(","));
      assert.ok(clamped.limit <= 50);
    }
    const before = calls.length;
    const invalid = await service.search({ types: ["bogus"] as never });
    assert.equal(invalid.status, "invalid");
    assert.equal(calls.length, before);
    const badOffset = await service.search({ offset: -1 });
    assert.equal(badOffset.status, "invalid");
  });

  test("low-history abstains honestly instead of returning a confident empty ok", async () => {
    const { runner } = createSampleGitRunner({});
    const service = createActivityService({
      runner,
      defaultWorkdir: "/repo",
      // handled below via a one-commit fake instead
    });
    void service;
    const one = createFakeRunner((call) => {
      if (call.args[0] === "log" && call.args.some((a) => a.includes("%x1e%H"))) {
        return {
          stdout:
            `\x1e${"a".repeat(40)}\x1faaaaaaa\x1fAda\x1f2026-01-03T10:00:00+00:00\x1f1767434400\x1ffirst commit\x1f\x1fbody`,
        };
      }
      if (call.args.includes("--name-only")) return { stdout: `\x1e${"a".repeat(40)}\x00a.ts\x00` };
      if (call.args[0] === "rev-parse") return { stdout: "false\n" };
      return undefined;
    });
    const lowService = createActivityService({ runner: one.runner, defaultWorkdir: "/repo" });
    const outcome = await lowService.search({ query: "first" });
    assert.equal(outcome.status, "partial");
    if (outcome.status === "partial") {
      assert.ok(outcome.limits.some((l) => l.startsWith("low-history:")), outcome.limits.join(","));
    }
  });

  test("no structured adapter configured: issue-only search is unavailable, commits still searched", async () => {
    const { runner } = createSampleGitRunner({});
    const service = createActivityService({ runner, defaultWorkdir: "/repo" });
    const issuesOnly = await service.search({ types: ["issue"], query: "token" });
    assert.equal(issuesOnly.status, "unavailable");
    const commits = await service.search({ query: "token" });
    assert.equal(commits.status, "ok");
  });

  test("workdir outside the authorized set is denied", async () => {
    const { runner } = createSampleGitRunner({});
    const service = createActivityService({
      runner,
      defaultWorkdir: "/repo",
      isWorkdirAllowed: (w) => w === "/repo",
    });
    const denied = await service.search({ workdir: "/elsewhere", query: "x" });
    assert.equal(denied.status, "denied");
  });
});

describe("pre-task cutoff", () => {
  test("items created or updated after the cutoff never leak into results", async () => {
    const { runner } = createSampleGitRunner({});
    const service = createActivityService({
      runner,
      defaultWorkdir: "/repo",
      cutoff: { before: CUTOFF_ISO, label: "task-base" },
      structured: fakeStructured(STRUCTURED_ITEMS),
    });
    const outcome = await service.search({ query: "refresh token rotate" });
    assert.ok(outcome.status === "ok" || outcome.status === "partial");
    if (outcome.status !== "ok" && outcome.status !== "partial") return;
    // Commit a (2026-01-03) and PR 77 (created 2026-01-05) are post-cutoff.
    assert.ok(!outcome.items.some((i) => i.ref === `commit:${"a".repeat(40)}`));
    assert.ok(!outcome.items.some((i) => i.ref === "pull-request:77"));
    assert.ok(outcome.items.some((i) => i.ref === "issue:42"));
    assert.ok(
      outcome.limits.some((l) => l.startsWith("pre-task-cutoff-filtered:")),
      outcome.limits.join(","),
    );
  });

  test("invalid cutoff fails closed for both search and get", async () => {
    const { runner } = createSampleGitRunner({});
    const service = createActivityService({
      runner,
      defaultWorkdir: "/repo",
      cutoff: { before: "not-a-date" },
      structured: fakeStructured(STRUCTURED_ITEMS),
    });
    const outcome = await service.search({ query: "refresh token rotate" });
    assert.equal(outcome.status, "cutoff-violation");
    const got = await service.get(`commit:${"a".repeat(40)}`);
    assert.equal(got.status, "cutoff-violation");
  });

  test("structured items with unknown timestamps cannot prove pre-cutoff and are excluded", async () => {
    const { runner } = createSampleGitRunner({});
    const service = createActivityService({
      runner,
      defaultWorkdir: "/repo",
      cutoff: { before: CUTOFF_ISO },
      structured: fakeStructured([
        {
          id: "55",
          type: "issue",
          title: "Undated token issue",
          body: "Sessions die after one hour.",
          state: "open",
          author: "ada",
          labels: ["auth"],
          paths: [],
        },
      ]),
    });
    const outcome = await service.search({ query: "undated token" });
    assert.ok(outcome.status === "ok" || outcome.status === "partial");
    if (outcome.status !== "ok" && outcome.status !== "partial") return;
    assert.ok(!outcome.items.some((i) => i.ref === "issue:55"));
  });
});

describe("activity get", () => {
  test("commit summary returns message, trailers, paths, symbols and co-change signal", async () => {
    const { runner } = createSampleGitRunner({});
    const service = createActivityService({
      runner,
      defaultWorkdir: "/repo",
      changedSymbols: () => ["refreshSession"],
    });
    const outcome = await service.get(`commit:${"a".repeat(40)}`, "summary");
    assert.equal(outcome.status, "ok");
    if (outcome.status !== "ok") return;
    assert.equal(outcome.item?.type, "commit");
    assert.match(outcome.summary?.body ?? "", /Refresh tokens rotate/);
    assert.ok(outcome.summary?.trailers.some((t) => t.key === "Refs" && t.value === "#42"));
    assert.deepEqual(outcome.summary?.paths, ["lib/auth/session.ts", "lib/auth/token.ts"]);
    assert.deepEqual(outcome.summary?.changedSymbols, ["refreshSession"]);
    // session.ts also appears in commit b alongside tests/... path: inferred, labelled.
    assert.ok(outcome.summary?.coChange.some((c) => c.path === "tests/auth/session.test.ts"));
  });

  test("short sha prefix resolves; ambiguous and unknown refs are refused honestly", async () => {
    const { runner } = createSampleGitRunner({});
    const service = createActivityService({ runner, defaultWorkdir: "/repo" });
    const short = await service.get("aaaaaaa", "summary");
    assert.equal(short.status, "ok");
    const missing = await service.get(`commit:${"e".repeat(40)}`, "summary");
    assert.equal(missing.status, "not-found");
    const malformed = await service.get("commit:../../etc/passwd", "summary");
    assert.equal(malformed.status, "invalid");
    const badView = await service.get(`commit:${"a".repeat(40)}`, "bogus" as never);
    assert.equal(badView.status, "invalid");
  });

  test("patch view is bounded git-authoritative text with named truncation", async () => {
    const patch = `diff --git a/x b/x\n${"y".repeat(5000)}`;
    const { runner, calls } = createSampleGitRunner({
      extra: (call) => (call.args[0] === "show" ? { stdout: patch } : undefined),
    });
    const service = createActivityService({ runner, defaultWorkdir: "/repo" });
    const outcome = await service.get(`commit:${"a".repeat(40)}`, "patch", { limit: 100 });
    assert.equal(outcome.status, "partial");
    assert.ok("patch" in outcome);
    if (!("patch" in outcome)) return;
    assert.ok((outcome.patch ?? "").length <= 100);
    assert.equal(outcome.truncated, true);
    assert.ok(outcome.limits.some((l) => l.startsWith("patch-bytes:")), outcome.limits.join(","));
    const show = calls.find((c) => c.args[0] === "show");
    assert.ok(show?.args.includes("--no-ext-diff"));
    assert.ok(!show?.args.some((a) => a.includes(";") || a.includes("|")));
  });

  test("patch/compare/worktree views reject shell-shaped and option-shaped refs before running", async () => {
    const { runner, calls } = createSampleGitRunner({});
    const service = createActivityService({ runner, defaultWorkdir: "/repo" });
    for (const bad of ["commit:--upload-pack=touch", "commit:a;rm", "issue:1/../../x"]) {
      const before = calls.length;
      const outcome = await service.get(bad, "patch");
      assert.equal(outcome.status, "invalid", bad);
      assert.equal(calls.length, before);
    }
  });

  test("compare and worktree views return bounded path lists", async () => {
    const { runner } = createSampleGitRunner({
      extra: (call) => {
        if (call.args[0] === "diff") return { stdout: "M\x00lib/auth/session.ts\x00A\x00lib/auth/new.ts\x00" };
        if (call.args[0] === "ls-tree") return { stdout: "lib/auth/session.ts\x00lib/auth/token.ts\x00" };
        return undefined;
      },
    });
    const service = createActivityService({ runner, defaultWorkdir: "/repo" });
    const compare = await service.get(`commit:${"b".repeat(40)}`, "compare");
    assert.equal(compare.status, "ok");
    if (compare.status === "ok") {
      assert.deepEqual(compare.files?.map((f) => f.path), ["lib/auth/session.ts", "lib/auth/new.ts"]);
    }
    const worktree = await service.get(`commit:${"a".repeat(40)}`, "worktree");
    assert.equal(worktree.status, "ok");
    if (worktree.status === "ok") {
      assert.deepEqual(worktree.files?.map((f) => f.path), ["lib/auth/session.ts", "lib/auth/token.ts"]);
    }
  });

  test("cutoff refuses commit-range compare that could include post-cutoff history", async () => {
    const diffFile = "created-after-cutoff.ts";
    const { runner } = createSampleGitRunner({
      extra: (call) => (call.args[0] === "diff" ? { stdout: `A\x00${diffFile}\x00` } : undefined),
    });
    const service = createActivityService({ runner, defaultWorkdir: "/repo", cutoff: { before: CUTOFF_ISO } });
    const outcome = await service.get(`commit:${"b".repeat(40)}..HEAD`, "compare");
    if (outcome.status === "ok" || outcome.status === "partial") {
      assert.ok(!(outcome.files ?? []).some((f) => f.path === diffFile));
    } else {
      assert.equal(outcome.status, "cutoff-violation");
    }
  });

  test("cutoff refuses single-commit compare against HEAD (unprovable head)", async () => {
    const diffFile = "created-after-cutoff.ts";
    const { runner } = createSampleGitRunner({
      extra: (call) => (call.args[0] === "diff" ? { stdout: `A\x00${diffFile}\x00` } : undefined),
    });
    const service = createActivityService({ runner, defaultWorkdir: "/repo", cutoff: { before: CUTOFF_ISO } });
    // b (2026-01-02T10:00Z) is pre-cutoff, but HEAD is a moving ref that cannot be proven pre-cutoff.
    const outcome = await service.get(`commit:${"b".repeat(40)}`, "compare");
    if (outcome.status === "ok" || outcome.status === "partial") {
      assert.ok(!(outcome.files ?? []).some((f) => f.path === diffFile));
    } else {
      assert.equal(outcome.status, "cutoff-violation");
    }
  });

  test("post-cutoff commit patch is refused as cutoff contamination", async () => {
    const { runner } = createSampleGitRunner({
      extra: (call) => (call.args[0] === "show" ? { stdout: "diff" } : undefined),
    });
    const service = createActivityService({
      runner,
      defaultWorkdir: "/repo",
      cutoff: { before: CUTOFF_ISO },
    });
    const outcome = await service.get(`commit:${"a".repeat(40)}`, "patch");
    assert.equal(outcome.status, "cutoff-violation");
  });

  test("issue summary goes through the adapter and respects the cutoff", async () => {
    const { runner } = createSampleGitRunner({});
    const provider: StructuredActivityProvider = {
      async search() {
        return { status: "ok", items: [] };
      },
      async get(ref) {
        if (ref !== "issue:42") return { status: "not-found", detail: "missing" };
        return { status: "ok", item: STRUCTURED_ITEMS[0]! };
      },
    };
    const service = createActivityService({
      runner,
      defaultWorkdir: "/repo",
      cutoff: { before: CUTOFF_ISO },
      structured: provider,
    });
    const ok = await service.get("issue:42", "summary");
    assert.equal(ok.status, "ok");
    if (ok.status === "ok") {
      assert.equal(ok.item?.state, "open");
      assert.match(ok.summary?.body ?? "", /Sessions die/);
    }
    const badView = await service.get("issue:42", "patch");
    assert.equal(badView.status, "invalid");

    const noAdapter = createActivityService({ runner, defaultWorkdir: "/repo" });
    const unavailable = await noAdapter.get("issue:42", "summary");
    assert.equal(unavailable.status, "unavailable");
  });
});
