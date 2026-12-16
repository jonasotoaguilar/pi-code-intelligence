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

  it("attributes location-less multi-file TAP results by unique selected test names", (t) => {
    const dir = makeTempDir(t);
    writeWorkspaceFile(
      dir,
      "tests/a.test.mjs",
      `import test from "node:test";
test("adds", () => {});
test("skips a", { skip: true }, () => {});
test("fails a", () => {});
`,
    );
    writeWorkspaceFile(
      dir,
      "tests/b.test.mjs",
      `import test, { describe } from "node:test";
test("other", () => {});
describe("suite", () => {
  test("child", () => {});
});
`,
    );
    const stdout = [
      "TAP version 13",
      "# Subtest: adds",
      "ok 1 - adds",
      "  ---",
      "  duration_ms: 1",
      "  type: 'test'",
      "  ...",
      "# Subtest: skips a",
      "ok 2 - skips a # SKIP",
      "  ---",
      "  duration_ms: 1",
      "  type: 'test'",
      "  ...",
      "# Subtest: fails a",
      "not ok 3 - fails a",
      "  ---",
      "  duration_ms: 1",
      "  type: 'test'",
      `  location: '${dir}/tests/a.test.mjs:4:1'`,
      "  ...",
      "# Subtest: other",
      "ok 4 - other",
      "  ---",
      "  duration_ms: 1",
      "  type: 'test'",
      "  ...",
      "# Subtest: suite",
      "    # Subtest: child",
      "    ok 1 - child",
      "      ---",
      "      duration_ms: 1",
      "      type: 'test'",
      "      ...",
      "    1..1",
      "ok 5 - suite",
      "  ---",
      "  duration_ms: 1",
      "  type: 'suite'",
      "  ...",
      "1..5",
      "# tests 5",
      "# suites 1",
      "# pass 3",
      "# fail 1",
      "# cancelled 0",
      "# skipped 1",
      "# todo 0",
      "",
    ].join("\n");
    const parsed = adapter.parseReport({
      stdout,
      workspaceRoot: dir,
      selection: { root: dir, files: ["tests/a.test.mjs", "tests/b.test.mjs"] },
    });
    assert.equal(parsed.recognized, true);
    assert.equal(parsed.complete, true, parsed.errors.join("; "));
    assert.deepEqual(parsed.errors, []);
    assert.deepEqual(parsed.unmatchedFilters, []);
    const byName = new Map(parsed.tests.map((test) => [test.name, test]));
    assert.equal(byName.get("adds")?.file, "tests/a.test.mjs");
    assert.equal(byName.get("adds")?.outcome, "pass");
    assert.equal(byName.get("skips a")?.file, "tests/a.test.mjs");
    assert.equal(byName.get("skips a")?.outcome, "skip");
    assert.equal(byName.get("fails a")?.file, "tests/a.test.mjs");
    assert.equal(byName.get("fails a")?.outcome, "fail");
    assert.equal(byName.get("other")?.file, "tests/b.test.mjs");
    assert.equal(byName.get("suite > child")?.file, "tests/b.test.mjs");
  });

  it("keeps duplicate test names across files and location/name conflicts as a parse gap", (t) => {
    const dir = makeTempDir(t);
    writeWorkspaceFile(dir, "tests/a.test.mjs", 'import test from "node:test";\ntest("shared", () => {});\n');
    writeWorkspaceFile(dir, "tests/b.test.mjs", 'import test from "node:test";\ntest("shared", () => {});\n');
    const duplicateTap = [
      "TAP version 13",
      "# Subtest: shared",
      "ok 1 - shared",
      "  ---",
      "  duration_ms: 1",
      "  type: 'test'",
      "  ...",
      "# Subtest: shared",
      "ok 2 - shared",
      "  ---",
      "  duration_ms: 1",
      "  type: 'test'",
      "  ...",
      "1..2",
      "# tests 2",
      "# suites 0",
      "# pass 2",
      "# fail 0",
      "# cancelled 0",
      "# skipped 0",
      "# todo 0",
      "",
    ].join("\n");
    const duplicate = adapter.parseReport({
      stdout: duplicateTap,
      workspaceRoot: dir,
      selection: { root: dir, files: ["tests/a.test.mjs", "tests/b.test.mjs"] },
    });
    assert.equal(duplicate.recognized, true);
    assert.equal(duplicate.complete, false);
    assert.ok(duplicate.errors.length > 0);
    assert.ok(duplicate.tests.every((test) => test.file === "unknown"));

    writeWorkspaceFile(dir, "tests/a.test.mjs", 'import test from "node:test";\ntest("adds", () => {});\n');
    writeWorkspaceFile(dir, "tests/b.test.mjs", 'import test from "node:test";\ntest("other", () => {});\n');
    const conflictTap = [
      "TAP version 13",
      "# Subtest: other",
      "not ok 1 - other",
      "  ---",
      "  duration_ms: 1",
      "  type: 'test'",
      `  location: '${dir}/tests/a.test.mjs:1:1'`,
      "  ...",
      "1..1",
      "# tests 1",
      "# suites 0",
      "# pass 0",
      "# fail 1",
      "# cancelled 0",
      "# skipped 0",
      "# todo 0",
      "",
    ].join("\n");
    const conflict = adapter.parseReport({
      stdout: conflictTap,
      workspaceRoot: dir,
      selection: { root: dir, files: ["tests/a.test.mjs", "tests/b.test.mjs"] },
    });
    assert.equal(conflict.recognized, true);
    assert.equal(conflict.complete, false);
    assert.ok(conflict.errors.length > 0);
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
