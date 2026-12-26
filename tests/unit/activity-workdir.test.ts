import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { afterEach, describe, test } from "node:test";

import type { CommandRequest, CommandResult, CommandRunner } from "../../contracts/ports.ts";
import { createActivityService } from "../../lib/intelligence/activity/service.ts";
import { createCommandRunner } from "../../lib/providers/exec.ts";

const originalCwd = process.cwd();

function git(cwd: string, args: readonly string[]): void {
  execFileSync("git", [...args], { cwd, stdio: "pipe", env: { ...process.env } });
}

function initRepo(dir: string, file: string, subject: string): void {
  git(dir, ["init", "-q"]);
  git(dir, ["config", "user.email", "ada@example.com"]);
  git(dir, ["config", "user.name", "Ada Lovelace"]);
  writeFileSync(join(dir, file), `${subject}\n`);
  git(dir, ["add", file]);
  git(dir, ["commit", "-q", "-m", subject]);
}

function commitIn(dir: string, file: string, subject: string): void {
  writeFileSync(join(dir, file), `${subject}\n`);
  git(dir, ["add", file]);
  git(dir, ["commit", "-q", "-m", subject]);
}

/** Same lexical containment rule as the Pi activity guard (lib/pi/index.ts). */
function sessionGuard(sessionCwd: string): (workdir: string) => boolean {
  return (workdir) => {
    const root = resolve(sessionCwd);
    const target = isAbsolute(workdir) ? resolve(workdir) : resolve(root, workdir);
    const rel = relative(root, target);
    return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
  };
}

describe("activity workdir resolution (F11)", () => {
  afterEach(() => {
    process.chdir(originalCwd);
  });

  test("relative workdir resolves against the session cwd for authorization and execution, not the host cwd", async () => {
    const hostRepo = mkdtempSync(join(tmpdir(), "activity-host-"));
    const sessionRepo = mkdtempSync(join(tmpdir(), "activity-session-"));
    try {
      initRepo(hostRepo, "host.ts", "hostonly markerzz");
      commitIn(hostRepo, "host2.ts", "host filler one");
      commitIn(hostRepo, "host3.ts", "host filler two");
      initRepo(sessionRepo, "session.ts", "sessiononly markerzz");
      commitIn(sessionRepo, "session2.ts", "session filler one");
      commitIn(sessionRepo, "session3.ts", "sessiononly markerzz");

      const calls: { cwd: string }[] = [];
      const real = createCommandRunner();
      const recording: CommandRunner = {
        async run(command: string, request: CommandRequest): Promise<CommandResult> {
          calls.push({ cwd: request.cwd });
          return real.run(command, request);
        },
      };
      const authSeen: string[] = [];
      const guard = sessionGuard(sessionRepo);
      const service = createActivityService({
        runner: recording,
        defaultWorkdir: sessionRepo,
        isWorkdirAllowed: (w) => {
          authSeen.push(w);
          return guard(w);
        },
      });

      // Host process sits in a DIFFERENT git repository than the Pi session.
      process.chdir(hostRepo);
      const outcome = await service.search({ query: "markerzz", workdir: "." });
      assert.equal(outcome.status, "ok", JSON.stringify(outcome));
      if (outcome.status !== "ok") return;
      // The authorized repository is the session repo, so its history answers.
      assert.match(outcome.items[0]?.title ?? "", /sessiononly/);
      assert.ok(!outcome.items.some((i) => /hostonly/.test(i.title)), "host repo history must not leak in");
      // One canonical resolved path: authorization and every git call see the same absolute session path.
      const expected = resolve(sessionRepo);
      assert.deepEqual(authSeen, [expected]);
      assert.ok(calls.length > 0);
      assert.ok(calls.every((c) => c.cwd === expected), `runner cwds: ${calls.map((c) => c.cwd).join(",")}`);
    } finally {
      process.chdir(originalCwd);
      rmSync(hostRepo, { recursive: true, force: true });
      rmSync(sessionRepo, { recursive: true, force: true });
    }
  });

  test("absolute workdir outside the authorized roots is denied without touching git", async () => {
    const sessionRepo = mkdtempSync(join(tmpdir(), "activity-session-"));
    const outside = mkdtempSync(join(tmpdir(), "activity-outside-"));
    try {
      initRepo(outside, "outside.ts", "outsideonly markerzz");
      let gitCalls = 0;
      const real = createCommandRunner();
      const counting: CommandRunner = {
        async run(command: string, request: CommandRequest): Promise<CommandResult> {
          gitCalls += 1;
          return real.run(command, request);
        },
      };
      const service = createActivityService({
        runner: counting,
        defaultWorkdir: sessionRepo,
        isWorkdirAllowed: sessionGuard(sessionRepo),
      });
      const outcome = await service.search({ query: "markerzz", workdir: outside });
      assert.equal(outcome.status, "denied", JSON.stringify(outcome));
      assert.equal(gitCalls, 0);
    } finally {
      rmSync(sessionRepo, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test("commit index is not served stale after a new commit or a branch change", async () => {
    const repo = mkdtempSync(join(tmpdir(), "activity-fresh-"));
    try {
      initRepo(repo, "a.ts", "alpha uniquewordone");
      commitIn(repo, "b.ts", "beta uniquewordone");
      commitIn(repo, "c.ts", "gamma uniquewordone");

      const service = createActivityService({
        runner: createCommandRunner(),
        defaultWorkdir: repo,
        isWorkdirAllowed: sessionGuard(repo),
      });

      const first = await service.search({ query: "uniquewordtwo" });
      assert.equal(first.status, "ok", JSON.stringify(first));
      if (first.status === "ok") assert.equal(first.items.length, 0);

      // HEAD moves: a new commit must be visible without an explicit refresh().
      commitIn(repo, "d.ts", "delta uniquewordtwo");
      const second = await service.search({ query: "uniquewordtwo" });
      assert.equal(second.status, "ok", JSON.stringify(second));
      if (second.status === "ok") {
        assert.ok(second.items.some((i) => /delta/.test(i.title)), `items: ${second.items.map((i) => i.title).join("|")}`);
      }

      // Branch change to a divergent history must also invalidate the cache.
      const mainBranch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
      git(repo, ["checkout", "-q", "-b", "side"]);
      commitIn(repo, "e.ts", "epsilon uniquewordthree");
      git(repo, ["checkout", "-q", "side~0"]);
      const third = await service.search({ query: "uniquewordthree" });
      assert.equal(third.status, "ok", JSON.stringify(third));
      if (third.status === "ok") {
        assert.ok(third.items.some((i) => /epsilon/.test(i.title)), `items: ${third.items.map((i) => i.title).join("|")}`);
      }
      // And the plain checkout back toward the original branch content:
      git(repo, ["checkout", "-q", mainBranch]);
      const fourth = await service.search({ query: "uniquewordthree" });
      assert.equal(fourth.status, "ok", JSON.stringify(fourth));
      if (fourth.status === "ok") {
        assert.ok(!fourth.items.some((i) => /epsilon/.test(i.title)), "stale side-branch commit served after branch change");
      }
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
