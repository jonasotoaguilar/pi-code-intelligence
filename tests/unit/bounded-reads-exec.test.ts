/**
 * F12/F13 regression tests (T13, S52/S53): process-group timeout honoured when a
 * descendant survives the leader, normal exec results preserved, snapshot
 * per-file cap enforced through a descriptor read, and edit refusing a change
 * that lands between validation and the atomic write.
 */
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";

import { loadWorkspaceSnapshot } from "../../lib/code-intelligence/snapshot.ts";
import { createEditReplacementTool } from "../../lib/pi/tools/edit.ts";
import { createCommandRunner } from "../../lib/providers/exec.ts";

const IS_WIN32 = process.platform === "win32";

describe("F12: exec timeout with a surviving descendant", () => {
  test(
    "a timed-out command whose background descendant holds the pipes returns within a small bound",
    { skip: IS_WIN32 ? "process-group semantics are POSIX-only" : false },
    async () => {
      const runner = createCommandRunner();
      const started = Date.now();
      const result = await runner.run("sh", {
        args: ["-c", "sleep 5 & echo done"],
        cwd: process.cwd(),
        // Long enough that the leader (sh) has definitely exited and only the
        // descendant still holds the pipes when the timeout fires.
        timeoutMs: 300,
      });
      const elapsed = Date.now() - started;
      assert.equal(result.timedOut, true);
      assert.match(result.stdout, /done/);
      assert.ok(elapsed < 2_500, `timeout not honoured: took ${String(elapsed)} ms`);
    },
  );

  test("a normal command still reports output and exit code", async () => {
    const runner = createCommandRunner();
    const result = await runner.run(process.execPath, {
      args: ["-e", "process.stdout.write('out'); process.stderr.write('err'); process.exit(3)"],
      cwd: process.cwd(),
      timeoutMs: 5_000,
    });
    assert.equal(result.exitCode, 3);
    assert.equal(result.stdout, "out");
    assert.equal(result.stderr, "err");
    assert.equal(result.timedOut, false);
  });

  test("a 0-length command still reports empty output and exit code 0", async () => {
    const runner = createCommandRunner();
    const result = await runner.run(process.execPath, {
      args: ["-e", ""],
      cwd: process.cwd(),
      timeoutMs: 5_000,
    });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
  });
});

describe("F13: snapshot descriptor-bounded reads", () => {
  test("a file over the per-file cap is refused and a small file still loads", async () => {
    const root = mkdtempSync(join(tmpdir(), "pi-snapshot-bound-"));
    try {
      writeFileSync(join(root, "small.ts"), "export const a = 1;\n");
      writeFileSync(join(root, "big.ts"), `export const ${"x".repeat(200)} = 1;\n`);
      const outcome = await loadWorkspaceSnapshot({ root, maxFileBytes: 64 });
      assert.equal(outcome.status, "loaded");
      assert.ok(outcome.status === "loaded");
      const paths = outcome.snapshot.entries.map((e) => e.path);
      assert.deepEqual(paths, ["small.ts"]);
      assert.ok(outcome.snapshot.skipped.some((s) => s.path === "big.ts" && s.reason === "oversize"));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("F13: edit identity check before write", () => {
  test("edit refuses when the file changes between validation and write", async () => {
    const root = mkdtempSync(join(tmpdir(), "pi-edit-toctou-"));
    try {
      const target = join(root, "a.txt");
      const sample = "ALPHA\nBETA\nGAMMA\n";
      writeFileSync(target, sample);
      const external = `${sample}EXTERNAL\n`;
      let reads = 0;
      const tool = createEditReplacementTool({
        replaceAllFileIo: {
          readFile: async () => {
            reads += 1;
            if (reads === 2) {
              // An external writer lands after validation began; the seam still
              // returns the originally-read bytes, so only the identity check
              // (size/mtime/ino) can catch this before the write.
              appendFileSync(target, "EXTERNAL\n");
            }
            return Buffer.from(sample, "utf8");
          },
        },
      }) as unknown as {
        execute: (id: string, params: unknown, signal: AbortSignal | undefined, onUpdate: unknown, ctx: unknown) => Promise<Record<string, unknown>>;
      };
      await assert.rejects(
        tool.execute(
          "call-1",
          { path: "a.txt", edits: [{ range: { startLine: 1, endLine: 1 }, content: "x" }] },
          undefined,
          undefined,
          { cwd: root },
        ),
        /file changed after it was read in a\.txt/,
      );
      assert.equal(readFileSync(target, "utf8"), external, "external change must not be overwritten");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
