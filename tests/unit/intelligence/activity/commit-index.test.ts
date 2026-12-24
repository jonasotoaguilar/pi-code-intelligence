import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  buildCommitIndex,
  computeCoChange,
  extractExplicitRefs,
  parseCommitLogOutput,
  parseTrailers,
} from "../../../../lib/intelligence/activity/commit-index.ts";
import { SAMPLE_COMMITS, createFakeRunner, createSampleGitRunner, sampleLogOutput } from "./support.ts";

describe("parseCommitLogOutput", () => {
  test("parses subject, body, trailers, timestamps and explicit refs from separated records", () => {
    const { commits, limits } = parseCommitLogOutput(sampleLogOutput());
    assert.deepEqual(limits, []);
    assert.equal(commits.length, 4);
    const first = commits[0];
    assert.ok(first);
    assert.equal(first.sha, "a".repeat(40));
    assert.equal(first.shortSha, "aaaaaaa");
    assert.equal(first.authorName, "Ada Lovelace");
    assert.equal(first.authorDate, "2026-01-03T10:00:00+00:00");
    assert.equal(first.timestampMs, 1767434400000);
    assert.equal(first.subject, "feat(auth): add session refresh token rotation");
    assert.match(first.body, /Refresh tokens rotate/);
    assert.deepEqual(first.trailers, [
      { key: "Refs", value: "#42" },
      { key: "Fixes", value: "#7" },
      { key: "Signed-off-by", value: "Ada Lovelace <ada@example.com>" },
    ]);
    assert.deepEqual(first.explicitRefs, ["#42", "#7"]);
    assert.equal(commits[3]?.parents.length, 0);
  });

  test("malformed records are dropped and counted, never guessed", () => {
    const text = `${sampleLogOutput(SAMPLE_COMMITS.slice(0, 1))}\n\x1egarbage-without-separators`;
    const { commits, limits } = parseCommitLogOutput(text);
    assert.equal(commits.length, 1);
    assert.ok(limits.some((l) => l.startsWith("malformed-records:")), limits.join(","));
  });

  test("caps the number of parsed commits with a named limit", () => {
    const { commits, limits } = parseCommitLogOutput(sampleLogOutput(), { maxCommits: 2 });
    assert.equal(commits.length, 2);
    assert.ok(limits.includes("max-commits:2"));
  });
});

describe("trailers and explicit refs", () => {
  test("parseTrailers reads only the trailing trailer block", () => {
    const body = "Subject line\n\nNote: not a trailer because prose follows\nMore prose.\n\nReviewed-by: R <r@x>\nRefs: #9";
    assert.deepEqual(parseTrailers(body), [
      { key: "Reviewed-by", value: "R <r@x>" },
      { key: "Refs", value: "#9" },
    ]);
  });

  test("extractExplicitRefs finds #refs and issue/pull URLs, deduped in order", () => {
    const text =
      "Fixes #12 and reverts #12. See https://example.test/org/repo/issues/34 and https://example.test/org/repo/pull/56";
    assert.deepEqual(extractExplicitRefs(text), ["#12", "#34", "#56"]);
  });
});

describe("computeCoChange", () => {
  test("counts path pairs sharing commits as an inferred signal", () => {
    const entries = computeCoChange([
      { files: ["a.ts", "b.ts", "c.ts"] },
      { files: ["a.ts", "b.ts"] },
      { files: ["a.ts"] },
    ]);
    assert.deepEqual(
      entries.map((e) => [e.a, e.b, e.count]),
      [
        ["a.ts", "b.ts", 2],
        ["a.ts", "c.ts", 1],
        ["b.ts", "c.ts", 1],
      ],
    );
  });
});

describe("buildCommitIndex", () => {
  test("merges log and name-only history by sha, argv-only with caps and timeout", async () => {
    const { runner, calls } = createSampleGitRunner({});
    const index = await buildCommitIndex(runner, { workdir: "/repo", maxCommits: 10 });
    assert.equal(index.status, "ok");
    assert.equal(index.commits.length, 4);
    assert.deepEqual(index.commits[0]?.files, ["lib/auth/session.ts", "lib/auth/token.ts"]);
    assert.equal(index.shallow, false);
    const logCall = calls.find((c) => c.args[0] === "log");
    assert.ok(logCall);
    assert.equal(logCall.command, "git");
    assert.equal(logCall.cwd, "/repo");
    assert.ok(logCall.args.some((a) => a === "--max-count=10"));
    assert.ok(logCall.args.some((a) => a.includes("--format=")));
    assert.ok(logCall.timeoutMs > 0);
    assert.ok((logCall.maxOutputBytes ?? 0) > 0);
    // No shell-shaped argument anywhere: every call is an argv array for `git`.
    for (const call of calls) assert.equal(call.command, "git");
  });

  test("changed symbols come from the injected extractor only, failures named not fatal", async () => {
    const { runner } = createSampleGitRunner({});
    const index = await buildCommitIndex(runner, {
      workdir: "/repo",
      changedSymbols: (commit) => {
        if (commit.sha.startsWith("b")) throw new Error("extractor exploded");
        return [`symbol-for-${commit.shortSha}`];
      },
    });
    assert.equal(index.commits[0]?.changedSymbols[0], "symbol-for-aaaaaaa");
    assert.deepEqual(index.commits[1]?.changedSymbols, []);
    assert.ok(index.limits.some((l) => l.startsWith("changed-symbols-unavailable:")), index.limits.join(","));
  });

  test("low history is partial, empty history is unknown, both with reasons", async () => {
    const one = createSampleGitRunner({
      log: sampleLogOutput(SAMPLE_COMMITS.slice(0, 1)),
      names: `\x1e${SAMPLE_COMMITS[0]?.sha}\x00lib/auth/session.ts\x00`,
    });
    const low = await buildCommitIndex(one.runner, { workdir: "/repo" });
    assert.equal(low.status, "partial");
    assert.ok(low.limits.some((l) => l.startsWith("low-history:")), low.limits.join(","));

    const empty = createFakeRunner((call) =>
      call.args[0] === "rev-parse" ? { stdout: "false\n" } : { stdout: "" },
    );
    const none = await buildCommitIndex(empty.runner, { workdir: "/repo" });
    assert.equal(none.status, "unknown");
    assert.match(none.detail ?? "", /no commits|empty history/i);
  });

  test("shallow history is partial with a named reason", async () => {
    const { runner } = createSampleGitRunner({ shallow: "true\n" });
    const index = await buildCommitIndex(runner, { workdir: "/repo" });
    assert.equal(index.status, "partial");
    assert.equal(index.shallow, true);
    assert.ok(index.limits.includes("shallow-history"));
  });

  test("not-a-git-repo and spawn failure map to honest unavailable/unknown states", async () => {
    const notRepo = createFakeRunner(() => ({
      exitCode: 128,
      stderr: "fatal: not a git repository (or any of the parent directories): .git",
    }));
    const a = await buildCommitIndex(notRepo.runner, { workdir: "/repo" });
    assert.equal(a.status, "unavailable");
    assert.match(a.detail ?? "", /not a git repository/i);

    const missing = createFakeRunner(() => ({ exitCode: null, spawnErrorCode: "ENOENT", stderr: "" }));
    const b = await buildCommitIndex(missing.runner, { workdir: "/repo" });
    assert.equal(b.status, "unavailable");
    assert.match(b.detail ?? "", /ENOENT|could not be started/i);
  });

  test("a failed name-only call degrades to partial with paths missing, not fabricated", async () => {
    const { runner } = createSampleGitRunner({
      extra: (call) =>
        call.args.includes("--name-only") ? { exitCode: 1, stderr: "boom" } : undefined,
    });
    const index = await buildCommitIndex(runner, { workdir: "/repo" });
    assert.equal(index.status, "partial");
    assert.deepEqual(index.commits[0]?.files, []);
    assert.ok(index.limits.some((l) => l.startsWith("paths-unavailable")), index.limits.join(","));
  });
});
