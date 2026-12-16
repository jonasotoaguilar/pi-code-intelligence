import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { CommandResult, CommandRunner } from "../../contracts/ports.ts";
import { createDefaultAdapters } from "../../lib/autotest/adapters/index.ts";
import type {
  Adapter,
  ArgvPlan,
  ParsedReport,
  ParsedTestRecord,
} from "../../lib/autotest/adapters/types.ts";
import { createCommandRunner } from "../../lib/providers/exec.ts";

export const BENCH_ROOT = dirname(fileURLToPath(import.meta.url));
export const FIXTURES_DIR = join(BENCH_ROOT, "fixtures");
export const MUTATIONS_DIR = join(BENCH_ROOT, "mutations");
export const SHIMS_DIR = join(BENCH_ROOT, "shims");

export interface FixtureDescriptor {
  readonly id: string;
  readonly framework: string;
  readonly language: string;
  readonly runnerKind: "real" | "shim";
  readonly runner: string;
  readonly command: string;
  readonly description: string;
}

export const FIXTURE_REQUIRED_BINARIES: Readonly<Record<string, string>> = {
  node: "node",
  vitest: "node",
  jest: "node",
  pytest: "python3",
  go: "go",
  rust: "cargo",
};

export const FIXTURE_DESCRIPTORS: readonly FixtureDescriptor[] = [
  {
    id: "node",
    framework: "node-test",
    language: "javascript",
    runnerKind: "real",
    runner: "node --test",
    command: "node --test --test-reporter=tap",
    description: "Real Node built-in test runner executing committed .test.mjs fixtures.",
  },
  {
    id: "vitest",
    framework: "vitest",
    language: "javascript",
    runnerKind: "shim",
    runner: "vitest",
    command: "vitest --run --reporter=json",
    description:
      "Vitest CLI/JSON-report shim executes real fixture assertions through node --test; vitest binary is not installed here.",
  },
  {
    id: "jest",
    framework: "jest",
    language: "javascript",
    runnerKind: "shim",
    runner: "jest",
    command: "jest --runTestsByPath --json",
    description:
      "Jest CLI/JSON-report shim executes real fixture assertions through node --test; jest binary is not installed here.",
  },
  {
    id: "pytest",
    framework: "pytest",
    language: "python",
    runnerKind: "shim",
    runner: "pytest",
    command: "pytest --junitxml=.pi-autotest/pytest-junit.xml -q",
    description:
      "pytest CLI/JUnit-XML shim executes real fixture assertions through python3 unittest; pytest is not installed here.",
  },
  {
    id: "go",
    framework: "go",
    language: "go",
    runnerKind: "real",
    runner: "go test",
    command: "go test -json -count=1",
    description: "Real go test -json against an offline stdlib-only module.",
  },
  {
    id: "rust",
    framework: "rust",
    language: "rust",
    runnerKind: "real",
    runner: "cargo test",
    command: "cargo test --lib",
    description: "Real cargo test against an offline std-only crate.",
  },
];

export type PatchOp =
  | { readonly op: "write"; readonly file: string; readonly content: string }
  | { readonly op: "replace"; readonly file: string; readonly from: string; readonly to: string };

export interface MutationCaseExpected {
  readonly selectionMode: "filtered" | "wholeSuite";
  readonly selectedFiles?: readonly string[];
  readonly reasonCodes?: readonly string[];
  readonly gapCodes?: readonly string[];
  readonly oracleFailing: readonly string[];
}

export interface MutationCase {
  readonly id: string;
  readonly category: string;
  readonly description: string;
  readonly changedFiles: readonly string[];
  readonly expected: MutationCaseExpected;
  readonly patch: readonly PatchOp[];
}

export interface MutationManifest {
  readonly fixture: string;
  readonly framework: string;
  readonly language: string;
  readonly runnerKind: "real" | "shim";
  readonly cases: readonly MutationCase[];
}

export interface CaseReport {
  readonly id: string;
  readonly fixture: string;
  readonly framework: string;
  readonly language: string;
  readonly category: string;
  readonly description: string;
  readonly changedFiles: readonly string[];
  readonly expectedSelectionMode: "filtered" | "wholeSuite";
  readonly selectionMode: "filtered" | "wholeSuite";
  readonly wholeSuite: boolean;
  readonly filtered: boolean;
  readonly selectedFiles: readonly string[];
  readonly reasonCodes: readonly string[];
  readonly gapCodes: readonly string[];
  readonly oracleTests: readonly string[];
  readonly oracleFailingTests: readonly string[];
  readonly oracleTestCount: number;
  readonly selectedTests: number;
  readonly executedTests: number;
  readonly testsSaved: number;
  readonly overSelection: number;
  readonly selectionLatencyMs: number;
  readonly escapedFailures: number;
  readonly escapedTestNames: readonly string[];
  readonly recycleHits: number;
  readonly recycleMisses: number;
  readonly status: "pass" | "fail";
  readonly violations: readonly string[];
}

export interface OracleMetrics {
  readonly totalCases: number;
  readonly passedCases: number;
  readonly failedCases: number;
  readonly totalOracleTests: number;
  readonly totalOracleFailingTests: number;
  readonly totalSelectedTests: number;
  readonly totalExecutedTests: number;
  readonly totalTestsSaved: number;
  readonly totalOverSelection: number;
  readonly totalEscapedFailures: number;
  readonly maxSelectionLatencyMs: number;
  readonly avgSelectionLatencyMs: number;
  readonly recycleHits: number;
  readonly recycleMisses: number;
  readonly frameworks: readonly string[];
  readonly languages: readonly string[];
}

export interface OracleMatrixReport {
  readonly schemaVersion: number;
  readonly fixtures: readonly FixtureDescriptor[];
  readonly cases: readonly CaseReport[];
  readonly metrics: OracleMetrics;
  readonly zeroEscapedFailures: boolean;
  readonly violations: readonly string[];
  readonly skippedFixtures?: readonly { readonly fixture: string; readonly reason: string }[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) throw new Error(`${label} must be a non-empty string`);
  return value;
}

function assertStringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === "string")) {
    throw new Error(`${label} must be a string array`);
  }
  return [...value];
}

function validatePatchOps(value: unknown, label: string): PatchOp[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`);
  const ops: PatchOp[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) throw new Error(`${label} entry must be an object`);
    const op = entry["op"];
    const file = assertString(entry["file"], `${label}.file`);
    if (op === "write") {
      ops.push({ op: "write", file, content: assertString(entry["content"], `${label}.content`) });
    } else if (op === "replace") {
      ops.push({
        op: "replace",
        file,
        from: assertString(entry["from"], `${label}.from`),
        to: assertString(entry["to"], `${label}.to`),
      });
    } else {
      throw new Error(`${label}.op must be write or replace`);
    }
  }
  return ops;
}

export function loadFixtureMatrix(): FixtureDescriptor[] {
  for (const descriptor of FIXTURE_DESCRIPTORS) {
    const fixtureDir = join(FIXTURES_DIR, descriptor.id);
    const entries = readdirSync(fixtureDir);
    if (entries.length === 0) throw new Error(`fixture ${descriptor.id} is empty`);
  }
  return [...FIXTURE_DESCRIPTORS];
}

export function loadMutationManifests(): MutationManifest[] {
  const files = readdirSync(MUTATIONS_DIR)
    .filter((name) => name.endsWith(".json"))
    .sort((left, right) => left.localeCompare(right));
  const manifests: MutationManifest[] = [];
  for (const file of files) {
    const parsed = JSON.parse(readFileSync(join(MUTATIONS_DIR, file), "utf8")) as unknown;
    if (!isRecord(parsed)) throw new Error(`${file} must be a JSON object`);
    const fixture = assertString(parsed["fixture"], `${file}.fixture`);
    const framework = assertString(parsed["framework"], `${file}.framework`);
    const language = assertString(parsed["language"], `${file}.language`);
    const runnerKind = assertString(parsed["runnerKind"], `${file}.runnerKind`);
    if (runnerKind !== "real" && runnerKind !== "shim") throw new Error(`${file}.runnerKind must be real or shim`);
    const rawCases = parsed["cases"];
    if (!Array.isArray(rawCases) || rawCases.length === 0) throw new Error(`${file}.cases must be a non-empty array`);
    const cases: MutationCase[] = [];
    for (const rawCase of rawCases) {
      if (!isRecord(rawCase)) throw new Error(`${file}: case must be an object`);
      const id = assertString(rawCase["id"], `${file}.case.id`);
      const category = assertString(rawCase["category"], `${id}.category`);
      const description = assertString(rawCase["description"], `${id}.description`);
      const changedFiles = assertStringArray(rawCase["changedFiles"], `${id}.changedFiles`);
      const rawExpected = rawCase["expected"];
      if (!isRecord(rawExpected)) throw new Error(`${id}.expected must be an object`);
      const selectionMode = assertString(rawExpected["selectionMode"], `${id}.expected.selectionMode`);
      if (selectionMode !== "filtered" && selectionMode !== "wholeSuite") {
        throw new Error(`${id}.expected.selectionMode must be filtered or wholeSuite`);
      }
      const expected: MutationCaseExpected = {
        selectionMode,
        ...(rawExpected["selectedFiles"] === undefined
          ? {}
          : { selectedFiles: assertStringArray(rawExpected["selectedFiles"], `${id}.expected.selectedFiles`) }),
        ...(rawExpected["reasonCodes"] === undefined
          ? {}
          : { reasonCodes: assertStringArray(rawExpected["reasonCodes"], `${id}.expected.reasonCodes`) }),
        ...(rawExpected["gapCodes"] === undefined
          ? {}
          : { gapCodes: assertStringArray(rawExpected["gapCodes"], `${id}.expected.gapCodes`) }),
        oracleFailing: assertStringArray(rawExpected["oracleFailing"], `${id}.expected.oracleFailing`),
      };
      cases.push({
        id,
        category,
        description,
        changedFiles,
        expected,
        patch: validatePatchOps(rawCase["patch"], `${id}.patch`),
      });
    }
    manifests.push({ fixture, framework, language, runnerKind, cases });
  }
  const descriptorFixtures = new Set(FIXTURE_DESCRIPTORS.map((entry) => entry.id));
  const manifestFixtures = new Set(manifests.map((entry) => entry.fixture));
  for (const id of descriptorFixtures) {
    if (!manifestFixtures.has(id)) throw new Error(`missing mutation manifest for fixture ${id}`);
  }
  for (const id of manifestFixtures) {
    if (!descriptorFixtures.has(id)) throw new Error(`mutation manifest references unknown fixture ${id}`);
  }
  const ordered = [...FIXTURE_DESCRIPTORS].map((descriptor) => {
    const manifest = manifests.find((entry) => entry.fixture === descriptor.id);
    if (manifest === undefined) throw new Error(`missing manifest for ${descriptor.id}`);
    return manifest;
  });
  return ordered;
}

function safeRelativeFile(file: string): string {
  const normalized = file.replaceAll("\\", "/").replace(/^\.\//, "");
  if (normalized.length === 0 || normalized.startsWith("/") || normalized.split("/").includes("..")) {
    throw new Error(`patch file must stay inside the fixture: ${file}`);
  }
  return normalized;
}

export function applyPatch(root: string, ops: readonly PatchOp[]): string[] {
  const touched = new Set<string>();
  for (const op of ops) {
    const relative = safeRelativeFile(op.file);
    const target = join(root, relative);
    if (op.op === "write") {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, op.content, "utf8");
      touched.add(relative);
      continue;
    }
    const current = readFileSync(target, "utf8");
    const first = current.indexOf(op.from);
    if (first === -1) throw new Error(`patch replace target not found in ${relative}`);
    if (current.indexOf(op.from, first + op.from.length) !== -1) {
      throw new Error(`patch replace target is not unique in ${relative}`);
    }
    writeFileSync(target, `${current.slice(0, first)}${op.to}${current.slice(first + op.from.length)}`, "utf8");
    touched.add(relative);
  }
  return [...touched].sort((left, right) => left.localeCompare(right));
}

export interface SanitizedEnvironment {
  readonly pathEnv: string;
  readonly baseEnv: Record<string, string>;
}

export function createSanitizedEnvironment(shimDir = SHIMS_DIR): SanitizedEnvironment {
  const entries = [shimDir, ...(process.env["PATH"] ?? "").split(":").filter((entry) => entry.length > 0)];
  const pathEnv = [...new Set(entries)].join(":");
  const baseEnv: Record<string, string> = { PATH: pathEnv };
  for (const key of ["HOME", "TMPDIR", "TMP", "TEMP", "LANG", "LC_ALL"]) {
    const value = process.env[key];
    if (value !== undefined) baseEnv[key] = value;
  }
  baseEnv["CARGO_NET_OFFLINE"] = "true";
  baseEnv["GOPROXY"] = "off";
  baseEnv["GIT_TERMINAL_PROMPT"] = "0";
  baseEnv["PYTHONDONTWRITEBYTECODE"] = "1";
  return { pathEnv, baseEnv };
}

export function createFixtureAdapters(pathEnv: string): Adapter[] {
  const env = { PATH: pathEnv };
  return [
    ...createDefaultAdapters({
      node: { env },
      vitest: { env },
      jest: { env },
      pytest: { env },
      go: { env },
      rust: { env },
    }),
  ];
}

export function activeFixtureAdapter(root: string, adapters: readonly Adapter[]): Adapter {
  const active: Adapter[] = [];
  for (const adapter of adapters) {
    try {
      if (adapter.detect({ root }).status === "available") active.push(adapter);
    } catch {
      // Detection failures leave the fixture adapter unavailable.
    }
  }
  active.sort((left, right) => left.id.localeCompare(right.id));
  if (active.length !== 1) {
    throw new Error(
      `expected exactly one active adapter for ${root}, got ${active.map((entry) => entry.id).join(",") || "none"}`,
    );
  }
  return active[0] as Adapter;
}

export function readReportFile(root: string, relativePath: string | undefined): string | undefined {
  if (relativePath === undefined) return undefined;
  try {
    return readFileSync(join(root, relativePath), "utf8");
  } catch {
    return undefined;
  }
}

export interface PlanExecution {
  readonly adapterId: string;
  readonly plan: ArgvPlan;
  readonly result: CommandResult;
  readonly parsed: ParsedReport;
  readonly reportText?: string;
}

export const ORACLE_COMMAND_TIMEOUT_MS = 120_000;

export async function runAdapterPlan(
  runner: CommandRunner,
  root: string,
  adapter: Adapter,
  plan: ArgvPlan,
): Promise<PlanExecution> {
  const result = await runner.run(plan.command, {
    args: [...plan.args],
    cwd: plan.cwd.length > 0 ? plan.cwd : root,
    timeoutMs: ORACLE_COMMAND_TIMEOUT_MS,
    maxOutputBytes: 16 * 1024 * 1024,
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
  return {
    adapterId: adapter.id,
    plan,
    result,
    parsed,
    ...(reportText === undefined ? {} : { reportText }),
  };
}

export function fixtureTestFiles(adapter: Adapter, root: string): string[] {
  const refs = adapter.enumerate({ root }).tests;
  return [...new Set(refs.map((ref) => ref.file))].sort((left, right) => left.localeCompare(right));
}

export interface CompleteSuiteRun {
  readonly tests: readonly ParsedTestRecord[];
  readonly executions: readonly PlanExecution[];
}

function combineParsedTests(executions: readonly PlanExecution[]): ParsedTestRecord[] {
  return executions.flatMap((execution) => execution.parsed.tests);
}

export async function runCompleteFixtureSuite(
  root: string,
  adapter: Adapter,
  runner: CommandRunner,
): Promise<CompleteSuiteRun> {
  const files = fixtureTestFiles(adapter, root);
  const executions: PlanExecution[] = [];
  if (adapter.id === "node-test") {
    // Node TAP omits locations for passing tests; run one file per unfiltered plan so the
    // complete-suite oracle keeps exact file attribution without adding any name filter.
    for (const file of files) {
      const plan = adapter.argv({ root, files: [file] });
      executions.push(await runAdapterPlan(runner, root, adapter, plan));
    }
  } else {
    const plan = adapter.argv({ root, files });
    executions.push(await runAdapterPlan(runner, root, adapter, plan));
  }
  return { tests: combineParsedTests(executions), executions };
}

export async function runSelectionPlans(
  root: string,
  adapter: Adapter,
  runner: CommandRunner,
  plans: readonly ArgvPlan[],
): Promise<{ readonly tests: readonly ParsedTestRecord[]; readonly executions: readonly PlanExecution[] }> {
  const executions: PlanExecution[] = [];
  for (const plan of plans) {
    executions.push(await runAdapterPlan(runner, root, adapter, plan));
  }
  return { tests: combineParsedTests(executions), executions };
}

export interface CallRecord {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly result: CommandResult;
}

export interface RecordingRunner {
  readonly runner: CommandRunner;
  readonly calls: CallRecord[];
}

export function createRecordingRunner(baseEnv: Readonly<Record<string, string>>): RecordingRunner {
  const inner = createCommandRunner({ baseEnv });
  const calls: CallRecord[] = [];
  const runner: CommandRunner = {
    async run(command, request) {
      const result = await inner.run(command, request);
      calls.push({ command, args: [...request.args], cwd: request.cwd, result });
      return result;
    },
  };
  return { runner, calls };
}

export function isFailureOutcome(outcome: string): boolean {
  return outcome === "fail" || outcome === "error";
}

export function parsedRecordIsCoveredByTarget(
  target: { readonly file: string; readonly name: string; readonly granularity: string },
  test: ParsedTestRecord,
): boolean {
  if (test.file !== "unknown" && test.file === target.file) return true;
  if (test.name === target.name) return true;
  if (target.name !== target.file && test.name.endsWith(`::${target.name}`)) return true;
  return false;
}

export function formatOracleMarkdown(report: OracleMatrixReport): string {
  const lines: string[] = [];
  lines.push("# Autotest mutation oracle matrix");
  lines.push("");
  lines.push(`- Zero escaped failures: ${report.zeroEscapedFailures ? "yes" : "no"}`);
  lines.push(`- Total cases: ${report.metrics.totalCases} (passed ${report.metrics.passedCases}, failed ${report.metrics.failedCases})`);
  lines.push(`- Oracle failing tests: ${report.metrics.totalOracleFailingTests}`);
  lines.push(`- Selected tests: ${report.metrics.totalSelectedTests}; executed tests: ${report.metrics.totalExecutedTests}`);
  lines.push(`- Tests saved: ${report.metrics.totalTestsSaved}; over-selection: ${report.metrics.totalOverSelection}`);
  lines.push(`- Selection latency: max ${report.metrics.maxSelectionLatencyMs.toFixed(2)} ms, avg ${report.metrics.avgSelectionLatencyMs.toFixed(2)} ms`);
  lines.push(`- Recycle hits/misses: ${report.metrics.recycleHits}/${report.metrics.recycleMisses}`);
  lines.push(`- Frameworks: ${report.metrics.frameworks.join(", ")}`);
  lines.push(`- Languages: ${report.metrics.languages.join(", ")}`);
  if (report.skippedFixtures !== undefined && report.skippedFixtures.length > 0) {
    lines.push(`- Skipped fixtures: ${report.skippedFixtures.map((entry) => `${entry.fixture} (${entry.reason})`).join("; ")}`);
  }
  lines.push("");
  lines.push("## Fixture and shim matrix");
  lines.push("");
  lines.push("| Fixture | Framework | Language | Runner | Command | Kind | Notes |");
  lines.push("| --- | --- | --- | --- | --- | --- | --- |");
  for (const fixture of report.fixtures) {
    lines.push(
      `| ${fixture.id} | ${fixture.framework} | ${fixture.language} | ${fixture.runner} | \`${fixture.command}\` | ${fixture.runnerKind} | ${fixture.description} |`,
    );
  }
  lines.push("");
  lines.push("## Cases");
  lines.push("");
  lines.push(
    "| Fixture | Case | Category | Selection | Oracle failing | Selected | Executed | Saved | Over-select | Latency ms | Escaped | Recycle hits/misses | Status |",
  );
  lines.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const entry of report.cases) {
    lines.push(
      `| ${entry.fixture} | ${entry.id} | ${entry.category} | ${entry.selectionMode} | ${entry.oracleFailingTests.length} | ${entry.selectedTests} | ${entry.executedTests} | ${entry.testsSaved} | ${entry.overSelection} | ${entry.selectionLatencyMs.toFixed(2)} | ${entry.escapedFailures} | ${entry.recycleHits}/${entry.recycleMisses} | ${entry.status} |`,
    );
  }
  lines.push("");
  lines.push(`Escaped failures total: ${report.metrics.totalEscapedFailures}`);
  if (report.violations.length > 0) {
    lines.push("");
    lines.push("## Violations");
    lines.push("");
    for (const violation of report.violations) lines.push(`- ${violation}`);
  }
  lines.push("");
  return lines.join("\n");
}
