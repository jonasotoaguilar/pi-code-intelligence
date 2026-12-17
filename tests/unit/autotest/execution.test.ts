import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { CommandResult, CommandRunner } from "../../../contracts/ports.ts";
import { createNodeTestAdapter } from "../../../lib/autotest/adapters/node.ts";
import type { Adapter } from "../../../lib/autotest/adapters/types.ts";
import { observeBashTestRun } from "../../../lib/autotest/bash-observe.ts";
import {
  AUTOTEST_EXECUTION_TIMEOUT_MS,
  AUTOTEST_MAX_HOOK_MS,
  boundDetailText,
  clampHookTimeoutMs,
  combineRunOutput,
  formatAutoTestSummary,
  resolveAutoTestPolicy,
  runAffectedAutoTests,
  workspaceForCwd,
} from "../../../lib/autotest/execution.ts";
import { captureEnvFingerprint } from "../../../lib/autotest/fingerprints.ts";
import { ensureTestMap } from "../../../lib/autotest/graph/map.ts";
import { createCommandRunner } from "../../../lib/providers/exec.ts";
import { createTestWorkspace, unwrapStore, writeWorkspaceFile } from "./graph-support.ts";

function writeNodeFixture(root: string, options: { failing?: boolean; second?: boolean } = {}): void {
  writeWorkspaceFile(root, "package.json", JSON.stringify({ name: "auto-test-demo", scripts: { test: "node --test" } }));
  writeWorkspaceFile(root, "src/math.mjs", "export function add(a, b) {\n  return a + b;\n}\n");
  const failing = options.failing === true;
  writeWorkspaceFile(
    root,
    "tests/math.test.mjs",
    `import test from "node:test";
import assert from "node:assert/strict";
import { add } from "../src/math.mjs";
test("adds", () => { assert.equal(add(1, 2), ${failing ? "4" : "3"}); });
`,
  );
  if (options.second === true) {
    writeWorkspaceFile(root, "src/other.mjs", "export const other = 1;\n");
    writeWorkspaceFile(
      root,
      "tests/other.test.mjs",
      `import test from "node:test";
import assert from "node:assert/strict";
import { other } from "../src/other.mjs";
test("other", () => { assert.equal(other, 1); });
`,
    );
  }
}

function nodeAdapter(): Adapter {
  return createNodeTestAdapter();
}

describe("auto-test summary and detail formatting", () => {
  it("formats deterministic pass and fail summaries with the detail ref", () => {
    assert.equal(
      formatAutoTestSummary({ testChanged: false, passed: 13, total: 14, failed: 0, ref: "AT-7" }),
      "Transitive tests 13/14 PASSED, detail in AT-7",
    );
    assert.equal(
      formatAutoTestSummary({ testChanged: false, passed: 12, total: 14, failed: 2, ref: "AT-7" }),
      "Transitive tests 12/14 FAILED (2 failed), detail in AT-7",
    );
    assert.equal(
      formatAutoTestSummary({ testChanged: true, passed: 5, total: 8, failed: 0, ref: "AT-8" }),
      "Test changed 5/8 PASSED, detail in AT-8",
    );
    assert.equal(
      formatAutoTestSummary({ testChanged: true, passed: 5, total: 8, failed: 3, ref: "AT-8" }),
      "Test changed 5/8 FAILED (3 failed), detail in AT-8",
    );
    assert.equal(
      formatAutoTestSummary({ testChanged: false, passed: 13, total: 13, failed: 0, ref: "AT-9", recycled: 12 }),
      "Transitive tests 13/13 PASSED (12 recycled), detail in AT-9",
    );
    assert.equal(
      formatAutoTestSummary({ testChanged: false, passed: 12, total: 14, failed: 2, ref: "AT-10", recycled: 12 }),
      "Transitive tests 12/14 FAILED (2 failed, 12 recycled), detail in AT-10",
    );
    assert.equal(
      formatAutoTestSummary({ testChanged: true, passed: 5, total: 8, failed: 0, ref: "AT-11", recycled: 3 }),
      "Test changed 5/8 PASSED (3 recycled), detail in AT-11",
    );
    assert.equal(
      formatAutoTestSummary({ testChanged: true, passed: 5, total: 8, failed: 3, ref: "AT-12", recycled: 3 }),
      "Test changed 5/8 FAILED (3 failed, 3 recycled), detail in AT-12",
    );
  });

  it("bounds detail bytes safely and combines stdout/stderr deterministically", () => {
    const small = boundDetailText("short", 100);
    assert.deepEqual(small, { text: "short", truncated: false });
    const bounded = boundDetailText("héllo wörld repeated ".repeat(50), 80);
    assert.equal(bounded.truncated, true);
    assert.ok(Buffer.byteLength(bounded.text, "utf8") <= 80);
    assert.match(bounded.text, /truncated/);
    assert.equal(combineRunOutput("out\n", ""), "out\n");
    assert.equal(combineRunOutput("out", "err"), "out\n--- stderr ---\nerr");
  });

  it("derives a confined workspace reference from an explicit cwd", (t) => {
    const temp = createTestWorkspace(t, "autotest-exec-ws-");
    const workspace = workspaceForCwd(temp.root);
    assert.ok(workspace);
    assert.equal(workspace.root, temp.root);
    assert.equal(workspace.id.length, 64);
    assert.equal(workspaceForCwd(""), undefined);
    assert.equal(workspaceForCwd("relative/path"), undefined);
  });
});

describe("runAffectedAutoTests end-to-end with node --test", () => {
  it("runs transitive tests after a source edit, summarizes, records a filtered run and stores detail", async (t) => {
    const temp = createTestWorkspace(t, "autotest-exec-pass-");
    writeNodeFixture(temp.root);
    const workspace = { id: "ws-exec-pass", root: temp.root };
    const outcome = await runAffectedAutoTests({
      store: temp.store,
      workspace,
      changedFiles: ["src/math.mjs"],
      trigger: "edit",
      toolCallId: "call-1",
      adapters: [nodeAdapter()],
      runner: createCommandRunner(),
      timeoutMs: 15_000,
    });
    assert.equal(outcome.status, "completed", outcome.status === "unchanged" ? outcome.reason : "");
    if (outcome.status !== "completed") return;
    assert.equal(outcome.testChanged, false);
    assert.equal(outcome.passed, 1);
    assert.equal(outcome.failed, 0);
    assert.equal(outcome.total, 1);
    assert.equal(outcome.summary, `Transitive tests 1/1 PASSED, detail in ${outcome.detailRef}`);
    assert.match(outcome.detailRef, /^AT-[1-9][0-9]*$/);

    const detail = temp.store.readRunDetail({ workspaceId: workspace.id, runId: outcome.runId });
    assert.equal(detail.status, "found", detail.status === "found" ? "" : detail.reason);
    if (detail.status !== "found") return;
    assert.match(detail.value.output, /TAP version 13/);
    assert.match(detail.value.output, /adds/);
    assert.equal(detail.value.complete, false);
    assert.equal(detail.value.filtered, true);
    assert.equal(detail.value.reason, undefined);

    const results = temp.store.listRecentResults({ workspaceId: workspace.id });
    assert.equal(results.status, "found");
    if (results.status !== "found") return;
    assert.equal(results.value.length, 1);
    assert.equal(results.value[0]?.outcome, "pass");
    assert.equal(results.value[0]?.complete, false);
    assert.equal(results.value[0]?.filtered, true);
  });

  it("reports failing tests as FAILED, never PASSED, and keeps the failure detail", async (t) => {
    const temp = createTestWorkspace(t, "autotest-exec-fail-");
    writeNodeFixture(temp.root, { failing: true });
    const workspace = { id: "ws-exec-fail", root: temp.root };
    const outcome = await runAffectedAutoTests({
      store: temp.store,
      workspace,
      changedFiles: ["src/math.mjs"],
      trigger: "edit",
      toolCallId: "call-fail",
      adapters: [nodeAdapter()],
      runner: createCommandRunner(),
      timeoutMs: 15_000,
    });
    assert.equal(outcome.status, "completed", outcome.status === "unchanged" ? outcome.reason : "");
    if (outcome.status !== "completed") return;
    assert.equal(outcome.failed, 1);
    assert.equal(outcome.passed, 0);
    assert.equal(outcome.summary, `Transitive tests 0/1 FAILED (1 failed), detail in ${outcome.detailRef}`);
    const detail = temp.store.readRunDetail({ workspaceId: workspace.id, runId: outcome.runId });
    assert.equal(detail.status, "found");
    if (detail.status === "found") assert.match(detail.value.output, /not ok/);
  });

  it("runs changed tests themselves and uses the Test changed summary", async (t) => {
    const temp = createTestWorkspace(t, "autotest-exec-testchanged-");
    writeNodeFixture(temp.root);
    writeWorkspaceFile(
      temp.root,
      "tests/math.test.mjs",
      `import test from "node:test";
import assert from "node:assert/strict";
import { add } from "../src/math.mjs";
test("adds", () => { assert.equal(add(1, 2), 3); });
test("adds zero", () => { assert.equal(add(0, 0), 0); });
`,
    );
    const workspace = { id: "ws-exec-changed", root: temp.root };
    const outcome = await runAffectedAutoTests({
      store: temp.store,
      workspace,
      changedFiles: ["tests/math.test.mjs"],
      trigger: "edit",
      toolCallId: "call-changed",
      adapters: [nodeAdapter()],
      runner: createCommandRunner(),
      timeoutMs: 15_000,
    });
    assert.equal(outcome.status, "completed", outcome.status === "unchanged" ? outcome.reason : "");
    if (outcome.status !== "completed") return;
    assert.equal(outcome.testChanged, true);
    assert.equal(outcome.passed, 2);
    assert.equal(outcome.total, 2);
    assert.equal(outcome.summary, `Test changed 2/2 PASSED, detail in ${outcome.detailRef}`);
  });

  it("runs a newly written test file as a test-changed run", async (t) => {
    const temp = createTestWorkspace(t, "autotest-exec-write-");
    writeNodeFixture(temp.root);
    writeWorkspaceFile(
      temp.root,
      "tests/new.test.mjs",
      `import test from "node:test";
import assert from "node:assert/strict";
test("new test", () => { assert.equal(1, 1); });
`,
    );
    const workspace = { id: "ws-exec-write", root: temp.root };
    const outcome = await runAffectedAutoTests({
      store: temp.store,
      workspace,
      changedFiles: ["tests/new.test.mjs"],
      trigger: "write",
      toolCallId: "call-write",
      adapters: [nodeAdapter()],
      runner: createCommandRunner(),
      timeoutMs: 15_000,
    });
    assert.equal(outcome.status, "completed", outcome.status === "unchanged" ? outcome.reason : "");
    if (outcome.status !== "completed") return;
    assert.equal(outcome.testChanged, true);
    assert.match(outcome.summary, /^Test changed 1\/1 PASSED, detail in AT-/);
  });

  it("attributes a selected multi-file node run and records per-file pass/fail/skip results", async (t) => {
    const temp = createTestWorkspace(t, "autotest-exec-multifile-");
    writeWorkspaceFile(temp.root, "package.json", JSON.stringify({ name: "multi-demo", scripts: { test: "node --test" } }));
    writeWorkspaceFile(temp.root, "src/shared.mjs", "export const shared = 1;\n");
    writeWorkspaceFile(
      temp.root,
      "tests/a.test.mjs",
      `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { shared } from "../src/shared.mjs";\ntest("a passes", () => { assert.equal(shared, 1); });\n`,
    );
    writeWorkspaceFile(
      temp.root,
      "tests/b.test.mjs",
      `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { shared } from "../src/shared.mjs";\ntest("b fails", () => { assert.equal(shared, 2); });\n`,
    );
    writeWorkspaceFile(
      temp.root,
      "tests/c.test.mjs",
      `import test from "node:test";\nimport { shared } from "../src/shared.mjs";\ntest("c skips", { skip: true }, () => { void shared; });\n`,
    );
    const workspace = { id: "ws-exec-multifile", root: temp.root };
    const outcome = await runAffectedAutoTests({
      store: temp.store,
      workspace,
      changedFiles: ["src/shared.mjs"],
      trigger: "edit",
      toolCallId: "call-multifile",
      adapters: [nodeAdapter()],
      runner: createCommandRunner(),
      timeoutMs: 15_000,
    });
    assert.equal(outcome.status, "completed", outcome.status === "unchanged" ? outcome.reason : "");
    if (outcome.status !== "completed") return;
    assert.equal(outcome.passed, 1);
    assert.equal(outcome.failed, 1);
    assert.equal(outcome.total, 3);
    assert.equal(outcome.summary, `Transitive tests 1/3 FAILED (1 failed), detail in ${outcome.detailRef}`);
    const recent = temp.store.listRecentResults({ workspaceId: workspace.id, limit: 20 });
    assert.equal(recent.status, "found");
    if (recent.status !== "found") return;
    const rows = recent.value.filter((row) => row.runId === outcome.runId);
    const byFile = new Map(rows.map((row) => [row.file, row.outcome]));
    assert.equal(byFile.get("tests/a.test.mjs"), "pass");
    assert.equal(byFile.get("tests/b.test.mjs"), "fail");
    assert.equal(byFile.get("tests/c.test.mjs"), "skip");
  });

  it("fails open when selected multi-file tests share duplicate names", async (t) => {
    const temp = createTestWorkspace(t, "autotest-exec-duplicate-");
    writeWorkspaceFile(temp.root, "package.json", JSON.stringify({ name: "dup-demo", scripts: { test: "node --test" } }));
    writeWorkspaceFile(temp.root, "src/shared.mjs", "export const shared = 1;\n");
    for (const file of ["a", "b"]) {
      writeWorkspaceFile(
        temp.root,
        `tests/${file}.test.mjs`,
        `import test from "node:test";\nimport { shared } from "../src/shared.mjs";\ntest("same name", () => { void shared; });\n`,
      );
    }
    const workspace = { id: "ws-exec-duplicate", root: temp.root };
    const outcome = await runAffectedAutoTests({
      store: temp.store,
      workspace,
      changedFiles: ["src/shared.mjs"],
      trigger: "edit",
      toolCallId: "call-duplicate",
      adapters: [nodeAdapter()],
      runner: createCommandRunner(),
      timeoutMs: 15_000,
    });
    assert.equal(outcome.status, "unchanged");
    if (outcome.status !== "unchanged") return;
    assert.equal(outcome.reason, "parse-incomplete");
    assert.ok(outcome.runId !== undefined);
  });

  it("skips the hook before analysis when the trigger policy excludes the changed files", async (t) => {
    const temp = createTestWorkspace(t, "autotest-exec-trigger-");
    writeNodeFixture(temp.root);
    writeWorkspaceFile(temp.root, "README.md", "# demo\n");
    writeWorkspaceFile(temp.root, "docs/guide.md", "# guide\n");
    const workspace = { id: "ws-exec-trigger", root: temp.root };
    const real = createCommandRunner();
    const calls: string[][] = [];
    const runner: CommandRunner = {
      run(command, request) {
        calls.push([command, ...request.args]);
        return real.run(command, request);
      },
    };

    for (const file of ["README.md", "package.json", "docs/guide.md"]) {
      const skipped = await runAffectedAutoTests({
        store: temp.store,
        workspace,
        changedFiles: [file],
        trigger: "edit",
        toolCallId: `skip-${file}`,
        adapters: [nodeAdapter()],
        runner,
        timeoutMs: 1_000,
        policy: { trigger: "code-and-tests-only" },
      });
      assert.equal(skipped.status, "unchanged", file);
      if (skipped.status === "unchanged") assert.equal(skipped.reason, "trigger-skipped", file);
    }
    assert.equal(calls.length, 0, "no runner spawn for docs/config-only edits under code-and-tests-only");
    const recent = unwrapStore(temp.store.listRecentResults({ workspaceId: workspace.id, limit: 10 }), "recent");
    assert.equal(recent.length, 0, "a trigger-skipped edit creates no run or result rows");

    const writeSkipped = await runAffectedAutoTests({
      store: temp.store,
      workspace,
      changedFiles: ["src/math.mjs"],
      trigger: "write",
      toolCallId: "skip-write",
      adapters: [nodeAdapter()],
      runner,
      timeoutMs: 1_000,
      policy: { trigger: "edit-only" },
    });
    assert.equal(writeSkipped.status, "unchanged");
    if (writeSkipped.status === "unchanged") assert.equal(writeSkipped.reason, "trigger-skipped");
    assert.equal(calls.length, 0, "edit-only never executes on write triggers");

    const off = await runAffectedAutoTests({
      store: temp.store,
      workspace,
      changedFiles: ["src/math.mjs"],
      trigger: "edit",
      toolCallId: "skip-off",
      adapters: [nodeAdapter()],
      runner,
      timeoutMs: 1_000,
      policy: { trigger: "off" },
    });
    assert.equal(off.status, "unchanged");
    if (off.status === "unchanged") assert.equal(off.reason, "trigger-skipped");
    assert.equal(calls.length, 0);
  });

  it("runs code/test edits under code-and-tests-only and handles mixed batches without widening on a doc", async (t) => {
    const temp = createTestWorkspace(t, "autotest-exec-trigger-batch-");
    writeNodeFixture(temp.root);
    writeWorkspaceFile(temp.root, "README.md", "# demo\n");
    const workspace = { id: "ws-exec-trigger-batch", root: temp.root };
    const real = createCommandRunner();
    const calls: string[][] = [];
    const runner: CommandRunner = {
      run(command, request) {
        calls.push([command, ...request.args]);
        return real.run(command, request);
      },
    };
    const outcome = await runAffectedAutoTests({
      store: temp.store,
      workspace,
      changedFiles: ["README.md", "src/math.mjs"],
      trigger: "edit",
      toolCallId: "batch-code-doc",
      adapters: [nodeAdapter()],
      runner,
      timeoutMs: 15_000,
      policy: { trigger: "code-and-tests-only" },
    });
    assert.equal(outcome.status, "completed", outcome.status === "unchanged" ? outcome.reason : "");
    if (outcome.status !== "completed") return;
    assert.equal(outcome.total, 1);
    assert.equal(outcome.failed, 0);
    assert.match(outcome.summary, /^Transitive tests 1\/1 PASSED, detail in AT-/);
    assert.equal(calls.length, 1, "only the eligible code file drove selection");
    const detail = unwrapStore(temp.store.readRunDetail({ workspaceId: workspace.id, runId: outcome.runId }), "detail");
    assert.match(detail.output, /Auto-test policy: trigger=code-and-tests-only scope=transitive/);
  });

  it("never skips under the all-edits trigger policy even for a doc edit", async (t) => {
    const temp = createTestWorkspace(t, "autotest-exec-trigger-all-");
    writeNodeFixture(temp.root);
    writeWorkspaceFile(temp.root, "README.md", "# demo\n");
    const workspace = { id: "ws-exec-trigger-all", root: temp.root };
    const real = createCommandRunner();
    let calls = 0;
    const runner: CommandRunner = {
      run(command, request) {
        calls += 1;
        return real.run(command, request);
      },
    };
    const outcome = await runAffectedAutoTests({
      store: temp.store,
      workspace,
      changedFiles: ["README.md"],
      trigger: "edit",
      toolCallId: "all-edits-doc",
      adapters: [nodeAdapter()],
      runner,
      timeoutMs: 15_000,
      policy: { trigger: "all-edits" },
    });
    assert.notEqual(outcome.status === "unchanged" ? outcome.reason : "completed", "trigger-skipped");
    assert.ok(calls > 0, "all-edits keeps the current never-skip behavior");
  });

  it("resolves policy defaults and clamps the hook budget to a bounded positive integer", () => {
    assert.deepEqual(resolveAutoTestPolicy(), {
      trigger: "all-edits",
      scope: "transitive",
      skipWhenAllRecyclable: false,
      maxHookMs: AUTOTEST_EXECUTION_TIMEOUT_MS,
    });
    assert.equal(clampHookTimeoutMs(0), 1);
    assert.equal(clampHookTimeoutMs(-50), 1);
    assert.equal(clampHookTimeoutMs(90.9), 90);
    assert.equal(clampHookTimeoutMs(999_999), AUTOTEST_MAX_HOOK_MS);
    assert.equal(clampHookTimeoutMs(Number.NaN), AUTOTEST_EXECUTION_TIMEOUT_MS);
    assert.equal(clampHookTimeoutMs("fast"), AUTOTEST_EXECUTION_TIMEOUT_MS);
    assert.deepEqual(resolveAutoTestPolicy({ trigger: "bogus" as never, scope: "bogus" as never, maxHookMs: 0 }), {
      trigger: "all-edits",
      scope: "transitive",
      skipWhenAllRecyclable: false,
      maxHookMs: 1,
    });
  });

  it("aborts hook execution fail-open when maxHookMs is exceeded", async (t) => {
    const temp = createTestWorkspace(t, "autotest-exec-budget-");
    writeNodeFixture(temp.root);
    const workspace = { id: "ws-exec-budget", root: temp.root };
    const hanging: CommandRunner = {
      run() {
        return new Promise(() => {});
      },
    };
    const started = Date.now();
    const outcome = await runAffectedAutoTests({
      store: temp.store,
      workspace,
      changedFiles: ["src/math.mjs"],
      trigger: "edit",
      toolCallId: "budget-timeout",
      adapters: [nodeAdapter()],
      runner: hanging,
      policy: { maxHookMs: 90 },
    });
    assert.ok(Date.now() - started < 1_000, "maxHookMs must abort promptly");
    assert.equal(outcome.status, "unchanged");
    if (outcome.status !== "unchanged") return;
    assert.equal(outcome.reason, "timeout");
    assert.ok(outcome.runId !== undefined);
    assert.match(outcome.runId !== undefined ? String(outcome.runId) : "", /^[1-9][0-9]*$/);
  });

  it("records a scope tag in run detail only when the policy is non-default", async (t) => {
    const temp = createTestWorkspace(t, "autotest-exec-scope-detail-");
    writeNodeFixture(temp.root);
    const workspace = { id: "ws-exec-scope-detail", root: temp.root };
    const outcome = await runAffectedAutoTests({
      store: temp.store,
      workspace,
      changedFiles: ["src/math.mjs"],
      trigger: "edit",
      toolCallId: "scope-detail",
      adapters: [nodeAdapter()],
      runner: createCommandRunner(),
      timeoutMs: 15_000,
      policy: { scope: "direct" },
    });
    assert.equal(outcome.status, "completed", outcome.status === "unchanged" ? outcome.reason : "");
    if (outcome.status !== "completed") return;
    assert.match(outcome.summary, /^Transitive tests 1\/1 PASSED, detail in AT-/);
    const detail = unwrapStore(temp.store.readRunDetail({ workspaceId: workspace.id, runId: outcome.runId }), "detail");
    assert.match(detail.output, /Auto-test policy: trigger=all-edits scope=direct/);
  });

  it("skips creating a run, detail and summary when all selected tests are recyclable and enabled", async (t) => {
    const temp = createTestWorkspace(t, "autotest-exec-skip-recyclable-");
    writeNodeFixture(temp.root, { second: true });
    const adapter = nodeAdapter();
    const envFingerprint = captureEnvFingerprint();
    const workspace = { id: "ws-exec-skip-recyclable", root: temp.root };
    unwrapStore(ensureTestMap(workspace, [adapter], { store: temp.store, envFingerprint }), "map");
    const tap = [
      "TAP version 13",
      "# Subtest: adds",
      "ok 1 - adds",
      "  ---",
      "  duration_ms: 1.0",
      "  type: 'test'",
      `  location: '${temp.root}/tests/math.test.mjs:1:1'`,
      "  ...",
      "# Subtest: other",
      "ok 2 - other",
      "  ---",
      "  duration_ms: 1.0",
      "  type: 'test'",
      `  location: '${temp.root}/tests/other.test.mjs:1:1'`,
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
    const seeded = observeBashTestRun({
      store: temp.store,
      workspace,
      command: "node --test",
      output: tap,
      outputComplete: true,
      exitCode: 0,
      adapters: [adapter],
    });
    assert.equal(seeded.status, "recorded");
    if (seeded.status === "recorded") assert.equal(seeded.complete, true);
    const before = unwrapStore(temp.store.listRecentResults({ workspaceId: workspace.id, limit: 10 }), "before");
    const beforeMaxRun = Math.max(...before.map((row) => row.runId));

    const real = createCommandRunner();
    const calls: string[][] = [];
    const runner: CommandRunner = {
      run(command, request) {
        calls.push([command, ...request.args]);
        return real.run(command, request);
      },
    };
    for (const toolCallId of ["skip-all-1", "skip-all-2"]) {
      const outcome = await runAffectedAutoTests({
        store: temp.store,
        workspace,
        changedFiles: ["src/math.mjs"],
        trigger: "edit",
        toolCallId,
        adapters: [adapter],
        runner,
        timeoutMs: 5_000,
        policy: { skipWhenAllRecyclable: true },
      });
      assert.equal(outcome.status, "unchanged");
      if (outcome.status === "unchanged") assert.equal(outcome.reason, "all-recyclable");
    }
    assert.equal(calls.length, 0, "no runner spawn and no new run for an all-recyclable selection");
    const after = unwrapStore(temp.store.listRecentResults({ workspaceId: workspace.id, limit: 10 }), "after");
    assert.equal(after.length, before.length, "no new result rows are created");
    assert.equal(Math.max(...after.map((row) => row.runId)), beforeMaxRun, "no new run is created");
  });

  it("runs the non-recyclable remainder instead of skipping when the selection is mixed or widened", async (t) => {
    const temp = createTestWorkspace(t, "autotest-exec-skip-mixed-");
    writeNodeFixture(temp.root, { second: true });
    const adapter = nodeAdapter();
    const envFingerprint = captureEnvFingerprint();
    const workspace = { id: "ws-exec-skip-mixed", root: temp.root };
    unwrapStore(ensureTestMap(workspace, [adapter], { store: temp.store, envFingerprint }), "map");
    const names: Record<string, string> = { "tests/math.test.mjs": "adds", "tests/other.test.mjs": "other" };
    const tapFor = (entries: string[]): string => {
      const ok = entries.map((file) => names[file] ?? file);
      return [
        "TAP version 13",
        ...entries.flatMap((file, index) => [
          `# Subtest: ${ok[index]}`,
          `ok ${index + 1} - ${ok[index]}`,
          "  ---",
          "  duration_ms: 1.0",
          "  type: 'test'",
          `  location: '${temp.root}/${file}:1:1'`,
          "  ...",
        ]),
        `1..${entries.length}`,
        `# tests ${entries.length}`,
        "# suites 0",
        `# pass ${entries.length}`,
        "# fail 0",
        "# cancelled 0",
        "# skipped 0",
        "# todo 0",
        "",
      ].join("\n");
    };
    const seeded = observeBashTestRun({
      store: temp.store,
      workspace,
      command: "node --test",
      output: tapFor(["tests/math.test.mjs", "tests/other.test.mjs"]),
      outputComplete: true,
      exitCode: 0,
      adapters: [adapter],
    });
    assert.equal(seeded.status, "recorded");

    const calls: string[][] = [];
    const runner: CommandRunner = {
      async run(command, request): Promise<CommandResult> {
        calls.push([command, ...request.args]);
        const files = request.args.filter((arg) => arg.endsWith(".test.mjs")).sort();
        return {
          exitCode: 0,
          signal: null,
          stdout: tapFor(files),
          stderr: "",
          durationMs: 1,
          timedOut: false,
          cancelled: false,
          truncated: false,
        };
      },
    };
    writeWorkspaceFile(temp.root, "src/other.mjs", "export const other = 2;\n");
    const mixed = await runAffectedAutoTests({
      store: temp.store,
      workspace,
      changedFiles: ["src/math.mjs", "src/other.mjs"],
      trigger: "edit",
      toolCallId: "mixed-skip",
      adapters: [adapter],
      runner,
      timeoutMs: 5_000,
      policy: { skipWhenAllRecyclable: true },
    });
    assert.equal(mixed.status, "completed", mixed.status === "unchanged" ? mixed.reason : "");
    if (mixed.status !== "completed") return;
    assert.equal(calls.length, 1, "the non-recyclable target still runs");
    assert.ok(calls[0]?.includes("tests/other.test.mjs"));
    assert.equal(mixed.summary, `Transitive tests 2/2 PASSED (1 recycled), detail in ${mixed.detailRef}`);

    writeWorkspaceFile(temp.root, "package.json", JSON.stringify({ name: "skip-widened", scripts: { test: "node --test" } }));
    calls.length = 0;
    const widened = await runAffectedAutoTests({
      store: temp.store,
      workspace,
      changedFiles: ["package.json"],
      trigger: "edit",
      toolCallId: "widened-skip",
      adapters: [adapter],
      runner,
      timeoutMs: 5_000,
      policy: { skipWhenAllRecyclable: true },
    });
    assert.equal(widened.status, "completed", widened.status === "unchanged" ? widened.reason : "");
    if (widened.status !== "completed") return;
    assert.equal(calls.length, 1, "a widened selection is never skipped as all-recyclable");
  });

  it("leaves the result unchanged on timeout and records the timeout reason", async (t) => {
    const temp = createTestWorkspace(t, "autotest-exec-timeout-");
    writeNodeFixture(temp.root);
    const workspace = { id: "ws-exec-timeout", root: temp.root };
    const hanging: CommandRunner = {
      run() {
        return new Promise(() => {});
      },
    };
    const started = Date.now();
    const outcome = await runAffectedAutoTests({
      store: temp.store,
      workspace,
      changedFiles: ["src/math.mjs"],
      trigger: "edit",
      toolCallId: "call-timeout",
      adapters: [nodeAdapter()],
      runner: hanging,
      timeoutMs: 60,
    });
    assert.ok(Date.now() - started < 1_000, "timeout must return promptly");
    assert.equal(outcome.status, "unchanged");
    if (outcome.status !== "unchanged") return;
    assert.equal(outcome.reason, "timeout");
    assert.ok(outcome.runId !== undefined, "the timed-out run is recorded");
    const detail = temp.store.readRunDetail({ workspaceId: workspace.id, runId: outcome.runId });
    assert.equal(detail.status, "found");
    if (detail.status === "found") {
      assert.equal(detail.value.reason, "timeout");
      assert.equal(detail.value.complete, false);
      assert.equal(detail.value.filtered, true);
    }
  });

  it("leaves the result unchanged on a parse gap, a runner failure or no adapter", async (t) => {
    const temp = createTestWorkspace(t, "autotest-exec-gaps-");
    writeNodeFixture(temp.root);
    const workspace = { id: "ws-exec-gaps", root: temp.root };

    const parseGapRunner: CommandRunner = {
      async run() {
        return {
          exitCode: 0,
          signal: null,
          stdout: "this is not a TAP report",
          stderr: "",
          durationMs: 1,
          timedOut: false,
          cancelled: false,
          truncated: false,
        };
      },
    };
    const parseGap = await runAffectedAutoTests({
      store: temp.store,
      workspace,
      changedFiles: ["src/math.mjs"],
      trigger: "edit",
      toolCallId: "call-gap",
      adapters: [nodeAdapter()],
      runner: parseGapRunner,
      timeoutMs: 1_000,
    });
    assert.equal(parseGap.status, "unchanged");
    if (parseGap.status === "unchanged") {
      assert.ok(parseGap.reason === "parse-unrecognized" || parseGap.reason === "parse-incomplete");
      assert.ok(parseGap.runId !== undefined);
      const detail = temp.store.readRunDetail({ workspaceId: workspace.id, runId: parseGap.runId });
      assert.equal(detail.status, "found");
      if (detail.status === "found") {
        assert.equal(detail.value.output, "this is not a TAP report");
        assert.ok(detail.value.reason === "parse-unrecognized" || detail.value.reason === "parse-incomplete");
      }
    }

    const noAdapter = await runAffectedAutoTests({
      store: temp.store,
      workspace,
      changedFiles: ["src/math.mjs"],
      trigger: "edit",
      toolCallId: "call-none",
      adapters: [createNodeTestAdapter({ env: { PATH: "" } })],
      runner: createCommandRunner(),
      timeoutMs: 1_000,
    });
    assert.deepEqual(noAdapter, { status: "unchanged", reason: "no-adapters" });
  });

  it("widens to the full suite when the map is incomplete, and survives a map failure", async (t) => {
    const temp = createTestWorkspace(t, "autotest-exec-widen-");
    writeNodeFixture(temp.root, { second: true });
    writeWorkspaceFile(
      temp.root,
      "src/dynamic.mjs",
      'const name = "./math.mjs";\nexport const loaded = import(name);\n',
    );
    const workspace = { id: "ws-exec-widen", root: temp.root };
    const base = nodeAdapter();
    const calls: string[][] = [];
    const adapter: Adapter = {
      ...base,
      argv(selection) {
        calls.push([...(selection.files ?? [])]);
        return base.argv(selection);
      },
    };
    const wideningRunner: CommandRunner = {
      async run() {
        const stdout = [
          "TAP version 13",
          `# Subtest: adds`,
          "ok 1 - adds",
          "  ---",
          "  duration_ms: 1.0",
          "  type: 'test'",
          `  location: '${workspace.root}/tests/math.test.mjs:1:1'`,
          "  ...",
          `# Subtest: other`,
          "ok 2 - other",
          "  ---",
          "  duration_ms: 1.0",
          "  type: 'test'",
          `  location: '${workspace.root}/tests/other.test.mjs:1:1'`,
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
        return {
          exitCode: 0,
          signal: null,
          stdout,
          stderr: "",
          durationMs: 1,
          timedOut: false,
          cancelled: false,
          truncated: false,
        };
      },
    };
    const outcome = await runAffectedAutoTests({
      store: temp.store,
      workspace,
      changedFiles: ["src/dynamic.mjs"],
      trigger: "edit",
      toolCallId: "call-widen",
      adapters: [adapter],
      runner: wideningRunner,
      timeoutMs: 15_000,
    });
    assert.equal(outcome.status, "completed", outcome.status === "unchanged" ? outcome.reason : "");
    if (outcome.status === "completed") {
      assert.equal(outcome.total, 2, "both test files ran");
      assert.deepEqual(calls[0], ["tests/math.test.mjs", "tests/other.test.mjs"]);
    }

    const mapTemp = createTestWorkspace(t, "autotest-exec-mapfail-");
    writeNodeFixture(mapTemp.root);
    const mapWorkspace = { id: "ws-exec-mapfail", root: mapTemp.root };
    const failingMap = await runAffectedAutoTests({
      store: mapTemp.store,
      workspace: mapWorkspace,
      changedFiles: ["src/math.mjs"],
      trigger: "edit",
      toolCallId: "call-map-error",
      adapters: [base],
      runner: createCommandRunner(),
      ensureMap() {
        throw new Error("injected map failure");
      },
      timeoutMs: 15_000,
    });
    assert.equal(failingMap.status, "completed", failingMap.status === "unchanged" ? failingMap.reason : "");
  });
});
