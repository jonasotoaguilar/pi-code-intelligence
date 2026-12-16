import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { describe, it } from "node:test";

import { createGoAdapter } from "../../../lib/autotest/adapters/go.ts";
import { createNodeTestAdapter } from "../../../lib/autotest/adapters/node.ts";
import { createPytestAdapter } from "../../../lib/autotest/adapters/pytest.ts";
import { observeBashTestRun } from "../../../lib/autotest/bash-observe.ts";
import { runAffectedAutoTests } from "../../../lib/autotest/execution.ts";
import { captureEnvFingerprint } from "../../../lib/autotest/fingerprints.ts";
import { ensureTestMap } from "../../../lib/autotest/graph/map.ts";
import type { CommandRunner } from "../../../contracts/ports.ts";
import { createTestWorkspace, unwrapStore, writeWorkspaceFile } from "./graph-support.ts";
import { makeTempDir, writeFakeRunner } from "./support.ts";

const ENV_FP = captureEnvFingerprint();

function writeNodeFixture(root: string): void {
  writeWorkspaceFile(root, "package.json", JSON.stringify({ name: "bash-observe", scripts: { test: "node --test" } }));
  writeWorkspaceFile(root, "src/math.mjs", "export function add(a, b) { return a + b; }\n");
  writeWorkspaceFile(
    root,
    "tests/math.test.mjs",
    `import test from "node:test";
import assert from "node:assert/strict";
import { add } from "../src/math.mjs";
test("adds", () => { assert.equal(add(1, 2), 3); });
`,
  );
}

function nodeTap(root: string, entries: Array<{ file: string; name: string; ok: boolean; directive?: string }>): string {
  const lines = ["TAP version 13"];
  entries.forEach((entry, index) => {
    lines.push(`# Subtest: ${entry.name}`);
    lines.push(`${entry.ok ? "ok" : "not ok"} ${index + 1} - ${entry.name}${entry.directive ?? ""}`);
    lines.push("  ---");
    lines.push("  duration_ms: 1.0");
    lines.push("  type: 'test'");
    lines.push(`  location: '${root}/${entry.file}:1:1'`);
    lines.push("  ...");
  });
  lines.push(`1..${entries.length}`);
  lines.push(`# tests ${entries.length}`);
  lines.push("# suites 0");
  lines.push(`# pass ${entries.filter((entry) => entry.ok && entry.directive === undefined).length}`);
  lines.push(`# fail ${entries.filter((entry) => !entry.ok && entry.directive === undefined).length}`);
  lines.push("# cancelled 0");
  lines.push(`# skipped ${entries.filter((entry) => entry.ok && entry.directive?.trim() === "# SKIP").length}`);
  lines.push(`# todo ${entries.filter((entry) => entry.ok && entry.directive?.trim() === "# TODO").length}`);
  lines.push("");
  return lines.join("\n");
}

describe("bash test-run observation", () => {
  it("records a complete unfiltered node --test run with map dependency digests", (t) => {
    const temp = createTestWorkspace(t, "autotest-bash-node-");
    writeNodeFixture(temp.root);
    const adapter = createNodeTestAdapter();
    const workspace = { id: "ws-bash-node", root: temp.root };
    unwrapStore(ensureTestMap(workspace, [adapter], { store: temp.store, envFingerprint: ENV_FP }), "map");

    const run = spawnSync(process.execPath, ["--test"], {
      cwd: temp.root,
      encoding: "utf8",
      env: (() => {
        const child = { ...process.env };
        delete child["NODE_TEST_CONTEXT"];
        return child;
      })(),
    });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /^TAP version 13/);

    const outcome = observeBashTestRun({
      store: temp.store,
      workspace,
      command: "node --test",
      output: run.stdout,
      outputComplete: true,
      exitCode: run.status,
      adapters: [adapter],
    });
    assert.equal(outcome.status, "recorded");
    if (outcome.status !== "recorded") return;
    assert.equal(outcome.complete, true);
    assert.equal(outcome.filtered, false);
    assert.equal(outcome.hermetic, true);
    assert.equal(outcome.adapterId, "node-test");

    const recent = unwrapStore(temp.store.listRecentResults({ workspaceId: workspace.id }), "recent");
    assert.equal(recent.length, 1);
    assert.equal(recent[0]?.outcome, "pass");
    assert.equal(recent[0]?.complete, true);
    assert.equal(recent[0]?.filtered, false);
    assert.equal(recent[0]?.hermetic, true);
    assert.equal(recent[0]?.testId, "node-test|tests/math.test.mjs|tests/math.test.mjs");
    assert.equal(recent[0]?.runner, "node-test");
  });

  it("records complete pass, fail, skip and flaky outcomes from a node TAP run", (t) => {
    const temp = createTestWorkspace(t, "autotest-bash-outcomes-");
    writeWorkspaceFile(temp.root, "package.json", JSON.stringify({ scripts: { test: "node --test" } }));
    writeWorkspaceFile(temp.root, "src/math.mjs", "export const x = 1;\n");
    for (const file of ["a", "b", "c", "d"]) {
      writeWorkspaceFile(
        temp.root,
        `tests/${file}.test.mjs`,
        `import test from "node:test";\nimport { x } from "../src/math.mjs";\ntest("${file}", () => { if (${file === "b"}) throw new Error("x"); });\n`,
      );
    }
    const adapter = createNodeTestAdapter();
    const workspace = { id: "ws-bash-outcomes", root: temp.root };
    unwrapStore(ensureTestMap(workspace, [adapter], { store: temp.store, envFingerprint: ENV_FP }), "map");
    const output = nodeTap(temp.root, [
      { file: "tests/a.test.mjs", name: "a", ok: true },
      { file: "tests/b.test.mjs", name: "b", ok: false },
      { file: "tests/c.test.mjs", name: "c", ok: true, directive: " # SKIP" },
      { file: "tests/d.test.mjs", name: "d", ok: true, directive: " # TODO" },
    ]);
    const outcome = observeBashTestRun({
      store: temp.store,
      workspace,
      command: "node --test",
      output,
      outputComplete: true,
      exitCode: 1,
      adapters: [adapter],
    });
    assert.equal(outcome.status, "recorded");
    const recent = unwrapStore(temp.store.listRecentResults({ workspaceId: workspace.id, limit: 10 }), "recent");
    const byFile = new Map(recent.map((row) => [row.file, row.outcome]));
    assert.equal(byFile.get("tests/a.test.mjs"), "pass");
    assert.equal(byFile.get("tests/b.test.mjs"), "fail");
    assert.equal(byFile.get("tests/c.test.mjs"), "skip");
    assert.equal(byFile.get("tests/d.test.mjs"), "skip");
  });

  it("records a complete unfiltered pytest shim run and maps its per-test id to the map", (t) => {
    const temp = createTestWorkspace(t, "autotest-bash-pytest-");
    const shimDir = makeTempDir(t, "autotest-bash-pytest-bin-");
    const fake = writeFakeRunner(shimDir, "pytest");
    writeWorkspaceFile(temp.root, "pyproject.toml", "[tool.pytest.ini_options]\ntestpaths = [\"tests\"]\n");
    writeWorkspaceFile(temp.root, "tests/test_math.py", "def test_add():\n    assert 1 + 1 == 2\n");
    const adapter = createPytestAdapter({ env: { PATH: fake.pathEnv } });
    const workspace = { id: "ws-bash-pytest", root: temp.root };
    unwrapStore(ensureTestMap(workspace, [adapter], { store: temp.store, envFingerprint: ENV_FP }), "map");

    const outcome = observeBashTestRun({
      store: temp.store,
      workspace,
      command: "pytest -q",
      output: "tests/test_math.py::test_add PASSED\n=== 1 passed in 0.01s ===\n",
      outputComplete: true,
      exitCode: 0,
      adapters: [adapter],
    });
    assert.equal(outcome.status, "recorded");
    if (outcome.status !== "recorded") return;
    assert.equal(outcome.complete, true);
    const recent = unwrapStore(temp.store.listRecentResults({ workspaceId: workspace.id }), "recent");
    assert.equal(recent.length, 1);
    assert.equal(recent[0]?.testId, "pytest|tests/test_math.py|test_add");
    assert.equal(recent[0]?.outcome, "pass");
    assert.equal(recent[0]?.complete, true);
  });

  it("records a complete unfiltered go test -json shim run mapped by package and name", (t) => {
    const temp = createTestWorkspace(t, "autotest-bash-go-");
    writeWorkspaceFile(temp.root, "go.mod", "module example.com/demo\n\ngo 1.22\n");
    writeWorkspaceFile(
      temp.root,
      "pkg/math/math_test.go",
      'package math\n\nimport "testing"\n\nfunc TestAdd(t *testing.T) {}\n',
    );
    const adapter = createGoAdapter();
    const workspace = { id: "ws-bash-go", root: temp.root };
    unwrapStore(ensureTestMap(workspace, [adapter], { store: temp.store, envFingerprint: ENV_FP }), "map");
    const output = [
      JSON.stringify({ Action: "start", Package: "example.com/demo/pkg/math" }),
      JSON.stringify({ Action: "run", Package: "example.com/demo/pkg/math", Test: "TestAdd" }),
      JSON.stringify({ Action: "pass", Package: "example.com/demo/pkg/math", Test: "TestAdd", Elapsed: 0.01 }),
      JSON.stringify({ Action: "pass", Package: "example.com/demo/pkg/math", Elapsed: 0.01 }),
    ].join("\n");
    const outcome = observeBashTestRun({
      store: temp.store,
      workspace,
      command: "go test -json ./...",
      output,
      outputComplete: true,
      exitCode: 0,
      adapters: [adapter],
    });
    assert.equal(outcome.status, "recorded");
    if (outcome.status !== "recorded") return;
    assert.equal(outcome.complete, true);
    const recent = unwrapStore(temp.store.listRecentResults({ workspaceId: workspace.id }), "recent");
    assert.equal(recent.length, 1);
    assert.equal(recent[0]?.testId, "go|pkg/math/math_test.go|TestAdd");
    assert.equal(recent[0]?.outcome, "pass");
    assert.equal(recent[0]?.complete, true);
  });

  it("never records filtered runs as recyclable and filtered failures block older passes", (t) => {
    const temp = createTestWorkspace(t, "autotest-bash-filtered-");
    writeNodeFixture(temp.root);
    const adapter = createNodeTestAdapter();
    const workspace = { id: "ws-bash-filtered", root: temp.root };
    unwrapStore(ensureTestMap(workspace, [adapter], { store: temp.store, envFingerprint: ENV_FP }), "map");

    observeBashTestRun({
      store: temp.store,
      workspace,
      command: "node --test",
      output: nodeTap(temp.root, [{ file: "tests/math.test.mjs", name: "adds", ok: true }]),
      outputComplete: true,
      exitCode: 0,
      adapters: [adapter],
    });
    let recent = unwrapStore(temp.store.listRecentResults({ workspaceId: workspace.id }), "recent");
    assert.equal(recent[0]?.complete, true);
    assert.equal(recent[0]?.filtered, false);

    observeBashTestRun({
      store: temp.store,
      workspace,
      command: "node --test --test-name-pattern=adds",
      output: nodeTap(temp.root, [{ file: "tests/math.test.mjs", name: "adds", ok: true }]),
      outputComplete: true,
      exitCode: 0,
      adapters: [adapter],
    });
    recent = unwrapStore(temp.store.listRecentResults({ workspaceId: workspace.id }), "recent filtered");
    assert.equal(recent[0]?.complete, false);
    assert.equal(recent[0]?.filtered, true);
    assert.equal(recent[0]?.outcome, "pass");

    observeBashTestRun({
      store: temp.store,
      workspace,
      command: "node --test",
      output: nodeTap(temp.root, [{ file: "tests/math.test.mjs", name: "adds", ok: true }]),
      outputComplete: true,
      exitCode: 0,
      adapters: [adapter],
    });
    observeBashTestRun({
      store: temp.store,
      workspace,
      command: "node --test tests/math.test.mjs",
      output: nodeTap(temp.root, [{ file: "tests/math.test.mjs", name: "adds", ok: false }]),
      outputComplete: true,
      exitCode: 1,
      adapters: [adapter],
    });
    recent = unwrapStore(temp.store.listRecentResults({ workspaceId: workspace.id }), "recent fail filtered");
    assert.equal(recent[0]?.outcome, "fail");
    assert.equal(recent[0]?.complete, false);
    assert.equal(recent[0]?.filtered, true);
  });

  it("seeds per-file recyclable PASSes for a complete unfiltered multi-file node run with unique names", async (t) => {
    const temp = createTestWorkspace(t, "autotest-bash-multifile-");
    writeWorkspaceFile(temp.root, "package.json", JSON.stringify({ name: "bash-multi", scripts: { test: "node --test" } }));
    writeWorkspaceFile(temp.root, "src/shared.mjs", "export const shared = 1;\n");
    for (const name of ["a", "b"]) {
      writeWorkspaceFile(
        temp.root,
        `tests/${name}.test.mjs`,
        `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { shared } from "../src/shared.mjs";\ntest("${name} uses shared", () => { assert.equal(shared, 1); });\n`,
      );
    }
    const adapter = createNodeTestAdapter();
    const workspace = { id: "ws-bash-multifile", root: temp.root };
    unwrapStore(ensureTestMap(workspace, [adapter], { store: temp.store, envFingerprint: ENV_FP }), "map");
    const childEnv = { ...process.env };
    delete childEnv["NODE_TEST_CONTEXT"];
    const run = spawnSync(process.execPath, ["--test"], { cwd: temp.root, encoding: "utf8", env: childEnv });
    assert.equal(run.status, 0, run.stderr);
    const outcome = observeBashTestRun({
      store: temp.store,
      workspace,
      command: "node --test",
      output: run.stdout,
      outputComplete: true,
      exitCode: run.status,
      adapters: [adapter],
    });
    assert.equal(outcome.status, "recorded");
    if (outcome.status !== "recorded") return;
    assert.equal(outcome.complete, true);
    assert.equal(outcome.filtered, false);
    assert.equal(outcome.recordedTests, 2);
    const recent = unwrapStore(temp.store.listRecentResults({ workspaceId: workspace.id, limit: 10 }), "recent");
    const byFile = new Map(recent.map((row) => [row.file, row]));
    assert.equal(byFile.get("tests/a.test.mjs")?.outcome, "pass");
    assert.equal(byFile.get("tests/a.test.mjs")?.complete, true);
    assert.equal(byFile.get("tests/b.test.mjs")?.outcome, "pass");
    assert.equal(byFile.get("tests/b.test.mjs")?.complete, true);

    let runnerCalls = 0;
    const runner: CommandRunner = {
      async run() {
        runnerCalls += 1;
        return {
          exitCode: 1,
          signal: null,
          stdout: "",
          stderr: "runner should not have been spawned",
          durationMs: 1,
          timedOut: false,
          cancelled: false,
          truncated: false,
        };
      },
    };
    const hooked = await runAffectedAutoTests({
      store: temp.store,
      workspace,
      changedFiles: ["src/shared.mjs"],
      trigger: "edit",
      toolCallId: "recycle-multifile",
      adapters: [adapter],
      runner,
      timeoutMs: 5_000,
    });
    assert.equal(hooked.status, "completed", hooked.status === "unchanged" ? hooked.reason : "");
    if (hooked.status !== "completed") return;
    assert.equal(runnerCalls, 0);
    assert.equal(hooked.summary, `Transitive tests 2/2 PASSED (2 recycled), detail in ${hooked.detailRef}`);
  });

  it("does not seed recyclable PASSes for a complete multi-file node run with duplicate names", (t) => {
    const temp = createTestWorkspace(t, "autotest-bash-duplicate-");
    writeWorkspaceFile(temp.root, "package.json", JSON.stringify({ name: "bash-dup", scripts: { test: "node --test" } }));
    for (const file of ["a", "b"]) {
      writeWorkspaceFile(
        temp.root,
        `tests/${file}.test.mjs`,
        'import test from "node:test";\ntest("same name", () => {});\n',
      );
    }
    const adapter = createNodeTestAdapter();
    const workspace = { id: "ws-bash-duplicate", root: temp.root };
    unwrapStore(ensureTestMap(workspace, [adapter], { store: temp.store, envFingerprint: ENV_FP }), "map");
    const childEnv = { ...process.env };
    delete childEnv["NODE_TEST_CONTEXT"];
    const run = spawnSync(process.execPath, ["--test"], { cwd: temp.root, encoding: "utf8", env: childEnv });
    assert.equal(run.status, 0, run.stderr);
    const outcome = observeBashTestRun({
      store: temp.store,
      workspace,
      command: "node --test",
      output: run.stdout,
      outputComplete: true,
      exitCode: run.status,
      adapters: [adapter],
    });
    assert.equal(outcome.status, "recorded");
    if (outcome.status === "recorded") assert.equal(outcome.complete, false);
    const recent = unwrapStore(temp.store.listRecentResults({ workspaceId: workspace.id, limit: 20 }), "recent");
    assert.ok(recent.every((row) => !(row.complete === true && row.filtered === false && row.outcome === "pass")));
  });

  it("records nothing recyclable for incomplete, unparseable, no-tests, timeout or unknown commands", (t) => {
    const temp = createTestWorkspace(t, "autotest-bash-safety-");
    writeNodeFixture(temp.root);
    const adapter = createNodeTestAdapter();
    const workspace = { id: "ws-bash-safety", root: temp.root };
    unwrapStore(ensureTestMap(workspace, [adapter], { store: temp.store, envFingerprint: ENV_FP }), "map");

    const cases = [
      { command: "node --test", output: "not a report", outputComplete: true },
      { command: "node --test", output: nodeTap(temp.root, [{ file: "tests/math.test.mjs", name: "adds", ok: true }]), outputComplete: false },
      { command: "node --test", output: "TAP version 13\n1..0\n# tests 0\n# suites 0\n# pass 0\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n", outputComplete: true },
      { command: "node --test && echo done", output: nodeTap(temp.root, [{ file: "tests/math.test.mjs", name: "adds", ok: true }]), outputComplete: true },
      { command: "node --test > report.txt", output: nodeTap(temp.root, [{ file: "tests/math.test.mjs", name: "adds", ok: true }]), outputComplete: true },
    ];
    for (const entry of cases) {
      const outcome = observeBashTestRun({
        store: temp.store,
        workspace,
        command: entry.command,
        output: entry.output,
        outputComplete: entry.outputComplete,
        exitCode: 0,
        adapters: [adapter],
      });
      if (outcome.status === "recorded") {
        assert.equal(outcome.complete, false, entry.command);
      }
    }
    const recent = unwrapStore(temp.store.listRecentResults({ workspaceId: workspace.id, limit: 50 }), "recent");
    assert.ok(recent.every((row) => !(row.complete === true && row.filtered === false && row.outcome === "pass")));
  });

  it("blocks older passes when a filtered failure cannot be attributed to one of several file targets", (t) => {
    const temp = createTestWorkspace(t, "autotest-bash-unmapped-fail-");
    writeNodeFixture(temp.root);
    writeWorkspaceFile(
      temp.root,
      "tests/other.test.mjs",
      'import test from "node:test";\ntest("other", () => {});\n',
    );
    const adapter = createNodeTestAdapter();
    const workspace = { id: "ws-bash-unmapped", root: temp.root };
    unwrapStore(ensureTestMap(workspace, [adapter], { store: temp.store, envFingerprint: ENV_FP }), "map");
    const output = [
      "TAP version 13",
      "# Subtest: adds",
      "not ok 1 - adds",
      "  ---",
      "  duration_ms: 1.0",
      "  type: 'test'",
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
    const outcome = observeBashTestRun({
      store: temp.store,
      workspace,
      command: "node --test tests/math.test.mjs",
      output,
      outputComplete: true,
      exitCode: 1,
      adapters: [adapter],
    });
    assert.equal(outcome.status, "recorded");
    if (outcome.status === "recorded") {
      assert.equal(outcome.complete, false);
      assert.equal(outcome.filtered, true);
    }
    const recent = unwrapStore(temp.store.listRecentResults({ workspaceId: workspace.id, limit: 20 }), "recent");
    const byFile = new Map(recent.map((row) => [row.file, row]));
    assert.equal(byFile.get("tests/math.test.mjs")?.outcome, "fail");
    assert.equal(byFile.get("tests/other.test.mjs")?.outcome, "fail");
    assert.ok(recent.every((row) => row.complete === false && row.filtered === true));
  });

  it("skips seeding PASS when the map is missing or incomplete", (t) => {
    const temp = createTestWorkspace(t, "autotest-bash-nomap-");
    writeNodeFixture(temp.root);
    const adapter = createNodeTestAdapter();
    const workspace = { id: "ws-bash-nomap", root: temp.root };
    const outcome = observeBashTestRun({
      store: temp.store,
      workspace,
      command: "node --test",
      output: nodeTap(temp.root, [{ file: "tests/math.test.mjs", name: "adds", ok: true }]),
      outputComplete: true,
      exitCode: 0,
      adapters: [adapter],
    });
    assert.equal(outcome.status, "recorded");
    if (outcome.status !== "recorded") return;
    assert.equal(outcome.complete, false);
    const recent = unwrapStore(temp.store.listRecentResults({ workspaceId: workspace.id }), "recent");
    assert.ok(recent.every((row) => row.complete === false));
  });
});
