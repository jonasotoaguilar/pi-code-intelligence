import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { CommandResult, CommandRunner } from "../../../contracts/ports.ts";
import { createNodeTestAdapter } from "../../../lib/autotest/adapters/node.ts";
import { observeBashTestRun } from "../../../lib/autotest/bash-observe.ts";
import { runAffectedAutoTests } from "../../../lib/autotest/execution.ts";
import { captureEnvFingerprint } from "../../../lib/autotest/fingerprints.ts";
import { ensureTestMap } from "../../../lib/autotest/graph/map.ts";
import { createTestWorkspace, unwrapStore, writeWorkspaceFile } from "./graph-support.ts";

const ENV_FP = captureEnvFingerprint();
const TEST_NAMES: Record<string, string> = {
  "tests/shared.test.mjs": "shared test",
  "tests/other.test.mjs": "other test",
};

function writeFixture(root: string): void {
  writeWorkspaceFile(root, "package.json", JSON.stringify({ name: "recycling-demo", scripts: { test: "node --test" } }));
  writeWorkspaceFile(root, "src/shared.mjs", "export const shared = 1;\n");
  writeWorkspaceFile(root, "src/other.mjs", "export const other = 1;\n");
  writeWorkspaceFile(
    root,
    "tests/shared.test.mjs",
    `import test from "node:test";
import assert from "node:assert/strict";
import { shared } from "../src/shared.mjs";
test("shared test", () => { assert.equal(shared, 1); });
`,
  );
  writeWorkspaceFile(
    root,
    "tests/other.test.mjs",
    `import test from "node:test";
import assert from "node:assert/strict";
import { other } from "../src/other.mjs";
test("other test", () => { assert.equal(other, 1); });
`,
  );
}

function tapFor(root: string, entries: Array<{ file: string; ok?: boolean }>): string {
  const lines = ["TAP version 13"];
  entries.forEach((entry, index) => {
    const name = TEST_NAMES[entry.file] ?? entry.file;
    const ok = entry.ok !== false;
    lines.push(`# Subtest: ${name}`);
    lines.push(`${ok ? "ok" : "not ok"} ${index + 1} - ${name}`);
    lines.push("  ---");
    lines.push("  duration_ms: 1.0");
    lines.push("  type: 'test'");
    lines.push(`  location: '${root}/${entry.file}:1:1'`);
    lines.push("  ...");
  });
  lines.push(`1..${entries.length}`);
  lines.push(`# tests ${entries.length}`);
  lines.push("# suites 0");
  lines.push(`# pass ${entries.filter((entry) => entry.ok !== false).length}`);
  lines.push(`# fail ${entries.filter((entry) => entry.ok === false).length}`);
  lines.push("# cancelled 0");
  lines.push("# skipped 0");
  lines.push("# todo 0");
  lines.push("");
  return lines.join("\n");
}

function recordingRunner(
  root: string,
  options: { failFiles?: readonly string[] } = {},
): { runner: CommandRunner; calls: string[][] } {
  const calls: string[][] = [];
  const failSet = new Set(options.failFiles ?? []);
  const runner: CommandRunner = {
    async run(command, request): Promise<CommandResult> {
      const all = [command, ...request.args];
      calls.push(all);
      const files = request.args.filter((arg) => arg.endsWith(".test.mjs")).sort();
      const entries = files.map((file) => ({ file, ok: !failSet.has(file) }));
      const failed = entries.some((entry) => !entry.ok);
      return {
        exitCode: failed ? 1 : 0,
        signal: null,
        stdout: tapFor(root, entries),
        stderr: "",
        durationMs: 1,
        timedOut: false,
        cancelled: false,
        truncated: false,
      };
    },
  };
  return { runner, calls };
}

function seedCompleteBashRun(
  temp: ReturnType<typeof createTestWorkspace>,
  workspace: { id: string; root: string },
  adapter: ReturnType<typeof createNodeTestAdapter>,
): void {
  const outcome = observeBashTestRun({
    store: temp.store,
    workspace,
    command: "node --test",
    output: tapFor(temp.root, [{ file: "tests/shared.test.mjs" }, { file: "tests/other.test.mjs" }]),
    outputComplete: true,
    exitCode: 0,
    adapters: [adapter],
  });
  assert.equal(outcome.status, "recorded");
  if (outcome.status === "recorded") assert.equal(outcome.complete, true);
}

describe("hook recycling from complete stored bash passes", () => {
  it("skips the runner when all selected tests are recyclable and records non-recyclable filtered outcomes", async (t) => {
    const temp = createTestWorkspace(t, "autotest-recycle-all-");
    writeFixture(temp.root);
    const adapter = createNodeTestAdapter();
    const workspace = { id: "ws-recycle-all", root: temp.root };
    unwrapStore(ensureTestMap(workspace, [adapter], { store: temp.store, envFingerprint: ENV_FP }), "map");
    seedCompleteBashRun(temp, workspace, adapter);

    const { runner, calls } = recordingRunner(temp.root);
    const outcome = await runAffectedAutoTests({
      store: temp.store,
      workspace,
      changedFiles: ["src/shared.mjs", "src/other.mjs"],
      trigger: "edit",
      toolCallId: "recycle-all",
      adapters: [adapter],
      runner,
      timeoutMs: 5_000,
    });
    assert.equal(outcome.status, "completed", outcome.status === "unchanged" ? outcome.reason : "");
    if (outcome.status !== "completed") return;
    assert.equal(calls.length, 0, "no runner spawn when every selected target is recyclable");
    assert.equal(outcome.passed, 2);
    assert.equal(outcome.total, 2);
    assert.equal(outcome.failed, 0);
    assert.equal(outcome.summary, `Transitive tests 2/2 PASSED (2 recycled), detail in ${outcome.detailRef}`);

    const detail = unwrapStore(temp.store.readRunDetail({ workspaceId: workspace.id, runId: outcome.runId }), "detail");
    assert.match(detail.output, /Recycled 2 PASS/);
    assert.equal(detail.complete, false);
    assert.equal(detail.filtered, true);

    const recent = unwrapStore(temp.store.listRecentResults({ workspaceId: workspace.id, limit: 10 }), "recent");
    const runRows = recent.filter((row) => row.runId === outcome.runId);
    assert.equal(runRows.length, 2);
    assert.ok(runRows.every((row) => row.complete === false && row.filtered === true && row.outcome === "pass"));

    // Recycled filtered runs do not seed a new recyclable pass.
    const second = await runAffectedAutoTests({
      store: temp.store,
      workspace,
      changedFiles: ["src/shared.mjs", "src/other.mjs"],
      trigger: "edit",
      toolCallId: "recycle-all-again",
      adapters: [adapter],
      runner,
      timeoutMs: 5_000,
    });
    assert.equal(second.status, "completed", second.status === "unchanged" ? second.reason : "");
    assert.ok(calls.length > 0, "the filtered recycled pass is not recyclable again");
  });

  it("executes only the non-recyclable remainder and merges recycled passes into the summary", async (t) => {
    const temp = createTestWorkspace(t, "autotest-recycle-remainder-");
    writeFixture(temp.root);
    const adapter = createNodeTestAdapter();
    const workspace = { id: "ws-recycle-remainder", root: temp.root };
    unwrapStore(ensureTestMap(workspace, [adapter], { store: temp.store, envFingerprint: ENV_FP }), "map");
    seedCompleteBashRun(temp, workspace, adapter);

    writeWorkspaceFile(temp.root, "src/other.mjs", "export const other = 2;\n");
    const { runner, calls } = recordingRunner(temp.root);
    const outcome = await runAffectedAutoTests({
      store: temp.store,
      workspace,
      changedFiles: ["src/shared.mjs", "src/other.mjs"],
      trigger: "edit",
      toolCallId: "recycle-remainder",
      adapters: [adapter],
      runner,
      timeoutMs: 5_000,
    });
    assert.equal(outcome.status, "completed", outcome.status === "unchanged" ? outcome.reason : "");
    if (outcome.status !== "completed") return;
    assert.equal(calls.length, 1, "runner executes only the changed target");
    const args = calls[0] ?? [];
    assert.ok(args.includes("tests/other.test.mjs"), JSON.stringify(args));
    assert.ok(!args.includes("tests/shared.test.mjs"), JSON.stringify(args));
    assert.equal(outcome.passed, 2);
    assert.equal(outcome.total, 2);
    assert.equal(outcome.failed, 0);
    assert.equal(outcome.summary, `Transitive tests 2/2 PASSED (1 recycled), detail in ${outcome.detailRef}`);

    const detail = unwrapStore(temp.store.readRunDetail({ workspaceId: workspace.id, runId: outcome.runId }), "detail");
    assert.match(detail.output, /TAP version 13/);
    assert.match(detail.output, /ok 1 - other test/);
    assert.match(detail.output, /Recycled 1 PASS/);
  });

  it("does not recycle after an edit changes the dependency digest, so all selected tests rerun", async (t) => {
    const temp = createTestWorkspace(t, "autotest-recycle-changed-");
    writeFixture(temp.root);
    const adapter = createNodeTestAdapter();
    const workspace = { id: "ws-recycle-changed", root: temp.root };
    unwrapStore(ensureTestMap(workspace, [adapter], { store: temp.store, envFingerprint: ENV_FP }), "map");
    seedCompleteBashRun(temp, workspace, adapter);

    writeWorkspaceFile(temp.root, "src/shared.mjs", "export const shared = 2;\n");
    const { runner, calls } = recordingRunner(temp.root);
    const outcome = await runAffectedAutoTests({
      store: temp.store,
      workspace,
      changedFiles: ["src/shared.mjs"],
      trigger: "edit",
      toolCallId: "recycle-changed",
      adapters: [adapter],
      runner,
      timeoutMs: 5_000,
    });
    assert.equal(outcome.status, "completed", outcome.status === "unchanged" ? outcome.reason : "");
    if (outcome.status !== "completed") return;
    assert.equal(calls.length, 1);
    assert.ok((calls[0] ?? []).includes("tests/shared.test.mjs"));
    assert.doesNotMatch(outcome.summary, /recycled/);
  });

  it("does not recycle when config or env fingerprints change", async (t) => {
    const temp = createTestWorkspace(t, "autotest-recycle-config-");
    writeFixture(temp.root);
    const adapter = createNodeTestAdapter();
    const workspace = { id: "ws-recycle-config", root: temp.root };
    unwrapStore(ensureTestMap(workspace, [adapter], { store: temp.store, envFingerprint: ENV_FP }), "map");
    seedCompleteBashRun(temp, workspace, adapter);

    const { runner, calls } = recordingRunner(temp.root);
    const envChanged = await runAffectedAutoTests({
      store: temp.store,
      workspace,
      changedFiles: ["src/shared.mjs"],
      trigger: "edit",
      toolCallId: "recycle-env",
      adapters: [adapter],
      runner,
      env: { CI: "1" },
      timeoutMs: 5_000,
    });
    assert.equal(envChanged.status, "completed", envChanged.status === "unchanged" ? envChanged.reason : "");
    if (envChanged.status === "completed") assert.doesNotMatch(envChanged.summary, /recycled/);
    assert.equal(calls.length, 1);

    writeFixture(temp.root);
    unwrapStore(ensureTestMap(workspace, [adapter], { store: temp.store, envFingerprint: ENV_FP }), "re-map");
    seedCompleteBashRun(temp, workspace, adapter);
    writeWorkspaceFile(temp.root, "package.json", JSON.stringify({ name: "recycling-demo", scripts: { test: "node --test" }, version: "1.0.1" }));
    const configChanged = await runAffectedAutoTests({
      store: temp.store,
      workspace,
      changedFiles: ["src/shared.mjs"],
      trigger: "edit",
      toolCallId: "recycle-config",
      adapters: [adapter],
      runner,
      timeoutMs: 5_000,
    });
    assert.equal(configChanged.status, "completed", configChanged.status === "unchanged" ? configChanged.reason : "");
    if (configChanged.status === "completed") assert.doesNotMatch(configChanged.summary, /recycled/);
  });

  it("does not recycle a target whose latest stored outcome is fail, skip or flaky", async (t) => {
    const temp = createTestWorkspace(t, "autotest-recycle-notpass-");
    writeFixture(temp.root);
    const adapter = createNodeTestAdapter();
    const workspace = { id: "ws-recycle-notpass", root: temp.root };
    unwrapStore(ensureTestMap(workspace, [adapter], { store: temp.store, envFingerprint: ENV_FP }), "map");
    seedCompleteBashRun(temp, workspace, adapter);

    observeBashTestRun({
      store: temp.store,
      workspace,
      command: "node --test tests/shared.test.mjs",
      output: tapFor(temp.root, [{ file: "tests/shared.test.mjs", ok: false }]),
      outputComplete: true,
      exitCode: 1,
      adapters: [adapter],
    });
    const { runner, calls } = recordingRunner(temp.root, { failFiles: ["tests/shared.test.mjs"] });
    const outcome = await runAffectedAutoTests({
      store: temp.store,
      workspace,
      changedFiles: ["src/shared.mjs", "src/other.mjs"],
      trigger: "edit",
      toolCallId: "recycle-notpass",
      adapters: [adapter],
      runner,
      timeoutMs: 5_000,
    });
    assert.equal(outcome.status, "completed", outcome.status === "unchanged" ? outcome.reason : "");
    if (outcome.status !== "completed") return;
    assert.equal(calls.length, 1);
    assert.ok((calls[0] ?? []).includes("tests/shared.test.mjs"));
    assert.ok(!(calls[0] ?? []).includes("tests/other.test.mjs"));
    assert.equal(outcome.failed, 1);
    assert.equal(outcome.passed, 1);
    assert.equal(outcome.total, 2);
    assert.equal(outcome.summary, `Transitive tests 1/2 FAILED (1 failed, 1 recycled), detail in ${outcome.detailRef}`);
  });
});
