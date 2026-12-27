import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  BASELINE_PACKAGE_COMMIT,
  agentConfigHashForArm,
  agentConfigJsonForArm,
  armDeviationNote,
  armExtensionPaths,
  armPackageRoot,
  featureLayerForArm,
} from "./arms.ts";
import { extractAutoTestDatabaseMetrics } from "./autotest-metrics.ts";
import { materializeChoiceFixture } from "./corpus/choice-v1/workspace.ts";
import { DISCOVERY_V1_ENV, DISCOVERY_V1_HIDDEN_FILE, DISCOVERY_V1_HIDDEN_OUT_ENV } from "./extensions/discovery-v1.ts";
import { buildTurns } from "./trajectory.ts";
import { verifyNonCodeTask } from "./corpus/non-code/verify.ts";
import { AUTOTEST_FIXTURE_DIR } from "./corpus/autotest/workspace.ts";
import { AUTOTEST_TDD_FIXTURE_DIR } from "./corpus/autotest-tdd/workspace.ts";
import { HARD_FIXTURE_DIR } from "./corpus/hard/workspace.ts";
import { HEADROOM_FIXTURE_DIR } from "./corpus/headroom/workspace.ts";
import {
  declaredTools,
  extractMetrics,
  serializeRawTranscript,
  summarizeToolResults,
  withSessionStats,
  zeroArgumentCounts,
  zeroSearchAdoption,
} from "./metrics.ts";
import {
  TOOL_OWNER_FILE,
  TOOL_OWNER_OUT_ENV,
  assessOwnership,
  unknownOwnership,
} from "./ownership.ts";
import {
  COUNTERBALANCE_RULE,
  DEFAULT_SUITE,
  MATRIX_NAMES,
  SUITE_NAMES,
  buildMatrixPlan,
  buildPlan,
  effectiveThinkingOf,
  expandMatrix,
  extractQuota,
  formatMatrixPlan,
  modelByProviderModel,
  modelSubstitutionRefusal,
  evaluateLaunch,
  formatPlan,
  repetitionsRefusal,
  selectTasksById,
  suiteByName,
  unknownTaskIds,
  type LaunchDecision,
  type LaunchOptions,
} from "./plan.ts";
import { DEFAULT_PI_BIN, PI_BIN_ENV, spawnRpcChild, type RpcChild, type RpcLaunch } from "./rpc.ts";
import { buildReport, formatReportSummary, type BenchmarkReport } from "./report.ts";
import { rollupByRepetition, rollupByTierAndFront } from "./rollup.ts";
import { assertTempPath, materializeWorkspace, plantDefect, prepareCodegraphIndex } from "./workspace.ts";
import { ensureRepository } from "../repos/cache.ts";
import { verifyTask } from "./verify.ts";
import type {
  AgentTask,
  AnswerEvidence,
  ArmDefinition,
  CellMetrics,
  CellOutcome,
  CellResult,
  FirstBatchCall,
  FirstBatchRecord,
  IndexPreparation,
  MatrixCellConfig,
  ObservedRecord,
  PilotAggregate,
  PilotStop,
  RunPlan,
  ToolOwnership,
  VerifierResult,
} from "./types.ts";

/**
 * Stage B pilot runner.
 *
 *   node benchmarks/agents/runner.ts --dry-run --model example/model
 *   node benchmarks/agents/runner.ts --dry-run --suite non-code --model example/model
 *   PI_CI_PILOT_APPROVED=1 node benchmarks/agents/runner.ts --model <provider/model> \
 *     --max-attempts 32 --budget-usd 5
 *
 * One runner serves two suites (`--suite agents|non-code`, default `agents`), chosen from the
 * registry in `plan.ts` rather than by a branch here.
 *
 * A live run is refused unless the owner's approval variable, an attempt cap and a budget are
 * present, and the plan fits the cap. Each cell gets a fresh worktree copy with its scripted git
 * history, a fresh isolated agent directory and a fresh Pi RPC session; the arm's extension flags
 * are written as that directory's global configuration. No retry exists: the persisted attempt
 * counter is incremented before a cell starts and the run hard-stops when it is exhausted or the
 * budget is spent. The unit tests drive this file through a fake RPC child; the real `pi` path is
 * only used by an approved live run.
 *
 * `--repetitions N` plans N cells per task x arm, each with its own 0-based index in the plan and in
 * the record and its own cell file, so the repetitions a paired read compares come from one command
 * instead of three suite runs. The attempt and budget caps stay per run: they cover every cell and
 * every repetition, never a single repetition.
 *
 * An arm whose tools are supplied by the external CodeGraph provider (arm B) needs an index in its
 * cell worktree, so the runner builds one there before it starts the host, records how long that
 * took and adds it to the cell's wall time. Every other arm needs none: native tools read the
 * filesystem, and `explore` creates its own index lazily inside the session, where that time is
 * already part of the cell.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = resolve(HERE, "..", "..");

const ATTEMPTS_FILE = "attempts.json";
const AGGREGATE_FILE = "aggregate.json";
const REPORT_FILE = "report.json";

/** The pricing/usage source recorded with every run; no local price table is fabricated. */
const PRICE_TABLE_NOTE =
  "usage from get_session_stats when reported, else assistant message usage; " +
  "cost is provider-billed when costSource is provider-billed, catalog-estimate when catalog-estimate, " +
  "unreported otherwise; no runner-side price table";

/** A plain copy of a tree, so a baseline can be patched without touching the shared clone. */
function copyTreeInto(source: string, target: string): void {
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = join(source, entry.name);
    const to = join(target, entry.name);
    if (entry.isDirectory()) {
      mkdirSync(to, { recursive: true });
      copyTreeInto(from, to);
    } else if (entry.isFile()) {
      writeFileSync(to, readFileSync(from));
    }
  }
}
const CELLS_DIRECTORY = "cells";
/**
 * Default stall bound: a cell whose host produces no RPC record for this long is killed and
 * recorded as `inactivity-timeout`. Two minutes is far beyond a normal gap between records
 * (provider streaming and tool starts arrive constantly) yet well under every task's wall
 * limit, so a wedged host stops costing attempts long before the wall clock would. Override
 * with `--inactivity-timeout-ms` (0 disables the guard).
 */
export const DEFAULT_INACTIVITY_TIMEOUT_MS = 120_000;
const STATS_TIMEOUT_MS = 5_000;
const EXIT_TIMEOUT_MS = 5_000;
const EXIT_STOPPED = 3;
const EXIT_REFUSED = 2;

/** Safety margin on the predictive budget forecast: projected remaining cost is inflated by 20%. */
export const BUDGET_FORECAST_MARGIN = 1.2;

/**
 * Predictive budget stop: `spent + mean-per-completed-cell * remaining * margin > budget`.
 * The mean (spent / completed cells), not the most expensive observed cell, so one costly
 * cell in a suite of otherwise cheap ones does not stop a run whose projected total fits.
 * With zero completed cells there is no mean, so the forecast never stops the first cell
 * (no NaN/Infinity behaviour); the hard stop on actual spend still guards every later cell.
 */
export function budgetForecastExceedsBudget(
  spent: number,
  completedCells: number,
  remainingCells: number,
  budget: number | undefined,
): boolean {
  if (budget === undefined || completedCells <= 0 || remainingCells <= 0) {
    return false;
  }
  const meanPerCell = spent / completedCells;
  if (!(meanPerCell > 0) || !Number.isFinite(meanPerCell)) {
    return false;
  }
  return spent + meanPerCell * remainingCells * BUDGET_FORECAST_MARGIN > budget;
}

export interface PreparedRun {
  readonly worktree: string;
  readonly agentDir: string;
  readonly fixtureCommit: string;
  cleanup(): void;
}

export interface PilotDependencies {
  /** Monotonic-enough clock for durations; injected so tests are deterministic. */
  readonly now: () => number;
  readonly hostVersion: () => string;
  readonly prepare: (cell: { readonly task: AgentTask; readonly arm: ArmDefinition }) => Promise<PreparedRun>;
  /**
   * Builds the CodeGraph index an arm's tools answer from, inside the fresh cell worktree.
   * Injected so unit tests never start the CLI; the production one is `prepareCodegraphIndex`.
   */
  readonly indexPrep: (worktree: string) => Promise<IndexPreparation>;
  readonly launch: (launch: RpcLaunch) => RpcChild;
  readonly verify: (task: AgentTask, worktree: string) => Promise<VerifierResult>;
  /** Package commit override for tests; the default runs `git rev-parse HEAD` or returns `unknown`. */
  readonly packageCommit?: () => string;
}

export interface PilotOptions {
  readonly plan: RunPlan;
  readonly maxAttempts: number;
  readonly budgetUsd?: number;
  readonly budgetTokens?: number;
  readonly outDir: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Persist per-cell raw RPC records JSONL beside the cell; default off. */
  readonly keepRaw?: boolean;
  /**
   * Stall bound per cell: no RPC record for this long kills the host as `inactivity-timeout`.
   * Every record resets it. Absent uses {@link DEFAULT_INACTIVITY_TIMEOUT_MS}; `0` disables it.
   */
  readonly inactivityTimeoutMs?: number;
  /** Alternate baseline checkout for baseline-package arms (S0); required for such arms. */
  readonly baselinePackageRoot?: string;
  /** Pass `--approve` to every arm's host, aligning workspace trust across the comparison. */
  readonly approveWorkspaces?: boolean;
  /** First-batch stop; absent falls back to the plan's setting (suite choice-v1 sets it). */
  readonly firstBatch?: boolean;
}

export interface PilotSummary {
  readonly cells: readonly CellResult[];
  readonly exitCode: number;
  readonly stopped: PilotStop;
  readonly aggregatePath: string;
  readonly reportPath: string;
  readonly report: BenchmarkReport;
}

interface AttemptState {
  maxAttempts: number;
  used: number;
  cells: Array<{ runId: string; startedAt: string }>;
}

function installedHostVersion(): string {
  try {
    const manifest = JSON.parse(
      readFileSync(join(PACKAGE_ROOT, "node_modules", "@earendil-works", "pi-coding-agent", "package.json"), "utf8"),
    ) as { version?: string };
    return manifest.version ?? "unknown";
  } catch {
    return "unknown";
  }
}

/** `git rev-parse HEAD` of this package, or `"unknown"` when the directory is not a git tree. */
export function installedPackageCommit(cwd: string = PACKAGE_ROOT): string {
  try {
    const output = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(output) ? output : "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * The child environment: the runner's environment without any ambient agent-directory override,
 * so the isolated `--agent-dir` cannot be redirected to the user's real Pi directory.
 */
export function childEnvironment(
  base: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined) {
      continue;
    }
    if (key === "PI_CODING_AGENT_DIR" || key === "PI_CODING_AGENT_SESSION_DIR") {
      continue;
    }
    env[key] = value;
  }
  env["LC_ALL"] = "C";
  return env;
}

/**
 * Waits for `promise`, but never longer than `ms`. The timer is deliberately NOT unref'd: it is
 * awaited, so it must keep the event loop alive (an unref'd awaited timer lets Node end the
 * process, or cancel a test, while the wait is still pending when nothing else holds the loop).
 * It is cleared the moment the promise settles so it never delays process exit.
 */
function settleOrTimeout(promise: Promise<void>, ms: number): Promise<void> {
  return new Promise<void>((resolveWait) => {
    const timer = setTimeout(resolveWait, ms);
    const done = (): void => {
      clearTimeout(timer);
      resolveWait();
    };
    promise.then(done, done);
  });
}

function emptyMetrics(): CellMetrics {
  return {
    turns: 0,
    directToolCalls: 0,
    nestedToolCalls: 0,
    backendCalls: 0,
    commandExecutions: 0,
    timeToFirstEditMs: undefined,
    timeToFirstToolMs: undefined,
    filesRead: [],
    argumentCounts: zeroArgumentCounts(),
    wallTimeMs: 0,
    indexPrepMs: 0,
    toolCallsByName: {},
    toolSequence: [],
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: undefined,
      total: 0,
      costUsd: undefined,
    },
    usageSource: "unreported",
    costSource: "unreported",
    cacheHitRatio: undefined,
    testCommandsTotal: 0,
    testCommandsFull: 0,
    testCommandsFiltered: 0,
    testCommandsUnknown: 0,
    testCommandTurns: 0,
    testCommandWallMs: 0,
    testCommandsAfterEdit: 0,
    testCommandsSameTurnAfterEdit: 0,
    repeatedTestCommands: 0,
    repeatedTestCommandGroups: 0,
    searchAdoption: zeroSearchAdoption(),
  };
}

/** A first-batch call's arguments are valid when they are a plain object for a declared tool. */
function firstBatchCallValid(toolName: string, args: unknown, arm: ArmDefinition): boolean {
  return typeof args === "object" && args !== null && !Array.isArray(args) && arm.tools.includes(toolName);
}

function unverified(task: AgentTask, reason: string): VerifierResult {
  return { passed: false, probe: task.verifier.probe, exitCode: null, failures: [reason], output: "" };
}

export interface BaselinePackageValidation {
  readonly root: string;
  readonly extensionPath: string;
  /** Git HEAD of the root when it is a git tree; `unknown` for a plain (e.g. fake) directory. */
  readonly commit: string;
}

/**
 * Fail-closed validation of an explicit baseline package root: it must exist and carry the
 * package entry `extensions/index.ts`, and when it is a git tree its HEAD must be the pinned
 * baseline commit. A non-git directory is accepted with commit `unknown` (tests use fake
 * roots; a live checkout is a git tree and gets the exact-commit check). HEAD of this runner's
 * own tree is never consulted as a fallback.
 */
export function validateBaselinePackageRoot(
  root: string | undefined,
  expectedCommit: string = BASELINE_PACKAGE_COMMIT,
): BaselinePackageValidation {
  if (root === undefined || root.length === 0) {
    throw new Error(
      `arm S0 needs an explicit baseline package root: pass --baseline-package-root <checkout at ${expectedCommit}>; HEAD is never substituted silently`,
    );
  }
  const resolvedRoot = resolve(root);
  const extensionPath = join(resolvedRoot, "extensions", "index.ts");
  if (!existsSync(extensionPath)) {
    throw new Error(
      `baseline package root ${resolvedRoot} does not contain extensions/index.ts; refusing to fall back to HEAD for arm S0`,
    );
  }
  let commit = "unknown";
  try {
    const output = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: resolvedRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(output)) {
      commit = output;
    }
  } catch {
    commit = "unknown";
  }
  if (commit !== "unknown" && commit !== expectedCommit) {
    throw new Error(
      `baseline package root ${resolvedRoot} is at ${commit}, not the pinned baseline ${expectedCommit}; arm S0 refuses to measure the wrong checkout as its baseline`,
    );
  }
  return { root: resolvedRoot, extensionPath, commit };
}

function rpcArguments(options: PilotOptions, arm: ArmDefinition, agentDir: string, config?: MatrixCellConfig): string[] {
  // A matrix cell is one conversation: a stable per-cell session id, never per-request
  // and never shared across conversations (S20). Ordinary plans stay ephemeral.
  const args = config === undefined ? ["--mode", "rpc", "--no-session"] : ["--mode", "rpc", "--session-id", config.sessionId];
  // Project trust is granted through the host's documented one-run override: per-arm for arms
  // that need it (autoTest/static lint execute only in a trusted workspace), or for every arm
  // when a run aligns trust explicitly with --approve-workspaces.
  if (arm.trustedWorkspace === true || options.approveWorkspaces === true) {
    args.push("--approve");
  }
  if (config === undefined) {
    args.push("--agent-dir", agentDir, "--model", options.plan.model);
    if (options.plan.provider !== undefined) {
      args.push("--provider", options.plan.provider);
    }
    if (options.plan.thinking !== undefined) {
      args.push("--thinking", options.plan.thinking);
    }
  } else {
    args.push("--agent-dir", agentDir, "--model", config.modelId, "--provider", config.provider);
    if (config.thinkingRequested !== "default") {
      args.push("--thinking", config.thinkingRequested);
    }
  }
  args.push("--tools", arm.tools.join(","));
  for (const extension of armExtensionPaths(arm, PACKAGE_ROOT, options.env, options.baselinePackageRoot)) {
    args.push("-e", extension);
  }
  return args;
}

/** The arm is expressed as the isolated agent directory's global configuration layer. */
function writeAgentConfig(agentDir: string, arm: ArmDefinition): void {
  const directory = join(agentDir, "code-intelligence");
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "config.json"), `${agentConfigJsonForArm(arm)}\n`);
  if (arm.agentSettings !== undefined) {
    writeFileSync(join(agentDir, "settings.json"), `${JSON.stringify(arm.agentSettings, null, 2)}\n`);
  }
}

interface CellRun {
  readonly task: AgentTask;
  readonly arm: ArmDefinition;
  readonly runId: string;
  /** Matrix configuration for this conversation cell, when the plan is a matrix plan. */
  readonly config?: MatrixCellConfig;
  /** 0-based repetition index, copied into the recorded cell so the record can pair repetitions. */
  readonly repetition: number;
  /** True once a previous cell in this run has run; the provider cache is shared across cells. */
  readonly warmCache: boolean;
}

interface CellExecution {
  readonly cell: CellResult;
  /** Every RPC record this cell observed, in arrival order, for optional raw persistence. */
  readonly records: readonly ObservedRecord[];
}

/**
 * Whether the arm's tools answer from a CodeGraph index the cell must already have. Exactly the arm
 * whose tools come from the external CodeGraph provider needs one; a lazy `explore` index is built
 * inside the host and is already counted in that cell's wall time.
 */
function needsCodegraphIndex(arm: ArmDefinition): boolean {
  return arm.externalProvider !== undefined || arm.requiresCodegraphIndex === true;
}

/**
 * The content policy an arm cannot apply through anything a cell writes. A cell of such an arm is
 * refused before it starts instead of being recorded as the nearest workable arm (BENCHMARKS
 * §10.2): measuring the wrong policy is worse than a missing cell.
 */
function unappliedPolicy(arm: ArmDefinition): string | undefined {
  const policy = arm.contentPolicy;
  if (policy === undefined || policy.appliedBy !== "unsettable") {
    return undefined;
  }
  return (
    `arm ${arm.id} cannot apply content selector \`${policy.selector}\`: ` +
    `${policy.requirement ?? "no cell can set it"}; this cell is an error instead of a ` +
    "measurement of a different policy"
  );
}

function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === "string")) {
    return undefined;
  }
  return value as string[];
}

/**
 * What the cell's `answer.json` says it relied on, read from the resulting worktree before it is
 * removed. An answer without both lists records no evidence rather than an empty one, so a cell
 * that never wrote the schema cannot be scored as if it had named nothing.
 */
function readAnswerEvidence(worktree: string): AnswerEvidence | undefined {
  try {
    const parsed = JSON.parse(readFileSync(join(worktree, "answer.json"), "utf8")) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return undefined;
    }
    const record = parsed as Record<string, unknown>;
    const documents = stringList(record["documents"]);
    const settings = stringList(record["settings"]);
    if (documents === undefined || settings === undefined) {
      return undefined;
    }
    return { documents, settings };
  } catch {
    return undefined;
  }
}

/**
 * The tool inventory the benchmark's recorder wrote during the run, or `undefined` when it wrote
 * nothing. A missing or unreadable record proves no ownership, so it is reported as `unknown`
 * rather than repaired into the expected answer.
 */
function readToolOwnerRecord(agentDir: string): unknown | undefined {
  try {
    return JSON.parse(readFileSync(join(agentDir, TOOL_OWNER_FILE), "utf8")) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * The host-evidenced hidden declarations from a discovery-v1 evidence record, or none.
 *
 * The record is what the host itself computed (`systemPromptOptions.hiddenTools` at
 * `before_agent_start`, written by the discovery extension), never what the arm asserts: a
 * missing or malformed record hides nothing, so the declared-tools check below fails closed.
 */
export function hiddenToolsFromEvidence(record: unknown): readonly string[] {
  if (typeof record !== "object" || record === null || Array.isArray(record)) {
    return [];
  }
  const hidden = (record as Record<string, unknown>)["hiddenTools"];
  if (!Array.isArray(hidden)) {
    return [];
  }
  return hidden.filter((name): name is string => typeof name === "string");
}

/** What the declared-tools check decided, on the list the model effectively receives. */
export interface DeclaredToolsAssessment {
  /** Transcript declarations minus the host-evidenced hidden set: what the request carries. */
  readonly effective: readonly string[];
  /** Arm tools (not expected hidden) the effective list does not declare. */
  readonly missing: readonly string[];
  /** Expected-hidden tools still present in the effective list. */
  readonly wronglyDeclared: readonly string[];
}

/**
 * Judges declared tools on the effective (request) list, as strictly as the transcript check
 * judged the raw one.
 *
 * The host keeps a `hiddenDeclarations` name in the transcript's system message by contract
 * (ADR-0012 \u00a74) and removes it only from the request, so the transcript list alone cannot
 * distinguish "hidden from the model" from "declared to the model" -- the interface benchmark
 * recorded exactly that instrument defect and moved its verification to request time. Here the
 * subtraction is only the host-evidenced hidden set: a tool the arm hid but the host did not
 * (no evidence, or evidence naming something else) stays in `effective` and still aborts.
 */
export function assessDeclaredTools(args: {
  readonly declared: readonly string[];
  readonly evidencedHidden: readonly string[];
  readonly armTools: readonly string[];
  readonly expectedHiddenTools?: readonly string[];
}): DeclaredToolsAssessment {
  const evidenced = new Set(args.evidencedHidden);
  const effective = args.declared.filter((name) => !evidenced.has(name));
  const hidden = new Set(args.expectedHiddenTools ?? []);
  return {
    effective,
    missing: args.armTools.filter((tool) => !hidden.has(tool) && !effective.includes(tool)),
    wronglyDeclared: [...hidden].filter((tool) => effective.includes(tool)),
  };
}

/** The discovery hidden-declaration evidence the cell's agent directory holds, if it wrote any. */
function readHiddenEvidence(agentDir: string): readonly string[] {
  try {
    return hiddenToolsFromEvidence(JSON.parse(readFileSync(join(agentDir, DISCOVERY_V1_HIDDEN_FILE), "utf8")) as unknown);
  } catch {
    return [];
  }
}

async function runCell(
  cell: CellRun,
  options: PilotOptions,
  deps: PilotDependencies,
): Promise<CellExecution> {
  const { task, arm, runId, repetition, warmCache, config } = cell;
  const startedAtMs = deps.now();
  let finishedAtMs = startedAtMs;
  let outcome: CellOutcome = "error";
  let metrics = emptyMetrics();
  let verifier = unverified(task, "not verified");
  const errors: string[] = [];
  const records: ObservedRecord[] = [];
  let prepared: PreparedRun | undefined;
  let evidence: AnswerEvidence | undefined;
  let indexPrepMs = 0;
  let ownership: ToolOwnership = unknownOwnership();
  let ownershipChecked = false;
  let ownershipFailures: readonly string[] | undefined;
  let sessionStatsForQuota: unknown;
  let firstBatchRecordOuter: FirstBatchRecord | undefined;

  try {
    const refusedPolicy = unappliedPolicy(arm);
    if (refusedPolicy !== undefined) {
      throw new Error(refusedPolicy);
    }
    // A baseline-package arm (S0) fails closed before any worktree or host exists when its
    // explicit root is missing, invalid or at the wrong commit: measuring HEAD under the
    // baseline arm's id would be worse than an error cell.
    if (arm.baselinePackage !== undefined) {
      validateBaselinePackageRoot(options.baselinePackageRoot, arm.baselinePackage.commit);
    }
    prepared = await deps.prepare({ task, arm });
    if (needsCodegraphIndex(arm)) {
      const preparation = await deps.indexPrep(prepared.worktree);
      indexPrepMs = preparation.ms;
      if (preparation.failure !== undefined) {
        // Without an index this cell would only collect "not initialized" answers, so it stops here
        // as an error instead of being recorded as a measured run. There is no retry.
        throw new Error(`CodeGraph index preparation failed: ${preparation.failure}`);
      }
    }
    const agentDir = prepared.agentDir;
    writeAgentConfig(agentDir, arm);
    // The ownership recorder is loaded only for an arm that claims a replacement, so it is also
    // told where to write only for that arm.
    const ownershipRecord: Record<string, string> =
      arm.integration === undefined ? {} : { [TOOL_OWNER_OUT_ENV]: join(agentDir, TOOL_OWNER_FILE) };
    // The discovery extension likewise records the host's hidden set only where the runner
    // named the file; an arm without the discovery variant states no such path.
    const discoveryHiddenRecord: Record<string, string> =
      arm.cellEnv?.[DISCOVERY_V1_ENV] === undefined
        ? {}
        : { [DISCOVERY_V1_HIDDEN_OUT_ENV]: join(agentDir, DISCOVERY_V1_HIDDEN_FILE) };
    // The prompt window opens after preparation; its duration is added back into the wall time.
    const promptAtMs = deps.now();
    const child = deps.launch({
      command: options.env[PI_BIN_ENV] ?? DEFAULT_PI_BIN,
      args: rpcArguments(options, arm, agentDir, config),
      cwd: prepared.worktree,
      // An arm that states an environment gets it, merged over the runner's own. Only the
      // replacement arm states one, because registration is decided from the host's environment.
      env: { ...childEnvironment(options.env), ...(arm.cellEnv ?? {}), ...ownershipRecord, ...discoveryHiddenRecord },
    });

    const firstBatch = options.firstBatch ?? options.plan.firstBatch === true;
    let firstBatchTriggered = false;
    const firstBatchCalls: FirstBatchCall[] = [];
    let turns = 0;
    let limit: "turn-limit" | "wall-clock-limit" | "inactivity-timeout" | undefined;
    let missingTools: readonly string[] | undefined;
    let toolsChecked = false;
    const assessCellOwnership = (inventory: unknown): void => {
      const assessment = assessOwnership(
        arm,
        inventory,
        join(armPackageRoot(arm, PACKAGE_ROOT, options.baselinePackageRoot), "extensions", "index.ts"),
      );
      ownership = assessment.ownership;
      ownershipChecked = true;
      if (assessment.failures.length > 0) {
        ownershipFailures = assessment.failures;
        errors.push(...assessment.failures);
      }
    };
    let settled = false;
    let settleResolve: (() => void) | undefined;
    const settlePromise = new Promise<void>((resolveSettle) => {
      settleResolve = resolveSettle;
    });
    let stats: unknown;
    let statsResolve: (() => void) | undefined;
    const statsPromise = new Promise<void>((resolveStats) => {
      statsResolve = resolveStats;
    });
    let exitResolve: (() => void) | undefined;
    const exitPromise = new Promise<void>((resolveExit) => {
      exitResolve = resolveExit;
    });

    // The stall guard beside the wall timer below: re-armed by every record (and once at the
    // prompt), it kills a host that has gone silent instead of letting it burn the whole wall
    // budget. It is deliberately not unref'd and is cleared the moment the cell settles, like
    // `settleOrTimeout`'s timer, so a silent host cannot end the process before it fires.
    const inactivityTimeoutMs = options.inactivityTimeoutMs ?? DEFAULT_INACTIVITY_TIMEOUT_MS;
    let inactivityTimer: NodeJS.Timeout | undefined;
    const resetInactivityTimer = (): void => {
      if (inactivityTimer !== undefined) {
        clearTimeout(inactivityTimer);
        inactivityTimer = undefined;
      }
      if (settled || !(inactivityTimeoutMs > 0)) {
        return;
      }
      inactivityTimer = setTimeout(() => {
        if (settled || limit !== undefined) {
          return;
        }
        limit = "inactivity-timeout";
        errors.push(
          `no RPC record for ${inactivityTimeoutMs} ms; the host was killed as stalled (inactivity-timeout)`,
        );
        child.kill();
      }, inactivityTimeoutMs);
    };

    child.onRecord((record) => {
      // First-batch stop: once the first batch is recorded, later records are not part of
      // this cell (the session-stats response after settling is the only exception).
      if (firstBatchTriggered && !(record.type === "response" && record["command"] === "get_session_stats")) {
        return;
      }
      resetInactivityTimer();
      records.push({ record, atMs: deps.now() });
      // Pi drops a `--tools` name no extension registers and says nothing about it. The system
      // message is where the host declares what the model can really call, so a cell whose arm
      // declares a missing tool is aborted at once rather than measured as if the arm had run.
      // The recorder writes at `before_agent_start`, which runs before this first message, so one
      // read here decides who answered. A claimed replacement the record does not show is the
      // defect the arm exists to catch: the cell would otherwise be recorded as a result.
      if (record.type === "message_end" && !ownershipChecked) {
        assessCellOwnership(readToolOwnerRecord(agentDir));
        if (ownershipFailures !== undefined && !settled) {
          child.send({ id: "abort-ownership", type: "abort" });
        }
      }
      if (record.type === "message_end" && !toolsChecked) {
        const declared = declaredTools(records);
        if (declared !== undefined) {
          toolsChecked = true;
          // The transcript still declares hidden tools by host contract; judge the effective
          // (request) list -- transcript minus the host-evidenced hidden set -- with the same
          // strictness: unevidenced hiding aborts exactly as a declared carrier did before.
          const { missing, wronglyDeclared } = assessDeclaredTools({
            declared,
            evidencedHidden: readHiddenEvidence(agentDir),
            armTools: arm.tools,
            expectedHiddenTools: arm.expectedHiddenTools,
          });
          if (missing.length > 0 || wronglyDeclared.length > 0) {
            if (missing.length > 0) missingTools = missing;
            errors.push(
              missing.length > 0
                ? `the host did not declare ${missing.join(", ")} to the model; Pi ignores --tools ` +
                    "names that no extension registers, so this cell cannot measure the arm"
                : `the arm hid ${wronglyDeclared.join(", ")} but the host still declared them to the model`,
            );
            if (!settled) {
              child.send({ id: "abort-tools", type: "abort" });
            }
          }
        }
      }
      if (record.type === "tool_execution_start") {
        const toolName = typeof record["toolName"] === "string" ? record["toolName"] : "unknown";
        const args = record["args"] ?? null;
        firstBatchCalls.push({ toolName, args, valid: firstBatchCallValid(toolName, args, arm) });
      }
      if (record.type === "turn_end" && firstBatch && !firstBatchTriggered) {
        const toolResults = record["toolResults"];
        const batchProduced = firstBatchCalls.length > 0 || (Array.isArray(toolResults) && toolResults.length > 0);
        if (batchProduced) {
          firstBatchTriggered = true;
          if (!settled) {
            child.send({ id: "abort-first-batch", type: "abort" });
            settled = true;
            settleResolve?.();
          }
        }
      }
      if (record.type === "turn_start") {
        turns += 1;
        if (turns > task.limits.maxTurns && limit === undefined) {
          limit = "turn-limit";
          child.send({ id: "abort-limit", type: "abort" });
        }
      }
      if (record.type === "agent_settled") {
        settled = true;
        settleResolve?.();
      }
      if (record.type === "response" && record["command"] === "get_session_stats") {
        stats = record["data"];
        sessionStatsForQuota = record["data"]; 
        statsResolve?.();
      }
    });
    let exited = false;
    child.onExit(() => {
      if (inactivityTimer !== undefined) {
        clearTimeout(inactivityTimer);
        inactivityTimer = undefined;
      }
      exited = true;
      exitResolve?.();
      if (!settled) {
        settled = true;
        settleResolve?.();
      }
    });

    let killTimer: NodeJS.Timeout | undefined;
    const wallTimer = setTimeout(() => {
      if (settled) {
        return;
      }
      limit = "wall-clock-limit";
      child.send({ id: "abort-wall", type: "abort" });
      // A host that ignores the abort must not hang the pilot: kill it and settle on its exit.
      killTimer = setTimeout(() => {
        if (!settled) {
          errors.push("the host did not stop after the wall-clock abort; it was killed");
          child.kill();
        }
      }, EXIT_TIMEOUT_MS);
      killTimer.unref?.();
    }, task.limits.wallTimeMs);
    wallTimer.unref?.();

    resetInactivityTimer();
    child.send({ id: "prompt-1", type: "prompt", message: task.prompt });
    if (!settled) {
      await settlePromise;
    }
    if (inactivityTimer !== undefined) {
      clearTimeout(inactivityTimer);
      inactivityTimer = undefined;
    }
    clearTimeout(wallTimer);
    if (killTimer !== undefined) {
      clearTimeout(killTimer);
    }

    child.send({ id: "stats-1", type: "get_session_stats" });
    await settleOrTimeout(statsPromise, STATS_TIMEOUT_MS);
    child.close();
    await settleOrTimeout(exitPromise, EXIT_TIMEOUT_MS);
    if (!exited) {
      errors.push("the host did not exit after the run settled; it was killed");
      child.kill();
    }

    finishedAtMs = deps.now();
    metrics = withSessionStats(
      extractMetrics({
        records,
        startedAtMs: promptAtMs,
        finishedAtMs,
        indexPrepMs,
        backendTools: arm.backendTools,
      }),
      stats,
    );
    if (firstBatch) {
      const directAnswer = firstBatchCalls.length === 0;
      const turnsBuilt = buildTurns(records, { run: runId, arm: arm.id, task: task.id, family: task.choiceFamily ?? task.taskClass, rep: repetition }, { promptTexts: [task.prompt] });
      const firstTurn = turnsBuilt[0];
      const declared = declaredTools(records);
      firstBatchRecordOuter = {
        reason: "first-batch-stop",
        directAnswer,
        calls: [...firstBatchCalls],
        ...(declared === undefined ? {} : { declaredTools: declared }),
        ...(metrics.usage.input + metrics.usage.cacheRead + metrics.usage.cacheWrite > 0 ? { promptTokens: metrics.usage.input + metrics.usage.cacheRead + metrics.usage.cacheWrite } : {}),
        ...(metrics.usage.costUsd === undefined ? {} : { costUsd: metrics.usage.costUsd }),
        ...(firstTurn === undefined ? {} : { prefixBytes: firstTurn.prefixBytes, modelMs: firstTurn.modelMs }),
      };
      verifier = unverified(task, directAnswer
        ? "first-batch-stop: direct answer with no tool calls; decision recorded, not a task success"
        : "first-batch-stop: first tool batch recorded; task not executed to completion");
    } else {
      verifier = await deps.verify(task, prepared.worktree);
    }
    if (!ownershipChecked) {
      // No message ever arrived, so nothing was read: a claiming arm is still judged on the record
      // it should have written, instead of passing because the run failed for another reason.
      assessCellOwnership(undefined);
    }
    // Never silently substitute a model (S17): a host-resolved provider/model that differs
    // from the requested table row fails the cell instead of being measured as requested.
    let substitutionRefusal: string | undefined;
    if (config !== undefined) {
      const requested = modelByProviderModel(config.providerModel);
      if (requested !== undefined) {
        substitutionRefusal = modelSubstitutionRefusal(requested, records);
        if (substitutionRefusal !== undefined) errors.push(substitutionRefusal);
      }
    }
    outcome =
      missingTools !== undefined || ownershipFailures !== undefined || substitutionRefusal !== undefined
        ? "error"
        : firstBatch
          ? ("first-batch-stop" as CellOutcome)
          : (limit ?? (verifier.passed ? "verified-pass" : "verified-fail"));
  } catch (error) {
    finishedAtMs = deps.now();
    errors.push(error instanceof Error ? error.message : String(error));
    outcome = "error";
    // A cell that never accepted a prompt reports exactly the preparation it paid for.
    metrics = { ...emptyMetrics(), indexPrepMs, wallTimeMs: indexPrepMs };
  } finally {
    evidence = prepared === undefined ? undefined : readAnswerEvidence(prepared.worktree);
    if (prepared !== undefined) {
      const databaseMetrics = extractAutoTestDatabaseMetrics(prepared.agentDir);
      if (databaseMetrics !== undefined) {
        metrics = {
          ...metrics,
          autoTest: {
            ...databaseMetrics,
            summaries: metrics.autoTest?.summaries ?? databaseMetrics.summaries,
          },
        };
      }
    }
    prepared?.cleanup();
  }

  const result: CellResult = {
    runId,
    taskId: task.id,
    taskClass: task.taskClass,
    ...(task.tier === undefined ? {} : { tier: task.tier }),
    ...(task.front === undefined ? {} : { front: task.front }),
    floor: task.floor === true,
    armId: arm.id,
    repetition,
    armFeatures: arm.features,
    model: config?.modelId ?? options.plan.model,
    provider: config?.provider ?? options.plan.provider,
    thinking: config?.thinkingRequested ?? options.plan.thinking,
    hostVersion: deps.hostVersion(),
    fixtureCommit: prepared?.fixtureCommit ?? "unknown",
    prompt: task.prompt,
    limits: task.limits,
    startedAt: new Date(startedAtMs).toISOString(),
    finishedAt: new Date(finishedAtMs).toISOString(),
    outcome,
    metrics,
    verifier,
    ...(verifier.partialScore === undefined ? {} : { partialScore: verifier.partialScore }),
    ownership,
    resultTools: summarizeToolResults(records),
    warmCache,
    errors,
    packageSource: arm.baselinePackage === undefined ? "head" : "baseline",
    packageRoot:
      arm.baselinePackage === undefined
        ? PACKAGE_ROOT
        : (options.baselinePackageRoot === undefined ? "(unset: --baseline-package-root required)" : resolve(options.baselinePackageRoot)),
    configHash: agentConfigHashForArm(arm),
    ...(evidence === undefined ? {} : { evidence }),
    ...(firstBatchRecordOuter === undefined ? {} : { firstBatch: firstBatchRecordOuter }),
    quota: extractQuota({ records, sessionStats: sessionStatsForQuota }),
    ...(config === undefined
      ? {}
      : {
          sessionId: config.sessionId,
          provenance: {
            ...config,
            effectiveThinking: effectiveThinkingOf(records, sessionStatsForQuota),
          },
        }),
  };
  return { cell: result, records };
}

function readAttempts(path: string, maxAttempts: number): AttemptState {
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<AttemptState>;
    return {
      maxAttempts,
      used: typeof raw.used === "number" ? raw.used : 0,
      cells: Array.isArray(raw.cells) ? (raw.cells as AttemptState["cells"]) : [],
    };
  } catch {
    return { maxAttempts, used: 0, cells: [] };
  }
}

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

export async function runPilot(options: PilotOptions, deps: PilotDependencies): Promise<PilotSummary> {
  assertTempPath(options.outDir);
  const cellsDirectory = join(options.outDir, CELLS_DIRECTORY);
  mkdirSync(cellsDirectory, { recursive: true });
  const attemptsPath = join(options.outDir, ATTEMPTS_FILE);
  const aggregatePath = join(options.outDir, AGGREGATE_FILE);
  const reportPath = join(options.outDir, REPORT_FILE);
  const attempts = readAttempts(attemptsPath, options.maxAttempts);
  const results: CellResult[] = [];
  let stopped: PilotStop = "completed";
  let spentUsd = 0;
  let spentTokens = 0;

  const writeAggregate = (stop: PilotStop): void => {
    const aggregate: PilotAggregate = {
      generatedAt: new Date(deps.now()).toISOString(),
      hostVersion: deps.hostVersion(),
      model: options.plan.model,
      provider: options.plan.provider ?? "unknown",
      thinking: options.plan.thinking ?? "default",
      packageCommit: deps.packageCommit?.() ?? installedPackageCommit(),
      repetitionSeed: options.plan.seed,
      counterbalanceRule: COUNTERBALANCE_RULE,
      priceTable: PRICE_TABLE_NOTE,
      caps: {
        maxAttempts: options.maxAttempts,
        budgetUsd: options.budgetUsd,
        budgetTokens: options.budgetTokens,
      },
      stopped: stop,
      cells: results,
      armManifest: options.plan.arms.map((arm) => {
        const isBaseline = arm.baselinePackage !== undefined;
        let packageRoot = PACKAGE_ROOT;
        let packageCommit = deps.packageCommit?.() ?? installedPackageCommit();
        if (isBaseline) {
          try {
            const validated = validateBaselinePackageRoot(options.baselinePackageRoot, arm.baselinePackage?.commit);
            packageRoot = validated.root;
            packageCommit = validated.commit;
          } catch {
            packageRoot =
              options.baselinePackageRoot === undefined || options.baselinePackageRoot.length === 0
                ? "(unset: --baseline-package-root required)"
                : resolve(options.baselinePackageRoot);
            packageCommit = "unknown";
          }
        }
        return {
          armId: arm.id,
          label: arm.label,
          packageSource: isBaseline ? ("baseline" as const) : ("head" as const),
          packageRoot,
          packageCommit,
          ...(arm.baselinePackage === undefined ? {} : { expectedCommit: arm.baselinePackage.commit }),
          configLayer: featureLayerForArm(arm),
          configHash: agentConfigHashForArm(arm),
          deviation: armDeviationNote(arm),
          trustedWorkspace: arm.trustedWorkspace === true || options.approveWorkspaces === true,
        };
      }),
      rollup: rollupByTierAndFront(results),
      repetitionRollup: rollupByRepetition(results),
    };
    writeJson(aggregatePath, aggregate);
  };

  for (const [index, planned] of options.plan.cells.entries()) {
    const task = options.plan.tasks.find((candidate) => candidate.id === planned.taskId);
    const arm = options.plan.arms.find((candidate) => candidate.id === planned.armId);
    if (task === undefined || arm === undefined) {
      throw new Error(`plan cell ${planned.taskId}/${planned.armId} does not resolve to a task and arm`);
    }

    const remaining = options.plan.cells.length - index;
    if (attempts.used >= options.maxAttempts) {
      stopped = "attempts";
      break;
    }
    const usdOverrun = budgetForecastExceedsBudget(spentUsd, results.length, remaining, options.budgetUsd);
    const tokenOverrun = budgetForecastExceedsBudget(
      spentTokens,
      results.length,
      remaining,
      options.budgetTokens,
    );
    if (usdOverrun || tokenOverrun) {
      stopped = "budget";
      break;
    }

    const runId =
      options.plan.repetitions === 1
        ? `${task.id}-arm-${arm.id}`
        : `${task.id}-arm-${arm.id}-rep-${planned.repetition}`;
    const startedAt = new Date(deps.now()).toISOString();
    attempts.used += 1;
    attempts.cells.push({ runId, startedAt });
    writeJson(attemptsPath, attempts);

    const execution = await runCell(
      { task, arm, runId, repetition: planned.repetition, warmCache: results.length > 0, ...(options.plan.matrixCells?.[index] === undefined ? {} : { config: options.plan.matrixCells[index] }) },
      options,
      deps,
    );
    const result = execution.cell;
    results.push(result);
    writeJson(join(cellsDirectory, `${runId}.json`), result);
    if (options.keepRaw === true) {
      writeFileSync(
        join(cellsDirectory, `${runId}.raw.jsonl`),
        serializeRawTranscript(execution.records),
      );
    }
    writeAggregate("completed");

    const cellUsd = result.metrics.usage.costUsd ?? 0;
    const cellTokens = result.metrics.usage.total;
    spentUsd += cellUsd;
    spentTokens += cellTokens;

    if (options.budgetUsd !== undefined && result.metrics.usage.costUsd === undefined) {
      // A dollar cap cannot be enforced when the provider reports no cost.
      stopped = "budget";
      break;
    }
    if (options.budgetUsd !== undefined && spentUsd >= options.budgetUsd) {
      stopped = "budget";
      break;
    }
    if (options.budgetTokens !== undefined && spentTokens >= options.budgetTokens) {
      stopped = "budget";
      break;
    }
  }

  writeAggregate(stopped);
  const report = buildReport(results, { seed: options.plan.seed });
  writeJson(reportPath, report);
  return {
    cells: results,
    exitCode: stopped === "completed" ? 0 : EXIT_STOPPED,
    stopped,
    aggregatePath,
    reportPath,
    report,
  };
}

export interface MainContext {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly deps: PilotDependencies;
  readonly write: (line: string) => void;
  readonly writeError: (line: string) => void;
}

interface ParsedArguments extends LaunchOptions {
  readonly outDir?: string;
  readonly suite?: string;
  /** Cells per task x arm pair; validated by `repetitionsRefusal` before a plan is built. */
  readonly repetitions?: number;
  /** Arm ids to plan, in the order given. Absent plans every arm the suite registers. */
  readonly arms?: readonly string[];
  /** Task ids to plan, comma-separated. Absent plans every task the suite registers. */
  readonly tasks?: readonly string[];
  /** Persist raw RPC records JSONL next to each cell; default off. */
  readonly keepRaw?: boolean;
  /** Named multi-model matrix to expand (S17-S20); dry-run prints it without spending quota. */
  readonly matrix?: string;
  /** End cells at the first tool batch (choice-v1); absent keeps the suite default. */
  readonly firstBatch?: boolean;
}

const USAGE = [
  "usage: node benchmarks/agents/runner.ts --dry-run [--suite agents|non-code|repos|headroom|scale|arch|hard|autotest] [--arms <ids>] [--tasks <id,id>] [--matrix <primary|multi-model|thinking>] --model <provider/model> [--provider <p>] [--thinking <level>] [--repetitions <n>] [--baseline-package-root <checkout at 4f48aec>] [--approve-workspaces]",
  "       node benchmarks/agents/runner.ts --model <provider/model> --max-attempts <n> --budget-usd <x> [--arms K2,K3] [--tasks <id,id>] [--repetitions <n>] [--keep-raw] [--inactivity-timeout-ms <ms|0>] [--baseline-package-root <path>] [--approve-workspaces]",
  "         (live runs also need PI_CI_PILOT_APPROVED=1; results go to --out <temp dir>; arm S0 needs --baseline-package-root, HEAD is never substituted)",
].join("\n");

function parseArguments(argv: readonly string[]): ParsedArguments | string {
  let outDir: string | undefined;
  let suite: string | undefined;
  let model: string | undefined;
  let provider: string | undefined;
  let thinking: string | undefined;
  let maxAttempts: number | undefined;
  let budgetUsd: number | undefined;
  let budgetTokens: number | undefined;
  let repetitions: number | undefined;
  let inactivityTimeoutMs: number | undefined;
  let arms: string[] | undefined;
  let tasks: string[] | undefined;
  let dryRun = false;
  let keepRaw = false;
  let firstBatch = false;
  let baselinePackageRoot: string | undefined;
  let approveWorkspaces = false;
  let matrix: string | undefined;

  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = argv[index + 1];
    switch (flag) {
      case "--dry-run":
        dryRun = true;
        break;
      case "--keep-raw":
        keepRaw = true;
        break;
      case "--first-batch":
        firstBatch = true;
        break;
      case "--approve-workspaces":
        approveWorkspaces = true;
        break;
      case "--baseline-package-root": {
        if (value === undefined) {
          return "--baseline-package-root needs a value (a checkout at the pinned baseline commit)";
        }
        baselinePackageRoot = value;
        index += 1;
        break;
      }
      case "--model":
      case "--provider":
      case "--thinking":
      case "--suite":
      case "--matrix":
      case "--out": {
        if (value === undefined) {
          return `${flag} needs a value`;
        }
        if (flag === "--model") {
          model = value;
        } else if (flag === "--provider") {
          provider = value;
        } else if (flag === "--thinking") {
          thinking = value;
        } else if (flag === "--suite") {
          suite = value;
        } else if (flag === "--matrix") {
          matrix = value;
        } else {
          outDir = value;
        }
        index += 1;
        break;
      }
      case "--tasks": {
        if (value === undefined) {
          return "--tasks needs a value";
        }
        const ids = value
          .split(",")
          .map((id) => id.trim())
          .filter((id) => id.length > 0);
        if (ids.length === 0) {
          return "--tasks needs at least one task id";
        }
        tasks = ids;
        index += 1;
        break;
      }
      case "--arms": {
        if (value === undefined) {
          return "--arms needs a value";
        }
        const ids = value
          .split(",")
          .map((id) => id.trim())
          .filter((id) => id.length > 0);
        if (ids.length === 0) {
          return "--arms needs at least one arm id";
        }
        arms = ids;
        index += 1;
        break;
      }
      case "--max-attempts":
      case "--budget-usd":
      case "--budget-tokens":
      case "--repetitions":
      case "--inactivity-timeout-ms": {
        if (value === undefined) {
          return `${flag} needs a value`;
        }
        // `--inactivity-timeout-ms ""` would parse as 0 and silently disable the stall guard;
        // only the explicit raw value "0" disables it, every other zero-shaped spelling refuses.
        if (flag === "--inactivity-timeout-ms" && value.trim().length === 0) {
          return "--inactivity-timeout-ms needs a value (0 disables the stall guard)";
        }
        const parsed = Number(value);
        if (flag === "--max-attempts") {
          maxAttempts = parsed;
        } else if (flag === "--budget-usd") {
          budgetUsd = parsed;
        } else if (flag === "--repetitions") {
          repetitions = parsed;
        } else if (flag === "--inactivity-timeout-ms") {
          if (parsed === 0 && value !== "0") {
            return "--inactivity-timeout-ms must be 0 or a positive integer (0 disables the stall guard)";
          }
          inactivityTimeoutMs = parsed;
        } else {
          budgetTokens = parsed;
        }
        index += 1;
        break;
      }
      default:
        return `unknown argument ${String(flag)}`;
    }
  }

  return {
    dryRun,
    ...(suite === undefined ? {} : { suite }),
    ...(model === undefined ? {} : { model }),
    ...(provider === undefined ? {} : { provider }),
    ...(thinking === undefined ? {} : { thinking }),
    ...(maxAttempts === undefined ? {} : { maxAttempts }),
    ...(budgetUsd === undefined ? {} : { budgetUsd }),
    ...(budgetTokens === undefined ? {} : { budgetTokens }),
    ...(repetitions === undefined ? {} : { repetitions }),
    ...(inactivityTimeoutMs === undefined ? {} : { inactivityTimeoutMs }),
    ...(outDir === undefined ? {} : { outDir }),
    ...(arms === undefined ? {} : { arms }),
    ...(tasks === undefined ? {} : { tasks }),
    ...(keepRaw ? { keepRaw: true } : {}),
    ...(firstBatch ? { firstBatch: true } : {}),
    ...(baselinePackageRoot === undefined ? {} : { baselinePackageRoot }),
    ...(approveWorkspaces ? { approveWorkspaces: true } : {}),
    ...(matrix === undefined ? {} : { matrix }),
  };
}

function decisionLines(decision: LaunchDecision): string[] {
  return [...decision.refusals.map((reason) => `refused: ${reason}`), ...decision.warnings.map((warning) => `warning: ${warning}`)];
}

export async function main(argv: readonly string[], context: MainContext): Promise<number> {
  const parsed = parseArguments(argv);
  if (typeof parsed === "string") {
    context.writeError(parsed);
    context.writeError(USAGE);
    return EXIT_REFUSED;
  }

  const suite = suiteByName(parsed.suite ?? DEFAULT_SUITE);
  if (suite === undefined) {
    // Its own message and its own exit, before a plan exists: nothing is prepared or launched.
    context.writeError(
      `unknown suite "${parsed.suite ?? ""}"; known suites: ${SUITE_NAMES.join(", ")} (default ${DEFAULT_SUITE})`,
    );
    context.writeError(USAGE);
    return EXIT_REFUSED;
  }

  // A --tasks filter narrows the suite's tasks before any plan is built, exactly like --arms
  // narrows arms: the cell count, the estimated attempts and the attempt cap all follow the
  // filtered plan. An unknown id is refused loudly (never skipped), so a typo cannot silently
  // measure a different task set than the one asked for.
  const unknownTasks = unknownTaskIds(suite.tasks, parsed.tasks ?? []);
  if (unknownTasks.length > 0) {
    context.writeError(
      `unknown task${unknownTasks.length === 1 ? "" : "s"} ${unknownTasks.join(", ")} for suite "${suite.name}"; ` +
        `known: ${suite.tasks.map((task) => task.id).join(", ")}`,
    );
    context.writeError(USAGE);
    return EXIT_REFUSED;
  }
  const plannedTasks =
    parsed.tasks === undefined ? suite.tasks : selectTasksById(suite.tasks, parsed.tasks);

  // Matrix mode (S17-S20): expand the named matrix into provenance-carrying cells. A dry run
  // prints the expansion and launches nothing; a live run executes the aligned matrix plan.
  if (parsed.matrix !== undefined) {
    let matrix;
    try {
      matrix = expandMatrix({
        name: parsed.matrix,
        tasks: plannedTasks,
        hostVersion: context.deps.hostVersion(),
        runDate: new Date().toISOString().slice(0, 10),
        ...(parsed.repetitions === undefined ? {} : { repetitions: parsed.repetitions }),
      });
    } catch (error) {
      context.writeError(error instanceof Error ? error.message : String(error));
      context.writeError(`known matrices: ${MATRIX_NAMES.join(", ")}`);
      context.writeError(USAGE);
      return EXIT_REFUSED;
    }
    for (const line of formatMatrixPlan(matrix)) context.write(line);
    context.write("dry run: no process was started");
    if (parsed.dryRun) return 0;
    const plan = buildMatrixPlan(matrix, { tasks: plannedTasks, suite: suite.name });
    const decision = evaluateLaunch({
      plan,
      options: { ...parsed, model: parsed.model ?? plan.model, provider: parsed.provider ?? plan.provider, thinking: parsed.thinking ?? plan.thinking },
      env: context.env,
    });
    for (const line of decisionLines(decision)) context.writeError(line);
    if (!decision.allowed) return EXIT_REFUSED;
    const outDir = parsed.outDir === undefined ? mkdtempSync(join(tmpdir(), "pi-pilot-")) : resolve(parsed.outDir);
    const summary = await runPilot(
      {
        plan,
        maxAttempts: decision.maxAttempts ?? plan.cells.length,
        ...(decision.budgetUsd === undefined ? {} : { budgetUsd: decision.budgetUsd }),
        ...(decision.budgetTokens === undefined ? {} : { budgetTokens: decision.budgetTokens }),
        ...(decision.inactivityTimeoutMs === undefined ? {} : { inactivityTimeoutMs: decision.inactivityTimeoutMs }),
        ...(parsed.keepRaw === true ? { keepRaw: true } : {}),
        ...(parsed.baselinePackageRoot === undefined ? {} : { baselinePackageRoot: parsed.baselinePackageRoot }),
        ...(parsed.approveWorkspaces === undefined ? {} : { approveWorkspaces: parsed.approveWorkspaces }),
        outDir,
        env: context.env,
      },
      context.deps,
    );
    const passed = summary.cells.filter((cell) => cell.outcome === "verified-pass").length;
    context.write(`pilot: ${summary.cells.length} cells, ${passed} verified, stopped: ${summary.stopped}, results: ${summary.aggregatePath}`);
    context.write(`${formatReportSummary(summary.report)}; results: ${summary.reportPath}`);
    return summary.exitCode;
  }

  // An arm filter narrows the plan; it never widens it. An unknown id is refused instead of being
  // skipped, so a typo cannot silently measure a different set of policies than the one asked for.
  // A suite's `selectableArms` are runnable by `--arms` without changing its default plan.
  const selectable = [...suite.arms, ...(suite.selectableArms ?? [])];
  const unknownArms = (parsed.arms ?? []).filter((id) => !selectable.some((arm) => arm.id === id));
  if (unknownArms.length > 0) {
    context.writeError(
      `unknown arm${unknownArms.length === 1 ? "" : "s"} ${unknownArms.join(", ")} for suite "${suite.name}"; ` +
        `known: ${selectable.map((arm) => arm.id).join(", ")}`,
    );
    context.writeError(USAGE);
    return EXIT_REFUSED;
  }
  const plannedArms =
    parsed.arms === undefined
      ? suite.arms
      : parsed.arms.flatMap((id) => selectable.filter((arm) => arm.id === id).slice(0, 1));

  // A supplied baseline root is validated before any plan prints as runnable: a wrong path or a
  // wrong-commit checkout is refused even on a dry run, while an absent root on a dry run only
  // warns (evaluateLaunch) so a preflight can still show the cells and name the blocker.
  if (parsed.baselinePackageRoot !== undefined) {
    const baselineArm = plannedArms.find((arm) => arm.baselinePackage !== undefined);
    if (baselineArm !== undefined) {
      try {
        validateBaselinePackageRoot(parsed.baselinePackageRoot, baselineArm.baselinePackage?.commit);
      } catch (error) {
        context.writeError(error instanceof Error ? error.message : String(error));
        context.writeError(USAGE);
        return EXIT_REFUSED;
      }
    }
  }

  // The repetition count is refused before a plan exists: it multiplies the paid cells, so a count
  // outside the guard must never reach `buildPlan` and never print a plan that looks runnable.
  const repetitionProblem = repetitionsRefusal(parsed.repetitions ?? 1);
  if (repetitionProblem !== undefined) {
    context.writeError(repetitionProblem);
    context.writeError(USAGE);
    return EXIT_REFUSED;
  }

  const plan = buildPlan({
    tasks: plannedTasks,
    arms: plannedArms,
    suite: suite.name,
    model: parsed.model ?? "",
    ...(parsed.repetitions === undefined ? {} : { repetitions: parsed.repetitions }),
    ...(parsed.provider === undefined ? {} : { provider: parsed.provider }),
    ...(parsed.thinking === undefined ? {} : { thinking: parsed.thinking }),
    ...(parsed.baselinePackageRoot === undefined ? {} : { baselinePackageRoot: parsed.baselinePackageRoot }),
    ...(parsed.approveWorkspaces === undefined ? {} : { approveWorkspaces: parsed.approveWorkspaces }),
    ...((parsed.firstBatch ?? suite.firstBatch) === true ? { firstBatch: true } : {}),
  });
  const decision = evaluateLaunch({ plan, options: parsed, env: context.env });

  for (const line of decisionLines(decision)) {
    if (parsed.dryRun) {
      context.write(line);
    } else {
      context.writeError(line);
    }
  }

  if (parsed.dryRun) {
    for (const line of formatPlan(plan, decision)) {
      context.write(line);
    }
    context.write("dry run: no process was started");
    return decision.allowed ? 0 : EXIT_REFUSED;
  }

  if (!decision.allowed) {
    return EXIT_REFUSED;
  }

  for (const line of formatPlan(plan, decision)) {
    context.write(line);
  }
  const outDir = parsed.outDir === undefined ? mkdtempSync(join(tmpdir(), "pi-pilot-")) : resolve(parsed.outDir);
  const summary = await runPilot(
    {
      plan,
      maxAttempts: decision.maxAttempts ?? plan.cells.length,
      ...(decision.budgetUsd === undefined ? {} : { budgetUsd: decision.budgetUsd }),
      ...(decision.budgetTokens === undefined ? {} : { budgetTokens: decision.budgetTokens }),
      ...(decision.inactivityTimeoutMs === undefined ? {} : { inactivityTimeoutMs: decision.inactivityTimeoutMs }),
      ...(parsed.keepRaw === true ? { keepRaw: true } : {}),
      ...(parsed.baselinePackageRoot === undefined ? {} : { baselinePackageRoot: parsed.baselinePackageRoot }),
      ...(parsed.approveWorkspaces === undefined ? {} : { approveWorkspaces: parsed.approveWorkspaces }),
      ...(parsed.firstBatch === undefined ? {} : { firstBatch: parsed.firstBatch }),
      outDir,
      env: context.env,
    },
    context.deps,
  );

  const passed = summary.cells.filter((cell) => cell.outcome === "verified-pass").length;
  context.write(
    `pilot: ${summary.cells.length} cells, ${passed} verified, stopped: ${summary.stopped}, results: ${summary.aggregatePath}`,
  );
  context.write(`${formatReportSummary(summary.report)}; results: ${summary.reportPath}`);
  if (summary.stopped !== "completed") {
    context.writeError(`hard stop: ${summary.stopped} (exit ${EXIT_STOPPED}); no retry is attempted`);
  }
  return summary.exitCode;
}

export function createLiveDependencies(): PilotDependencies {
  return {
    now: () => Date.now(),
    hostVersion: installedHostVersion,
    prepare: async (cell) => {
      const fixture = cell.task.fixture === "choice-v1"
        ? await materializeChoiceFixture(cell.task.id)
        : await materializeWorkspace(cell.task);
      if (cell.task.plant !== undefined) {
        await plantDefect(fixture.root, cell.task.plant);
      }
      const agentDir = mkdtempSync(join(tmpdir(), "pi-pilot-agent-"));
      assertTempPath(agentDir);
      return {
        worktree: fixture.root,
        agentDir,
        fixtureCommit: fixture.fixtureCommit,
        cleanup: () => {
          fixture.cleanup();
          rmSync(agentDir, { recursive: true, force: true });
        },
      };
    },
    launch: spawnRpcChild,
    indexPrep: (worktree) => prepareCodegraphIndex(worktree),
    verify: async (task, worktree) => {
      if (task.fixture === "choice-v1") {
        return unverified(task, "choice-v1 cells are decisions measured by first-batch stop; no task verifier");
      }
      if (task.fixture === "non-code") {
        return await verifyNonCodeTask({ task, worktree });
      }
      // A headroom task is authored on its own committed fixture, so the protected comparison has to
      // run against those bytes: against any other fixture every protected path reads as a missing
      // file, and the probe's verdict is never the one recorded.
      if (task.fixture === "hard") {
        return await verifyTask({ task, worktree, fixtureDir: HARD_FIXTURE_DIR });
      }
      if (task.fixture === "autotest") {
        return await verifyTask({ task, worktree, fixtureDir: AUTOTEST_FIXTURE_DIR });
      }
      if (task.fixture === "autotest-tdd") {
        return await verifyTask({ task, worktree, fixtureDir: AUTOTEST_TDD_FIXTURE_DIR });
      }
      if (task.fixture === "headroom") {
        return await verifyTask({ task, worktree, fixtureDir: HEADROOM_FIXTURE_DIR });
      }
      // A repository task is compared against the clone at its pinned commit, never against a shipped
      // fixture: the fixture would report every file as changed. A task with a planted defect is
      // compared against that same clone *with the patch applied*, otherwise the planted line itself
      // reads as an agent edit.
      const clone = task.repo === undefined ? undefined : ensureRepository(task.repo).path;
      if (clone === undefined || task.plant === undefined) {
        return await verifyTask({ task, worktree, ...(clone === undefined ? {} : { fixtureDir: clone }) });
      }
      const baseline = mkdtempSync(join(tmpdir(), "pi-pilot-baseline-"));
      assertTempPath(baseline);
      try {
        copyTreeInto(clone, baseline);
        await plantDefect(baseline, task.plant);
        return await verifyTask({ task, worktree, fixtureDir: baseline });
      } finally {
        rmSync(baseline, { recursive: true, force: true });
      }
    },
  };
}

const invokedPath = process.argv[1];
if (invokedPath !== undefined && pathToFileURL(invokedPath).href === import.meta.url) {
  const env = process.env;
  const write = (line: string): void => {
    process.stdout.write(`${line}\n`);
  };
  const writeError = (line: string): void => {
    process.stderr.write(`${line}\n`);
  };
  process.exitCode = await main(process.argv.slice(2), {
    env,
    deps: createLiveDependencies(),
    write,
    writeError,
  });
}
