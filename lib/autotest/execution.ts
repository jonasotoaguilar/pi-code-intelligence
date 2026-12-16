import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";

import type { CommandResult, CommandRunner } from "../../contracts/ports.ts";
import { testEvidenceRef } from "../../contracts/tools.ts";
import {
  createDefaultAdapters,
  type Adapter,
  type ArgvPlan,
  type ParsedReport,
  type ParsedTestRecord,
  type TestRef,
} from "./adapters/index.ts";
import { normalizeAdapterVariant } from "./bash-command.ts";
import {
  captureEnvFingerprint,
  digestFile,
  digestFileSet,
  type FileDigestEntry,
} from "./fingerprints.ts";
import { ensureTestMap, type TestMapBuildReport } from "./graph/map.ts";
import type { TestMapSnapshot } from "./graph/types.ts";
import { canonicalWorkspaceRoot, confineWorkspacePath } from "./paths.ts";
import { buildResultInputsForTargets, safeTestFileDigest, type ResultTarget } from "./result-mapping.ts";
import { buildTargetArgvPlans, selectTests, type SelectionTarget, type TargetArgvPlan } from "./selection.ts";
import type { AutotestStore, StoreResult, TestResultInput, WorkspaceRef } from "./store.ts";
import { createCommandRunner } from "../providers/exec.ts";
import { workspaceIdFor } from "../workspace/identity.ts";

/**
 * Hook-side execution of auto-tests (T4, S1/S3/S4/S7).
 *
 * Selection uses the precomputed map (never a CLI), the runner is invoked through an adapter
 * `argv` plan and the shared command runner (argv array, no shell, workspace cwd, sanitized env,
 * bounded time and output), and every run is recorded as a partial/filtered observation so it can
 * never seed a recyclable pass. Any incomplete evidence fails open: the caller leaves the host
 * result unchanged instead of printing a status it cannot prove.
 */

export const AUTOTEST_SELECTION_TIMEOUT_MS = 500;
export const AUTOTEST_MAP_TIMEOUT_MS = 5_000;
export const AUTOTEST_EXECUTION_TIMEOUT_MS = 30_000;
export const AUTOTEST_MAX_OUTPUT_BYTES = 1_048_576;
export const AUTOTEST_DETAIL_MAX_BYTES = 1_048_576;
export const AUTOTEST_RECYCLE_QUERY_BUDGET_MS = 100;

const DEADLINE_GRACE_MS = 50;

export type AutoTestTrigger = "edit" | "write";

export type AutoTestFailureReason =
  | "disabled"
  | "untrusted"
  | "store-unavailable"
  | "no-workspace"
  | "invalid-workspace"
  | "invalid-path"
  | "no-adapters"
  | "no-tests"
  | "selection-timeout"
  | "runner-failed"
  | "runner-cancelled"
  | "timeout"
  | "output-truncated"
  | "parse-unrecognized"
  | "parse-incomplete"
  | "build-failure"
  | "no-tests-reported"
  | "unmatched-filters"
  | "runner-exit-nonzero"
  | "store-write-failed"
  | "unexpected-error";

export interface AutoTestExecutionInput {
  readonly store: AutotestStore;
  readonly workspace: WorkspaceRef;
  readonly changedFiles: readonly string[];
  readonly trigger: AutoTestTrigger;
  readonly toolCallId: string;
  readonly signal?: AbortSignal;
  readonly adapters?: readonly Adapter[];
  readonly runner?: CommandRunner;
  readonly now?: () => number;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly selectionTimeoutMs?: number;
  readonly mapTimeoutMs?: number;
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
  readonly detailMaxBytes?: number;
  readonly ensureMap?: typeof ensureTestMap;
}

export type AutoTestExecutionOutcome =
  | {
      readonly status: "completed";
      readonly summary: string;
      readonly detailRef: string;
      readonly runId: number;
      readonly testChanged: boolean;
      readonly passed: number;
      readonly failed: number;
      readonly total: number;
      readonly recycled?: number;
    }
  | {
      readonly status: "unchanged";
      readonly reason: AutoTestFailureReason;
      readonly runId?: number;
      readonly detail?: string;
    };

export interface AutoTestSummaryInput {
  readonly testChanged: boolean;
  readonly passed: number;
  readonly total: number;
  readonly failed: number;
  readonly ref: string;
  readonly recycled?: number;
}

export function formatAutoTestSummary(input: AutoTestSummaryInput): string {
  const prefix = input.testChanged ? "Test changed" : "Transitive tests";
  const counts = `${String(input.passed)}/${String(input.total)}`;
  const recycled = input.recycled !== undefined && input.recycled > 0 ? `, ${String(input.recycled)} recycled` : "";
  if (input.failed > 0) {
    return `${prefix} ${counts} FAILED (${String(input.failed)} failed${recycled}), detail in ${input.ref}`;
  }
  const suffix = input.recycled !== undefined && input.recycled > 0 ? ` (${String(input.recycled)} recycled)` : "";
  return `${prefix} ${counts} PASSED${suffix}, detail in ${input.ref}`;
}

function truncateUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  let bytes = 0;
  let out = "";
  for (const character of text) {
    const cost = Buffer.byteLength(character, "utf8");
    if (bytes + cost > maxBytes) break;
    out += character;
    bytes += cost;
  }
  return out;
}

const DETAIL_TRUNCATION_MARKER = "\n[... detail truncated ...]";

/** Bounds stored detail by safe UTF-8 truncation; a cut is always marked. */
export function boundDetailText(
  text: string,
  maxBytes: number,
): { readonly text: string; readonly truncated: boolean } {
  const limit = Math.max(0, Math.floor(maxBytes));
  if (Buffer.byteLength(text, "utf8") <= limit) {
    return { text, truncated: false };
  }
  const markerBytes = Buffer.byteLength(DETAIL_TRUNCATION_MARKER, "utf8");
  if (limit <= markerBytes) {
    return { text: truncateUtf8(DETAIL_TRUNCATION_MARKER.trimStart(), limit), truncated: true };
  }
  return { text: `${truncateUtf8(text, limit - markerBytes)}${DETAIL_TRUNCATION_MARKER}`, truncated: true };
}

export function combineRunOutput(stdout: string, stderr: string): string {
  if (stderr.length === 0) return stdout;
  if (stdout.length === 0) return stderr;
  return `${stdout}${stdout.endsWith("\n") ? "" : "\n"}--- stderr ---\n${stderr}`;
}

export function workspaceForCwd(cwd: string | undefined): WorkspaceRef | undefined {
  if (typeof cwd !== "string" || cwd.length === 0 || !isAbsolute(cwd)) return undefined;
  const root = canonicalWorkspaceRoot(cwd);
  if (root === undefined) return undefined;
  return { id: workspaceIdFor(root), root };
}

export function activeTestAdapters(root: string, adapters: readonly Adapter[]): Adapter[] {
  const active: Adapter[] = [];
  for (const adapter of adapters) {
    try {
      if (adapter.detect({ root }).status === "available") active.push(adapter);
    } catch {
      // Detection failures make the adapter unavailable; execution fails open without one.
    }
  }
  return active.sort((left, right) => left.id.localeCompare(right.id) || left.version.localeCompare(right.version));
}

function enumerateRefs(root: string, adapters: readonly Adapter[]): TestRef[] {
  const refs: TestRef[] = [];
  for (const adapter of adapters) {
    try {
      refs.push(...adapter.enumerate({ root }).tests);
    } catch {
      // An unreadable inventory makes the file-level test-changed check conservative.
    }
  }
  const unique = new Map<string, TestRef>();
  for (const ref of refs) {
    if (!unique.has(ref.id)) unique.set(ref.id, ref);
  }
  return [...unique.values()].sort(
    (left, right) =>
      left.adapter.localeCompare(right.adapter) ||
      left.file.localeCompare(right.file) ||
      left.name.localeCompare(right.name) ||
      left.id.localeCompare(right.id),
  );
}

function toSelectionTarget(ref: TestRef): SelectionTarget {
  return {
    testId: ref.id,
    id: ref.id,
    adapterId: ref.adapter,
    adapter: ref.adapter,
    file: ref.file,
    name: ref.name,
    ...(ref.symbol === undefined ? {} : { symbol: ref.symbol }),
    kind: ref.kind,
    granularity: ref.granularity,
  };
}

export function computeAdapterConfigFingerprint(root: string, adapters: readonly Adapter[]): string {
  const entries = new Map<string, string>();
  for (const adapter of adapters) {
    let inputs: readonly { readonly path: string; readonly role: string }[] = [];
    try {
      inputs = adapter.fingerprintInputs({ root });
    } catch {
      inputs = [];
    }
    for (const input of inputs) {
      const confined = confineWorkspacePath(root, input.path);
      if (confined.status !== "accepted" || entries.has(confined.relativePath)) continue;
      try {
        entries.set(confined.relativePath, digestFile(confined.absolutePath));
      } catch {
        // A missing config input is simply not in the fingerprint.
      }
    }
  }
  const files: FileDigestEntry[] = [...entries.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([path, contentHash]) => ({ path, contentHash }));
  try {
    return digestFileSet(files);
  } catch {
    return digestFileSet([]);
  }
}

function describeCommand(plan: ArgvPlan): string {
  return [plan.command, ...plan.args].join(" ");
}

function countOutcomes(tests: readonly ParsedTestRecord[]): { passed: number; failed: number; total: number } {
  let passed = 0;
  let failed = 0;
  for (const test of tests) {
    if (test.outcome === "pass") passed += 1;
    else if (test.outcome === "fail" || test.outcome === "error" || test.outcome === "flaky") failed += 1;
  }
  return { passed, failed, total: tests.length };
}

function classifyPlanFailure(
  result: CommandResult,
  parsed: ParsedReport | undefined,
  signalAborted: boolean,
): AutoTestFailureReason | undefined {
  if (result.cancelled || signalAborted) return "runner-cancelled";
  if (result.timedOut) return "timeout";
  if (result.spawnErrorCode !== undefined || result.exitCode === null) return "runner-failed";
  if (result.truncated) return "output-truncated";
  if (parsed === undefined) return "parse-incomplete";
  if (parsed.timedOut) return "timeout";
  if (!parsed.recognized) return "parse-unrecognized";
  if (!parsed.complete || parsed.completeness !== "complete" || parsed.errors.length > 0) return "parse-incomplete";
  if (parsed.buildFailures.length > 0) return "build-failure";
  if (parsed.noTests || parsed.tests.length === 0) return "no-tests-reported";
  if (parsed.unmatchedFilters.length > 0) return "unmatched-filters";
  const counts = countOutcomes(parsed.tests);
  if (counts.failed === 0 && result.exitCode !== 0) return "runner-exit-nonzero";
  return undefined;
}

type RaceOutcome =
  | { readonly kind: "result"; readonly result: CommandResult }
  | { readonly kind: "error"; readonly error: unknown }
  | { readonly kind: "deadline" };

async function raceRunner(
  runner: CommandRunner,
  plan: ArgvPlan,
  request: {
    readonly cwd: string;
    readonly timeoutMs: number;
    readonly signal: AbortSignal;
    readonly maxOutputBytes: number;
  },
  deadlineAt: number,
  now: () => number,
): Promise<RaceOutcome> {
  const controllerSignal = request.signal;
  const runPromise = Promise.resolve()
    .then(() =>
      runner.run(plan.command, {
        args: [...plan.args],
        cwd: request.cwd,
        timeoutMs: request.timeoutMs,
        signal: controllerSignal,
        maxOutputBytes: request.maxOutputBytes,
      }),
    )
    .then(
      (result): RaceOutcome => ({ kind: "result", result }),
      (error): RaceOutcome => ({ kind: "error", error }),
    );
  const remaining = Math.max(1, deadlineAt - now());
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadlinePromise = new Promise<RaceOutcome>((resolve) => {
    timer = setTimeout(() => resolve({ kind: "deadline" }), remaining + DEADLINE_GRACE_MS);
  });
  const winner = await Promise.race([runPromise, deadlinePromise]);
  if (timer !== undefined) clearTimeout(timer);
  return winner;
}

interface Observation {
  readonly plan: TargetArgvPlan;
  readonly result?: CommandResult;
  readonly parsed?: ParsedReport;
  readonly output: string;
  readonly truncated: boolean;
}

function readReportFile(root: string, reportFile: string | undefined): string | undefined {
  if (reportFile === undefined) return undefined;
  const confined = confineWorkspacePath(root, reportFile);
  if (confined.status !== "accepted") return undefined;
  try {
    return readFileSync(confined.absolutePath, "utf8");
  } catch {
    return undefined;
  }
}

export async function runAffectedAutoTests(input: AutoTestExecutionInput): Promise<AutoTestExecutionOutcome> {
  const now = input.now ?? (() => Date.now());
  const startedAt = Math.trunc(now());
  const timeoutMs = input.timeoutMs ?? AUTOTEST_EXECUTION_TIMEOUT_MS;
  const deadlineAt = startedAt + Math.max(1, timeoutMs);
  const adapters = input.adapters ?? createDefaultAdapters();
  const runner = input.runner ?? createCommandRunner();
  const selectionTimeoutMs = input.selectionTimeoutMs ?? AUTOTEST_SELECTION_TIMEOUT_MS;
  const mapTimeoutMs = input.mapTimeoutMs ?? AUTOTEST_MAP_TIMEOUT_MS;
  const maxOutputBytes = input.maxOutputBytes ?? AUTOTEST_MAX_OUTPUT_BYTES;
  const detailMaxBytes = input.detailMaxBytes ?? AUTOTEST_DETAIL_MAX_BYTES;
  const ensureMap = input.ensureMap ?? ensureTestMap;
  const signalAborted = (): boolean => input.signal?.aborted === true;

  try {
    if (
      typeof input.workspace !== "object" ||
      input.workspace === null ||
      typeof input.workspace.id !== "string" ||
      input.workspace.id.length === 0 ||
      typeof input.workspace.root !== "string" ||
      input.workspace.root.length === 0
    ) {
      return { status: "unchanged", reason: "invalid-workspace" };
    }
    const canonicalRoot = canonicalWorkspaceRoot(input.workspace.root);
    if (canonicalRoot === undefined) return { status: "unchanged", reason: "invalid-workspace" };
    const workspace: WorkspaceRef = { id: input.workspace.id, root: canonicalRoot };

    const normalizedChanged: string[] = [];
    for (const file of input.changedFiles) {
      const confined = confineWorkspacePath(canonicalRoot, file);
      if (confined.status === "accepted") normalizedChanged.push(confined.relativePath);
    }
    const changed = [...new Set(normalizedChanged)].sort((left, right) => left.localeCompare(right));
    if (changed.length === 0) return { status: "unchanged", reason: "invalid-path" };
    if (signalAborted()) return { status: "unchanged", reason: "runner-cancelled" };

    const active = activeTestAdapters(canonicalRoot, adapters);
    if (active.length === 0) return { status: "unchanged", reason: "no-adapters" };

    const refs = enumerateRefs(canonicalRoot, active);
    const testFiles = new Set(refs.map((ref) => ref.file));
    const testChanged = changed.every((file) => testFiles.has(file));
    const envFingerprint = captureEnvFingerprint(input.env === undefined ? {} : { env: input.env });
    const configFingerprint = computeAdapterConfigFingerprint(canonicalRoot, active);

    let targets: SelectionTarget[];
    let filtered: boolean;
    let filterMode: string;
    let recycleEligible = false;

    if (testChanged) {
      const changedSet = new Set(changed);
      targets = refs.filter((ref) => changedSet.has(ref.file)).map(toSelectionTarget);
      filtered = true;
      filterMode = "test-changed";
      if (targets.length === 0) return { status: "unchanged", reason: "no-tests" };
    } else {
      const remainingForMap = deadlineAt - now();
      if (remainingForMap <= 0) return { status: "unchanged", reason: "selection-timeout" };
      try {
        const mapResult: StoreResult<TestMapBuildReport> = ensureMap(workspace, active, {
          store: input.store,
          changedFiles: changed,
          envFingerprint,
          now,
          timeoutMs: Math.max(1, Math.min(mapTimeoutMs, remainingForMap)),
        });
        void mapResult;
      } catch {
        // A failed map build falls through to selection, which widens conservatively.
      }
      const remainingForSelection = deadlineAt - now();
      if (remainingForSelection <= 0) return { status: "unchanged", reason: "selection-timeout" };
      const selection = selectTests(workspace, changed, {
        store: input.store,
        adapters: active,
        envFingerprint,
        now,
        timeoutMs: Math.max(1, Math.min(selectionTimeoutMs, remainingForSelection)),
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      });
      if (selection.status === "unavailable") return { status: "unchanged", reason: "no-adapters" };
      if (selection.targets.length === 0) return { status: "unchanged", reason: "no-tests" };
      targets = [...selection.targets];
      filtered = selection.filtered;
      filterMode = selection.wholeSuite ? "whole-suite" : "selected";
      recycleEligible =
        selection.status === "selected" &&
        selection.wholeSuite === false &&
        selection.filtered === true &&
        selection.completeness === "complete" &&
        selection.truncated === false &&
        selection.gaps.length === 0 &&
        selection.reasons.length === 0;
    }

    const initialPlans = buildTargetArgvPlans(canonicalRoot, targets, active);
    if (initialPlans.length === 0) return { status: "unchanged", reason: "no-tests" };

    interface RecycledEntry {
      readonly target: SelectionTarget;
      readonly file: string;
      readonly testFileDigest: string;
      readonly dependencyDigest: string;
      readonly dependencies?: readonly FileDigestEntry[];
    }
    let recycleSnapshot: TestMapSnapshot | undefined;
    let recycledEntries: RecycledEntry[] = [];
    let remainingTargets: SelectionTarget[] = [...targets];
    let runPlans: TargetArgvPlan[] = initialPlans;

    if (recycleEligible && !signalAborted()) {
      const recycleStarted = now();
      const recycleDeadline = recycleStarted + AUTOTEST_RECYCLE_QUERY_BUDGET_MS;
      const withinBudget = (): boolean => now() <= recycleDeadline && now() < deadlineAt;
      const snapshotResult = input.store.readTestMapSnapshot({ workspaceId: workspace.id });
      if (
        withinBudget() &&
        snapshotResult.status === "found" &&
        snapshotResult.value.metadata.complete === true &&
        (snapshotResult.value.metadata.envFingerprint === undefined ||
          snapshotResult.value.metadata.envFingerprint === envFingerprint)
      ) {
        const snapshot = snapshotResult.value;
        const byAdapter = new Map<string, SelectionTarget[]>();
        for (const target of targets) {
          const list = byAdapter.get(target.adapterId) ?? [];
          list.push(target);
          byAdapter.set(target.adapterId, list);
        }
        const plannedById = new Map<string, RecycledEntry>();
        let budgetExceeded = false;
        for (const [adapterId, groupTargets] of [...byAdapter.entries()].sort(([left], [right]) => left.localeCompare(right))) {
          if (!withinBudget()) {
            budgetExceeded = true;
            break;
          }
          const adapter = active.find((candidate) => candidate.id === adapterId);
          const planEntry = initialPlans.find((candidate) => candidate.adapterId === adapterId);
          if (adapter === undefined || planEntry === undefined) continue;
          const variant = normalizeAdapterVariant(adapterId, [planEntry.plan.command, ...planEntry.plan.args]);
          if (variant === undefined) continue;
          const prepared: RecycledEntry[] = [];
          for (const target of groupTargets) {
            const mapRecord = snapshot.tests.find(
              (test) => test.testId === target.testId && test.file === target.file && test.name === target.name,
            );
            if (mapRecord === undefined) continue;
            const safe = safeTestFileDigest(canonicalRoot, target.file);
            if (!safe.validPath) continue;
            prepared.push({
              target,
              file: safe.path,
              testFileDigest: safe.digest,
              dependencyDigest: mapRecord.dependencyDigest,
              ...(mapRecord.dependencies.length === 0 ? {} : { dependencies: mapRecord.dependencies }),
            });
          }
          if (prepared.length === 0) continue;
          const query = input.store.queryRecyclablePlan({
            workspaceId: workspace.id,
            envFingerprint,
            configFingerprint,
            runner: { runner: adapter.id, adapterVersion: adapter.version, command: variant, filter: null },
            tests: prepared.map((entry) => ({
              testId: entry.target.testId,
              file: entry.file,
              name: entry.target.name,
              ...(entry.target.symbol === undefined || entry.target.symbol === null ? {} : { symbol: entry.target.symbol }),
              kind: entry.target.kind,
              testFileDigest: entry.testFileDigest,
              dependencyDigest: entry.dependencyDigest,
            })),
          });
          if (query.status !== "found") continue;
          for (const entry of prepared) {
            const decision = query.value.entries.find((candidate) => candidate.testId === entry.target.testId);
            if (decision?.recyclable === true) plannedById.set(entry.target.testId, entry);
          }
        }
        if (!budgetExceeded && withinBudget() && plannedById.size > 0) {
          recycledEntries = targets
            .filter((target) => plannedById.has(target.testId))
            .map((target) => plannedById.get(target.testId) as RecycledEntry);
          remainingTargets = targets.filter((target) => !plannedById.has(target.testId));
          runPlans = buildTargetArgvPlans(canonicalRoot, remainingTargets, active);
          recycleSnapshot = snapshot;
        }
      } else {
        recycleSnapshot = snapshotResult.status === "found" ? snapshotResult.value : undefined;
      }
    }

    const observations: Observation[] = [];
    let failureReason: AutoTestFailureReason | undefined;

    for (const plan of runPlans) {
      const remaining = deadlineAt - now();
      if (remaining <= 0 || signalAborted()) {
        failureReason = signalAborted() ? "runner-cancelled" : "timeout";
        break;
      }
      const controller = new AbortController();
      const onAbort = (): void => controller.abort();
      input.signal?.addEventListener("abort", onAbort, { once: true });
      let outcome: RaceOutcome;
      try {
        outcome = await raceRunner(
          runner,
          plan.plan,
          {
            cwd: canonicalRoot,
            timeoutMs: Math.max(1, Math.floor(remaining)),
            signal: controller.signal,
            maxOutputBytes,
          },
          deadlineAt,
          now,
        );
      } finally {
        input.signal?.removeEventListener("abort", onAbort);
      }
      if (outcome.kind === "deadline") {
        controller.abort();
        observations.push({ plan, output: "", truncated: false });
        failureReason = "timeout";
        break;
      }
      if (outcome.kind === "error") {
        observations.push({ plan, output: "", truncated: false });
        failureReason = "runner-failed";
        break;
      }
      const result = outcome.result;
      const reportText = readReportFile(canonicalRoot, plan.plan.report.file);
      const rawOutput = combineRunOutput(result.stdout, result.stderr);
      const bounded = boundDetailText(rawOutput, detailMaxBytes);
      const truncated = bounded.truncated || result.truncated;
      let parsed: ParsedReport | undefined;
      try {
        parsed = plan.adapter.parseReport({
          stdout: result.stdout,
          stderr: result.stderr,
          ...(reportText === undefined ? {} : { reportText }),
          workspaceRoot: canonicalRoot,
          selection: plan.selection,
          timedOut: result.timedOut || result.cancelled,
          exitCode: result.exitCode,
          durationMs: result.durationMs,
        });
      } catch {
        parsed = undefined;
      }
      observations.push({
        plan,
        result,
        ...(parsed === undefined ? {} : { parsed }),
        output: bounded.text,
        truncated,
      });
      const planFailure = classifyPlanFailure(result, parsed, signalAborted());
      if (planFailure !== undefined) {
        failureReason = planFailure;
        break;
      }
    }

    const parsedTests = observations.flatMap((observation) => observation.parsed?.tests ?? []);
    const freshCounts = countOutcomes(parsedTests);
    const recycledCount = recycledEntries.length;
    const counts = {
      passed: freshCounts.passed + recycledCount,
      failed: freshCounts.failed,
      total: freshCounts.total + recycledCount,
    };
    const metadataPlans = runPlans.length > 0 ? runPlans : initialPlans;
    const command =
      observations.length > 0
        ? observations.map((observation) => describeCommand(observation.plan.plan)).join(" ; ")
        : metadataPlans.map((plan) => describeCommand(plan.plan)).join(" ; ");
    const runnerName = [...new Set(metadataPlans.map((plan) => plan.adapter.id))].join(",");
    const adapterVersion = [...new Set(metadataPlans.map((plan) => plan.adapter.version))].join(",");
    const executedOutput = observations
      .map((observation) => observation.output)
      .filter((text) => text.length > 0)
      .join("\n");
    const recycledNote =
      recycledCount > 0
        ? `Recycled ${String(recycledCount)} PASS target(s) from complete stored runs: ${recycledEntries
            .map((entry) => `${entry.target.file}::${entry.target.name}`)
            .sort((left, right) => left.localeCompare(right))
            .join(", ")}`
        : undefined;
    let output = executedOutput;
    if (recycledNote !== undefined) {
      output = output.length > 0 ? `${output}${output.endsWith("\n") ? "" : "\n"}${recycledNote}` : recycledNote;
    }
    let truncated = observations.some((observation) => observation.truncated);
    if (recycledNote !== undefined) {
      const boundedOutput = boundDetailText(output, detailMaxBytes);
      output = boundedOutput.text;
      truncated = truncated || boundedOutput.truncated;
    }
    const exitCode = observations.find((observation) => observation.result !== undefined)?.result?.exitCode ?? null;
    const finishedAt = Math.max(startedAt, Math.trunc(now()));
    const runFiltered = filtered;
    const filterString = runFiltered ? `hook:${input.trigger}:${filterMode}:${changed.join(",")}` : null;

    const recordedRun = input.store.recordRun({
      workspace,
      complete: false,
      filtered: runFiltered,
      hermetic: true,
      command: command.length > 0 ? command : "auto-test",
      runner: runnerName.length > 0 ? runnerName : (active[0]?.id ?? "unknown"),
      adapterVersion: adapterVersion.length > 0 ? adapterVersion : (active[0]?.version ?? "0.0.0"),
      filter: filterString,
      envFingerprint,
      configFingerprint,
      startedAt,
      finishedAt,
      exitCode,
    });
    if (recordedRun.status !== "found") return { status: "unchanged", reason: "store-write-failed", detail: recordedRun.reason };
    const runId = recordedRun.value.runId;

    const freshTargets: ResultTarget[] = remainingTargets.map((target) => {
      const mapRecord = recycleSnapshot?.tests.find(
        (test) => test.testId === target.testId && test.file === target.file && test.name === target.name,
      );
      return {
        testId: target.testId,
        adapterId: target.adapterId,
        file: target.file,
        name: target.name,
        ...(target.symbol === undefined || target.symbol === null ? {} : { symbol: target.symbol }),
        kind: target.kind,
        granularity: target.granularity,
        ...(mapRecord === undefined
          ? {}
          : { dependencyDigest: mapRecord.dependencyDigest, dependencies: mapRecord.dependencies }),
      };
    });
    const freshResultInputs: TestResultInput[] =
      parsedTests.length > 0
        ? [
            ...buildResultInputsForTargets(canonicalRoot, parsedTests, freshTargets, { root: canonicalRoot }).inputs,
          ]
        : [];
    const recycledInputs: TestResultInput[] = recycledEntries.map((entry) => ({
      testId: entry.target.testId,
      file: entry.file,
      name: entry.target.name,
      ...(entry.target.symbol === undefined || entry.target.symbol === null ? {} : { symbol: entry.target.symbol }),
      kind: entry.target.kind,
      outcome: "pass" as const,
      durationMs: 0,
      testFileDigest: entry.testFileDigest,
      dependencyDigest: entry.dependencyDigest,
      ...(entry.dependencies === undefined ? {} : { dependencies: [...entry.dependencies] }),
    }));
    const allResultInputs = [...freshResultInputs, ...recycledInputs];
    if (allResultInputs.length > 0) {
      const recordedResults = input.store.recordTestResults(runId, allResultInputs);
      if (recordedResults.status !== "found") {
        return { status: "unchanged", reason: "store-write-failed", runId, detail: recordedResults.reason };
      }
    }
    const detail = input.store.recordRunDetail({
      runId,
      workspaceId: workspace.id,
      output,
      truncated,
      ...(failureReason === undefined ? {} : { reason: failureReason }),
    });
    if (detail.status !== "found") {
      return { status: "unchanged", reason: "store-write-failed", runId, detail: detail.reason };
    }
    if (failureReason !== undefined) {
      return { status: "unchanged", reason: failureReason, runId };
    }

    const ref = testEvidenceRef(runId);
    const summary = formatAutoTestSummary({
      testChanged,
      passed: counts.passed,
      total: counts.total,
      failed: counts.failed,
      ref,
      ...(recycledCount > 0 ? { recycled: recycledCount } : {}),
    });
    return {
      status: "completed",
      summary,
      detailRef: ref,
      runId,
      testChanged,
      passed: counts.passed,
      failed: counts.failed,
      total: counts.total,
      ...(recycledCount > 0 ? { recycled: recycledCount } : {}),
    };
  } catch (error) {
    return {
      status: "unchanged",
      reason: "unexpected-error",
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}
