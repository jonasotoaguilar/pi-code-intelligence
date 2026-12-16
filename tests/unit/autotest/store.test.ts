import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import { computeEnvFingerprint, digestContent, digestFileSet } from "../../../lib/autotest/fingerprints.ts";
import {
  AUTOTEST_SCHEMA_VERSION,
  autotestDatabasePath,
  openAutotestStore,
  type AutotestStore,
  type OpenAutotestStoreResult,
  type RecordRunInput,
  type TestResultInput,
} from "../../../lib/autotest/store.ts";
import type { TestKind, TestOutcome } from "../../../lib/autotest/types.ts";

const NOW = 1_700_000_000_000;
const ENV = computeEnvFingerprint({
  platform: "linux",
  arch: "x64",
  nodeVersion: "22.23.3",
  env: { CI: "1", NODE_ENV: "test" },
});
const CONFIG = digestFileSet([{ path: "package.json", contentHash: digestContent("package") }]);
const DIGEST_A = digestContent("test-a-content");
const DIGEST_B = digestContent("test-b-content");
const DEP_A = digestFileSet([{ path: "src/a.ts", contentHash: digestContent("src-a") }]);
const DEP_B = digestFileSet([{ path: "src/b.ts", contentHash: digestContent("src-b") }]);

interface TempWorkspace {
  dir: string;
  root: string;
  store: AutotestStore;
  report: Extract<OpenAutotestStoreResult, { status: "opened" }>["report"];
}

function openTempStore(t: { after(fn: () => void): void }, prefix = "autotest-store-"): TempWorkspace {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const root = join(dir, "workspace");
  mkdirSync(root, { recursive: true });
  const agentDir = join(dir, "agent");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const opened = openAutotestStore({ agentDir, now: () => NOW });
  assert.equal(opened.status, "opened", opened.status === "unavailable" ? opened.detail : "");
  if (opened.status !== "opened") throw new Error("store did not open");
  t.after(() => opened.store.close());
  return { dir, root, store: opened.store, report: opened.report };
}

function runInput(workspace: { id: string; root: string }, overrides: Partial<RecordRunInput> = {}): RecordRunInput {
  return {
    workspace,
    complete: true,
    filtered: false,
    hermetic: true,
    command: "node --test",
    runner: "node-test",
    adapterVersion: "1.0.0",
    filter: null,
    envFingerprint: ENV,
    configFingerprint: CONFIG,
    startedAt: NOW,
    finishedAt: NOW + 10,
    exitCode: 0,
    ...overrides,
  };
}

function resultInput(overrides: Partial<TestResultInput> = {}): TestResultInput {
  return {
    testId: "node-test|tests/a.test.ts|adds",
    file: "tests/a.test.ts",
    name: "adds",
    symbol: "adds",
    kind: "unit",
    outcome: "pass",
    durationMs: 3,
    testFileDigest: DIGEST_A,
    dependencyDigest: DEP_A,
    ...overrides,
  };
}

function recordOne(
  store: AutotestStore,
  workspace: { id: string; root: string },
  result: TestResultInput,
  runOverrides: Partial<RecordRunInput> = {},
): number {
  const run = store.recordRun(runInput(workspace, runOverrides));
  assert.equal(run.status, "found", run.status === "found" ? "" : run.reason);
  if (run.status !== "found") throw new Error("run not recorded");
  const recorded = store.recordTestResults(run.value.runId, [result]);
  assert.equal(recorded.status, "found", recorded.status === "found" ? "" : recorded.reason);
  return run.value.runId;
}

function queryOne(
  store: AutotestStore,
  workspaceId: string,
  testId: string,
  overrides: {
    file?: string;
    name?: string;
    kind?: TestKind;
    testFileDigest?: string;
    dependencyDigest?: string;
    envFingerprint?: string;
    configFingerprint?: string;
    runner?: string;
    adapterVersion?: string;
    command?: string;
    filter?: string | null;
  } = {},
) {
  const result = store.queryRecyclablePlan({
    workspaceId,
    envFingerprint: overrides.envFingerprint ?? ENV,
    configFingerprint: overrides.configFingerprint ?? CONFIG,
    runner: {
      runner: overrides.runner ?? "node-test",
      adapterVersion: overrides.adapterVersion ?? "1.0.0",
      command: overrides.command ?? "node --test",
      filter: overrides.filter ?? null,
    },
    tests: [
      {
        testId,
        file: overrides.file ?? "tests/a.test.ts",
        name: overrides.name ?? "adds",
        symbol: "adds",
        kind: overrides.kind ?? "unit",
        testFileDigest: overrides.testFileDigest ?? DIGEST_A,
        dependencyDigest: overrides.dependencyDigest ?? DEP_A,
      },
    ],
  });
  if (result.status !== "found") throw new Error(`${result.status}: ${result.reason}`);
  return result.value.entries[0]!;
}

describe("autotest store path and schema", () => {
  it("resolves the injected agent directory to the WAL store path", () => {
    assert.equal(
      autotestDatabasePath("/agent"),
      join("/agent", "code-intelligence", "autotest", "autotest.db"),
    );
  });

  it("opens a WAL store with the versioned schema tables", (t) => {
    const temp = openTempStore(t);
    assert.equal(temp.report.databasePath, join(temp.dir, "agent", "code-intelligence", "autotest", "autotest.db"));
    assert.equal(temp.report.schemaVersion, AUTOTEST_SCHEMA_VERSION);
    assert.equal(temp.report.rebuilt, "none");
    assert.equal(temp.report.journalMode, "wal");

    // Inspect through a separate read after closing the store handle.
    const dbPath = temp.report.databasePath;
    temp.store.close();
    const db = new DatabaseSync(dbPath, { readOnly: true });
    t.after(() => db.close());
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all()
      .map((row) => String(row["name"]));
    assert.deepEqual(tables, [
      "config_fingerprints",
      "depset_fingerprints",
      "env_fingerprints",
      "input_fingerprints",
      "map_file_edges",
      "map_file_gaps",
      "map_files",
      "map_metadata",
      "map_test_dependencies",
      "map_tests",
      "run_details",
      "runs",
      "schema_meta",
      "test_results",
      "tests",
      "workspaces",
    ]);
    assert.deepEqual({ ...db.prepare("SELECT version FROM schema_meta").get() }, { version: AUTOTEST_SCHEMA_VERSION });
    const journal = db.prepare("PRAGMA journal_mode").get();
    assert.equal(String(Object.values(journal ?? {})[0]), "wal");
  });

  it("rebuilds after a schema-version mismatch without stale rows", (t) => {
    const temp = openTempStore(t);
    const workspace = { id: "ws-1", root: temp.root };
    recordOne(temp.store, workspace, resultInput());
    const dbPath = temp.report.databasePath;
    temp.store.close();

    const raw = new DatabaseSync(dbPath);
    raw.exec("PRAGMA user_version = 99");
    raw.close();

    const reopened = openAutotestStore({ agentDir: join(temp.dir, "agent") });
    assert.equal(reopened.status, "opened");
    if (reopened.status !== "opened") return;
    t.after(() => reopened.store.close());
    assert.equal(reopened.report.rebuilt, "schema-newer");
    assert.equal(reopened.report.schemaVersion, AUTOTEST_SCHEMA_VERSION);
    const recent = reopened.store.listRecentResults({ workspaceId: "ws-1" });
    assert.deepEqual(recent, { status: "found", value: [] });
  });

  it("rebuilds after a missing-table schema mismatch and becomes usable", (t) => {
    const temp = openTempStore(t);
    const dbPath = temp.report.databasePath;
    temp.store.close();

    const raw = new DatabaseSync(dbPath);
    raw.exec("DROP TABLE test_results");
    raw.close();

    const reopened = openAutotestStore({ agentDir: join(temp.dir, "agent") });
    assert.equal(reopened.status, "opened");
    if (reopened.status !== "opened") return;
    t.after(() => reopened.store.close());
    assert.equal(reopened.report.rebuilt, "schema-mismatch");
    const workspace = { id: "ws-1", root: temp.root };
    recordOne(reopened.store, workspace, resultInput());
    assert.equal(queryOne(reopened.store, "ws-1", "node-test|tests/a.test.ts|adds").recyclable, true);
  });

  it("rebuilds a corrupt database file and stays usable", (t) => {
    const temp = openTempStore(t);
    const dbPath = temp.report.databasePath;
    temp.store.close();
    writeFileSync(dbPath, "this is not a sqlite database file");

    const reopened = openAutotestStore({ agentDir: join(temp.dir, "agent") });
    assert.equal(reopened.status, "opened");
    if (reopened.status !== "opened") return;
    t.after(() => reopened.store.close());
    assert.equal(reopened.report.rebuilt, "corrupt");
    const workspace = { id: "ws-1", root: temp.root };
    recordOne(reopened.store, workspace, resultInput());
    assert.equal(reopened.store.listRecentResults({ workspaceId: "ws-1" }).status, "found");
  });
});

describe("autotest store record and query", () => {
  it("records runs/results and lists recent results newest first with workspace isolation", (t) => {
    const temp = openTempStore(t);
    const ws1 = { id: "ws-1", root: temp.root };

    const run1 = temp.store.recordRun(runInput(ws1, { startedAt: NOW, finishedAt: NOW + 5 }));
    assert.equal(run1.status, "found");
    if (run1.status !== "found") return;
    assert.equal(
      temp.store.recordTestResults(run1.value.runId, [
        resultInput({ testId: "t-1", name: "first", outcome: "pass" }),
        resultInput({ testId: "t-2", name: "second", outcome: "fail", durationMs: 7 }),
      ]).status,
      "found",
    );
    const run2 = temp.store.recordRun(runInput(ws1, { startedAt: NOW + 100, finishedAt: NOW + 105 }));
    assert.equal(run2.status, "found");
    if (run2.status !== "found") return;
    assert.equal(
      temp.store.recordTestResults(run2.value.runId, [resultInput({ testId: "t-1", name: "first", outcome: "pass" })]).status,
      "found",
    );

    const recent = temp.store.listRecentResults({ workspaceId: "ws-1", limit: 2 });
    assert.equal(recent.status, "found");
    if (recent.status !== "found") return;
    assert.deepEqual(
      recent.value.map((row) => ({ testId: row.testId, outcome: row.outcome, runId: row.runId })),
      [
        { testId: "t-1", outcome: "pass", runId: run2.value.runId },
        { testId: "t-2", outcome: "fail", runId: run1.value.runId },
      ],
    );
    assert.deepEqual(temp.store.listRecentResults({ workspaceId: "ws-2" }), { status: "found", value: [] });
    assert.equal(queryOne(temp.store, "ws-2", "t-1").recyclable, false);
    assert.equal(queryOne(temp.store, "ws-2", "t-1").reason, "no-record");
  });

  it("rejects a conflicting workspace root and invalid inputs", (t) => {
    const temp = openTempStore(t);
    const ws1 = { id: "ws-1", root: temp.root };
    recordOne(temp.store, ws1, resultInput());
    const otherRoot = join(temp.dir, "other");
    assert.equal(temp.store.recordRun(runInput({ id: "ws-1", root: otherRoot })).status, "conflict");
    assert.equal(temp.store.recordRun(runInput(ws1, { command: "" })).status, "invalid");
    assert.equal(temp.store.recordRun(runInput(ws1, { envFingerprint: "nope" })).status, "invalid");
    assert.equal(temp.store.recordRun(runInput(ws1, { filtered: true, filter: null })).status, "invalid");
    assert.equal(temp.store.recordRun(runInput(ws1, { finishedAt: NOW - 1 })).status, "invalid");
    assert.equal(temp.store.recordTestResults(999, [resultInput()]).status, "invalid");
    assert.equal(temp.store.recordTestResults(1, [resultInput({ outcome: "unknown" as TestOutcome })]).status, "invalid");
    assert.equal(temp.store.recordTestResults(1, [resultInput({ durationMs: -1 })]).status, "invalid");
  });

  it("rejects paths outside the workspace, escapes and symlink escapes", (t) => {
    const temp = openTempStore(t);
    const ws = { id: "ws-1", root: temp.root };
    writeFileSync(join(temp.dir, "foreign.test.ts"), "x");
    symlinkSync(temp.dir, join(temp.root, "linked"));

    const run = temp.store.recordRun(runInput(ws));
    assert.equal(run.status, "found");
    if (run.status !== "found") return;
    for (const file of [
      join(temp.dir, "foreign.test.ts"),
      "../foreign.test.ts",
      "linked/foreign.test.ts",
      "bad\u0000path.ts",
    ]) {
      const recorded = temp.store.recordTestResults(run.value.runId, [resultInput({ file })]);
      assert.equal(recorded.status, "invalid", file);
    }
  });

  it("parameterizes query inputs and rejects malformed digests/paths", (t) => {
    const temp = openTempStore(t);
    const ws = { id: "ws-1", root: temp.root };
    recordOne(temp.store, ws, resultInput());

    const badDigest = temp.store.queryRecyclablePlan({
      workspaceId: "ws-1",
      envFingerprint: "nope",
      configFingerprint: CONFIG,
      runner: { runner: "node-test", adapterVersion: "1.0.0", command: "node --test", filter: null },
      tests: [
        {
          testId: "t' OR '1'='1",
          file: "tests/a.test.ts",
          name: "adds",
          kind: "unit",
          testFileDigest: DIGEST_A,
          dependencyDigest: DEP_A,
        },
      ],
    });
    assert.equal(badDigest.status, "invalid");
    assert.equal(queryOne(temp.store, "ws-1", "t' OR '1'='1").reason, "no-record");
    const escaped = temp.store.queryRecyclablePlan({
      workspaceId: "ws-1",
      envFingerprint: ENV,
      configFingerprint: CONFIG,
      runner: { runner: "node-test", adapterVersion: "1.0.0", command: "node --test", filter: null },
      tests: [
        {
          testId: "t-1",
          file: "../escape.test.ts",
          name: "adds",
          kind: "unit",
          testFileDigest: DIGEST_A,
          dependencyDigest: DEP_A,
        },
      ],
    });
    assert.equal(escaped.status, "invalid");
  });
});

describe("autotest recycle rules in the store", () => {
  it("recycles only a matching complete unfiltered hermetic PASS", (t) => {
    const temp = openTempStore(t);
    const ws = { id: "ws-1", root: temp.root };
    const testId = "node-test|tests/a.test.ts|adds";
    recordOne(temp.store, ws, resultInput({ testId }));
    assert.deepEqual(queryOne(temp.store, "ws-1", testId), {
      testId,
      file: "tests/a.test.ts",
      name: "adds",
      recyclable: true,
      reason: "recyclable",
    });

    const mutated: Array<{
      label: string;
      resultPatch: Partial<TestResultInput>;
      reason: string;
      runPatch?: Partial<RecordRunInput>;
    }> = [
      { label: "fail", resultPatch: { outcome: "fail" }, reason: "outcome-fail" },
      { label: "error", resultPatch: { outcome: "error" }, reason: "outcome-error" },
      { label: "skip", resultPatch: { outcome: "skip" }, reason: "outcome-skip" },
      { label: "flaky", resultPatch: { outcome: "flaky" }, reason: "outcome-flaky" },
      { label: "incomplete", resultPatch: {}, reason: "incomplete-run", runPatch: { complete: false } },
      { label: "filtered", resultPatch: {}, reason: "filtered-run", runPatch: { filtered: true, filter: "name:adds" } },
      { label: "non-hermetic", resultPatch: {}, reason: "non-hermetic", runPatch: { hermetic: false } },
    ];
    for (const { label, resultPatch, reason, runPatch } of mutated) {
      const id = `${testId}::${label}`;
      recordOne(temp.store, ws, resultInput({ testId: id, ...resultPatch }), runPatch ?? {});
      const entry = queryOne(temp.store, "ws-1", id, { name: "adds" });
      assert.equal(entry.recyclable, false, label);
      assert.equal(entry.reason, reason, label);
    }

    const queryMutations: Array<{
      label: string;
      queryPatch: Parameters<typeof queryOne>[3];
      reason: string;
    }> = [
      { label: "test-digest", queryPatch: { testFileDigest: digestContent("changed") }, reason: "changed-test-file" },
      { label: "dep-digest", queryPatch: { dependencyDigest: DEP_B }, reason: "changed-dependencies" },
      { label: "env", queryPatch: { envFingerprint: digestContent("changed-env") }, reason: "changed-env" },
      { label: "config", queryPatch: { configFingerprint: digestContent("changed-config") }, reason: "changed-config" },
      { label: "runner", queryPatch: { runner: "other-runner" }, reason: "changed-runner" },
      { label: "command", queryPatch: { command: "node --test --other" }, reason: "changed-runner" },
      { label: "adapter", queryPatch: { adapterVersion: "2.0.0" }, reason: "changed-runner" },
      { label: "filter", queryPatch: { filter: "only-a" }, reason: "changed-runner" },
    ];
    for (const { label, queryPatch, reason } of queryMutations) {
      const entry = queryOne(temp.store, "ws-1", testId, queryPatch);
      assert.equal(entry.recyclable, false, label);
      assert.equal(entry.reason, reason, label);
    }

    assert.equal(queryOne(temp.store, "ws-1", "new-test").reason, "no-record");
    assert.equal(queryOne(temp.store, "ws-1", testId, { file: "tests/moved.test.ts" }).reason, "changed-test-file");
  });

  it("keeps a test non-recyclable after a failure until a later complete pass", (t) => {
    const temp = openTempStore(t);
    const ws = { id: "ws-1", root: temp.root };
    const testId = "node-test|tests/a.test.ts|adds";

    recordOne(temp.store, ws, resultInput({ testId }));
    assert.equal(queryOne(temp.store, "ws-1", testId).recyclable, true);

    recordOne(temp.store, ws, resultInput({ testId, outcome: "fail" }));
    const afterFailure = queryOne(temp.store, "ws-1", testId);
    assert.equal(afterFailure.recyclable, false);
    assert.equal(afterFailure.reason, "outcome-fail");

    recordOne(temp.store, ws, resultInput({ testId }), { filtered: true, filter: "name:adds" });
    const afterFilteredPass = queryOne(temp.store, "ws-1", testId);
    assert.equal(afterFilteredPass.recyclable, false);
    assert.equal(afterFilteredPass.reason, "filtered-run");

    recordOne(temp.store, ws, resultInput({ testId }));
    assert.equal(queryOne(temp.store, "ws-1", testId).recyclable, true);
  });

  it("invalidates every selected test when the runner fingerprint changes", (t) => {
    const temp = openTempStore(t);
    const ws = { id: "ws-1", root: temp.root };
    const run = temp.store.recordRun(runInput(ws));
    assert.equal(run.status, "found");
    if (run.status !== "found") return;
    assert.equal(
      temp.store.recordTestResults(run.value.runId, [
        resultInput({ testId: "t-a", name: "a" }),
        resultInput({ testId: "t-b", name: "b" }),
      ]).status,
      "found",
    );
    const query = temp.store.queryRecyclablePlan({
      workspaceId: "ws-1",
      envFingerprint: ENV,
      configFingerprint: CONFIG,
      runner: { runner: "node-test", adapterVersion: "1.0.0", command: "node --test --test-reporter=tap", filter: null },
      tests: [
        { testId: "t-a", file: "tests/a.test.ts", name: "a", kind: "unit", testFileDigest: DIGEST_A, dependencyDigest: DEP_A },
        { testId: "t-b", file: "tests/a.test.ts", name: "b", kind: "unit", testFileDigest: DIGEST_B, dependencyDigest: DEP_A },
      ],
    });
    assert.equal(query.status, "found");
    if (query.status !== "found") return;
    assert.deepEqual(query.value.recyclableTestIds, []);
    assert.deepEqual(query.value.mustRunTestIds, ["t-a", "t-b"]);
    assert.deepEqual(
      query.value.entries.map((entry) => entry.reason),
      ["changed-runner", "changed-test-file"],
    );
  });
});

