/**
 * Controlled child processes (TECHNICAL_SPEC §2: explicit cwd, no shell, bounded
 * time and output, real cancellation).
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { createCommandRunner } from "../../../lib/providers/exec.ts";

const NODE = process.execPath;
const CWD = process.cwd();

test("runs a command with an argument array and an explicit cwd", async () => {
  const runner = createCommandRunner();
  const result = await runner.run(NODE, {
    args: ["-e", "process.stdout.write(process.cwd())"],
    cwd: CWD,
    timeoutMs: 5_000,
  });

  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, CWD);
  assert.equal(result.timedOut, false);
  assert.equal(result.cancelled, false);
  assert.equal(result.truncated, false);
  assert.equal(result.spawnErrorCode, undefined);
});

test("a non-zero exit is a result, not an exception", async () => {
  const runner = createCommandRunner();
  const result = await runner.run(NODE, {
    args: ["-e", "process.stdout.write('out'); process.stderr.write('err'); process.exit(3)"],
    cwd: CWD,
    timeoutMs: 5_000,
  });

  assert.equal(result.exitCode, 3);
  assert.equal(result.stdout, "out");
  assert.equal(result.stderr, "err");
});

test("an absent binary reports its spawn error", async () => {
  const runner = createCommandRunner({ baseEnv: { PATH: "/nonexistent-path-for-tests" } });
  const result = await runner.run("definitely-not-a-real-binary-xyz", {
    args: [],
    cwd: CWD,
    timeoutMs: 2_000,
  });

  assert.equal(result.exitCode, null);
  assert.equal(result.spawnErrorCode, "ENOENT");
  assert.equal(result.stdout, "");
});

test("a timeout kills the child and is reported as a timeout", async () => {
  const runner = createCommandRunner();
  const started = Date.now();
  const result = await runner.run(NODE, {
    args: ["-e", "setTimeout(() => {}, 60_000)"],
    cwd: CWD,
    timeoutMs: 200,
  });

  assert.equal(result.timedOut, true);
  assert.equal(result.cancelled, false);
  assert.equal(result.exitCode, null);
  assert.equal(result.signal, "SIGTERM");
  assert.ok(Date.now() - started < 15_000, "the runner waited for the child instead of killing it");
});

test("an aborted call kills the child and reports cancellation", async () => {
  const runner = createCommandRunner();
  const controller = new AbortController();
  const pending = runner.run(NODE, {
    args: ["-e", "setTimeout(() => {}, 60_000)"],
    cwd: CWD,
    timeoutMs: 30_000,
    signal: controller.signal,
  });
  setTimeout(() => controller.abort(), 100);
  const result = await pending;

  assert.equal(result.cancelled, true);
  assert.equal(result.timedOut, false);
  assert.equal(result.exitCode, null);
});

test("output beyond the bound is reported as truncated", async () => {
  const runner = createCommandRunner();
  const result = await runner.run(NODE, {
    args: ["-e", "process.stdout.write('x'.repeat(200_000))"],
    cwd: CWD,
    timeoutMs: 5_000,
    maxOutputBytes: 1_000,
  });

  assert.equal(result.truncated, true);
});

test("arguments are passed verbatim, never interpreted by a shell", async () => {
  const runner = createCommandRunner();
  const result = await runner.run(NODE, {
    args: ["-e", "process.stdout.write(JSON.stringify(process.argv.slice(1)))", "a;b", "$(id)", "*"],
    cwd: CWD,
    timeoutMs: 5_000,
  });

  assert.equal(result.stdout, JSON.stringify(["a;b", "$(id)", "*"]));
});

test("an ambient GIT_DIR is not inherited by the child", async () => {
  const previous = process.env["GIT_DIR"];
  process.env["GIT_DIR"] = "/should/not/reach/the/child";
  try {
    const runner = createCommandRunner();
    const result = await runner.run(NODE, {
      args: ["-e", "process.stdout.write(process.env.GIT_DIR ?? 'absent')"],
      cwd: CWD,
      timeoutMs: 5_000,
    });
    assert.equal(result.stdout, "absent");
  } finally {
    if (previous === undefined) {
      delete process.env["GIT_DIR"];
    } else {
      process.env["GIT_DIR"] = previous;
    }
  }
});
