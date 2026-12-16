import { accessSync, constants, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import type { CommandRunner } from "../../contracts/ports.ts";
import type { Adapter, ArgvPlan, ParsedTestRecord } from "../../lib/autotest/adapters/types.ts";
import { normalizeAdapterVariant } from "../../lib/autotest/bash-command.ts";
import { computeAdapterConfigFingerprint, runAffectedAutoTests } from "../../lib/autotest/execution.ts";
import { captureEnvFingerprint } from "../../lib/autotest/fingerprints.ts";
import { ensureTestMap, type TestMapBuildReport } from "../../lib/autotest/graph/map.ts";
import type { TestMapSnapshot } from "../../lib/autotest/graph/types.ts";
import { canonicalWorkspaceRoot } from "../../lib/autotest/paths.ts";
import { safeTestFileDigest } from "../../lib/autotest/result-mapping.ts";
import { selectTests, type SelectionResult } from "../../lib/autotest/selection.ts";
import {
  openAutotestStore,
  type AutotestStore,
  type RecyclablePlan,
  type StoreResult,
  type WorkspaceRef,
} from "../../lib/autotest/store.ts";
import { createCommandRunner } from "../../lib/providers/exec.ts";
import {
  BENCH_ROOT,
  FIXTURES_DIR,
  FIXTURE_REQUIRED_BINARIES,
  activeFixtureAdapter,
  applyPatch,
  createFixtureAdapters,
  createRecordingRunner,
  createSanitizedEnvironment,
  fixtureTestFiles,
  formatOracleMarkdown,
  isFailureOutcome,
  loadFixtureMatrix,
  loadMutationManifests,
  parsedRecordIsCoveredByTarget,
  readReportFile,
  runCompleteFixtureSuite,
  runSelectionPlans,
  type CaseReport,
  type CallRecord,
  type FixtureDescriptor,
  type MutationCase,
  type MutationManifest,
  type OracleMatrixReport,
  type OracleMetrics,
} from "./harness.ts";

export interface RunOracleMatrixOptions {
  readonly reportDir?: string;
  readonly fixtures?: readonly string[];
  readonly caseIds?: readonly string[];
}

function unwrapStore<T>(result: StoreResult<T>, label: string): T {
  if (result.status !== "found") {
    throw new Error(`${label}: ${result.status}: ${result.reason}`);
  }
  return result.value;
}

function expectedAdapterId(fixture: FixtureDescriptor): string {
  return fixture.id === "node" ? "node-test" : fixture.id;
}

function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort((left, right) => left.localeCompare(right));
}

function validateSelectionExpectations(
  testCase: MutationCase,
  selection: SelectionResult,
  violations: string[],
): void {
  const actualMode = selection.wholeSuite ? "wholeSuite" : "filtered";
  if (actualMode !== testCase.expected.selectionMode) {
    violations.push(
      `selection expected ${testCase.expected.selectionMode} but got ${actualMode} (wholeSuite=${String(selection.wholeSuite)}, filtered=${String(selection.filtered)})`,
    );
  }
  if (selection.wholeSuite && selection.filtered) {
    violations.push("selection cannot be both wholeSuite and filtered");
  }
  if (testCase.expected.selectedFiles !== undefined) {
    const actual = sortedUnique(selection.targets.map((target) => target.file));
    const expected = sortedUnique(testCase.expected.selectedFiles);
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      violations.push(`selected files expected ${JSON.stringify(expected)} but got ${JSON.stringify(actual)}`);
    }
  }
  const reasonCodes = new Set(selection.reasons.map((reason) => reason.code));
  for (const expectedCode of testCase.expected.reasonCodes ?? []) {
    if (!reasonCodes.has(expectedCode)) {
      violations.push(`missing selection reason ${expectedCode} (got ${[...reasonCodes].sort().join(",") || "none"})`);
    }
  }
  const gapCodes = new Set(selection.gaps.map((gap) => gap.code));
  for (const expectedCode of testCase.expected.gapCodes ?? []) {
    if (!gapCodes.has(expectedCode)) {
      violations.push(`missing selection gap ${expectedCode} (got ${[...gapCodes].sort().join(",") || "none"})`);
    }
  }
}

function validateOracleExpectations(testCase: MutationCase, oracleTests: readonly ParsedTestRecord[], violations: string[]): void {
  const actualFailing = sortedUnique(
    oracleTests.filter((test) => isFailureOutcome(test.outcome)).map((test) => test.name),
  );
  const expectedFailing = sortedUnique(testCase.expected.oracleFailing);
  if (JSON.stringify(actualFailing) !== JSON.stringify(expectedFailing)) {
    violations.push(
      `oracle failing tests expected ${JSON.stringify(expectedFailing)} but got ${JSON.stringify(actualFailing)}`,
    );
  }
}

function escapedFailureNames(
  oracleTests: readonly ParsedTestRecord[],
  selection: SelectionResult,
  executedTests: readonly ParsedTestRecord[],
): string[] {
  const failing = oracleTests.filter((test) => isFailureOutcome(test.outcome));
  const escaped: string[] = [];
  for (const oracleTest of failing) {
    const selected = selection.targets.some((target) => parsedRecordIsCoveredByTarget(target, oracleTest));
    const executedAndFailed = executedTests.some(
      (test) => test.name === oracleTest.name && isFailureOutcome(test.outcome),
    );
    if (!selected || !executedAndFailed) escaped.push(oracleTest.name);
  }
  return sortedUnique(escaped);
}

function validateSelectedReports(
  executions: readonly {
    readonly adapterId: string;
    readonly parsed: {
      readonly recognized: boolean;
      readonly complete: boolean;
      readonly errors: readonly string[];
      readonly unmatchedFilters: readonly string[];
    };
  }[],
  violations: string[],
): void {
  for (const execution of executions) {
    if (!execution.parsed.recognized) {
      violations.push(`selected report was not recognized: ${execution.parsed.errors[0] ?? "unknown error"}`);
    } else if (!execution.parsed.complete || execution.parsed.errors.length > 0) {
      violations.push(`selected report was incomplete: ${execution.parsed.errors[0] ?? "parse gap"}`);
    } else if (execution.adapterId === "node-test" && execution.parsed.unmatchedFilters.length > 0) {
      violations.push(`selected report has unmatched filters: ${execution.parsed.unmatchedFilters.join(", ")}`);
    }
  }
}

function planVariant(adapter: Adapter, plan: ArgvPlan): string {
  return normalizeAdapterVariant(adapter.id, [plan.command, ...plan.args]) ?? plan.command;
}

function selectedCount(oracleTests: readonly ParsedTestRecord[], selection: SelectionResult): number {
  return oracleTests.filter((test) =>
    selection.targets.some((target) => parsedRecordIsCoveredByTarget(target, test)),
  ).length;
}

function buildCaseReport(input: {
  readonly fixture: FixtureDescriptor;
  readonly testCase: MutationCase;
  readonly selection: SelectionResult;
  readonly oracleTests: readonly ParsedTestRecord[];
  readonly executedTests: readonly ParsedTestRecord[];
  readonly escapedTestNames: readonly string[];
  readonly recycleHits: number;
  readonly recycleMisses: number;
  readonly selectionLatencyMs: number;
  readonly violations: readonly string[];
}): CaseReport {
  const { fixture, testCase, selection, oracleTests, executedTests, escapedTestNames, violations } = input;
  const selectedFiles = sortedUnique(selection.targets.map((target) => target.file));
  const selectedTests = selectedCount(oracleTests, selection);
  const oracleFailingTests = sortedUnique(
    oracleTests.filter((test) => isFailureOutcome(test.outcome)).map((test) => test.name),
  );
  const testsSaved = Math.max(0, oracleTests.length - executedTests.length);
  const overSelection = Math.max(0, selectedTests - oracleFailingTests.length);
  const selectionMode = selection.wholeSuite ? "wholeSuite" : "filtered";
  const status: "pass" | "fail" = violations.length === 0 && escapedTestNames.length === 0 ? "pass" : "fail";
  return {
    id: testCase.id,
    fixture: fixture.id,
    framework: fixture.framework,
    language: fixture.language,
    category: testCase.category,
    description: testCase.description,
    changedFiles: [...testCase.changedFiles].sort((left, right) => left.localeCompare(right)),
    expectedSelectionMode: testCase.expected.selectionMode,
    selectionMode,
    wholeSuite: selection.wholeSuite,
    filtered: selection.filtered,
    selectedFiles,
    reasonCodes: sortedUnique(selection.reasons.map((reason) => reason.code)),
    gapCodes: sortedUnique(selection.gaps.map((gap) => gap.code)),
    oracleTests: sortedUnique(oracleTests.map((test) => test.name)),
    oracleFailingTests,
    oracleTestCount: oracleTests.length,
    selectedTests,
    executedTests: executedTests.length,
    testsSaved,
    overSelection,
    selectionLatencyMs: input.selectionLatencyMs,
    escapedFailures: escapedTestNames.length,
    escapedTestNames,
    recycleHits: input.recycleHits,
    recycleMisses: input.recycleMisses,
    status,
    violations: [...violations],
  };
}

function failedCaseReport(fixture: FixtureDescriptor, testCase: MutationCase, message: string): CaseReport {
  return {
    id: testCase.id,
    fixture: fixture.id,
    framework: fixture.framework,
    language: fixture.language,
    category: testCase.category,
    description: testCase.description,
    changedFiles: [...testCase.changedFiles].sort((left, right) => left.localeCompare(right)),
    expectedSelectionMode: testCase.expected.selectionMode,
    selectionMode: testCase.expected.selectionMode,
    wholeSuite: testCase.expected.selectionMode === "wholeSuite",
    filtered: testCase.expected.selectionMode === "filtered",
    selectedFiles: [],
    reasonCodes: [],
    gapCodes: [],
    oracleTests: [],
    oracleFailingTests: [],
    oracleTestCount: 0,
    selectedTests: 0,
    executedTests: 0,
    testsSaved: 0,
    overSelection: 0,
    selectionLatencyMs: 0,
    escapedFailures: 0,
    escapedTestNames: [],
    recycleHits: 0,
    recycleMisses: 0,
    status: "fail",
    violations: [message],
  };
}

function compareChangedFiles(testCase: MutationCase, touched: readonly string[], violations: string[]): void {
  const expected = sortedUnique(testCase.changedFiles);
  const actual = sortedUnique(touched);
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    violations.push(`patch touched files expected ${JSON.stringify(expected)} but got ${JSON.stringify(actual)}`);
  }
}

function parseHookCalls(root: string, adapter: Adapter, calls: readonly CallRecord[]): ParsedTestRecord[] {
  const tests: ParsedTestRecord[] = [];
  for (const call of calls) {
    let reportText: string | undefined;
    for (const arg of call.args) {
      if (arg.startsWith("--junitxml=")) {
        reportText = readReportFile(root, arg.slice("--junitxml=".length));
      }
    }
    const parsed = adapter.parseReport({
      stdout: call.result.stdout,
      stderr: call.result.stderr,
      ...(reportText === undefined ? {} : { reportText }),
      workspaceRoot: root,
      timedOut: call.result.timedOut,
      exitCode: call.result.exitCode,
      durationMs: call.result.durationMs,
    });
    tests.push(...parsed.tests);
  }
  return tests;
}

function seedCompletePass(input: {
  readonly store: AutotestStore;
  readonly workspace: WorkspaceRef;
  readonly root: string;
  readonly adapter: Adapter;
  readonly envFingerprint: string;
  readonly configFingerprint: string;
}): number {
  const { store, workspace, root, adapter, envFingerprint, configFingerprint } = input;
  const snapshot = unwrapStore(store.readTestMapSnapshot({ workspaceId: workspace.id }), "snapshot for seed");
  const files = fixtureTestFiles(adapter, root);
  const fullPlan = adapter.argv({ root, files });
  const variant = planVariant(adapter, fullPlan);
  const timestamp = Date.now();
  const run = unwrapStore(
    store.recordRun({
      workspace,
      complete: true,
      filtered: false,
      hermetic: true,
      command: [fullPlan.command, ...fullPlan.args].join(" "),
      runnerFingerprintCommand: variant,
      runner: adapter.id,
      adapterVersion: adapter.version,
      filter: null,
      envFingerprint,
      configFingerprint,
      startedAt: timestamp,
      finishedAt: timestamp,
      exitCode: 0,
    }),
    "seed complete run",
  );
  const results = snapshot.tests.map((target) => {
    const safe = safeTestFileDigest(root, target.file);
    return {
      testId: target.testId,
      file: safe.path,
      name: target.name,
      ...(typeof target.symbol === "string" ? { symbol: target.symbol } : {}),
      kind: target.kind,
      outcome: "pass" as const,
      durationMs: 0,
      testFileDigest: safe.digest,
      dependencyDigest: target.dependencyDigest,
      dependencies: [...target.dependencies],
    };
  });
  unwrapStore(store.recordTestResults(run.runId, results), "seed complete results");
  return run.runId;
}

function queryRecyclable(
  input: {
    readonly store: AutotestStore;
    readonly workspace: WorkspaceRef;
    readonly root: string;
    readonly adapter: Adapter;
    readonly envFingerprint: string;
    readonly configFingerprint: string;
    readonly selection: SelectionResult;
    readonly snapshot: TestMapSnapshot;
  },
): RecyclablePlan {
  const { store, workspace, root, adapter, envFingerprint, configFingerprint, selection, snapshot } = input;
  const plan = selection.argvPlans[0];
  if (plan === undefined) {
    throw new Error(
      `selection has no argv plan for recycle query (status=${selection.status}, wholeSuite=${String(selection.wholeSuite)}, filtered=${String(selection.filtered)}, targets=${selection.targets.length}, reasons=${selection.reasons.map((reason) => reason.code).join(",") || "none"})`,
    );
  }
  const variant = planVariant(adapter, plan);
  const tests = selection.targets.map((target) => {
    const record = snapshot.tests.find(
      (candidate) =>
        candidate.testId === target.testId && candidate.file === target.file && candidate.name === target.name,
    );
    if (record === undefined) throw new Error(`selected target ${target.testId} is absent from the map snapshot`);
    const safe = safeTestFileDigest(root, target.file);
    return {
      testId: target.testId,
      file: safe.path,
      name: target.name,
      ...(typeof target.symbol === "string" ? { symbol: target.symbol } : {}),
      kind: target.kind,
      testFileDigest: safe.digest,
      dependencyDigest: record.dependencyDigest,
    };
  });
  return unwrapStore(
    store.queryRecyclablePlan({
      workspaceId: workspace.id,
      envFingerprint,
      configFingerprint,
      runner: { runner: adapter.id, adapterVersion: adapter.version, command: variant, filter: null },
      tests,
    }),
    "recycle plan query",
  );
}

function recordOutcomeRun(
  input: {
    readonly store: AutotestStore;
    readonly workspace: WorkspaceRef;
    readonly root: string;
    readonly adapter: Adapter;
    readonly envFingerprint: string;
    readonly configFingerprint: string;
    readonly selection: SelectionResult;
    readonly snapshot: TestMapSnapshot;
    readonly outcome: "fail" | "skip" | "flaky";
  },
): void {
  const { store, workspace, root, adapter, envFingerprint, configFingerprint, selection, snapshot, outcome } = input;
  const plan = selection.argvPlans[0];
  if (plan === undefined) throw new Error("selection has no argv plan for recorded outcome");
  const variant = planVariant(adapter, plan);
  const timestamp = Date.now();
  const run = unwrapStore(
    store.recordRun({
      workspace,
      complete: true,
      filtered: false,
      hermetic: true,
      command: `oracle-recorded-${outcome}`,
      runnerFingerprintCommand: variant,
      runner: adapter.id,
      adapterVersion: adapter.version,
      filter: null,
      envFingerprint,
      configFingerprint,
      startedAt: timestamp,
      finishedAt: timestamp,
      exitCode: 1,
    }),
    `record ${outcome} run`,
  );
  const results = selection.targets.map((target) => {
    const record = snapshot.tests.find(
      (candidate) => candidate.testId === target.testId && candidate.file === target.file && candidate.name === target.name,
    );
    if (record === undefined) throw new Error(`selected target ${target.testId} is absent from the map snapshot`);
    const safe = safeTestFileDigest(root, target.file);
    return {
      testId: target.testId,
      file: safe.path,
      name: target.name,
      ...(typeof target.symbol === "string" ? { symbol: target.symbol } : {}),
      kind: target.kind,
      outcome,
      durationMs: 0,
      testFileDigest: safe.digest,
      dependencyDigest: record.dependencyDigest,
      dependencies: [...record.dependencies],
    };
  });
  unwrapStore(store.recordTestResults(run.runId, results), `record ${outcome} results`);
}

interface CaseContext {
  readonly fixture: FixtureDescriptor;
  readonly testCase: MutationCase;
  readonly root: string;
  readonly store: AutotestStore;
  readonly workspace: WorkspaceRef;
  readonly adapter: Adapter;
  readonly runner: CommandRunner;
  readonly env: ReturnType<typeof createSanitizedEnvironment>;
  readonly envFingerprint: string;
  readonly configFingerprint: string;
}

async function executeRegularCase(context: CaseContext): Promise<CaseReport> {
  const { fixture, testCase, root, store, workspace, adapter, runner, envFingerprint } = context;
  const violations: string[] = [];
  const touched = applyPatch(root, testCase.patch);
  compareChangedFiles(testCase, touched, violations);

  const oracle = await runCompleteFixtureSuite(root, adapter, runner);
  if (oracle.tests.length === 0) violations.push("complete oracle suite reported no tests");
  const oracleNames = oracle.tests.map((test) => test.name);
  if (new Set(oracleNames).size !== oracleNames.length) {
    violations.push("fixture test names must be unique for name-based oracle comparison");
  }
  validateOracleExpectations(testCase, oracle.tests, violations);

  unwrapStore(
    ensureTestMap(workspace, [adapter], { store, envFingerprint }) as StoreResult<TestMapBuildReport>,
    "ensure test map",
  );
  const selection = selectTests(workspace, testCase.changedFiles, {
    store,
    adapters: [adapter],
    envFingerprint,
    timeoutMs: 500,
  });
  validateSelectionExpectations(testCase, selection, violations);
  const selectedRun = await runSelectionPlans(root, adapter, runner, selection.argvPlans);
  validateSelectedReports(selectedRun.executions, violations);
  const escaped = escapedFailureNames(oracle.tests, selection, selectedRun.tests);
  return buildCaseReport({
    fixture,
    testCase,
    selection,
    oracleTests: oracle.tests,
    executedTests: selectedRun.tests,
    escapedTestNames: escaped,
    recycleHits: 0,
    recycleMisses: 0,
    selectionLatencyMs: selection.durationMs,
    violations,
  });
}

async function executeRecycleCase(context: CaseContext): Promise<CaseReport> {
  const { fixture, testCase, root, store, workspace, adapter, runner, env, envFingerprint, configFingerprint } = context;
  const violations: string[] = [];
  let recycleHits = 0;
  let recycleMisses = 0;

  const initialOracle = await runCompleteFixtureSuite(root, adapter, runner);
  const initialFailing = initialOracle.tests.filter((test) => isFailureOutcome(test.outcome)).map((test) => test.name);
  if (initialFailing.length > 0) {
    violations.push(`fixture base oracle should pass before recycling seed, got failures ${initialFailing.join(",")}`);
  }
  unwrapStore(
    ensureTestMap(workspace, [adapter], { store, envFingerprint }) as StoreResult<TestMapBuildReport>,
    "ensure initial recycle map",
  );

  // 1. A complete unfiltered pass seeds recyclable PASS state.
  seedCompletePass({ store, workspace, root, adapter, envFingerprint, configFingerprint });
  const hitHook = createRecordingRunner(env.baseEnv);
  const hitOutcome = await runAffectedAutoTests({
    store,
    workspace,
    changedFiles: testCase.changedFiles,
    trigger: "edit",
    toolCallId: `oracle-${testCase.id}-seed-hit`,
    adapters: [adapter],
    runner: hitHook.runner,
    env: {},
    timeoutMs: 60_000,
  });
  if (hitOutcome.status !== "completed") {
    violations.push(`seeded recycle hook did not complete: ${hitOutcome.reason}`);
  } else {
    const recycled = hitOutcome.recycled ?? 0;
    recycleHits += recycled;
    if (recycled <= 0) violations.push("complete pass did not produce a recycled PASS for the selected target");
    if (!hitOutcome.summary.includes("recycled")) {
      violations.push(`recycle hit summary did not mention recycled targets: ${hitOutcome.summary}`);
    }
  }
  if (hitHook.calls.length !== 0) {
    violations.push(`recycle hit spawned the runner ${hitHook.calls.length} time(s) instead of recycling`);
  }

  // 2. Re-seed and change only a production dependency: recycle must be skipped and the red test reruns.
  seedCompletePass({ store, workspace, root, adapter, envFingerprint, configFingerprint });
  const touched = applyPatch(root, testCase.patch);
  compareChangedFiles(testCase, touched, violations);
  unwrapStore(
    ensureTestMap(workspace, [adapter], {
      store,
      changedFiles: [...testCase.changedFiles],
      envFingerprint,
    }) as StoreResult<TestMapBuildReport>,
    "incremental recycle map",
  );
  const mutatedOracle = await runCompleteFixtureSuite(root, adapter, runner);
  validateOracleExpectations(testCase, mutatedOracle.tests, violations);
  const selection = selectTests(workspace, testCase.changedFiles, {
    store,
    adapters: [adapter],
    envFingerprint,
    timeoutMs: 500,
  });
  validateSelectionExpectations(testCase, selection, violations);

  const snapshotBeforeHook = unwrapStore(store.readTestMapSnapshot({ workspaceId: workspace.id }), "snapshot before hook");
  const dependencyDecision = queryRecyclable({
    store,
    workspace,
    root,
    adapter,
    envFingerprint,
    configFingerprint,
    selection,
    snapshot: snapshotBeforeHook,
  });
  for (const entry of dependencyDecision.entries) {
    if (entry.recyclable) {
      violations.push(`changed dependency still offered recyclable PASS for ${entry.testId}`);
    } else {
      recycleMisses += 1;
      if (entry.reason !== "changed-dependencies" && entry.reason !== "changed-test-file") {
        violations.push(`changed dependency recycle reason expected changed-dependencies got ${entry.reason}`);
      }
    }
  }

  const dependencyHook = createRecordingRunner(env.baseEnv);
  const dependencyOutcome = await runAffectedAutoTests({
    store,
    workspace,
    changedFiles: testCase.changedFiles,
    trigger: "edit",
    toolCallId: `oracle-${testCase.id}-dependency-red`,
    adapters: [adapter],
    runner: dependencyHook.runner,
    env: {},
    timeoutMs: 60_000,
  });
  if (dependencyOutcome.status !== "completed") {
    violations.push(`dependency-changed hook did not complete: ${dependencyOutcome.reason}`);
  } else {
    if ((dependencyOutcome.failed ?? 0) <= 0) violations.push("dependency-changed hook did not report the red test");
    if (!dependencyOutcome.summary.includes("FAILED")) {
      violations.push(`dependency-changed summary did not report FAILED: ${dependencyOutcome.summary}`);
    }
    if (dependencyOutcome.summary.includes("recycled")) {
      violations.push(`dependency-changed summary mentioned recycled passes: ${dependencyOutcome.summary}`);
    }
  }
  if (dependencyHook.calls.length === 0) {
    violations.push("dependency-changed hook did not rerun the affected test");
  }
  const executedTests = parseHookCalls(root, adapter, dependencyHook.calls);
  const escaped = escapedFailureNames(mutatedOracle.tests, selection, executedTests);

  // 3. Recorded failure, skip and flaky outcomes must never recycle an older PASS.
  const snapshotAfterHook = unwrapStore(store.readTestMapSnapshot({ workspaceId: workspace.id }), "snapshot after hook");
  const failureDecision = queryRecyclable({
    store,
    workspace,
    root,
    adapter,
    envFingerprint,
    configFingerprint,
    selection,
    snapshot: snapshotAfterHook,
  });
  for (const entry of failureDecision.entries) {
    if (entry.recyclable) {
      violations.push(`recorded failure still offered recyclable PASS for ${entry.testId}`);
    } else {
      recycleMisses += 1;
      if (entry.reason !== "outcome-fail") violations.push(`recorded failure recycle reason expected outcome-fail got ${entry.reason}`);
    }
  }
  for (const outcome of ["skip", "flaky"] as const) {
    recordOutcomeRun({
      store,
      workspace,
      root,
      adapter,
      envFingerprint,
      configFingerprint,
      selection,
      snapshot: snapshotAfterHook,
      outcome,
    });
    const decision = queryRecyclable({
      store,
      workspace,
      root,
      adapter,
      envFingerprint,
      configFingerprint,
      selection,
      snapshot: snapshotAfterHook,
    });
    for (const entry of decision.entries) {
      if (entry.recyclable) {
        violations.push(`recorded ${outcome} still offered recyclable PASS for ${entry.testId}`);
      } else {
        recycleMisses += 1;
        if (entry.reason !== `outcome-${outcome}`) {
          violations.push(`recorded ${outcome} recycle reason expected outcome-${outcome} got ${entry.reason}`);
        }
      }
    }
  }

  return buildCaseReport({
    fixture,
    testCase,
    selection,
    oracleTests: mutatedOracle.tests,
    executedTests,
    escapedTestNames: escaped,
    recycleHits,
    recycleMisses,
    selectionLatencyMs: selection.durationMs,
    violations,
  });
}

async function executeCase(fixture: FixtureDescriptor, testCase: MutationCase): Promise<CaseReport> {
  const tempDir = mkdtempSync(join(tmpdir(), `autotest-oracle-${fixture.id}-${testCase.id.replace(/[^A-Za-z0-9_-]/g, "-")}-`));
  const root = join(tempDir, "workspace");
  cpSync(join(FIXTURES_DIR, fixture.id), root, { recursive: true });
  const canonicalRoot = canonicalWorkspaceRoot(root) ?? root;
  const opened = openAutotestStore({ databasePath: join(tempDir, "autotest.db") });
  if (opened.status !== "opened") {
    rmSync(tempDir, { recursive: true, force: true });
    throw new Error(`store did not open: ${opened.reason}`);
  }
  const store = opened.store;
  try {
    const workspace: WorkspaceRef = { id: `oracle-${fixture.id}-${testCase.id}`, root: canonicalRoot };
    const env = createSanitizedEnvironment();
    const runner = createCommandRunner({ baseEnv: env.baseEnv });
    const adapters = createFixtureAdapters(env.pathEnv);
    const adapter = activeFixtureAdapter(canonicalRoot, adapters);
    if (adapter.id !== expectedAdapterId(fixture)) {
      throw new Error(`fixture ${fixture.id} expected adapter ${expectedAdapterId(fixture)} but detected ${adapter.id}`);
    }
    const envFingerprint = captureEnvFingerprint({ env: {} });
    const configFingerprint = computeAdapterConfigFingerprint(canonicalRoot, [adapter]);
    const context: CaseContext = {
      fixture,
      testCase,
      root: canonicalRoot,
      store,
      workspace,
      adapter,
      runner,
      env,
      envFingerprint,
      configFingerprint,
    };
    if (testCase.category === "recycle") return await executeRecycleCase(context);
    return await executeRegularCase(context);
  } finally {
    store.close();
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function computeMetrics(
  fixtures: readonly FixtureDescriptor[],
  cases: readonly CaseReport[],
): OracleMetrics {
  const totalCases = cases.length;
  const passedCases = cases.filter((entry) => entry.status === "pass").length;
  const totalOracleTests = cases.reduce((total, entry) => total + entry.oracleTestCount, 0);
  const totalOracleFailingTests = cases.reduce((total, entry) => total + entry.oracleFailingTests.length, 0);
  const totalSelectedTests = cases.reduce((total, entry) => total + entry.selectedTests, 0);
  const totalExecutedTests = cases.reduce((total, entry) => total + entry.executedTests, 0);
  const totalTestsSaved = cases.reduce((total, entry) => total + entry.testsSaved, 0);
  const totalOverSelection = cases.reduce((total, entry) => total + entry.overSelection, 0);
  const totalEscapedFailures = cases.reduce((total, entry) => total + entry.escapedFailures, 0);
  const latencies = cases.map((entry) => entry.selectionLatencyMs);
  const maxSelectionLatencyMs = latencies.length === 0 ? 0 : Math.max(...latencies);
  const avgSelectionLatencyMs =
    latencies.length === 0 ? 0 : latencies.reduce((total, value) => total + value, 0) / latencies.length;
  return {
    totalCases,
    passedCases,
    failedCases: totalCases - passedCases,
    totalOracleTests,
    totalOracleFailingTests,
    totalSelectedTests,
    totalExecutedTests,
    totalTestsSaved,
    totalOverSelection,
    totalEscapedFailures,
    maxSelectionLatencyMs,
    avgSelectionLatencyMs,
    recycleHits: cases.reduce((total, entry) => total + entry.recycleHits, 0),
    recycleMisses: cases.reduce((total, entry) => total + entry.recycleMisses, 0),
    frameworks: sortedUnique(fixtures.map((fixture) => fixture.framework)),
    languages: sortedUnique(fixtures.map((fixture) => fixture.language)),
  };
}

function binaryAvailable(name: string, pathEnv: string): boolean {
  for (const dir of pathEnv.split(":")) {
    if (dir.length === 0) continue;
    try {
      accessSync(join(dir, name), constants.X_OK);
      return true;
    } catch {
      // Keep searching PATH.
    }
  }
  return false;
}

export async function runOracleMatrix(options: RunOracleMatrixOptions = {}): Promise<OracleMatrixReport> {
  const allFixtures = loadFixtureMatrix();
  const manifests = loadMutationManifests();
  const fixtures = allFixtures.filter(
    (fixture) => options.fixtures === undefined || options.fixtures.includes(fixture.id),
  );
  const cases: CaseReport[] = [];
  const violations: string[] = [];
  const skippedFixtures: Array<{ fixture: string; reason: string }> = [];
  const environment = createSanitizedEnvironment();
  for (const fixture of fixtures) {
    const requiredBinary = FIXTURE_REQUIRED_BINARIES[fixture.id];
    if (requiredBinary !== undefined && !binaryAvailable(requiredBinary, environment.pathEnv)) {
      skippedFixtures.push({
        fixture: fixture.id,
        reason: `required binary ${requiredBinary} was not found on PATH`,
      });
      continue;
    }
    const manifest = manifests.find((entry) => entry.fixture === fixture.id) as MutationManifest | undefined;
    if (manifest === undefined) throw new Error(`missing manifest for ${fixture.id}`);
    for (const testCase of manifest.cases) {
      if (options.caseIds !== undefined && !options.caseIds.includes(testCase.id)) continue;
      try {
        const report = await executeCase(fixture, testCase);
        cases.push(report);
        if (report.status !== "pass") {
          violations.push(`${report.id}: ${report.violations.join("; ") || "escaped failures detected"}`);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const report = failedCaseReport(fixture, testCase, message);
        cases.push(report);
        violations.push(`${testCase.id}: ${message}`);
      }
    }
  }
  const executedFixtures = fixtures.filter((fixture) => cases.some((entry) => entry.fixture === fixture.id));
  const metrics = computeMetrics(executedFixtures.length > 0 ? executedFixtures : fixtures, cases);
  const report: OracleMatrixReport = {
    schemaVersion: 1,
    fixtures,
    cases,
    metrics,
    zeroEscapedFailures: metrics.totalEscapedFailures === 0 && violations.length === 0,
    violations,
    ...(skippedFixtures.length > 0 ? { skippedFixtures } : {}),
  };
  if (options.reportDir !== undefined) {
    mkdirSync(options.reportDir, { recursive: true });
    writeFileSync(join(options.reportDir, "oracle-matrix.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
    writeFileSync(join(options.reportDir, "oracle-matrix.md"), formatOracleMarkdown(report), "utf8");
  }
  return report;
}

async function main(): Promise<void> {
  const report = await runOracleMatrix({ reportDir: join(BENCH_ROOT, "reports") });
  process.stdout.write(`${formatOracleMarkdown(report)}\n`);
  if (!report.zeroEscapedFailures) process.exitCode = 1;
}

const invokedPath = process.argv[1];
if (invokedPath !== undefined && import.meta.url === pathToFileURL(resolve(invokedPath)).href) {
  await main();
}
