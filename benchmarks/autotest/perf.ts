import {
  accessSync,
  constants,
  appendFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, relative, resolve, sep } from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";

import type { CommandRequest, CommandResult, CommandRunner } from "../../contracts/ports.ts";
import type { RequestContext } from "../../contracts/workspace.ts";
import { createDefaultAdapters } from "../../lib/autotest/adapters/index.ts";
import type { Adapter, AdapterWorkspace, ArgvPlan, ParsedReport, ReportInput, TestSelection, FingerprintInput, AdapterDetection, EnumerationResult } from "../../lib/autotest/adapters/types.ts";
import { walkWorkspaceFiles } from "../../lib/autotest/adapters/fs.ts";
import { normalizeAdapterVariant } from "../../lib/autotest/bash-command.ts";
import {
  computeAdapterConfigFingerprint,
  runAffectedAutoTests,
  type AutoTestExecutionOutcome,
} from "../../lib/autotest/execution.ts";
import { captureEnvFingerprint } from "../../lib/autotest/fingerprints.ts";
import { isGlobalGap } from "../../lib/autotest/graph/gaps.ts";
import { ensureTestMap, queryAffectedTests, type TestMapBuildReport } from "../../lib/autotest/graph/map.ts";
import type { TestMapSnapshot } from "../../lib/autotest/graph/types.ts";
import { canonicalWorkspaceRoot } from "../../lib/autotest/paths.ts";
import { safeTestFileDigest } from "../../lib/autotest/result-mapping.ts";
import { selectTests } from "../../lib/autotest/selection.ts";
import {
  openAutotestStore,
  type AutotestStore,
  type StoreResult,
  type WorkspaceRef,
} from "../../lib/autotest/store.ts";
import { createCommandRunner } from "../../lib/providers/exec.ts";
import { createCodegraphProvider } from "../../lib/providers/codegraph.ts";
import {
  BENCH_ROOT,
  createSanitizedEnvironment,
} from "./harness.ts";
import {
  buildPerfReport,
  formatPerfMarkdown,
  resolveRepoFixtures,
  runBoundedPhase,
  summarizeSamples,
  summarizeSpawnOpportunity,
  validatePerfReportShape,
  type HookReport,
  type HookSampleScenario,
  type MapReport,
  type MapRows,
  type OracleReportSummary,
  type PerfBaselineReport,
  type PhaseTotals,
  type RepoFixtureSpec,
  type ResolvedRepoFixture,
  type RepoPerfReport,
  type SampleSummary,
  type SkippedRepoFixture,
  type SpawnRecord,
  type StructuralReport,
} from "./perf-helpers.ts";

const REPORTS_DIR = join(BENCH_ROOT, "reports");
const SELF_ROOT = resolve(BENCH_ROOT, "../..");
const CACHE_ROOT = join(process.env["HOME"] ?? "", ".cache", "pi-code-intelligence", "bench-repos");

const EXCLUDED_COPY_DIRS = new Set([
  ".git",
  ".codegraph",
  "node_modules",
  "target",
  "dist",
  "build",
  "coverage",
  ".next",
  ".nuxt",
  "out",
  "vendor",
  ".venv",
  "venv",
  "__pycache__",
  ".mypy_cache",
  ".pytest_cache",
  ".turbo",
  ".cache",
]);

export const DEFAULT_REPO_FIXTURES: readonly RepoFixtureSpec[] = [
  {
    id: "express",
    kind: "cached",
    cacheDirName: "github.com-expressjs-express",
    description: "Express.js cached real repository (temp copy)",
  },
  {
    id: "fastify",
    kind: "cached",
    cacheDirName: "github.com-fastify-fastify",
    description: "Fastify cached real repository (temp copy)",
  },
  {
    id: "hono",
    kind: "cached",
    cacheDirName: "github.com-honojs-hono",
    description: "Hono cached real repository (temp copy)",
  },
  {
    id: "nest",
    kind: "cached",
    cacheDirName: "github.com-nestjs-nest",
    description: "NestJS cached real repository (temp copy)",
  },
  {
    id: "vitest",
    kind: "cached",
    cacheDirName: "github.com-vitest-dev-vitest",
    description: "Vitest cached real repository (temp copy)",
  },
  {
    id: "self",
    kind: "local",
    description: "This repository (temp copy)",
  },
];

type RunMode = "quick" | "full";

export interface PerfConfig {
  readonly mode: RunMode;
  readonly iterations: {
    readonly incremental: number;
    readonly warmQuery: number;
    readonly hookSteady: number;
    readonly structural: number;
  };
  readonly mapMaxFiles: number;
  readonly mapTimeoutMs: number;
  readonly hookTimeoutMs: number;
  readonly runnerTimeoutMs: number;
  readonly selectionTimeoutMs: number;
  readonly selectionHardTimeoutMs: number;
  readonly codegraphInitTimeoutMs: number;
  readonly structuralDeadlineMs: number;
}

export function perfConfigForMode(mode: RunMode): PerfConfig {
  if (mode === "quick") {
    return {
      mode,
      iterations: { incremental: 2, warmQuery: 3, hookSteady: 1, structural: 1 },
      mapMaxFiles: 1_500,
      mapTimeoutMs: 10_000,
      hookTimeoutMs: 6_000,
      runnerTimeoutMs: 4_000,
      selectionTimeoutMs: 500,
      selectionHardTimeoutMs: 500,
      codegraphInitTimeoutMs: 8_000,
      structuralDeadlineMs: 10_000,
    };
  }
  return {
    mode,
    iterations: { incremental: 5, warmQuery: 7, hookSteady: 3, structural: 3 },
    mapMaxFiles: 5_000,
    mapTimeoutMs: 30_000,
    hookTimeoutMs: 15_000,
    runnerTimeoutMs: 10_000,
    selectionTimeoutMs: 500,
    selectionHardTimeoutMs: 500,
    codegraphInitTimeoutMs: 45_000,
    structuralDeadlineMs: 20_000,
  };
}

function existingPath(path: string): boolean {
  try {
    accessSync(path, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

function commandAvailable(name: string): boolean {
  for (const dir of (process.env["PATH"] ?? "").split(":")) {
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

function rowsOf(input: unknown): MapRows {
  if (typeof input !== "object" || input === null) return { files: 0, edges: 0, gaps: 0, tests: 0 };
  const record = input as {
    files?: readonly unknown[];
    edges?: readonly unknown[];
    gaps?: readonly unknown[];
    tests?: readonly unknown[];
  };
  return {
    files: record.files?.length ?? 0,
    edges: record.edges?.length ?? 0,
    gaps: record.gaps?.length ?? 0,
    tests: record.tests?.length ?? 0,
  };
}

function snapshotRowsOf(snapshot: TestMapSnapshot): MapRows {
  return {
    files: snapshot.files.length,
    edges: snapshot.edges.length,
    gaps: snapshot.gaps.length,
    tests: snapshot.tests.length,
  };
}

function zeroRows(): MapRows {
  return { files: 0, edges: 0, gaps: 0, tests: 0 };
}

function zeroPhases(): PhaseTotals {
  return {
    detectMs: 0,
    enumerateMs: 0,
    configFingerprintMs: 0,
    mapEnsureMs: 0,
    selectionQueryMs: 0,
    runnerMs: 0,
    parseMs: 0,
    storeWriteMs: 0,
    storeOtherMs: 0,
  };
}

function copyWithoutCaches(sourceRoot: string, targetRoot: string): { readonly files: string[] } {
  cpSync(sourceRoot, targetRoot, {
    recursive: true,
    filter: (sourcePath) => {
      const rel = relative(sourceRoot, sourcePath);
      if (rel.length === 0) return true;
      const segments = rel.split(sep);
      return !segments.some((segment) => EXCLUDED_COPY_DIRS.has(segment));
    },
  });
  const files = walkWorkspaceFiles(targetRoot, { maxFiles: 100_000 });
  return { files };
}

function unwrapStore<T>(result: StoreResult<T>, label: string): T {
  if (result.status !== "found") throw new Error(`${label}: ${result.status}: ${result.reason}`);
  return result.value;
}

function sourceFilesOf(root: string, maxFiles: number): string[] {
  return walkWorkspaceFiles(root, { maxFiles });
}

function sourceComment(file: string, tick: number): string {
  return file.endsWith(".py") ? `\n# perf-touch-${String(tick)}\n` : `\n// perf-touch-${String(tick)}\n`;
}

function sourceLanguagePath(file: string): boolean {
  return /\.(?:[cm]?[jt]sx?|py|go|rs)$/i.test(file);
}

function pickFixtures(
  snapshot: TestMapSnapshot | undefined,
  walked: readonly string[],
  root: string,
): { readonly testFile: string | undefined; readonly sourceFile: string | undefined } {
  if (snapshot !== undefined) {
    const testFiles = new Set(snapshot.tests.map((test) => test.file));
    const orderedTests = [...snapshot.tests].sort((left, right) => {
      const leftDeps = left.dependencies.length;
      const rightDeps = right.dependencies.length;
      return leftDeps - rightDeps || left.file.localeCompare(right.file) || left.name.localeCompare(right.name);
    });
    for (const test of orderedTests) {
      if (!existingPath(join(root, test.file))) continue;
      const source = [...test.dependencies]
        .map((dependency) => dependency.path)
        .sort((left, right) => left.localeCompare(right))
        .find((candidate) => candidate !== test.file && !testFiles.has(candidate) && sourceLanguagePath(candidate) && existingPath(join(root, candidate)));
      if (source !== undefined) return { testFile: test.file, sourceFile: source };
    }
    const testFile = orderedTests.find((test) => existingPath(join(root, test.file)))?.file;
    const sourceFile = snapshot.files
      .map((file) => file.path)
      .find((candidate) => !testFiles.has(candidate) && sourceLanguagePath(candidate) && existingPath(join(root, candidate)));
    if (testFile !== undefined && sourceFile !== undefined) return { testFile, sourceFile };
  }
  const sourceFile = walked.find((candidate) => {
    const segments = candidate.split("/");
    const inTestDir = segments.some((segment) => segment === "test" || segment === "tests" || segment === "__tests__");
    return !inTestDir && sourceLanguagePath(candidate) && existingPath(join(root, candidate));
  });
  return { testFile: undefined, sourceFile };
}

function pickSearchTerms(sourceFile: string | undefined, root: string): readonly [string, string] {
  let text = "";
  if (sourceFile !== undefined) {
    try {
      text = readFileSync(join(root, sourceFile), "utf8").slice(0, 50_000);
    } catch {
      text = "";
    }
  }
  const identifiers: string[] = [];
  for (const match of text.matchAll(/(?:function|class|const|let|var|def|type|interface)\s+([A-Za-z_$][\w$]*)/g)) {
    const identifier = match[1];
    if (identifier !== undefined && identifier.length > 2 && !identifiers.includes(identifier)) identifiers.push(identifier);
  }
  const fallback =
    sourceFile === undefined
      ? undefined
      : basename(sourceFile)
          .replace(/\.[^.]+$/, "")
          .split(/[^A-Za-z0-9]+/)
          .find((segment) => segment.length > 1);
  const term1 = identifiers[0] ?? fallback ?? "test";
  const term2 = identifiers[1] ?? (term1 === "test" ? "function" : "test");
  return [term1, term2];
}

interface HookEvent {
  readonly kind: string;
  readonly start: number;
  readonly end: number;
  readonly rows?: MapRows;
}

interface HookRecorder {
  readonly events: HookEvent[];
}

function recordSync<T>(
  recorder: HookRecorder,
  kind: string,
  action: () => T,
  detail?: (value: T) => { readonly rows?: MapRows },
): T {
  const start = performance.now();
  try {
    const value = action();
    const end = performance.now();
    const extra = detail?.(value);
    recorder.events.push({ kind, start, end, ...(extra?.rows === undefined ? {} : { rows: extra.rows }) });
    return value;
  } catch (error) {
    recorder.events.push({ kind, start, end: performance.now() });
    throw error;
  }
}

function instrumentAdapter(
  adapter: Adapter,
  recorder: HookRecorder,
  parseSelectionFiles?: readonly string[],
): Adapter {
  return {
    id: adapter.id,
    version: adapter.version,
    capabilities: adapter.capabilities,
    detect(workspace: AdapterWorkspace): AdapterDetection {
      return recordSync(recorder, "adapter.detect", () => adapter.detect(workspace));
    },
    enumerate(workspace: AdapterWorkspace): EnumerationResult {
      return recordSync(recorder, "adapter.enumerate", () => adapter.enumerate(workspace));
    },
    argv(selection: TestSelection): ArgvPlan {
      return recordSync(recorder, "adapter.argv", () => adapter.argv(selection));
    },
    parseReport(input: ReportInput): ParsedReport {
      if (parseSelectionFiles !== undefined && input.selection !== undefined) {
        const narrowed: ReportInput = {
          ...input,
          selection: { ...input.selection, files: [...parseSelectionFiles] },
        };
        return recordSync(recorder, "adapter.parseReport", () => adapter.parseReport(narrowed));
      }
      return recordSync(recorder, "adapter.parseReport", () => adapter.parseReport(input));
    },
    fingerprintInputs(workspace: AdapterWorkspace): readonly FingerprintInput[] {
      return recordSync(recorder, "adapter.fingerprintInputs", () => adapter.fingerprintInputs(workspace));
    },
  };
}

function instrumentStore(store: AutotestStore, recorder: HookRecorder): AutotestStore {
  return new Proxy(store, {
    get(target, property): unknown {
      const value = Reflect.get(target, property, target);
      if (typeof value !== "function" || typeof property !== "string") return value;
      return (...args: unknown[]): unknown => {
        const start = performance.now();
        try {
          const result = Reflect.apply(value as (...inner: unknown[]) => unknown, target, args);
          const end = performance.now();
          if (property === "writeTestMap") {
            recorder.events.push({ kind: "store.writeTestMap", start, end, rows: rowsOf(args[0]) });
          } else if (property === "readTestMapSnapshot") {
            const snapshot =
              typeof result === "object" && result !== null && (result as { status?: string }).status === "found"
                ? (result as { value?: TestMapSnapshot }).value
                : undefined;
            recorder.events.push({
              kind: "store.readTestMapSnapshot",
              start,
              end,
              ...(snapshot === undefined ? {} : { rows: snapshotRowsOf(snapshot) }),
            });
          } else {
            recorder.events.push({ kind: `store.${property}`, start, end });
          }
          return result;
        } catch (error) {
          recorder.events.push({ kind: `store.${property}`, start, end: performance.now() });
          throw error;
        }
      };
    },
  });
}

function sumEvents(recorder: HookRecorder, predicate: (event: HookEvent) => boolean): number {
  let total = 0;
  for (const event of recorder.events) {
    if (predicate(event)) total += Math.max(0, event.end - event.start);
  }
  return total;
}

function countEvents(recorder: HookRecorder, kind: string): number {
  return recorder.events.filter((event) => event.kind === kind).length;
}

function phasesFromRecorder(recorder: HookRecorder): PhaseTotals {
  const writeKinds = new Set(["store.recordRun", "store.recordTestResults", "store.recordRunDetail"]);
  return {
    detectMs: sumEvents(recorder, (event) => event.kind === "adapter.detect"),
    enumerateMs: sumEvents(recorder, (event) => event.kind === "adapter.enumerate"),
    configFingerprintMs: sumEvents(recorder, (event) => event.kind === "adapter.fingerprintInputs"),
    mapEnsureMs: sumEvents(recorder, (event) => event.kind === "map.ensure"),
    selectionQueryMs: sumEvents(recorder, (event) => event.kind === "store.queryTestMapAffected"),
    runnerMs: sumEvents(recorder, (event) => event.kind === "runner.run"),
    parseMs: sumEvents(recorder, (event) => event.kind === "adapter.parseReport"),
    storeWriteMs: sumEvents(recorder, (event) => writeKinds.has(event.kind)),
    storeOtherMs: sumEvents(
      recorder,
      (event) =>
        event.kind.startsWith("store.") &&
        !writeKinds.has(event.kind) &&
        event.kind !== "store.queryTestMapAffected",
    ),
  };
}

function meanPhases(scenarios: readonly PhaseTotals[]): PhaseTotals {
  if (scenarios.length === 0) return zeroPhases();
  const keys: Array<keyof PhaseTotals> = [
    "detectMs",
    "enumerateMs",
    "configFingerprintMs",
    "mapEnsureMs",
    "selectionQueryMs",
    "runnerMs",
    "parseMs",
    "storeWriteMs",
    "storeOtherMs",
  ];
  const result: Record<keyof PhaseTotals, number> = { ...zeroPhases() };
  for (const key of keys) {
    result[key] = scenarios.reduce((sum, scenario) => sum + scenario[key], 0) / scenarios.length;
  }
  return result;
}

function outcomeLabel(outcome: AutoTestExecutionOutcome): string {
  if (outcome.status === "completed") {
    return `completed: ${outcome.summary}`;
  }
  return `unchanged:${outcome.reason}`;
}

function isTimeoutReason(reason: string): boolean {
  return /timeout|fallback/i.test(reason);
}

interface HookRunResult {
  readonly totalMs: number;
  readonly phases: PhaseTotals;
  readonly outcome: string;
  readonly timeoutHit: string | undefined;
  readonly runnerCalls: number;
  readonly detectCalls: number;
  readonly enumerateCalls: number;
  readonly fingerprintCalls: number;
  readonly mapEnsureCalls: number;
  readonly snapshotReads: number;
  readonly snapshotRows: readonly MapRows[];
}

async function runHookScenario(input: {
  readonly root: string;
  readonly store: AutotestStore;
  readonly workspace: WorkspaceRef;
  readonly adapters: readonly Adapter[];
  readonly changedFiles: readonly string[];
  readonly toolCallId: string;
  readonly runFile: string | undefined;
  readonly runnerMode: "real-one-file" | "fake-shim";
  readonly config: PerfConfig;
}): Promise<HookRunResult> {
  const recorder: HookRecorder = { events: [] };
  // A bounded single-file real runner is attributed to that one file so parse output matches the run.
  const parseSelectionFiles =
    input.runnerMode === "real-one-file" && input.runFile !== undefined ? [input.runFile] : undefined;
  const wrappedAdapters = input.adapters.map((adapter) =>
    instrumentAdapter(adapter, recorder, parseSelectionFiles),
  );
  const wrappedStore = instrumentStore(input.store, recorder);
  const baseEnv = createSanitizedEnvironment().baseEnv;
  const boundedRealRunner = createCommandRunner({ baseEnv });
  let runnerCalls = 0;
  const wrappedRunner: CommandRunner = {
    async run(command: string, request: CommandRequest): Promise<CommandResult> {
      runnerCalls += 1;
      const start = performance.now();
      try {
        let result: CommandResult;
        if (input.runnerMode === "fake-shim") {
          result = {
            exitCode: 0,
            signal: null,
            stdout: "TAP version 13\n1..1\n# tests 1\n# pass 1\nok 1 - perf fake shim\n",
            stderr: "",
            durationMs: 0,
            timedOut: false,
            cancelled: false,
            truncated: false,
          };
        } else if (command === "node" && request.args.includes("--test")) {
          const args = ["--test", "--test-reporter=tap", ...(input.runFile === undefined ? [] : [input.runFile])];
          result = await boundedRealRunner.run(command, {
            ...request,
            args,
            timeoutMs: Math.max(1, Math.min(request.timeoutMs, input.config.runnerTimeoutMs)),
            maxOutputBytes: Math.min(request.maxOutputBytes ?? 512 * 1024, 512 * 1024),
          });
        } else {
          result = await boundedRealRunner.run(command, {
            ...request,
            timeoutMs: Math.max(1, Math.min(request.timeoutMs, input.config.runnerTimeoutMs)),
            maxOutputBytes: Math.min(request.maxOutputBytes ?? 512 * 1024, 512 * 1024),
          });
        }
        recorder.events.push({ kind: "runner.run", start, end: performance.now() });
        return result;
      } catch (error) {
        recorder.events.push({ kind: "runner.run", start, end: performance.now() });
        throw error;
      }
    },
  };
  const wrappedEnsureMap: typeof ensureTestMap = (workspace, adapters, options) =>
    recordSync(recorder, "map.ensure", () => ensureTestMap(workspace, adapters, options));

  const bounded = await runBoundedPhase(
    "hook",
    async ({ signal }) =>
      await runAffectedAutoTests({
        store: wrappedStore,
        workspace: input.workspace,
        changedFiles: [...input.changedFiles],
        trigger: "edit",
        toolCallId: input.toolCallId,
        adapters: wrappedAdapters,
        runner: wrappedRunner,
        ensureMap: wrappedEnsureMap,
        env: {},
        now: () => performance.now(),
        signal,
        timeoutMs: input.config.hookTimeoutMs,
        mapTimeoutMs: input.config.mapTimeoutMs,
        selectionTimeoutMs: input.config.selectionTimeoutMs,
        maxOutputBytes: 256 * 1024,
        detailMaxBytes: 256 * 1024,
      }),
    { timeoutMs: input.config.hookTimeoutMs + 3_000 },
  );

  const snapshotRows = recorder.events
    .filter((event) => event.kind === "store.readTestMapSnapshot" && event.rows !== undefined)
    .map((event) => event.rows as MapRows);
  if (bounded.status === "ok") {
    const outcome = outcomeLabel(bounded.value);
    const reason = bounded.value.status === "unchanged" ? bounded.value.reason : "";
    return {
      totalMs: bounded.elapsedMs,
      phases: phasesFromRecorder(recorder),
      outcome,
      timeoutHit: isTimeoutReason(reason) ? `${input.toolCallId}:${reason}` : undefined,
      runnerCalls,
      detectCalls: countEvents(recorder, "adapter.detect"),
      enumerateCalls: countEvents(recorder, "adapter.enumerate"),
      fingerprintCalls: countEvents(recorder, "adapter.fingerprintInputs"),
      mapEnsureCalls: countEvents(recorder, "map.ensure"),
      snapshotReads: countEvents(recorder, "store.readTestMapSnapshot"),
      snapshotRows,
    };
  }
  const label = bounded.status === "timeout" ? `harness-timeout:${bounded.reason}` : `harness-error:${bounded.error}`;
  return {
    totalMs: bounded.elapsedMs,
    phases: phasesFromRecorder(recorder),
    outcome: label,
    timeoutHit: input.toolCallId,
    runnerCalls,
    detectCalls: countEvents(recorder, "adapter.detect"),
    enumerateCalls: countEvents(recorder, "adapter.enumerate"),
    fingerprintCalls: countEvents(recorder, "adapter.fingerprintInputs"),
    mapEnsureCalls: countEvents(recorder, "map.ensure"),
    snapshotReads: countEvents(recorder, "store.readTestMapSnapshot"),
    snapshotRows,
  };
}

function summarizeHookRuns(
  runs: readonly HookRunResult[],
  outcomeLabelFor: (runs: readonly HookRunResult[]) => string,
): HookSampleScenario {
  const combined: HookSampleScenario = {
    total: summarizeSamples(runs.map((run) => run.totalMs)),
    phases: meanPhases(runs.map((run) => run.phases)),
    outcome: outcomeLabelFor(runs),
  };
  return combined;
}

function uniqueOutcome(runs: readonly HookRunResult[]): string {
  return [...new Set(runs.map((run) => run.outcome))].join("; ");
}

function timeSync<T>(action: () => T): { readonly durationMs: number; readonly value?: T; readonly error?: string } {
  const start = performance.now();
  try {
    const value = action();
    return { durationMs: performance.now() - start, value };
  } catch (error) {
    return {
      durationMs: performance.now() - start,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

async function timeAsync<T>(action: () => Promise<T>): Promise<{ readonly durationMs: number; readonly value?: T; readonly error?: string }> {
  const start = performance.now();
  try {
    const value = await action();
    return { durationMs: performance.now() - start, value };
  } catch (error) {
    return {
      durationMs: performance.now() - start,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function activeAdapters(root: string, adapters: readonly Adapter[]): Adapter[] {
  const active: Adapter[] = [];
  for (const adapter of adapters) {
    try {
      if (adapter.detect({ root }).status === "available") active.push(adapter);
    } catch {
      // Unavailable adapters are never active.
    }
  }
  return active.sort((left, right) => left.id.localeCompare(right.id));
}

function measureMapAndSelection(input: {
  readonly root: string;
  readonly workspace: WorkspaceRef;
  readonly store: AutotestStore;
  readonly adapters: readonly Adapter[];
  readonly envFingerprint: string;
  readonly config: PerfConfig;
  readonly notes: string[];
  readonly repoId: string;
}): {
  readonly report: MapReport;
  readonly snapshot: TestMapSnapshot | undefined;
  readonly walked: readonly string[];
  readonly sourceFile: string | undefined;
  readonly testFile: string | undefined;
  readonly coldOk: boolean;
  readonly coldReason: string;
  readonly incrementalMode: string;
} {
  const { root, workspace, store, adapters, envFingerprint, config, notes, repoId } = input;
  const recorder: HookRecorder = { events: [] };
  const instrumented = instrumentStore(store, recorder);
  const coldResult = timeSync(() =>
    ensureTestMap(workspace, adapters, {
      store: instrumented,
      envFingerprint,
      maxFiles: config.mapMaxFiles,
      timeoutMs: config.mapTimeoutMs,
    }),
  );
  const coldDuration = coldResult.durationMs;
  const coldBuild: TestMapBuildReport | undefined =
    coldResult.value?.status === "found" ? coldResult.value.value : undefined;
  const coldReason =
    coldBuild !== undefined
      ? coldBuild.reason
      : coldResult.error ?? (coldResult.value !== undefined ? `${coldResult.value.status}:${coldResult.value.reason}` : "unknown");
  const coldOk = coldBuild !== undefined;
  const lastWrite = [...recorder.events].reverse().find((event) => event.kind === "store.writeTestMap");
  const rowsWritten = lastWrite?.rows ?? zeroRows();
  const walked = sourceFilesOf(root, config.mapMaxFiles);
  const snapshotResult = store.readTestMapSnapshot({ workspaceId: workspace.id });
  const snapshot = snapshotResult.status === "found" ? snapshotResult.value : undefined;
  const fixtures = pickFixtures(snapshot, walked, root);
  notes.push(
    `${repoId}: measured fixtures source=${fixtures.sourceFile ?? "none"} test=${fixtures.testFile ?? "none"}`,
  );
  const coldFull: MapReport["coldFull"] = {
    durationMs: coldDuration,
    filesWalked: walked.length,
    filesHashed: rowsWritten.files,
    filesExtracted: coldBuild?.extractedFiles.length ?? 0,
    testsEnumerated: coldBuild?.tests ?? 0,
    rowsWritten,
  };
  notes.push(
    `${repoId}: cold ensureTestMap ${coldOk ? `mode=${coldBuild.mode} reason=${coldReason}` : `failed (${coldReason})`}; walked=${String(walked.length)}, hashed/map-files=${String(rowsWritten.files)}, extracted=${String(coldBuild?.extractedFiles.length ?? 0)}, tests=${String(coldBuild?.tests ?? 0)}, gaps=${String(rowsWritten.gaps)}`,
  );

  const incrementalSamples: number[] = [];
  let incrementalMode = "skipped";
  let incrementalRows: MapRows | undefined;
  const gapState =
    snapshot === undefined
      ? undefined
      : {
          total: snapshot.gaps.length,
          global: snapshot.metadata.buildGaps.filter((gap) => isGlobalGap(gap)).length,
          local: snapshot.gaps.length - snapshot.metadata.buildGaps.filter((gap) => isGlobalGap(gap)).length,
          uncertainTests: snapshot.tests.filter((test) => test.uncertain === true).length,
          complete: snapshot.metadata.complete,
        };
  if (coldOk && fixtures.sourceFile !== undefined) {
    for (let index = 0; index < config.iterations.incremental; index += 1) {
      appendFileSync(join(root, fixtures.sourceFile), sourceComment(fixtures.sourceFile, `inc-${String(index)}`), "utf8");
      const timed = timeSync(() =>
        ensureTestMap(workspace, adapters, {
          store,
          changedFiles: [fixtures.sourceFile as string],
          envFingerprint,
          maxFiles: config.mapMaxFiles,
          timeoutMs: config.mapTimeoutMs,
        }),
      );
      incrementalSamples.push(timed.durationMs);
      if (timed.value?.status === "found") {
        incrementalMode = `${timed.value.value.mode}:${timed.value.value.reason}`;
        if (timed.value.value.rowsTouched !== undefined) {
          incrementalRows = {
            files: timed.value.value.rowsTouched.files,
            edges: timed.value.value.rowsTouched.edges,
            gaps: timed.value.value.rowsTouched.gaps,
            tests: timed.value.value.rowsTouched.tests,
          };
        }
      } else if (timed.error !== undefined) {
        notes.push(`${repoId}: incremental ensureTestMap error: ${timed.error}`);
      } else if (timed.value !== undefined) {
        notes.push(`${repoId}: incremental ensureTestMap ${timed.value.status}: ${timed.value.reason}`);
      }
    }
    notes.push(
      `${repoId}: 1-file incremental ensureTestMap observed mode=${incrementalMode} (source=${fixtures.sourceFile}, samples=${String(incrementalSamples.length)}, lastRowsTouched=${incrementalRows === undefined ? "n/a" : `${String(incrementalRows.files)}/${String(incrementalRows.edges)}/${String(incrementalRows.gaps)}/${String(incrementalRows.tests)}`})`,
    );
  } else if (!coldOk) {
    notes.push(`${repoId}: incremental ensureTestMap skipped because cold map failed`);
  } else {
    notes.push(`${repoId}: incremental ensureTestMap skipped because no source file was available`);
  }

  const querySamples: number[] = [];
  const selectSamples: number[] = [];
  let selectionSummary: string | undefined;
  if (coldOk && fixtures.sourceFile !== undefined) {
    // One untimed warm-up call each, then measured samples.
    timeSync(() =>
      queryAffectedTests(workspace, [fixtures.sourceFile as string], {
        store,
        envFingerprint,
        timeoutMs: config.selectionHardTimeoutMs,
      }),
    );
    timeSync(() =>
      selectTests(workspace, [fixtures.sourceFile as string], {
        store,
        adapters,
        envFingerprint,
        timeoutMs: config.selectionHardTimeoutMs,
      }),
    );
    for (let index = 0; index < config.iterations.warmQuery; index += 1) {
      const query = timeSync(() =>
        queryAffectedTests(workspace, [fixtures.sourceFile as string], {
          store,
          envFingerprint,
          timeoutMs: config.selectionHardTimeoutMs,
        }),
      );
      querySamples.push(query.durationMs);
      if (query.error !== undefined) notes.push(`${repoId}: queryAffectedTests error: ${query.error}`);
      const selection = timeSync(() =>
        selectTests(workspace, [fixtures.sourceFile as string], {
          store,
          adapters,
          envFingerprint,
          timeoutMs: config.selectionHardTimeoutMs,
        }),
      );
      selectSamples.push(selection.durationMs);
      if (selection.error !== undefined) notes.push(`${repoId}: selectTests error: ${selection.error}`);
      else if (selection.value?.status === "selected") {
        if (
          selection.value.reasons.some((reason) => /timeout|fallback/.test(reason.code)) ||
          selection.value.durationMs > config.selectionHardTimeoutMs
        ) {
          notes.push(`${repoId}: selectTests fallback/timeout reason=${selection.value.reasons.map((entry) => entry.code).join(",") || "duration"}`);
        }
        if (selectionSummary === undefined) {
          selectionSummary = `wholeSuite=${String(selection.value.wholeSuite)} filtered=${String(selection.value.filtered)} targets=${String(selection.value.targets.length)} uncertainTargets=${String(selection.value.targets.filter((target) => target.uncertain === true).length)} recycleEligible=${String(selection.value.recycleEligible)} reasons=${selection.value.reasons.map((entry) => entry.code).join(",") || "none"}`;
        }
      } else if (selection.value?.status === "degraded") {
        notes.push(`${repoId}: selectTests degraded reasons=${selection.value.reasons.map((entry) => entry.code).join(",") || "none"}`);
      }
    }
    if (selectionSummary !== undefined) notes.push(`${repoId}: warm select ${selectionSummary}`);
    if (gapState !== undefined) {
      notes.push(
        `${repoId}: map gaps total=${String(gapState.total)} global=${String(gapState.global)} local=${String(gapState.local)} uncertainTests=${String(gapState.uncertainTests)} complete=${String(gapState.complete)}`,
      );
    }
  }

  // Recycle path: full snapshot reload plus queryRecyclablePlan with the existing store.
  const snapshotReloadSamples: number[] = [];
  let recycleSnapshot: TestMapSnapshot | undefined = snapshot;
  for (let index = 0; index < config.iterations.warmQuery; index += 1) {
    const timed = timeSync(() => store.readTestMapSnapshot({ workspaceId: workspace.id }));
    snapshotReloadSamples.push(timed.durationMs);
    if (timed.value?.status === "found" && recycleSnapshot === undefined) recycleSnapshot = timed.value.value;
  }
  const snapshotRows = recycleSnapshot === undefined ? zeroRows() : snapshotRowsOf(recycleSnapshot);
  const queryPlanSamples: number[] = [];
  const targetedReadSamples: number[] = [];
  let recycleStatus = "skipped";
  let recycleNote = "no snapshot/tests available";
  if (recycleSnapshot !== undefined && recycleSnapshot.tests.length > 0) {
    const chosen = recycleSnapshot.tests[0];
    if (chosen === undefined) {
      recycleStatus = "skipped";
      recycleNote = "no tests in snapshot";
    } else {
      const adapter = adapters.find((candidate) => candidate.id === chosen.adapterId);
      const safe = safeTestFileDigest(root, chosen.file);
      if (adapter === undefined || !safe.validPath) {
        recycleStatus = "skipped";
        recycleNote = adapter === undefined ? `adapter ${chosen.adapterId} not found` : `invalid test path ${chosen.file}`;
      } else {
        const plan = adapter.argv({ root, files: [chosen.file] });
        const variant = normalizeAdapterVariant(adapter.id, [plan.command, ...plan.args]) ?? plan.command;
        const configFingerprint = computeAdapterConfigFingerprint(root, activeAdapters(root, adapters));
        const query = {
          workspaceId: workspace.id,
          envFingerprint,
          configFingerprint,
          runner: { runner: adapter.id, adapterVersion: adapter.version, command: variant, filter: null },
          tests: [
            {
              testId: chosen.testId,
              file: safe.path,
              name: chosen.name,
              ...(chosen.symbol === undefined || chosen.symbol === null ? {} : { symbol: chosen.symbol }),
              kind: chosen.kind,
              testFileDigest: safe.digest,
              dependencyDigest: chosen.dependencyDigest,
            },
          ],
        };
        timeSync(() => store.queryRecyclablePlan(query));
        timeSync(() => store.readTestMapTestRecords({ workspaceId: workspace.id, testIds: [chosen.testId] }));
        for (let index = 0; index < config.iterations.warmQuery; index += 1) {
          const timed = timeSync(() => store.queryRecyclablePlan(query));
          queryPlanSamples.push(timed.durationMs);
          if (timed.error !== undefined) notes.push(`${repoId}: queryRecyclablePlan error: ${timed.error}`);
          const targeted = timeSync(() =>
            store.readTestMapTestRecords({ workspaceId: workspace.id, testIds: [chosen.testId] }),
          );
          targetedReadSamples.push(targeted.durationMs);
          if (targeted.error !== undefined) notes.push(`${repoId}: readTestMapTestRecords error: ${targeted.error}`);
        }
        recycleStatus = "measured";
        recycleNote = `readTestMapSnapshot reloads the full ${String(snapshotRows.files)} files/${String(snapshotRows.edges)} edges/${String(snapshotRows.gaps)} gaps/${String(snapshotRows.tests)} tests; the hook now reads only selected test records (${String(targetedReadSamples.length)} samples) instead of reloading the snapshot`;
      }
    }
  }

  return {
    report: {
      coldFull,
      incremental: summarizeSamples(incrementalSamples),
      queryAffected: summarizeSamples(querySamples),
      selectTests: summarizeSamples(selectSamples),
      recycle: {
        status: recycleStatus,
        snapshotReloadMs: summarizeSamples(snapshotReloadSamples),
        snapshotRows,
        queryPlanMs: summarizeSamples(queryPlanSamples),
        targetedReadMs: summarizeSamples(targetedReadSamples),
        note: recycleNote,
      },
      ...(gapState === undefined ? {} : { gapState }),
      ...(incrementalMode === "skipped" ? {} : { incrementalMode }),
      ...(incrementalRows === undefined ? {} : { incrementalRows }),
    },
    snapshot,
    walked,
    sourceFile: fixtures.sourceFile,
    testFile: fixtures.testFile,
    coldOk,
    coldReason,
    incrementalMode,
  };
}

function skippedHookReport(skipReason: string, adapterIds: readonly string[]): HookReport {
  return {
    status: "skipped",
    skipReason,
    adapterIds,
    coldFirstEdit: { totalMs: 0, phases: zeroPhases(), outcome: "skipped" },
    steadyEdit: { total: summarizeSamples([]), phases: zeroPhases(), outcome: "skipped" },
    testFileEdit: { total: summarizeSamples([]), phases: zeroPhases(), outcome: "skipped" },
    timeouts: [],
  };
}

async function measureHook(input: {
  readonly tempDir: string;
  readonly root: string;
  readonly workspace: WorkspaceRef;
  readonly adapters: readonly Adapter[];
  readonly sourceFile: string | undefined;
  readonly testFile: string | undefined;
  readonly config: PerfConfig;
  readonly notes: string[];
  readonly repoId: string;
  readonly storeFailure?: string;
}): Promise<HookReport> {
  const { tempDir, root, workspace, adapters, sourceFile, testFile, config, notes, repoId } = input;
  const active = activeAdapters(root, adapters);
  const adapterIds = active.map((adapter) => adapter.id);
  if (input.storeFailure !== undefined) return skippedHookReport(input.storeFailure, adapterIds);
  if (active.length === 0) return skippedHookReport("no adapter detected for this repository", adapterIds);
  if (sourceFile === undefined) return skippedHookReport("no changed source file was available", adapterIds);
  const hookStorePath = join(tempDir, "hook-autotest.db");
  const opened = openAutotestStore({ databasePath: hookStorePath });
  if (opened.status !== "opened") return skippedHookReport(`hook store did not open: ${opened.reason}`, adapterIds);
  const hookStore = opened.store;
  const isNode = active.some((adapter) => adapter.id === "node-test");
  const runnerMode: "real-one-file" | "fake-shim" = isNode ? "real-one-file" : "fake-shim";
  notes.push(
    `${repoId}: hook adapters=${adapterIds.join(",")} runnerMode=${runnerMode}${runnerMode === "real-one-file" ? ` (bounded single affected file ${testFile ?? "none"}; parse attributed to that file)` : ""}`,
  );
  try {
    // Cold first edit: fresh store, map absent -> ensureTestMap does a full build inside the hook.
    appendFileSync(join(root, sourceFile), sourceComment(sourceFile, "cold"), "utf8");
    const cold = await runHookScenario({
      root,
      store: hookStore,
      workspace,
      adapters,
      changedFiles: [sourceFile],
      toolCallId: `perf-${repoId}-cold`,
      runFile: testFile,
      runnerMode,
      config,
    });

    // Steady-state edits: map already exists; modify the same source file each iteration.
    const steadyRuns: HookRunResult[] = [];
    for (let index = 0; index < config.iterations.hookSteady; index += 1) {
      appendFileSync(join(root, sourceFile), sourceComment(sourceFile, `steady-${String(index)}`), "utf8");
      steadyRuns.push(
        await runHookScenario({
          root,
          store: hookStore,
          workspace,
          adapters,
          changedFiles: [sourceFile],
          toolCallId: `perf-${repoId}-steady-${String(index)}`,
          runFile: testFile,
          runnerMode,
          config,
        }),
      );
    }

    // Test-file edits: TDD path; the hook should select changed tests directly without map ensure.
    let testFileEdit: HookSampleScenario = {
      total: summarizeSamples([]),
      phases: zeroPhases(),
      outcome: "skipped",
    };
    const timeouts: string[] = [];
    for (const run of [cold, ...steadyRuns]) {
      if (run.timeoutHit !== undefined) timeouts.push(run.timeoutHit);
    }
    if (testFile === undefined) {
      notes.push(`${repoId}: test-file edit hook skipped because no test file was enumerated`);
    } else {
      const testRuns: HookRunResult[] = [];
      for (let index = 0; index < config.iterations.hookSteady; index += 1) {
        appendFileSync(join(root, testFile), sourceComment(testFile, `test-${String(index)}`), "utf8");
        testRuns.push(
          await runHookScenario({
            root,
            store: hookStore,
            workspace,
            adapters,
            changedFiles: [testFile],
            toolCallId: `perf-${repoId}-test-${String(index)}`,
            runFile: testFile,
            runnerMode,
            config,
          }),
        );
      }
      for (const run of testRuns) {
        if (run.timeoutHit !== undefined) timeouts.push(run.timeoutHit);
      }
      testFileEdit = summarizeHookRuns(testRuns, uniqueOutcome);
      notes.push(
        `${repoId}: test-file edit hook runnerCalls=${testRuns.map((run) => run.runnerCalls).join(",")} mapEnsureCalls=${testRuns.map((run) => run.mapEnsureCalls).join(",")} snapshotReads=${testRuns.map((run) => run.snapshotReads).join(",")}`,
      );
    }
    const allRuns = [cold, ...steadyRuns];
    notes.push(
      `${repoId}: cold first edit mapEnsureCalls=${String(cold.mapEnsureCalls)} runnerCalls=${String(cold.runnerCalls)} outcome=${cold.outcome}; steady edit detectCalls=${steadyRuns.map((run) => run.detectCalls).join(",")} enumerateCalls=${steadyRuns.map((run) => run.enumerateCalls).join(",")} fingerprintCalls=${steadyRuns.map((run) => run.fingerprintCalls).join(",")} mapEnsureCalls=${steadyRuns.map((run) => run.mapEnsureCalls).join(",")} snapshotReads=${steadyRuns.map((run) => run.snapshotReads).join(",")} outcomes=${steadyRuns.map((run) => run.outcome).join(" | ")}`,
    );
    const snapshotRowSet = new Set(allRuns.flatMap((run) => run.snapshotRows.map((rows) => JSON.stringify(rows))));
    if (snapshotRowSet.size > 0) {
      const rows = JSON.parse([...snapshotRowSet][0] as string) as MapRows;
      notes.push(
        `${repoId}: hook snapshot reads observed=${allRuns.reduce((sum, run) => sum + run.snapshotReads, 0)}; full snapshot row shape files=${String(rows.files)} edges=${String(rows.edges)} gaps=${String(rows.gaps)} tests=${String(rows.tests)}`,
      );
    }
    return {
      status: "measured",
      skipReason: null,
      adapterIds,
      coldFirstEdit: { totalMs: cold.totalMs, phases: cold.phases, outcome: cold.outcome },
      steadyEdit: summarizeHookRuns(steadyRuns, uniqueOutcome),
      testFileEdit,
      timeouts,
    };
  } catch (error) {
    return skippedHookReport(`hook measurement failed: ${error instanceof Error ? error.message : String(error)}`, adapterIds);
  } finally {
    hookStore.close();
  }
}

function skippedStructuralReport(skipReason: string, indexInit: StructuralReport["indexInit"]): StructuralReport {
  return {
    status: "skipped",
    skipReason,
    indexInit,
    statusSpawnMs: summarizeSamples([]),
    searchMs: summarizeSamples([]),
    relationshipsMs: summarizeSamples([]),
    impactMs: summarizeSamples([]),
    exploreLikeMs: summarizeSamples([]),
    spawns: summarizeSpawnOpportunity([]),
    timeoutHits: 0,
  };
}

function createCountingRunner(inner: CommandRunner, spawns: SpawnRecord[]): CommandRunner {
  return {
    async run(command: string, request: CommandRequest): Promise<CommandResult> {
      const started = performance.now();
      const result = await inner.run(command, request);
      spawns.push({ command, args: [...request.args], durationMs: performance.now() - started });
      return result;
    },
  };
}

function structuralContext(root: string, deadlineMs: number): RequestContext {
  return {
    workspace: { id: `perf-structural-${basename(root)}`, root },
    sessionId: "perf-session",
    branchId: "perf-branch",
    callId: "perf-call",
    role: "worker",
    modelProfile: "universal",
    authorizedScope: { readRoots: [root], allowedTools: ["read"], policyVersion: "perf-1" },
    deadlineMs,
    signal: new AbortController().signal,
  };
}

function outcomeStatusOf(outcome: unknown): string {
  if (typeof outcome === "object" && outcome !== null && typeof (outcome as { status?: unknown }).status === "string") {
    return (outcome as { status: string }).status;
  }
  return "unknown";
}

function firstItemName(outcome: unknown): string | undefined {
  if (typeof outcome !== "object" || outcome === null) return undefined;
  const value = (outcome as { value?: unknown }).value;
  if (typeof value !== "object" || value === null) return undefined;
  const items = (value as { items?: unknown }).items;
  if (!Array.isArray(items) || items.length === 0) return undefined;
  const first = items[0];
  if (typeof first !== "object" || first === null) return undefined;
  const name = (first as { name?: unknown }).name;
  return typeof name === "string" ? name : undefined;
}

async function measureStructural(input: {
  readonly root: string;
  readonly sourceFile: string | undefined;
  readonly config: PerfConfig;
  readonly notes: string[];
  readonly repoId: string;
}): Promise<StructuralReport> {
  const { root, sourceFile, config, notes, repoId } = input;
  if (!commandAvailable("codegraph")) {
    notes.push(`${repoId}: structural CLI skipped because codegraph binary was not found on PATH`);
    return skippedStructuralReport("codegraph binary was not found on PATH", {
      status: "skipped",
      durationMs: 0,
      detail: "codegraph binary missing",
    });
  }
  const initRunner = createCommandRunner();
  const initTimed = await timeAsync(() =>
    initRunner.run("codegraph", {
      args: ["init", "-y", root],
      cwd: root,
      timeoutMs: config.codegraphInitTimeoutMs,
      maxOutputBytes: 512 * 1024,
    }),
  );
  let indexInit: StructuralReport["indexInit"];
  let timeoutHits = 0;
  const initResult = initTimed.value;
  if (initTimed.error !== undefined) {
    indexInit = { status: "failed", durationMs: initTimed.durationMs, detail: initTimed.error };
  } else if (initResult === undefined) {
    indexInit = { status: "failed", durationMs: initTimed.durationMs, detail: "init produced no result" };
  } else if (initResult.timedOut) {
    indexInit = {
      status: "timeout",
      durationMs: initTimed.durationMs,
      detail: `codegraph init exceeded ${String(config.codegraphInitTimeoutMs)}ms budget`,
    };
    timeoutHits += 1;
  } else if (initResult.spawnErrorCode !== undefined) {
    indexInit = { status: "failed", durationMs: initTimed.durationMs, detail: `spawn ${initResult.spawnErrorCode}` };
  } else if (initResult.exitCode !== 0) {
    indexInit = {
      status: "failed",
      durationMs: initTimed.durationMs,
      detail: (initResult.stderr || initResult.stdout).split("\n")[0]?.trim() || `exit ${String(initResult.exitCode)}`,
    };
  } else {
    indexInit = {
      status: "built",
      durationMs: initTimed.durationMs,
      detail: initResult.stdout.split("\n")[0]?.trim() || "initialized",
    };
  }
  notes.push(
    `${repoId}: codegraph init ${indexInit.status} in ${indexInit.durationMs.toFixed(2)}ms (${indexInit.detail})`,
  );

  const spawns: SpawnRecord[] = [];
  const countingRunner = createCountingRunner(createCommandRunner(), spawns);
  const provider = createCodegraphProvider({
    runner: countingRunner,
    statusTimeoutMs: Math.min(5_000, config.structuralDeadlineMs),
    queryTimeoutMs: config.structuralDeadlineMs,
    syncTimeoutMs: config.codegraphInitTimeoutMs,
    maxOutputBytes: 256 * 1024,
  });
  const ctx = (): RequestContext => structuralContext(root, config.structuralDeadlineMs);
  const openSamples: number[] = [];
  const searchSamples: number[] = [];
  const relationshipSamples: number[] = [];
  const impactSamples: number[] = [];
  const exploreSamples: number[] = [];
  let status = "measured";
  let skipReason: string | null = null;
  let firstExploreSpawns: readonly SpawnRecord[] | undefined;

  // Measure open/status even when init failed so the absent-index status spawn is visible.
  const openedTimed = await timeAsync(() => provider.open(ctx()));
  openSamples.push(openedTimed.durationMs);
  const opened = openedTimed.value;
  if (indexInit.status !== "built") {
    status = "skipped";
    skipReason = `codegraph index init ${indexInit.status}: ${indexInit.detail}`;
  } else if (opened === undefined || (opened.status !== "ready" && opened.status !== "dirty")) {
    status = "skipped";
    skipReason =
      openedTimed.error !== undefined
        ? `provider open error: ${openedTimed.error}`
        : `provider open returned ${outcomeStatusOf(opened)}${opened !== undefined && "detail" in opened && typeof opened.detail === "string" ? `: ${opened.detail}` : ""}`;
  }

  if (status === "measured") {
    const [term1, term2] = pickSearchTerms(sourceFile, root);
    notes.push(`${repoId}: structural search terms=${JSON.stringify([term1, term2])}`);
    for (let index = 0; index < config.iterations.structural; index += 1) {
      if (index > 0) {
        const openTimed = await timeAsync(() => provider.open(ctx()));
        openSamples.push(openTimed.durationMs);
        if (outcomeStatusOf(openTimed.value) !== "ready" && outcomeStatusOf(openTimed.value) !== "dirty") {
          timeoutHits += 1;
          notes.push(`${repoId}: structural open sample ${String(index)} non-ready status=${outcomeStatusOf(openTimed.value)}`);
        }
      }
      const beforeExplore = spawns.length;
      const search1 = await timeAsync(() => provider.search(ctx(), { term: term1, limit: 5 }));
      searchSamples.push(search1.durationMs);
      if (outcomeStatusOf(search1.value) === "timeout") timeoutHits += 1;
      const symbol = firstItemName(search1.value) ?? term1;
      const search2 = await timeAsync(() => provider.search(ctx(), { term: term2, limit: 5 }));
      searchSamples.push(search2.durationMs);
      if (outcomeStatusOf(search2.value) === "timeout") timeoutHits += 1;
      const relationships = await timeAsync(() =>
        provider.relationships(ctx(), { direction: "callers", symbol, limit: 5 }),
      );
      relationshipSamples.push(relationships.durationMs);
      if (outcomeStatusOf(relationships.value) === "timeout") timeoutHits += 1;
      exploreSamples.push(search1.durationMs + search2.durationMs + relationships.durationMs);
      if (firstExploreSpawns === undefined) firstExploreSpawns = spawns.slice(beforeExplore);
      const impact = await timeAsync(() => provider.impact(ctx(), { symbol, depth: 2, limit: 5 }));
      impactSamples.push(impact.durationMs);
      if (outcomeStatusOf(impact.value) === "timeout") timeoutHits += 1;
      if (index === 0) {
        notes.push(
          `${repoId}: structural outcomes open=${outcomeStatusOf(opened)} search1=${outcomeStatusOf(search1.value)} search2=${outcomeStatusOf(search2.value)} relationships=${outcomeStatusOf(relationships.value)} impact=${outcomeStatusOf(impact.value)}`,
        );
      }
    }
  }

  const spawnSummary = summarizeSpawnOpportunity(spawns);
  if (firstExploreSpawns !== undefined) {
    const exploreSpawnSummary = summarizeSpawnOpportunity(firstExploreSpawns);
    notes.push(
      `${repoId}: explore-like sequence (2 searches + relationship expansion) spawned ${String(exploreSpawnSummary.totalSpawns)} processes (${String(exploreSpawnSummary.statusSpawns)} status, ${String(exploreSpawnSummary.querySpawns)} query); status-cache estimate saves ${String(exploreSpawnSummary.statusCacheSavedSpawns)} spawn(s) / ${exploreSpawnSummary.statusCacheSavedMs.toFixed(2)}ms per sequence`,
    );
  }
  notes.push(
    `${repoId}: structural measured spawns total=${String(spawnSummary.totalSpawns)} (status=${String(spawnSummary.statusSpawns)}, query=${String(spawnSummary.querySpawns)})`,
  );

  return {
    status,
    skipReason,
    indexInit,
    statusSpawnMs: summarizeSamples(openSamples),
    searchMs: summarizeSamples(searchSamples),
    relationshipsMs: summarizeSamples(relationshipSamples),
    impactMs: summarizeSamples(relationshipSamples.length === 0 ? [] : impactSamples),
    exploreLikeMs: summarizeSamples(exploreSamples),
    spawns: spawnSummary,
    timeoutHits,
  };
}

function readOracleSummary(): OracleReportSummary {
  const path = join(REPORTS_DIR, "oracle-matrix.json");
  const source = "benchmarks/autotest/reports/oracle-matrix.json";
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as {
      metrics?: {
        totalCases?: number;
        passedCases?: number;
        failedCases?: number;
        totalTestsSaved?: number;
        maxSelectionLatencyMs?: number;
        avgSelectionLatencyMs?: number;
      };
      zeroEscapedFailures?: boolean;
    };
    const metrics = parsed.metrics;
    if (metrics === undefined) throw new Error("oracle report has no metrics");
    return {
      status: "loaded",
      source,
      totalCases: metrics.totalCases ?? 0,
      passedCases: metrics.passedCases ?? 0,
      failedCases: metrics.failedCases ?? 0,
      zeroEscapedFailures: parsed.zeroEscapedFailures === true,
      testsSaved: metrics.totalTestsSaved ?? 0,
      selectionLatencyMaxMs: metrics.maxSelectionLatencyMs ?? 0,
      selectionLatencyAvgMs: metrics.avgSelectionLatencyMs ?? 0,
    };
  } catch (error) {
    return {
      status: "not-run",
      source,
      totalCases: 0,
      passedCases: 0,
      failedCases: 0,
      zeroEscapedFailures: false,
      testsSaved: 0,
      selectionLatencyMaxMs: 0,
      selectionLatencyAvgMs: 0,
      ...(error instanceof Error ? { detail: error.message } : {}),
    } as OracleReportSummary;
  }
}

function skippedRepoReport(input: {
  readonly id: string;
  readonly description: string;
  readonly skipReason: string;
  readonly sourceFileCount: number;
}): RepoPerfReport {
  return {
    id: input.id,
    description: input.description,
    status: "skipped",
    skipReason: input.skipReason,
    sourceFileCount: input.sourceFileCount,
    map: {
      coldFull: {
        durationMs: 0,
        filesWalked: 0,
        filesHashed: 0,
        filesExtracted: 0,
        testsEnumerated: 0,
        rowsWritten: zeroRows(),
      },
      incremental: summarizeSamples([]),
      queryAffected: summarizeSamples([]),
      selectTests: summarizeSamples([]),
      recycle: {
        status: "skipped",
        snapshotReloadMs: summarizeSamples([]),
        snapshotRows: zeroRows(),
        queryPlanMs: summarizeSamples([]),
        note: input.skipReason,
      },
    },
    hook: skippedHookReport(input.skipReason, []),
    structural: skippedStructuralReport(input.skipReason, {
      status: "skipped",
      durationMs: 0,
      detail: input.skipReason,
    }),
  };
}

async function measureRepo(input: {
  readonly fixture: ResolvedRepoFixture;
  readonly config: PerfConfig;
  readonly notes: string[];
}): Promise<RepoPerfReport> {
  const { fixture, config, notes } = input;
  const tempDir = mkdtempSync(join(tmpdir(), `autotest-perf-${fixture.id}-`));
  const root = join(tempDir, "workspace");
  try {
    const copied = copyWithoutCaches(fixture.sourcePath, root);
    const canonicalRoot = canonicalWorkspaceRoot(root) ?? root;
    const workspace: WorkspaceRef = { id: `perf-${fixture.id}`, root: canonicalRoot };
    const adapters = [...createDefaultAdapters()];
    const envFingerprint = captureEnvFingerprint({ env: {} });
    const mainOpen = openAutotestStore({ databasePath: join(tempDir, "autotest.db") });
    if (mainOpen.status !== "opened") {
      const reason = `store did not open: ${mainOpen.reason}`;
      notes.push(`${fixture.id}: ${reason}`);
      return skippedRepoReport({
        id: fixture.id,
        description: fixture.description,
        skipReason: reason,
        sourceFileCount: copied.files.length,
      });
    }
    const store = mainOpen.store;
    try {
      const map = measureMapAndSelection({
        root: canonicalRoot,
        workspace,
        store,
        adapters,
        envFingerprint,
        config,
        notes,
        repoId: fixture.id,
      });
      if (!map.coldOk) {
        const reason = `cold map build failed: ${map.coldReason}`;
        notes.push(`${fixture.id}: ${reason}`);
        return {
          ...skippedRepoReport({
            id: fixture.id,
            description: fixture.description,
            skipReason: reason,
            sourceFileCount: copied.files.length,
          }),
          map: map.report,
        };
      }
      const hook = await measureHook({
        tempDir,
        root: canonicalRoot,
        workspace,
        adapters,
        sourceFile: map.sourceFile,
        testFile: map.testFile,
        config,
        notes,
        repoId: fixture.id,
      });
      const structural = await measureStructural({
        root: canonicalRoot,
        sourceFile: map.sourceFile,
        config,
        notes,
        repoId: fixture.id,
      });
      return {
        id: fixture.id,
        description: fixture.description,
        status: "measured",
        skipReason: null,
        sourceFileCount: copied.files.length,
        map: map.report,
        hook,
        structural,
      };
    } finally {
      store.close();
    }
  } catch (error) {
    const reason = `benchmark failed: ${error instanceof Error ? error.message : String(error)}`;
    notes.push(`${fixture.id}: ${reason}`);
    return skippedRepoReport({
      id: fixture.id,
      description: fixture.description,
      skipReason: reason,
      sourceFileCount: 0,
    });
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function parseCliArgs(argv: readonly string[]): {
  readonly mode: RunMode;
  readonly reportDir: string;
  readonly repoIds: readonly string[] | undefined;
  readonly reportName: string;
} {
  let mode: RunMode = "full";
  let reportDir = REPORTS_DIR;
  let repoIds: string[] | undefined;
  let reportName = "perf-after";
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) continue;
    if (arg === "--quick") mode = "quick";
    else if (arg === "--full") mode = "full";
    else if (arg === "--repos") {
      const value = argv[index + 1];
      if (value !== undefined) {
        repoIds = value.split(",").map((entry) => entry.trim()).filter((entry) => entry.length > 0);
        index += 1;
      }
    } else if (arg.startsWith("--repos=")) {
      repoIds = arg.slice("--repos=".length).split(",").map((entry) => entry.trim()).filter((entry) => entry.length > 0);
    } else if (arg === "--report-dir") {
      const value = argv[index + 1];
      if (value !== undefined) {
        reportDir = resolve(value);
        index += 1;
      }
    } else if (arg.startsWith("--report-dir=")) {
      reportDir = resolve(arg.slice("--report-dir=".length));
    } else if (arg === "--report-name") {
      const value = argv[index + 1];
      if (value !== undefined) {
        reportName = value;
        index += 1;
      }
    } else if (arg.startsWith("--report-name=")) {
      reportName = arg.slice("--report-name=".length);
    }
  }
  return { mode, reportDir, repoIds, reportName };
}

export async function runPerfBenchmark(options: {
  readonly mode: RunMode;
  readonly reportDir?: string;
  readonly repoIds?: readonly string[];
  readonly fixtures?: readonly RepoFixtureSpec[];
  readonly writeReports?: boolean;
  readonly reportName?: string;
}): Promise<PerfBaselineReport> {
  const config = perfConfigForMode(options.mode);
  const resolved = resolveRepoFixtures(options.fixtures ?? DEFAULT_REPO_FIXTURES, {
    cacheRoot: CACHE_ROOT,
    selfRoot: SELF_ROOT,
    exists: existingPath,
  });
  const selectedFixtures =
    options.repoIds === undefined
      ? resolved.fixtures
      : resolved.fixtures.filter((fixture) => options.repoIds?.includes(fixture.id) === true);
  const requestedSkips = resolved.skipped.filter(
    (entry) => options.repoIds === undefined || options.repoIds.includes(entry.repo),
  );
  const notes: string[] = [
    `All measurements ran on temp copies (excluded caches: ${[...EXCLUDED_COPY_DIRS].sort().join(", ")}) and never touched cached repos or the working tree.`,
    "Phase timings are instrumented wrapper totals and may nest (for example map-ensure includes its own detect/enumerate/fingerprint/store calls); steady/test hook phases are means across samples.",
  ];
  if (options.repoIds !== undefined) {
    notes.push(`Repository filter applied: ${options.repoIds.join(",")}`);
  }
  const repos: RepoPerfReport[] = [];
  for (const fixture of selectedFixtures) {
    notes.push(`Starting repository ${fixture.id}...`);
    repos.push(await measureRepo({ fixture, config, notes }));
  }
  const skippedRepos: SkippedRepoFixture[] = [
    ...requestedSkips,
    ...repos
      .filter((repo) => repo.status === "skipped" && repo.skipReason !== null)
      .map((repo) => ({ repo: repo.id, reason: repo.skipReason as string })),
  ];
  const report = buildPerfReport({
    mode: options.mode,
    iterations: {
      incremental: config.iterations.incremental,
      warmQuery: config.iterations.warmQuery,
      hookSteady: config.iterations.hookSteady,
    },
    environment: {
      node: process.versions.node,
      platform: process.platform,
      arch: process.arch,
      codegraphAvailable: commandAvailable("codegraph"),
    },
    repos,
    skippedRepos,
    oracle: readOracleSummary(),
    notes,
  });
  const violations = validatePerfReportShape(report);
  if (violations.length > 0) {
    throw new Error(`perf report shape invalid: ${violations.join("; ")}`);
  }
  if (options.writeReports !== false) {
    const reportDir = options.reportDir ?? REPORTS_DIR;
    const reportName = options.reportName ?? "perf-baseline";
    mkdirSync(reportDir, { recursive: true });
    writeFileSync(join(reportDir, `${reportName}.json`), `${JSON.stringify(report, null, 2)}\n`, "utf8");
    writeFileSync(join(reportDir, `${reportName}.md`), formatPerfMarkdown(report), "utf8");
  }
  return report;
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  const report = await runPerfBenchmark({
    mode: args.mode,
    reportDir: args.reportDir,
    reportName: args.reportName,
    ...(args.repoIds === undefined ? {} : { repoIds: args.repoIds }),
  });
  process.stdout.write(`${formatPerfMarkdown(report)}\n`);
}

const invokedPath = process.argv[1];
if (invokedPath !== undefined && import.meta.url === pathToFileURL(resolve(invokedPath)).href) {
  await main();
}
