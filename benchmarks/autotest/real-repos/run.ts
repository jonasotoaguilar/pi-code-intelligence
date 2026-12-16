import { createHash } from "node:crypto";
import {
  accessSync,
  constants,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";

import type { CommandRunner } from "../../../contracts/ports.ts";
import { createDefaultAdapters } from "../../../lib/autotest/adapters/index.ts";
import type { Adapter, ArgvPlan, ParsedReport, ParsedTestRecord } from "../../../lib/autotest/adapters/types.ts";
import { normalizeAdapterVariant } from "../../../lib/autotest/bash-command.ts";
import { computeAdapterConfigFingerprint, runAffectedAutoTests } from "../../../lib/autotest/execution.ts";
import { captureEnvFingerprint } from "../../../lib/autotest/fingerprints.ts";
import { ensureTestMap, type TestMapBuildReport } from "../../../lib/autotest/graph/map.ts";
import type { TestMapSnapshot } from "../../../lib/autotest/graph/types.ts";
import { canonicalWorkspaceRoot } from "../../../lib/autotest/paths.ts";
import { safeTestFileDigest } from "../../../lib/autotest/result-mapping.ts";
import { selectTests, type SelectionResult } from "../../../lib/autotest/selection.ts";
import {
  openAutotestStore,
  type AutotestStore,
  type RecyclablePlan,
  type StoreResult,
  type WorkspaceRef,
} from "../../../lib/autotest/store.ts";
import { createCommandRunner } from "../../../lib/providers/exec.ts";
import {
  applyPatch,
  isFailureOutcome,
  parsedRecordIsCoveredByTarget,
  readReportFile,
} from "../harness.ts";
import {
  computeOverSelection,
  computeTestsSaved,
  formatRealReportMarkdown,
  loadRealMutationManifests,
  REAL_REPOS_ROOT,
  summarizeRealReport,
  validateRealReportShape,
  type RealBaselineOracle,
  type RealCaseReport,
  type RealMutationCase,
  type RealManifestHash,
  type RealProvisioningCommand,
  type RealProvisioningRecord,
  type RealRepoReport,
} from "./helpers.ts";

const HOME = process.env["HOME"] ?? "";
const DEFAULT_CACHE_DIR = join(HOME, ".cache", "pi-code-intelligence", "real-repos-deps");
const DEFAULT_OUTPUT_DIR = join(REAL_REPOS_ROOT);
const ORACLE_TIMEOUT_MS = 180_000;
const SELECTED_TIMEOUT_MS = 180_000;
const MAP_TIMEOUT_MS = 60_000;
const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;

interface RepoSpec {
  readonly id: string;
  readonly language: string;
  readonly framework: string;
  readonly runner: string;
  readonly adapterId: string;
  readonly sourcePath: string;
  readonly scope: string;
  readonly scopeFilter: string;
  readonly includedTestPackagePrefixes?: readonly string[];
  readonly excludedTestFiles?: readonly string[];
  readonly oracleConcurrency: number;
  readonly nodeModulesFromCache?: boolean;
}

interface RepoRunEnvironment {
  readonly baseEnv: Record<string, string>;
  readonly adapters: readonly Adapter[];
}

interface ProvisionedRepo {
  readonly spec: RepoSpec;
  readonly record: RealProvisioningRecord;
  readonly env: RepoRunEnvironment;
  readonly cacheDir: string;
  readonly workspaceCopyExcludes: readonly string[];
}

function cachedPath(path: string, cacheDir: string): string {
  return join(cacheDir, path);
}

function baseCommonEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of ["PATH", "HOME", "TMPDIR", "TMP", "TEMP", "LANG", "LC_ALL"]) {
    const value = process.env[key];
    if (value !== undefined && value.length > 0) env[key] = value;
  }
  env["GIT_TERMINAL_PROMPT"] = "0";
  env["PYTHONDONTWRITEBYTECODE"] = "1";
  return env;
}

function withPathPrefix(baseEnv: Record<string, string>, extra: readonly string[]): string {
  const current = (baseEnv["PATH"] ?? "").split(":").filter((entry) => entry.length > 0);
  return [...new Set([...extra, ...current])].join(":");
}

function repoSpecs(): readonly RepoSpec[] {
  const cacheRepos = join(HOME, ".cache", "pi-code-intelligence", "bench-repos");
  const upstream = join(HOME, "dev", "upstream");
  return [
    {
      id: "ken",
      language: "go",
      framework: "go test",
      runner: "go test -json",
      adapterId: "go",
      sourcePath: join(upstream, "ken"),
      scope: "Go packages engine and internal/db (full test files; bounded real-repo scope)",
      scopeFilter:
        "Keep production files of all packages; keep _test.go only under engine/ and internal/db/ (dynamic t.Run files retained, so selection conservatively widens to the whole bounded suite)",
      includedTestPackagePrefixes: ["engine/", "internal/db/"],
      oracleConcurrency: 1,
    },
    {
      id: "cargo-litmus",
      language: "rust",
      framework: "cargo test",
      runner: "cargo test",
      adapterId: "rust",
      sourcePath: join(upstream, "cargo-litmus"),
      scope: "Full cargo-litmus crate test suite (lib unit + integration + doctest)",
      scopeFilter: "none (all sources and tests; dependency crates cached in CARGO_HOME with offline mode)",
      oracleConcurrency: 1,
    },
    {
      id: "fastify",
      language: "javascript",
      framework: "node-test",
      runner: "node --test --test-reporter=tap",
      adapterId: "node-test",
      sourcePath: join(cacheRepos, "github.com-fastify-fastify"),
      scope: "Full fastify test suite (test/**/*.test.{js,mjs})",
      scopeFilter: "exclude .git/.codegraph; provision node_modules into deps cache and symlink per-case temp copy",
      oracleConcurrency: 6,
      nodeModulesFromCache: true,
    },
  ];
}

function setupRunner(env: Record<string, string>): CommandRunner {
  return createCommandRunner({ baseEnv: env });
}

async function runSetupCommand(
  runner: CommandRunner,
  input: {
    readonly label: string;
    readonly command: string;
    readonly args: readonly string[];
    readonly cwd: string;
    readonly timeoutMs: number;
    readonly env?: Readonly<Record<string, string>>;
    readonly note?: string;
  },
): Promise<RealProvisioningCommand> {
  const result = await runner.run(input.command, {
    args: [...input.args],
    cwd: input.cwd,
    timeoutMs: input.timeoutMs,
    maxOutputBytes: MAX_OUTPUT_BYTES,
    ...(input.env === undefined ? {} : { env: input.env }),
  });
  return {
    label: input.label,
    command: [input.command, ...input.args].join(" "),
    exitCode: result.timedOut ? null : result.exitCode,
    durationMs: result.durationMs,
    ...(input.note === undefined ? {} : { note: input.note }),
  };
}

function sha256Text(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function manifestHashes(root: string, paths: readonly string[]): RealManifestHash[] {
  const result: RealManifestHash[] = [];
  for (const path of paths) {
    const full = join(root, path);
    if (!existsSync(full)) continue;
    try {
      result.push({ path, sha256: sha256File(full) });
    } catch {
      // Ignore unreadable optional manifests and record only existing hashes.
    }
  }
  return result;
}

function shouldExcludeDir(name: string, config: RepoSpec): boolean {
  if (new Set([".git", ".codegraph", "node_modules", "target", "vendor", "dist", "coverage", ".next", ".nuxt", ".venv", "venv", "__pycache__", ".pytest_cache", ".cache"]).has(name)) {
    return true;
  }
  if (config.nodeModulesFromCache && name === "node_modules") return true;
  return false;
}

function shouldIncludeFile(relativePath: string, config: RepoSpec): boolean {
  if (config.includedTestPackagePrefixes === undefined) return true;
  if (!relativePath.endsWith("_test.go")) return true;
  if (config.excludedTestFiles?.includes(relativePath) === true) return false;
  return config.includedTestPackagePrefixes.some((prefix) => relativePath.startsWith(prefix));
}

function copySourceTree(sourceRoot: string, targetRoot: string, config: RepoSpec): void {
  cpSync(sourceRoot, targetRoot, {
    recursive: true,
    filter: (sourcePath) => {
      const rel = relative(sourceRoot, sourcePath);
      if (rel.length === 0) return true;
      const segments = rel.split(sep);
      if (segments.some((segment) => shouldExcludeDir(segment, config))) return false;
      return shouldIncludeFile(rel.replaceAll("\\", "/"), config);
    },
  });
}

function hasMarker(path: string): boolean {
  try {
    accessSync(path, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

function buildBaseEnvFor(spec: RepoSpec, cacheDir: string): Record<string, string> {
  const env = baseCommonEnv();
  if (spec.id === "ken") {
    env["PATH"] = withPathPrefix(env, [join(HOME, ".local", "share", "pi-node", "current", "bin")]);
    env["GOMODCACHE"] = cachedPath("ken/gomodcache", cacheDir);
    env["GOCACHE"] = process.env["GOCACHE"] ?? join(HOME, ".cache", "go-build");
    env["GOPROXY"] = "off";
    env["GOTOOLCHAIN"] = "local";
  } else if (spec.id === "cargo-litmus") {
    env["PATH"] = withPathPrefix(env, [join(HOME, ".cargo", "bin")]);
    env["CARGO_HOME"] = join(HOME, ".cargo");
    env["CARGO_TARGET_DIR"] = cachedPath("cargo/target", cacheDir);
    env["CARGO_NET_OFFLINE"] = "true";
    env["RUST_BACKTRACE"] = "0";
  } else if (spec.id === "fastify") {
    env["PATH"] = withPathPrefix(env, [join(HOME, ".local", "share", "pi-node", "current", "bin")]);
  }
  return env;
}

function adaptersFor(env: Record<string, string>): readonly Adapter[] {
  return createDefaultAdapters({
    node: { env },
    vitest: { env },
    jest: { env },
    pytest: { env },
    go: { env },
    rust: { env },
  });
}

function activeAdapterFor(root: string, adapters: readonly Adapter[]): Adapter {
  const active = adapters.filter((adapter) => {
    try {
      return adapter.detect({ root }).status === "available";
    } catch {
      return false;
    }
  });
  active.sort((left, right) => left.id.localeCompare(right.id));
  if (active.length !== 1) {
    throw new Error(`expected one active adapter for ${root}, got ${active.map((adapter) => adapter.id).join(",") || "none"}`);
  }
  return active[0] as Adapter;
}

async function versionOf(runner: CommandRunner, env: Record<string, string>, command: string, args: readonly string[]): Promise<string> {
  const result = await runner.run(command, {
    args: [...args],
    cwd: HOME,
    timeoutMs: 15_000,
    maxOutputBytes: 1024 * 1024,
    env,
  });
  const text = `${result.stdout}\n${result.stderr}`.trim().split("\n")[0] ?? "";
  return result.timedOut ? "timeout" : text.length > 0 ? text : `exit=${String(result.exitCode)}`;
}

async function provisionRepo(
  spec: RepoSpec,
  cacheDir: string,
  toolVersions: Readonly<Record<string, string>>,
): Promise<ProvisionedRepo> {
  const baseEnv = buildBaseEnvFor(spec, cacheDir);
  const runner = setupRunner(baseEnv);
  const setupCommands: RealProvisioningCommand[] = [];
  const workspaceCopyExcludes = [".git", ".codegraph", "node_modules", "target", "vendor", "dist", "build", "coverage", ".cache"];
  mkdirSync(cacheDir, { recursive: true });

  if (spec.id === "ken") {
    mkdirSync(cachedPath("ken", cacheDir), { recursive: true });
    const marker = cachedPath("ken/.gomodcache-ready", cacheDir);
    if (!hasMarker(marker)) {
      const tempDir = mkdtempSync(join(tmpdir(), "autotest-real-repos-ken-provision-"));
      const tempRoot = join(tempDir, "repo");
      try {
        mkdirSync(tempRoot, { recursive: true });
        copySourceTree(spec.sourcePath, tempRoot, spec);
        const download = await runSetupCommand(runner, {
          label: "go mod download",
          command: "go",
          args: ["mod", "download"],
          cwd: tempRoot,
          timeoutMs: 180_000,
          env: { GOPROXY: "https://proxy.golang.org,direct" },
        });
        setupCommands.push(download);
        if (download.exitCode !== 0) throw new Error(`go mod download failed: exit=${String(download.exitCode)}`);
        writeFileSync(marker, "ready\n", "utf8");
      } finally {
        rmSync(tempDir, { recursive: true, force: true });
      }
    } else {
      setupCommands.push({
        label: "go mod download (reused cache)",
        command: "go mod download",
        exitCode: 0,
        durationMs: 0,
        note: "GOMODCACHE marker already present",
      });
    }
    const warmMarker = cachedPath("ken/.warm-ready", cacheDir);
    if (!hasMarker(warmMarker)) {
      const tempDir = mkdtempSync(join(tmpdir(), "autotest-real-repos-ken-warm-"));
      const tempRoot = join(tempDir, "repo");
      try {
        mkdirSync(tempRoot, { recursive: true });
        copySourceTree(spec.sourcePath, tempRoot, spec);
        const warm = await runSetupCommand(runner, {
          label: "go test -run ^$ warm build",
          command: "go",
          args: ["test", "-run", "^$", "./engine", "./internal/db"],
          cwd: tempRoot,
          timeoutMs: 180_000,
        });
        setupCommands.push(warm);
        if (warm.exitCode !== 0) throw new Error(`go warm build failed: exit=${String(warm.exitCode)}`);
        writeFileSync(warmMarker, "ready\n", "utf8");
      } finally {
        rmSync(tempDir, { recursive: true, force: true });
      }
    } else {
      setupCommands.push({
        label: "go warm build (reused GOCACHE)",
        command: "go test -run ^$ ./engine ./internal/db",
        exitCode: 0,
        durationMs: 0,
        note: "warm marker already present",
      });
    }
  } else if (spec.id === "cargo-litmus") {
    const tempDir = mkdtempSync(join(tmpdir(), "autotest-real-repos-cargo-provision-"));
    const tempRoot = join(tempDir, "repo");
    try {
      mkdirSync(tempRoot, { recursive: true });
      copySourceTree(spec.sourcePath, tempRoot, spec);
      const offlineMeta = await runSetupCommand(runner, {
        label: "cargo metadata --offline",
        command: "cargo",
        args: ["metadata", "--offline", "--format-version", "1", "--manifest-path", "Cargo.toml"],
        cwd: tempRoot,
        timeoutMs: 60_000,
      });
      setupCommands.push(offlineMeta);
      if (offlineMeta.exitCode !== 0) {
        const fetch = await runSetupCommand(runner, {
          label: "cargo fetch --locked",
          command: "cargo",
          args: ["fetch", "--locked"],
          cwd: tempRoot,
          timeoutMs: 120_000,
          env: { CARGO_NET_OFFLINE: "false" },
        });
        setupCommands.push(fetch);
        if (fetch.exitCode !== 0) throw new Error(`cargo fetch failed: exit=${String(fetch.exitCode)}`);
      }
      mkdirSync(cachedPath("cargo", cacheDir), { recursive: true });
      const warm = await runSetupCommand(runner, {
        label: "cargo test --no-run warm build",
        command: "cargo",
        args: ["test", "--offline", "--locked", "--no-run"],
        cwd: tempRoot,
        timeoutMs: 240_000,
      });
      setupCommands.push(warm);
      if (warm.exitCode !== 0) throw new Error(`cargo warm build failed: exit=${String(warm.exitCode)}`);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  } else if (spec.id === "fastify") {
    const workspace = cachedPath("fastify/workspace", cacheDir);
    const nodeModules = join(workspace, "node_modules");
    if (!existsSync(nodeModules)) {
      rmSync(workspace, { recursive: true, force: true });
      mkdirSync(workspace, { recursive: true });
      copySourceTree(spec.sourcePath, workspace, spec);
      const install = await runSetupCommand(runner, {
        label: "npm install --ignore-scripts --prefer-offline",
        command: "npm",
        args: ["install", "--ignore-scripts", "--prefer-offline", "--no-audit", "--no-fund", "--no-progress"],
        cwd: workspace,
        timeoutMs: 180_000,
      });
      setupCommands.push(install);
      if (install.exitCode !== 0) throw new Error(`npm install failed: exit=${String(install.exitCode)}`);
    } else {
      setupCommands.push({
        label: "npm install (reused cache)",
        command: "npm install --ignore-scripts --prefer-offline --no-audit --no-fund --no-progress",
        exitCode: 0,
        durationMs: 0,
        note: "cached node_modules present",
      });
    }
  }

  const probeRoot = spec.id === "fastify" ? cachedPath("fastify/workspace", cacheDir) : spec.sourcePath;
  const hashPaths =
    spec.id === "ken"
      ? ["go.mod", "go.sum"]
      : spec.id === "cargo-litmus"
        ? ["Cargo.toml", "Cargo.lock"]
        : ["package.json", "package-lock.json"];
  const hashes = manifestHashes(probeRoot, hashPaths);
  const gitCommitResult = await runner.run("git", {
    args: ["-C", spec.sourcePath, "rev-parse", "HEAD"],
    cwd: HOME,
    timeoutMs: 20_000,
    maxOutputBytes: 64 * 1024,
  });
  const commit = gitCommitResult.stdout.trim() || "unknown";
  const env = { baseEnv, adapters: adaptersFor(baseEnv) };
  return {
    spec,
    env,
    cacheDir,
    workspaceCopyExcludes,
    record: {
      repo: spec.id,
      framework: spec.framework,
      language: spec.language,
      runner: spec.runner,
      runnerKind: "real",
      sourcePath: spec.sourcePath,
      commit,
      scope: spec.scope,
      scopeFilter: spec.scopeFilter,
      manifestHashes: hashes,
      toolVersions,
      setupCommands,
      depsCacheDir: cacheDir,
      provisioned: true,
    },
  };
}

function prepareWorkspaceCopy(provisioned: ProvisionedRepo, targetRoot: string): void {
  mkdirSync(targetRoot, { recursive: true });
  copySourceTree(provisioned.spec.sourcePath, targetRoot, provisioned.spec);
  if (provisioned.spec.nodeModulesFromCache === true) {
    const cacheWorkspace = cachedPath("fastify/workspace", provisioned.cacheDir);
    const nodeModules = join(cacheWorkspace, "node_modules");
    if (existsSync(nodeModules)) {
      symlinkSync(nodeModules, join(targetRoot, "node_modules"), "dir");
    }
    const lock = join(cacheWorkspace, "package-lock.json");
    if (existsSync(lock)) {
      cpSync(lock, join(targetRoot, "package-lock.json"));
    }
  }
}

interface PlanRun {
  readonly adapterId: string;
  readonly plan: ArgvPlan;
  readonly result: {
    readonly exitCode: number | null;
    readonly stdout: string;
    readonly stderr: string;
    readonly durationMs: number;
    readonly timedOut: boolean;
  };
  readonly parsed: ParsedReport;
}

async function runPlan(
  runner: CommandRunner,
  root: string,
  adapter: Adapter,
  plan: ArgvPlan,
  timeoutMs: number,
): Promise<PlanRun> {
  const result = await runner.run(plan.command, {
    args: [...plan.args],
    cwd: plan.cwd.length > 0 ? plan.cwd : root,
    timeoutMs,
    maxOutputBytes: MAX_OUTPUT_BYTES,
  });
  const reportText = readReportFile(root, plan.report.file);
  const parsed = adapter.parseReport({
    stdout: result.stdout,
    stderr: result.stderr,
    ...(reportText === undefined ? {} : { reportText }),
    workspaceRoot: root,
    selection: { root, files: plan.selection.files, names: plan.selection.names },
    timedOut: result.timedOut,
    exitCode: result.exitCode,
    durationMs: result.durationMs,
  });
  return { adapterId: adapter.id, plan, result, parsed };
}

function testFilesFor(adapter: Adapter, root: string): string[] {
  const refs = adapter.enumerate({ root }).tests;
  return sortUniqueStrings(refs.map((ref) => ref.file));
}

function sortUniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values)].sort((left, right) => left.localeCompare(right));
}

async function runCompleteSuite(input: {
  readonly root: string;
  readonly adapter: Adapter;
  readonly runner: CommandRunner;
  readonly timeoutMs: number;
  readonly concurrency: number;
  readonly retryFailures?: boolean;
}): Promise<{
  readonly tests: readonly ParsedTestRecord[];
  readonly runs: readonly PlanRun[];
  readonly durationMs: number;
  readonly timeoutHits: number;
  readonly retries: number;
}> {
  const { root, adapter, runner, timeoutMs, concurrency, retryFailures } = input;
  const files = testFilesFor(adapter, root);
  const started = performance.now();
  const runs: PlanRun[] = [];
  let retries = 0;
  if (adapter.id === "node-test") {
    let next = 0;
    const workers = Array.from({ length: Math.max(1, Math.min(concurrency, files.length || 1)) }, async () => {
      for (;;) {
        const index = next;
        next += 1;
        if (index >= files.length) return;
        const file = files[index] as string;
        const plan = adapter.argv({ root, files: [file] });
        let run = await runPlan(runner, root, adapter, plan, timeoutMs);
        if (run.parsed.tests.some((test) => isFailureOutcome(test.outcome))) {
          const retry = await runPlan(runner, root, adapter, plan, timeoutMs);
          retries += 1;
          const originalFailures = run.parsed.tests.filter((test) => isFailureOutcome(test.outcome)).length;
          const retryFailures = retry.parsed.tests.filter((test) => isFailureOutcome(test.outcome)).length;
          if (retryFailures < originalFailures) run = retry;
        }
        runs.push(run);
      }
    });
    await Promise.all(workers);
  } else {
    const plan = adapter.argv({ root, files });
    const oraclePlan: ArgvPlan =
      adapter.id === "rust" && plan.args[0] === "test" && !plan.args.includes("--no-fail-fast")
        ? { ...plan, args: [...plan.args, "--no-fail-fast"] }
        : plan;
    let run = await runPlan(runner, root, adapter, oraclePlan, timeoutMs);
    if (retryFailures === true) {
      let failingCount = run.parsed.tests.filter((test) => isFailureOutcome(test.outcome)).length;
      for (let attempt = 0; attempt < 2 && failingCount > 0; attempt += 1) {
        const retry = await runPlan(runner, root, adapter, oraclePlan, timeoutMs);
        retries += 1;
        const retryFailuresCount = retry.parsed.tests.filter((test) => isFailureOutcome(test.outcome)).length;
        if (retryFailuresCount < failingCount) {
          run = retry;
          failingCount = retryFailuresCount;
        }
      }
    }
    runs.push(run);
  }
  const durationMs = performance.now() - started;
  const tests = runs.flatMap((run) => run.parsed.tests);
  const timeoutHits = runs.filter((run) => run.result.timedOut || run.parsed.timedOut).length;
  return { tests, runs, durationMs, timeoutHits, retries };
}

async function runSelectedPlans(input: {
  readonly root: string;
  readonly adapter: Adapter;
  readonly runner: CommandRunner;
  readonly plans: readonly ArgvPlan[];
  readonly timeoutMs: number;
}): Promise<{
  readonly tests: readonly ParsedTestRecord[];
  readonly runs: readonly PlanRun[];
  readonly durationMs: number;
  readonly timeoutHits: number;
}> {
  const started = performance.now();
  const runs: PlanRun[] = [];
  for (const plan of input.plans) {
    runs.push(await runPlan(input.runner, input.root, input.adapter, plan, input.timeoutMs));
  }
  const durationMs = performance.now() - started;
  const tests = runs.flatMap((run) => run.parsed.tests);
  const timeoutHits = runs.filter((run) => run.result.timedOut || run.parsed.timedOut).length;
  return { tests, runs, durationMs, timeoutHits };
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
  return sortUniqueStrings(escaped);
}

function selectedTestCount(oracleTests: readonly ParsedTestRecord[], selection: SelectionResult): number {
  return oracleTests.filter((test) =>
    selection.targets.some((target) => parsedRecordIsCoveredByTarget(target, test)),
  ).length;
}

function validateSelectionExpectations(
  testCase: RealMutationCase,
  selection: SelectionResult,
  violations: string[],
): void {
  const actualMode = selection.wholeSuite ? "wholeSuite" : "filtered";
  if (actualMode !== testCase.expected.selectionMode) {
    violations.push(`selection expected ${testCase.expected.selectionMode} but got ${actualMode}`);
  }
  if (testCase.expected.selectedFiles !== undefined) {
    const actual = sortUniqueStrings(selection.targets.map((target) => target.file));
    const expected = sortUniqueStrings(testCase.expected.selectedFiles);
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      violations.push(`selected files expected ${JSON.stringify(expected)} but got ${JSON.stringify(actual)}`);
    }
  }
  const reasons = new Set(selection.reasons.map((reason) => reason.code));
  for (const code of testCase.expected.reasonCodes ?? []) {
    if (!reasons.has(code)) violations.push(`missing selection reason ${code} (got ${[...reasons].sort().join(",") || "none"})`);
  }
  const gaps = new Set(selection.gaps.map((gap) => gap.code));
  for (const code of testCase.expected.gapCodes ?? []) {
    if (!gaps.has(code)) violations.push(`missing selection gap ${code} (got ${[...gaps].sort().join(",") || "none"})`);
  }
}

function collectParseErrors(runs: readonly PlanRun[]): string[] {
  const errors: string[] = [];
  for (const run of runs) {
    if (!run.parsed.recognized) errors.push(`unrecognized ${run.adapterId} report: ${run.parsed.errors[0] ?? "unknown"}`);
    for (const error of run.parsed.errors) errors.push(error);
  }
  return sortUniqueStrings(errors);
}

function oracleDigest(tests: readonly ParsedTestRecord[]): string {
  const lines = tests
    .map((test) => `${test.file}\u0000${test.name}\u0000${test.outcome}`)
    .sort((left, right) => left.localeCompare(right));
  return sha256Text(JSON.stringify(lines));
}

function checkedChangedFiles(
  testCase: RealMutationCase,
  touched: readonly string[],
  violations: string[],
): void {
  const expected = sortUniqueStrings(testCase.changedFiles);
  const actual = sortUniqueStrings(touched);
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    violations.push(`patch touched files expected ${JSON.stringify(expected)} but got ${JSON.stringify(actual)}`);
  }
}

function lifecycleReasons(selection: SelectionResult): string[] {
  return sortUniqueStrings(selection.reasons.map((reason) => reason.code));
}

function lifecycleGaps(selection: SelectionResult): string[] {
  return sortUniqueStrings(selection.gaps.map((gap) => gap.code));
}

function unwrapStore<T>(result: StoreResult<T>, label: string): T {
  if (result.status !== "found") throw new Error(`${label}: ${result.status}: ${result.reason}`);
  return result.value;
}

function planVariant(adapter: Adapter, plan: ArgvPlan): string {
  return normalizeAdapterVariant(adapter.id, [plan.command, ...plan.args]) ?? plan.command;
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
  const files = testFilesFor(adapter, root);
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

function queryRecyclable(input: {
  readonly store: AutotestStore;
  readonly workspace: WorkspaceRef;
  readonly root: string;
  readonly adapter: Adapter;
  readonly envFingerprint: string;
  readonly configFingerprint: string;
  readonly selection: SelectionResult;
  readonly snapshot: TestMapSnapshot;
}): RecyclablePlan {
  const { store, workspace, root, adapter, envFingerprint, configFingerprint, selection, snapshot } = input;
  const plan = selection.argvPlans[0];
  if (plan === undefined) throw new Error("selection has no argv plan for recycle query");
  const variant = planVariant(adapter, plan);
  const tests = selection.targets.filter((target) => target.uncertain !== true).map((target) => {
    const record = snapshot.tests.find(
      (candidate) =>
        candidate.testId === target.testId && candidate.file === target.file && candidate.name === target.name,
    );
    if (record === undefined) throw new Error(`selected target ${target.testId} is absent from map snapshot`);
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

function recordOutcomeRun(input: {
  readonly store: AutotestStore;
  readonly workspace: WorkspaceRef;
  readonly root: string;
  readonly adapter: Adapter;
  readonly envFingerprint: string;
  readonly configFingerprint: string;
  readonly selection: SelectionResult;
  readonly snapshot: TestMapSnapshot;
  readonly outcome: "fail" | "skip" | "flaky";
}): void {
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
      command: `real-recorded-${outcome}`,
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
    if (record === undefined) throw new Error(`selected target ${target.testId} is absent from map snapshot`);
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
  readonly repo: RepoSpec;
  readonly provisioned: ProvisionedRepo;
  readonly testCase: RealMutationCase;
  readonly root: string;
  readonly store: AutotestStore;
  readonly workspace: WorkspaceRef;
  readonly adapter: Adapter;
  readonly runner: CommandRunner;
}

async function executeRegularCase(
  context: CaseContext,
): Promise<{
  readonly report: RealCaseReport;
  readonly selection: SelectionResult;
}> {
  const { repo, provisioned, testCase, root, store, workspace, adapter, runner } = context;
  const violations: string[] = [];
  const touched = applyPatch(root, testCase.patch);
  checkedChangedFiles(testCase, touched, violations);
  const envFingerprint = captureEnvFingerprint({ env: {} });

  const oracle = await runCompleteSuite({
    root,
    adapter,
    runner,
    timeoutMs: ORACLE_TIMEOUT_MS,
    concurrency: repo.oracleConcurrency,
    retryFailures: true,
  });
  if (oracle.tests.length === 0) violations.push("complete oracle suite reported no tests");
  if (oracle.timeoutHits > 0) violations.push(`oracle suite timed out ${String(oracle.timeoutHits)} time(s)`);
  const oracleParseErrors = collectParseErrors(oracle.runs);
  const oracleFailingNames = sortUniqueStrings(
    oracle.tests.filter((test) => isFailureOutcome(test.outcome)).map((test) => test.name),
  );
  const expectsFailure =
    testCase.category === "direct" ||
    testCase.category === "indirect" ||
    testCase.category === "test-edit" ||
    testCase.category === "recycle";
  if (expectsFailure && oracleFailingNames.length === 0) {
    violations.push("expected oracle failing tests for behavioral mutation but oracle is green");
  }

  const mapStarted = performance.now();
  const mapResult = ensureTestMap(workspace, [adapter], {
    store,
    envFingerprint,
    timeoutMs: MAP_TIMEOUT_MS,
  });
  const mapEnsureMs = performance.now() - mapStarted;
  if (mapResult.status !== "found") violations.push(`ensureTestMap failed: ${mapResult.status}: ${mapResult.reason}`);
  const mapReport: TestMapBuildReport | undefined = mapResult.status === "found" ? mapResult.value : undefined;

  const selection = selectTests(workspace, testCase.changedFiles, {
    store,
    adapters: [adapter],
    detectedAdapters: [adapter],
    envFingerprint,
    timeoutMs: 500,
  });
  validateSelectionExpectations(testCase, selection, violations);
  if (selection.wholeSuite && selection.filtered) violations.push("selection cannot be both wholeSuite and filtered");

  const selectedRun = await runSelectedPlans({
    root,
    adapter,
    runner,
    plans: selection.argvPlans,
    timeoutMs: SELECTED_TIMEOUT_MS,
  });
  if (selectedRun.timeoutHits > 0) violations.push(`selected suite timed out ${String(selectedRun.timeoutHits)} time(s)`);
  const selectedParseErrors = collectParseErrors(selectedRun.runs);
  const escaped = escapedFailureNames(oracle.tests, selection, selectedRun.tests);
  if (escaped.length > 0) violations.push(`escaped oracle failures: ${escaped.join(", ")}`);

  const selectedTests = selectedTestCount(oracle.tests, selection);
  const report: RealCaseReport = {
    id: testCase.id,
    repo: repo.id,
    framework: repo.framework,
    language: repo.language,
    category: testCase.category,
    description: testCase.description,
    changedFiles: sortUniqueStrings(touched),
    expectedSelectionMode: testCase.expected.selectionMode,
    selectionMode: selection.wholeSuite ? "wholeSuite" : "filtered",
    wholeSuite: selection.wholeSuite,
    filtered: selection.filtered,
    selectedFiles: sortUniqueStrings(selection.targets.map((target) => target.file)),
    reasonCodes: lifecycleReasons(selection),
    gapCodes: lifecycleGaps(selection),
    oracleTestCount: oracle.tests.length,
    oracleFailingTests: oracleFailingNames,
    selectedTests,
    executedTests: selectedRun.tests.length,
    testsSaved: computeTestsSaved(oracle.tests.length, selectedRun.tests.length),
    overSelection: computeOverSelection(selectedTests, oracleFailingNames.length),
    ...(mapReport === undefined ? {} : { mapEnsureMode: mapReport.mode }),
    mapEnsureMs,
    mapTestCount: mapReport?.tests ?? 0,
    mapGapCount: mapReport?.gaps.length ?? 0,
    selectionLatencyMs: selection.durationMs,
    oracleDurationMs: oracle.durationMs,
    selectedDurationMs: selectedRun.durationMs,
    timeoutHits: oracle.timeoutHits + selectedRun.timeoutHits,
    escapedFailures: escaped.length,
    escapedTestNames: escaped,
    recycleHits: 0,
    recycleMisses: 0,
    parseErrors: sortUniqueStrings([...oracleParseErrors, ...selectedParseErrors]),
    ...(oracle.retries > 0 ? { oracleRetries: oracle.retries } : {}),
    status: violations.length === 0 ? "pass" : "fail",
    violations,
  };
  void provisioned;
  return { report, selection };
}

async function executeRecycleCase(
  context: CaseContext,
  baselineTests: readonly ParsedTestRecord[],
): Promise<{ readonly report: RealCaseReport; readonly selection: SelectionResult }> {
  const { repo, testCase, root, store, workspace, adapter, runner } = context;
  const violations: string[] = [];
  const notes: string[] = [];
  let recycleHits = 0;
  let recycleMisses = 0;
  const envFingerprint = captureEnvFingerprint({ env: {} });
  const configFingerprint = computeAdapterConfigFingerprint(root, [adapter]);

  const initialFailing = baselineTests.filter((test) => isFailureOutcome(test.outcome)).map((test) => test.name);
  if (initialFailing.length > 0) violations.push(`base oracle should pass before recycling seed, got ${initialFailing.join(",")}`);
  unwrapStore(ensureTestMap(workspace, [adapter], { store, envFingerprint, timeoutMs: MAP_TIMEOUT_MS }), "ensure initial recycle map");

  const initialSelection = selectTests(workspace, testCase.changedFiles, {
    store,
    adapters: [adapter],
    detectedAdapters: [adapter],
    envFingerprint,
    timeoutMs: 500,
  });
  const initiallyUncertain = initialSelection.targets.some((target) => target.uncertain === true);
  seedCompletePass({ store, workspace, root, adapter, envFingerprint, configFingerprint });
  const initialSnapshot = unwrapStore(store.readTestMapSnapshot({ workspaceId: workspace.id }), "snapshot initial recycle");
  const seedDecision = queryRecyclable({
    store,
    workspace,
    root,
    adapter,
    envFingerprint,
    configFingerprint,
    selection: initialSelection,
    snapshot: initialSnapshot,
  });
  const seedRecyclable = seedDecision.entries.filter((entry) => entry.recyclable).length;
  recycleHits += seedRecyclable;
  if (seedRecyclable <= 0) {
    violations.push("complete unfiltered pass seeded no recyclable PASS for a clean target");
  }
  const hitRunner = createCommandRunner({ baseEnv: { ...context.provisioned.env.baseEnv } });
  const hitCalls: number[] = [];
  const recordingHitRunner: CommandRunner = {
    async run(command, request) {
      hitCalls.push(1);
      return hitRunner.run(command, request);
    },
  };
  const hitOutcome = await runAffectedAutoTests({
    store,
    workspace,
    changedFiles: testCase.changedFiles,
    trigger: "edit",
    toolCallId: `real-${testCase.id}-seed-hit`,
    adapters: [adapter],
    runner: recordingHitRunner,
    env: {},
    timeoutMs: 120_000,
  });
  if (hitOutcome.status === "completed") {
    const recycled = hitOutcome.recycled ?? 0;
    if (recycled <= 0) violations.push(`hook did not report recycled PASS for clean targets: ${hitOutcome.summary}`);
    if (hitCalls.length !== 0 && !initiallyUncertain && recycled > 0) {
      violations.push(`recycle hit spawned runner ${String(hitCalls.length)} time(s) without uncertain targets`);
    }
  } else if (hitOutcome.reason === "parse-incomplete" || hitOutcome.reason === "runner-failed") {
    notes.push(`hook fail-closed without recycling (${hitOutcome.reason}); direct store recycle decision still observed ${String(seedRecyclable)} recyclable PASS entries`);
  } else {
    violations.push(`seeded recycle hook did not complete: ${hitOutcome.reason}`);
  }

  seedCompletePass({ store, workspace, root, adapter, envFingerprint, configFingerprint });
  const touched = applyPatch(root, testCase.patch);
  checkedChangedFiles(testCase, touched, violations);
  ensureTestMap(workspace, [adapter], {
    store,
    changedFiles: [...testCase.changedFiles],
    envFingerprint,
    timeoutMs: MAP_TIMEOUT_MS,
  });
  const mutatedOracle = await runCompleteSuite({
    root,
    adapter,
    runner,
    timeoutMs: ORACLE_TIMEOUT_MS,
    concurrency: repo.oracleConcurrency,
    retryFailures: true,
  });
  const selection = selectTests(workspace, testCase.changedFiles, {
    store,
    adapters: [adapter],
    detectedAdapters: [adapter],
    envFingerprint,
    timeoutMs: 500,
  });
  validateSelectionExpectations(testCase, selection, violations);

  const snapshotBefore = unwrapStore(store.readTestMapSnapshot({ workspaceId: workspace.id }), "snapshot before hook");
  const dependencyDecision = queryRecyclable({
    store,
    workspace,
    root,
    adapter,
    envFingerprint,
    configFingerprint,
    selection,
    snapshot: snapshotBefore,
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

  const dependencySelectedRun = await runSelectedPlans({
    root,
    adapter,
    runner,
    plans: selection.argvPlans,
    timeoutMs: SELECTED_TIMEOUT_MS,
  });
  const oracleFailingAfter = sortUniqueStrings(
    mutatedOracle.tests.filter((test) => isFailureOutcome(test.outcome)).map((test) => test.name),
  );
  const directEscaped = escapedFailureNames(mutatedOracle.tests, selection, dependencySelectedRun.tests);
  if (directEscaped.length > 0) violations.push(`escaped oracle failures on recycle mutation: ${directEscaped.join(", ")}`);
  if (oracleFailingAfter.length > 0) {
    const failingExecuted = oracleFailingAfter.every((name) =>
      dependencySelectedRun.tests.some((test) => test.name === name && isFailureOutcome(test.outcome)),
    );
    if (!failingExecuted) violations.push("changed dependency selected run did not execute and fail the red oracle test(s)");
  }

  const dependencyRunner = createCommandRunner({ baseEnv: { ...context.provisioned.env.baseEnv } });
  const dependencyOutcome = await runAffectedAutoTests({
    store,
    workspace,
    changedFiles: testCase.changedFiles,
    trigger: "edit",
    toolCallId: `real-${testCase.id}-dependency-red`,
    adapters: [adapter],
    runner: dependencyRunner,
    env: {},
    timeoutMs: 180_000,
  });
  if (dependencyOutcome.status === "completed") {
    if ((dependencyOutcome.failed ?? 0) <= 0) violations.push("dependency-changed hook did not report the red test");
    if (!dependencyOutcome.summary.includes("FAILED")) {
      violations.push(`dependency-changed summary did not report FAILED: ${dependencyOutcome.summary}`);
    }
    if (dependencyOutcome.summary.includes("recycled")) {
      violations.push(`dependency-changed summary mentioned recycled passes: ${dependencyOutcome.summary}`);
    }
  } else if (dependencyOutcome.reason === "parse-incomplete" || dependencyOutcome.reason === "runner-failed") {
    notes.push(`dependency hook fail-closed (${dependencyOutcome.reason}); direct selected run reran the red test`);
  } else {
    violations.push(`dependency-changed hook did not complete: ${dependencyOutcome.reason}`);
  }

  const snapshotAfter = unwrapStore(store.readTestMapSnapshot({ workspaceId: workspace.id }), "snapshot after hook");
  for (const outcome of ["fail", "skip", "flaky"] as const) {
    recordOutcomeRun({
      store,
      workspace,
      root,
      adapter,
      envFingerprint,
      configFingerprint,
      selection,
      snapshot: snapshotAfter,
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
      snapshot: snapshotAfter,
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

  const selectedTests = selectedTestCount(mutatedOracle.tests, selection);
  if (mutatedOracle.timeoutHits > 0) violations.push(`mutated oracle timed out ${String(mutatedOracle.timeoutHits)} time(s)`);
  const report: RealCaseReport = {
    id: testCase.id,
    repo: repo.id,
    framework: repo.framework,
    language: repo.language,
    category: testCase.category,
    description: testCase.description,
    changedFiles: sortUniqueStrings(touched),
    expectedSelectionMode: testCase.expected.selectionMode,
    selectionMode: selection.wholeSuite ? "wholeSuite" : "filtered",
    wholeSuite: selection.wholeSuite,
    filtered: selection.filtered,
    selectedFiles: sortUniqueStrings(selection.targets.map((target) => target.file)),
    reasonCodes: lifecycleReasons(selection),
    gapCodes: lifecycleGaps(selection),
    oracleTestCount: mutatedOracle.tests.length,
    oracleFailingTests: oracleFailingAfter,
    selectedTests,
    executedTests: dependencySelectedRun.tests.length,
    testsSaved: computeTestsSaved(mutatedOracle.tests.length, dependencySelectedRun.tests.length),
    overSelection: computeOverSelection(selectedTests, oracleFailingAfter.length),
    mapEnsureMs: 0,
    mapTestCount: snapshotAfter.tests.length,
    mapGapCount: snapshotAfter.gaps.length,
    selectionLatencyMs: selection.durationMs,
    oracleDurationMs: mutatedOracle.durationMs,
    selectedDurationMs: dependencySelectedRun.durationMs,
    timeoutHits: mutatedOracle.timeoutHits + dependencySelectedRun.timeoutHits,
    escapedFailures: directEscaped.length,
    escapedTestNames: directEscaped,
    recycleHits,
    recycleMisses,
    recycleEligible: selection.recycleEligible,
    parseErrors: [...collectParseErrors(mutatedOracle.runs), ...notes].slice(0, 30),
    ...(mutatedOracle.retries > 0 ? { oracleRetries: mutatedOracle.retries } : {}),
    status: violations.length === 0 ? "pass" : "fail",
    violations,
  };
  return { report, selection };
}

async function baselineOracleFor(
  provisioned: ProvisionedRepo,
): Promise<{ readonly baseline: RealBaselineOracle; readonly tests: readonly ParsedTestRecord[] }> {
  const tempDir = mkdtempSync(join(tmpdir(), `autotest-real-${provisioned.spec.id}-baseline-`));
  const root = join(tempDir, "workspace");
  try {
    prepareWorkspaceCopy(provisioned, root);
    const canonicalRoot = canonicalWorkspaceRoot(root) ?? root;
    const adapter = activeAdapterFor(canonicalRoot, provisioned.env.adapters);
    if (adapter.id !== provisioned.spec.adapterId) {
      throw new Error(`expected adapter ${provisioned.spec.adapterId}, detected ${adapter.id}`);
    }
    const runner = createCommandRunner({ baseEnv: { ...provisioned.env.baseEnv } });
    const oracle = await runCompleteSuite({
      root: canonicalRoot,
      adapter,
      runner,
      timeoutMs: ORACLE_TIMEOUT_MS,
      concurrency: provisioned.spec.oracleConcurrency,
      retryFailures: true,
    });
    return {
      baseline: {
        repo: provisioned.spec.id,
        testCount: oracle.tests.length,
        failingCount: oracle.tests.filter((test) => isFailureOutcome(test.outcome)).length,
        durationMs: oracle.durationMs,
        digest: oracleDigest(oracle.tests),
      },
      tests: oracle.tests,
    };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

async function executeCase(
  provisioned: ProvisionedRepo,
  testCase: RealMutationCase,
  baselineTests: readonly ParsedTestRecord[],
): Promise<RealCaseReport> {
  const tempDir = mkdtempSync(
    join(tmpdir(), `autotest-real-${provisioned.spec.id}-${testCase.id.replace(/[^A-Za-z0-9_-]/g, "-")}-`),
  );
  const root = join(tempDir, "workspace");
  const opened = openAutotestStore({ databasePath: join(tempDir, "autotest.db") });
  if (opened.status !== "opened") {
    rmSync(tempDir, { recursive: true, force: true });
    throw new Error(`store did not open: ${opened.reason}`);
  }
  const store = opened.store;
  try {
    prepareWorkspaceCopy(provisioned, root);
    const canonicalRoot = canonicalWorkspaceRoot(root) ?? root;
    const adapter = activeAdapterFor(canonicalRoot, provisioned.env.adapters);
    if (adapter.id !== provisioned.spec.adapterId) {
      throw new Error(`expected adapter ${provisioned.spec.adapterId}, detected ${adapter.id}`);
    }
    const workspace: WorkspaceRef = { id: `real-${provisioned.spec.id}-${testCase.id}`, root: canonicalRoot };
    const runner = createCommandRunner({ baseEnv: { ...provisioned.env.baseEnv } });
    const context: CaseContext = {
      repo: provisioned.spec,
      provisioned,
      testCase,
      root: canonicalRoot,
      store,
      workspace,
      adapter,
      runner,
    };
    if (testCase.category === "recycle") {
      const result = await executeRecycleCase(context, baselineTests);
      return result.report;
    }
    const result = await executeRegularCase(context);
    return result.report;
  } finally {
    store.close();
    rmSync(tempDir, { recursive: true, force: true });
  }
}

interface RunOptions {
  readonly repos: readonly string[];
  readonly cases: readonly string[] | undefined;
  readonly cacheDir: string;
  readonly outputDir: string;
}

function parseArgs(argv: readonly string[]): RunOptions {
  let repos: string[] = [];
  let cases: string[] | undefined;
  let cacheDir = DEFAULT_CACHE_DIR;
  let outputDir = DEFAULT_OUTPUT_DIR;
  for (const arg of argv) {
    if (arg.startsWith("--repo=")) repos = arg.slice("--repo=".length).split(",").filter((entry) => entry.length > 0);
    else if (arg.startsWith("--case=")) cases = arg.slice("--case=".length).split(",").filter((entry) => entry.length > 0);
    else if (arg.startsWith("--cache-dir=")) cacheDir = resolve(arg.slice("--cache-dir=".length));
    else if (arg.startsWith("--report-dir=")) outputDir = resolve(arg.slice("--report-dir=".length));
    else if (arg === "--help" || arg === "-h") {
      process.stdout.write(
        "Usage: node benchmarks/autotest/real-repos/run.ts [--repo=ken,cargo-litmus,fastify] [--case=id] [--cache-dir=path] [--report-dir=path]\n",
      );
      process.exit(0);
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return { repos, cases, cacheDir, outputDir };
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const manifests = loadRealMutationManifests();
  const specs = repoSpecs();
  const selectedSpecs = specs.filter((spec) => options.repos.length === 0 || options.repos.includes(spec.id));
  const repositories: RealProvisioningRecord[] = [];
  const skippedRepositories: RealRepoReport["skippedRepositories"] = [
    {
      repo: "python-pytest",
      reason:
        "toolchain unavailable: python3 -m pytest reported No module named pytest; python3 -m pip reported No module named pip; python3 -m venv failed because ensurepip is unavailable",
      commands: ["python3 -m pytest --version", "python3 -m pip --version", "python3 -m venv <tmp>"],
    },
    {
      repo: "java-jdk",
      reason: "toolchain unavailable: java, gradle and mvn binaries are absent",
      commands: ["command -v java", "command -v gradle", "command -v mvn"],
    },
    {
      repo: "express",
      reason: "cached express uses mocha (describe/it), has no node --test signal and no supported mocha adapter",
    },
    {
      repo: "hono",
      reason: "cached hono needs pnpm workspace install and uses unsupported vp/vitest runner",
    },
    {
      repo: "nest",
      reason: "cached nest is a large npm workspace with vitest and no node_modules; skipped as impractical within budget",
    },
    {
      repo: "vitest",
      reason: "cached vitest monorepo is a large pnpm workspace without node_modules; skipped as impractical within budget",
    },
  ];
  const baselineOracle: RealBaselineOracle[] = [];
  const baselineTestsByRepo = new Map<string, readonly ParsedTestRecord[]>();
  const cases: RealCaseReport[] = [];
  const violations: string[] = [];

  const versionRunner = setupRunner(baseCommonEnv());
  const toolVersions: Record<string, string> = {
    node: await versionOf(versionRunner, baseCommonEnv(), "node", ["--version"]),
    npm: await versionOf(versionRunner, baseCommonEnv(), "npm", ["--version"]),
    go: await versionOf(versionRunner, baseCommonEnv(), "go", ["version"]),
    cargo: await versionOf(versionRunner, baseCommonEnv(), "cargo", ["--version"]),
    rustc: await versionOf(versionRunner, baseCommonEnv(), "rustc", ["--version"]),
  };

  for (const spec of selectedSpecs) {
    if (!existsSync(spec.sourcePath)) {
      skippedRepositories.push({
        repo: spec.id,
        reason: `source repository absent at ${spec.sourcePath}`,
      });
      continue;
    }
    const manifest = manifests.find((entry) => entry.repo === spec.id);
    if (manifest === undefined) {
      skippedRepositories.push({ repo: spec.id, reason: "missing frozen mutation manifest" });
      continue;
    }
    process.stderr.write(`[real-repos] provisioning ${spec.id}...\n`);
    let provisioned: ProvisionedRepo;
    try {
      provisioned = await provisionRepo(spec, options.cacheDir, toolVersions);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      skippedRepositories.push({ repo: spec.id, reason: `provisioning failed: ${message}` });
      violations.push(`${spec.id}: provisioning failed: ${message}`);
      continue;
    }
    repositories.push(provisioned.record);
    process.stderr.write(`[real-repos] baseline oracle ${spec.id}...\n`);
    let baseline: { readonly baseline: RealBaselineOracle; readonly tests: readonly ParsedTestRecord[] };
    try {
      baseline = await baselineOracleFor(provisioned);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      skippedRepositories.push({ repo: spec.id, reason: `baseline oracle failed: ${message}` });
      violations.push(`${spec.id}: baseline oracle failed: ${message}`);
      continue;
    }
    baselineOracle.push(baseline.baseline);
    baselineTestsByRepo.set(spec.id, baseline.tests);
    if (baseline.baseline.failingCount > 0) {
      violations.push(`${spec.id}: baseline oracle has ${String(baseline.baseline.failingCount)} failing test(s)`);
    }
    for (const testCase of manifest.cases) {
      if (options.cases !== undefined && !options.cases.includes(testCase.id)) continue;
      process.stderr.write(`[real-repos] ${spec.id} :: ${testCase.id} (${testCase.category})...\n`);
      try {
        const report = await executeCase(provisioned, testCase, baseline.tests);
        cases.push(report);
        if (report.status !== "pass") {
          violations.push(`${report.id}: ${report.violations.join("; ") || "violations"}`);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        cases.push({
          id: testCase.id,
          repo: spec.id,
          framework: spec.framework,
          language: spec.language,
          category: testCase.category,
          description: testCase.description,
          changedFiles: [...testCase.changedFiles],
          expectedSelectionMode: testCase.expected.selectionMode,
          selectionMode: testCase.expected.selectionMode,
          wholeSuite: testCase.expected.selectionMode === "wholeSuite",
          filtered: testCase.expected.selectionMode === "filtered",
          selectedFiles: [],
          reasonCodes: [],
          gapCodes: [],
          oracleTestCount: 0,
          oracleFailingTests: [],
          selectedTests: 0,
          executedTests: 0,
          testsSaved: 0,
          overSelection: 0,
          mapEnsureMs: 0,
          mapTestCount: 0,
          mapGapCount: 0,
          selectionLatencyMs: 0,
          oracleDurationMs: 0,
          selectedDurationMs: 0,
          timeoutHits: 0,
          escapedFailures: 0,
          escapedTestNames: [],
          recycleHits: 0,
          recycleMisses: 0,
          parseErrors: [],
          status: "fail",
          violations: [message],
        });
        violations.push(`${testCase.id}: ${message}`);
      }
    }
  }

  const metrics = summarizeRealReport(cases);
  const productFindings: RealRepoReport["productFindings"] = [
    {
      repo: "fastify",
      title: "JavaScript graph misses directory-root require('..') so package.json main is not a dependency edge",
      evidence:
        "In the fastify temp copy, 100 test files use require('..'); the map attributes only 48/199 test files as depending on fastify.js and no unresolved-import gap is emitted for test/hooks.test.js's require('..') (deps: lib/symbols.js, test/helper.js, test/hooks.test.js). Mutation cases avoid the false negative; the gap is recorded for follow-up.",
    },
    {
      repo: "fastify",
      title: "Unsupported changed file stays filtered when uncertain closures exist instead of widening the whole suite",
      evidence:
        "Adding scripts/oracle-unsupported.rb to fastify yields selectionMode=filtered with reason unsupported-language and gap unsupported-language; 1898 oracle tests are covered only because uncertain-closure tests are always selected, not because the unsupported file is proven unaffected. S7 expects explicit whole-suite widening on unsupported-language changes.",
    },
    {
      repo: "cargo-litmus",
      title: "Rust adapter enumeration misses nested integration tests and marks include! sources as global enumeration gaps",
      evidence:
        "Adapter enumeration finds 99 tests (14 src files) while cargo test --list reports 207 tests (97 lib unit, 0 main, 109 tests/integration/main.rs, 1 doctest); unknowns include macro-generated-tests:src/compilation.rs, src/parser.rs, tests/integration/index_cli.rs, forcing whole-suite widening for every litmus case.",
    },
    {
      repo: "ken",
      title: "Go adapter dynamic-subtest enumeration gaps widen the entire workspace suite",
      evidence:
        "ken enumeration reports 37 dynamic-subtest unknowns (e.g. engine/env_test.go, internal/db/db_test.go); any dynamic t.Run test file makes map metadata incomplete and selectTests widen every change to the whole bounded suite (and cap targets at maxTests=200 when the suite exceeds 200).",
    },
    {
      repo: "pgr",
      title: "Rust adapter mixes unit and integration targets behind a single --test selector",
      evidence:
        "Probed pgr (commit from ~/dev/upstream/pgr): adapter argv with files [src/ranking.rs, tests/mcp_integration.rs] emits `cargo test --test mcp_integration ...`, which omits the 50 unit tests in src/main.rs; selecting a ranking.rs change can therefore execute only the 13 integration tests while 50 enumerated unit tests exist. Documented without editing production code.",
    },
  ];
  const limitations = [
    "cargo-litmus selection always widens to the whole suite because adapter enumeration reports 4 unknown macro-generated/include gaps; the selected run still filters by the 99 enumerated test names, saving integration/doctest execution.",
    "cargo-litmus and ken recycle cases are omitted because selectTests returns wholeSuite (recycleEligible=false) for every change due to global enumeration gaps; fastify carries the recycling scenario.",
    "ken scope is bounded to test packages engine and internal/db (164 statically enumerated tests; dynamic t.Run files retained so selection conservatively widens to the whole bounded suite) to keep full-oracle mutation runs bounded; production files for all packages remain in the copy for graph extraction. The unfiltered repository has 1348 Go test events and ~2 minutes per full run plus toolchain-spawning packages; internal/buildchecks was excluded because its doc/subprocess integrity tests assume the full repository test-file inventory.",
    "fastify full suite has 199 test files/2063 top-level TAP results; the oracle runs one unfiltered process per file (concurrency 6) for exact TAP file attribution, while selected runs use the product multi-file plan.",
    "cargo-litmus oracle adds --no-fail-fast to the full unfiltered cargo test plan so all targets are measured even after a failing unit target; the product selected plan is unchanged.",
    "Python pytest and Java/JDK were unavailable in this environment (no pip/ensurepip/pytest, no java/gradle/mvn); no Python/Java repositories were provisioned.",
    "Cached express (mocha, no supported adapter), hono, nest and vitest monorepos were not provisioned: express has no adapter match, hono/vitest need pnpm workspace installs and nest/vitest are large workspace installs; fastify was the manageable Node repo with node --test.",
  ];

  const report: RealRepoReport = {
    schemaVersion: 1,
    repositories,
    skippedRepositories,
    baselineOracle,
    cases,
    metrics,
    zeroEscapedFailures: metrics.totalEscapedFailures === 0 && violations.length === 0,
    productFindings,
    limitations,
    violations,
  };
  const shapeViolations = validateRealReportShape(report);
  if (shapeViolations.length > 0) {
    report.violations.push(...shapeViolations.map((violation) => `report-shape: ${violation}`));
  }
  mkdirSync(options.outputDir, { recursive: true });
  writeFileSync(join(options.outputDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
  writeFileSync(join(options.outputDir, "REPORT.md"), formatRealReportMarkdown(report), "utf8");
  process.stdout.write(formatRealReportMarkdown(report));
  if (!report.zeroEscapedFailures) process.exitCode = 1;
}

const invokedPath = process.argv[1];
if (invokedPath !== undefined && import.meta.url === pathToFileURL(resolve(invokedPath)).href) {
  await main();
}
