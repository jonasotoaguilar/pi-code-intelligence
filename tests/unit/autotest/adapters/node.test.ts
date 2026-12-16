import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { describe, it } from "node:test";

import { createNodeTestAdapter } from "../../../../lib/autotest/adapters/node.ts";
import { makeTempDir, readFixture, writeWorkspaceFile } from "../support.ts";

const adapter = createNodeTestAdapter();

describe("node --test adapter", () => {
  it("detects the runner from package.json scripts or test files and reports missing binaries", (t) => {
    const dir = makeTempDir(t);
    writeWorkspaceFile(dir, "package.json", JSON.stringify({ scripts: { test: "node --test 'tests/**/*.test.ts'" } }));
    const detected = adapter.detect({ root: dir });
    assert.equal(detected.status, "available");
    if (detected.status === "available") assert.match(detected.runnerPath ?? "", /node/);

    assert.equal(adapter.detect({ root: dir }).status, "available");
    const withEnv = createNodeTestAdapter({ env: { PATH: "" } });
    const missing = withEnv.detect({ root: dir });
    assert.equal(missing.status, "unavailable");
    assert.equal(missing.reason, "runner-not-found");

    const badDir = makeTempDir(t);
    writeWorkspaceFile(badDir, "package.json", "{ not json");
    const bad = adapter.detect({ root: badDir });
    assert.equal(bad.status, "unavailable");
    assert.equal(bad.reason, "unsupported-syntax");
  });

  it("enumerates test files with configurable conventions", (t) => {
    const dir = makeTempDir(t);
    writeWorkspaceFile(dir, "tests/a.test.mjs", "test('a', () => {});");
    writeWorkspaceFile(dir, "tests/__tests__/b.spec.ts", "test('b', () => {});");
    writeWorkspaceFile(dir, "tests/helper.mjs", "export const helper = 1;");

    const result = adapter.enumerate({ root: dir });
    assert.equal(result.adapter, "node-test");
    assert.equal(result.complete, true);
    assert.deepEqual(
      result.tests.map((ref) => ({ file: ref.file, kind: ref.kind, granularity: ref.granularity, adapter: ref.adapter })),
      [
        { file: "tests/__tests__/b.spec.ts", kind: "unit", granularity: "file", adapter: "node-test" },
        { file: "tests/a.test.mjs", kind: "unit", granularity: "file", adapter: "node-test" },
      ],
    );
    assert.ok(result.tests.every((ref) => ref.id.length > 0));

    const custom = createNodeTestAdapter({ patterns: [/\.custom\.mjs$/] });
    writeWorkspaceFile(dir, "tests/z.custom.mjs", "test('z', () => {});");
    const customResult = custom.enumerate({ root: dir });
    assert.deepEqual(customResult.tests.map((ref) => ref.file), ["tests/z.custom.mjs"]);
  });

  it("builds deterministic argv with explicit files and the TAP reporter", () => {
    const plan = adapter.argv({
      root: "/repo",
      files: ["tests/b.test.mjs", "tests/a.test.mjs"],
    });
    assert.equal(plan.command, "node");
    assert.deepEqual(plan.args, [
      "--test",
      "--test-reporter=tap",
      "tests/a.test.mjs",
      "tests/b.test.mjs",
    ]);
    assert.equal(plan.report.format, "tap");
    assert.equal(plan.report.stdout, true);
    assert.deepEqual(plan.args, adapter.argv({ root: "/repo", files: ["tests/b.test.mjs", "tests/a.test.mjs"] }).args);
  });

  it("parses TAP with skip, failure, nesting, duplicate names and completeness", () => {
    const parsed = adapter.parseReport({
      stdout: readFixture("tap-report.txt"),
      workspaceRoot: "/workspace",
      selection: { root: "/workspace", files: ["tests/a.test.mjs"] },
    });
    assert.equal(parsed.recognized, true);
    assert.equal(parsed.complete, true);
    assert.equal(parsed.completeness, "complete");
    assert.equal(parsed.tests.length, 7);
    const byOutcome = (outcome: string) => parsed.tests.filter((test) => test.outcome === outcome);
    assert.equal(byOutcome("pass").length, 5);
    assert.equal(byOutcome("fail").length, 1);
    assert.equal(byOutcome("skip").length, 1);
    assert.equal(byOutcome("fail")[0]?.file, "tests/a.test.mjs");
    assert.equal(byOutcome("pass").find((test) => test.name.includes("nested > inner"))?.name, "nested > inner");
    const duplicates = parsed.tests.filter((test) => test.name === "duplicate");
    assert.equal(duplicates.length, 2);
    assert.notEqual(duplicates[0]?.id, duplicates[1]?.id);
    assert.equal(parsed.noTests, false);
    assert.equal(parsed.timedOut, false);
  });

  it("marks truncated TAP, no-tests output and timeouts", () => {
    const truncated = adapter.parseReport({
      stdout: readFixture("tap-report.txt").replace(/1\.\.6[\s\S]*$/, ""),
      workspaceRoot: "/workspace",
    });
    assert.equal(truncated.recognized, true);
    assert.equal(truncated.complete, false);
    assert.equal(truncated.completeness, "partial");
    assert.ok(truncated.errors.length > 0);

    const noTests = adapter.parseReport({
      stdout: "TAP version 13\n1..0\n# tests 0\n# pass 0\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n",
    });
    assert.equal(noTests.recognized, true);
    assert.equal(noTests.complete, true);
    assert.equal(noTests.noTests, true);
    assert.equal(noTests.tests.length, 0);

    const empty = adapter.parseReport({ stdout: "" });
    assert.equal(empty.recognized, false);
    assert.equal(empty.complete, false);

    const timedOut = adapter.parseReport({ stdout: readFixture("tap-report.txt"), timedOut: true });
    assert.equal(timedOut.timedOut, true);
  });

  it("runs real node --test against a temp fixture and parses its TAP report", (t) => {
    const dir = makeTempDir(t, "autotest-node-real-");
    writeWorkspaceFile(
      dir,
      "tests/math.test.mjs",
      `import test from "node:test";
import assert from "node:assert/strict";
test("adds", () => { assert.equal(1 + 1, 2); });
test("fails", () => { assert.equal(1, 2); });
test("skips", { skip: true }, () => {});
test("nested", async (t) => { await t.test("inner", () => {}); });
test("duplicate", () => {});
test("duplicate", () => {});
`,
    );
    const plan = adapter.argv({ root: dir, files: ["tests/math.test.mjs"] });
    // The outer `node --test` sets NODE_TEST_CONTEXT for its own child workers; a fresh
    // runner invocation must not inherit that protocol variable.
    const childEnv = { ...process.env };
    delete childEnv["NODE_TEST_CONTEXT"];
    const run = spawnSync(plan.command, [...plan.args], { cwd: dir, env: childEnv, encoding: "utf8" });
    assert.equal(run.status, 1);
    const parsed = adapter.parseReport({
      stdout: run.stdout,
      stderr: run.stderr,
      workspaceRoot: dir,
      selection: { root: dir, files: ["tests/math.test.mjs"] },
    });
    assert.equal(parsed.recognized, true);
    assert.equal(parsed.complete, true);
    assert.equal(parsed.tests.length, 7);
    assert.equal(parsed.tests.filter((test) => test.outcome === "pass").length, 5);
    assert.equal(parsed.tests.filter((test) => test.outcome === "fail").length, 1);
    assert.equal(parsed.tests.filter((test) => test.outcome === "skip").length, 1);
    assert.ok(parsed.tests.every((test) => test.file === "tests/math.test.mjs"));
  });
});
