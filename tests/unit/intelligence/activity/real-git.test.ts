import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";

import { buildCommitIndex } from "../../../../lib/intelligence/activity/commit-index.ts";
import { createActivityService } from "../../../../lib/intelligence/activity/service.ts";
import { createCommandRunner } from "../../../../lib/providers/exec.ts";

function git(cwd: string, args: readonly string[], env: Record<string, string> = {}): void {
  execFileSync("git", [...args], { cwd, stdio: "pipe", env: { ...process.env, ...env } });
}

describe("repository activity against a real local git repository", () => {
  test("index, search, summary and patch views work on real git output", async () => {
    const dir = mkdtempSync(join(tmpdir(), "activity-git-"));
    try {
      git(dir, ["init", "-q"]);
      git(dir, ["config", "user.email", "ada@example.com"]);
      git(dir, ["config", "user.name", "Ada Lovelace"]);
      const commit = (file: string, subject: string, body: string, date: string) => {
        writeFileSync(join(dir, file), `${subject}\n`);
        git(dir, ["add", file]);
        git(dir, ["commit", "-q", "-m", subject, "-m", body], {
          GIT_AUTHOR_DATE: date,
          GIT_COMMITTER_DATE: date,
        });
      };
      commit("session.ts", "feat(auth): add session refresh token rotation", "Tokens rotate on use.\n\nRefs: #42", "2026-01-01T10:00:00+00:00");
      commit("token.ts", "fix(auth): handle expired refresh token", "Expired tokens force login.", "2026-01-02T10:00:00+00:00");
      commit("rank.ts", "feat(search): add fielded ranking", "Fields feed ranking.", "2026-01-03T10:00:00+00:00");

      const runner = createCommandRunner();
      const index = await buildCommitIndex(runner, { workdir: dir });
      assert.equal(index.status, "ok", index.limits.join(","));
      assert.equal(index.commits.length, 3);
      // Newest first, as git log emits.
      assert.deepEqual(index.commits[0]?.files, ["rank.ts"]);
      const sessionCommit = index.commits.find((c) => c.subject.includes("rotation"));
      assert.ok(sessionCommit?.trailers.some((t) => t.key === "Refs" && t.value === "#42"));
      assert.deepEqual(sessionCommit?.files, ["session.ts"]);

      const service = createActivityService({ runner, defaultWorkdir: dir });
      const search = await service.search({ query: "refresh token" });
      assert.equal(search.status, "ok");
      if (search.status !== "ok") return;
      assert.equal(search.items[0]?.type, "commit");
      assert.match(search.items[0]?.title ?? "", /expired|rotation/);

      const headSha = search.items[0]?.id;
      assert.ok(headSha);
      const summary = await service.get(`commit:${headSha}`, "summary");
      assert.equal(summary.status, "ok");
      const patch = await service.get(`commit:${headSha}`, "patch");
      assert.equal(patch.status, "ok");
      if (patch.status === "ok") assert.match(patch.patch ?? "", /diff --git/);
      const worktree = await service.get(`commit:${headSha}`, "worktree");
      assert.equal(worktree.status, "ok");
      if (worktree.status === "ok") {
        assert.ok(worktree.files?.some((f) => f.path === "session.ts"));
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an initialized empty repository reports unknown history honestly", async () => {
    const dir = mkdtempSync(join(tmpdir(), "activity-git-"));
    try {
      git(dir, ["init", "-q"]);
      const runner = createCommandRunner();
      const index = await buildCommitIndex(runner, { workdir: dir });
      assert.equal(index.status, "unknown");
      const service = createActivityService({ runner, defaultWorkdir: dir });
      const search = await service.search({ query: "anything" });
      assert.equal(search.status, "unknown");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
