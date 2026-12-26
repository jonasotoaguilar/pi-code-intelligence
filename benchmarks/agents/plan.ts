import {
  ARMS,
  AUTOTEST_ARMS,
  CONTEXT_ENGINE_ARMS,
  CONTEXT_GATE_MATRIX_ARMS,
  TOOL_GUIDANCE_MATRIX_ARMS,
  AUTOTEST_POLICY_ARMS,
  CODE_MODE_ARMS,
  CODEMODE_GUIDANCE_ARMS,
  SEARCH_OPERATIONS_ARMS,
  HIDE_TOOLS_ARMS,
  K_ARM_REFUSALS,
  MEASURABLE_K_ARMS,
  PROMPT_ARMS,
  PRODUCT_SEARCH_ONLY,
  REPLACEMENT_ARMS,
  SEARCH_ADOPTION_ARMS,
  SEARCH_CIE_ARMS,
  SEARCH_WORKFLOW_ARMS,
  armById,
} from "./arms.ts";
import { ARCH_TASKS } from "./corpus/arch/tasks.ts";
import { AUTOTEST_TASKS } from "./corpus/autotest/tasks.ts";
import { AUTOTEST_TDD_TASKS } from "./corpus/autotest-tdd/tasks.ts";
import { HARD_TASKS } from "./corpus/hard/tasks.ts";
import { NON_CODE_TASKS } from "./corpus/non-code/tasks.ts";
import { HEADROOM_TASKS } from "./corpus/headroom/tasks.ts";
import { REPO_TASKS } from "./corpus/repos/tasks.ts";
import { SCALE_TASKS } from "./corpus/scale/tasks.ts";
import { TASKS } from "./corpus/tasks.ts";
import { TOOLING_TASKS } from "./corpus/tooling/tasks.ts";
import { WORKFLOW_TASKS } from "./corpus/workflow/tasks.ts";
import { DEFAULT_RUN_SEED } from "./types.ts";
import type { AgentTask, ArmDefinition, PlannedCell, RunPlan, SuiteName } from "./types.ts";

/**
 * Plan construction and the live-run launch guard.
 *
 * The guard is the only thing between this repository and a paid run (S2: no paid model runs
 * without the owner's approval). A live invocation needs the approval variable, an attempt cap
 * and a budget, and the plan must fit the cap; without them only `--dry-run` runs, and it prints
 * the plan instead of starting anything.
 */

export const APPROVAL_ENV = "PI_CI_PILOT_APPROVED";

/** One suite as data: its tasks, its arms and the heading its dry run prints. */
export interface PilotSuite {
  readonly name: SuiteName;
  readonly tasks: readonly AgentTask[];
  readonly arms: readonly ArmDefinition[];
  /**
   * Extra arms `--arms` may select without changing this suite's default plan. Kept separate so
   * the new mechanism arms are runnable on `arch`/`repos` while every default cell count stays
   * exactly what was recorded.
   */
  readonly selectableArms?: readonly ArmDefinition[];
  /** First line of the printed plan; the `agents` value is the one recorded B03 runs used. */
  readonly planLabel: string;
}

/**
 * The suite registry. A suite is a pair of committed corpora, never a branch inside `main`: adding
 * one cannot change another's tasks, arms, counts or heading.
 */
export const SUITES: Readonly<Record<SuiteName, PilotSuite>> = {
  agents: { name: "agents", planLabel: "Stage B pilot plan", tasks: TASKS, arms: ARMS },
  "non-code": {
    name: "non-code",
    planLabel: "Non-code pilot plan (B03a)",
    tasks: NON_CODE_TASKS,
    arms: MEASURABLE_K_ARMS,
  },
  repos: {
    name: "repos",
    planLabel: "Repository pilot plan",
    tasks: REPO_TASKS,
    // Bare Pi, bare Pi plus this package, the shipped-guidance arm, and the same-name replacement
    // arm: the comparison the owner asked for, plus whether replacing beats adding.
    arms: [armById("A"), armById("C"), ...PROMPT_ARMS, ...REPLACEMENT_ARMS],
    selectableArms: [...SEARCH_WORKFLOW_ARMS, ...AUTOTEST_ARMS, ...CODE_MODE_ARMS, ...SEARCH_OPERATIONS_ARMS, ...HIDE_TOOLS_ARMS],
  },
  headroom: {
    name: "headroom",
    planLabel: "Headroom pilot plan",
    tasks: HEADROOM_TASKS,
    // The three arms this corpus needs and no more: bare Pi as the baseline, this package adding its
    // own tools, and the same-name surface (`R`) answering the host's own names. Without `R` a cell
    // cannot say whether replacing beats adding, which is the hypothesis the corpus is for.
    arms: [armById("A"), armById("C"), ...REPLACEMENT_ARMS],
  },
  scale: {
    name: "scale",
    planLabel: "Scale pilot plan",
    tasks: SCALE_TASKS,
    // Same three arms as headroom: bare Pi, adding explore, and the same-name replacement surface.
    arms: [armById("A"), armById("C"), ...REPLACEMENT_ARMS],
  },
  arch: {
    name: "arch",
    planLabel: "Architecture pilot plan",
    tasks: ARCH_TASKS,
    // Bare Pi, explore declared with the rewritten text and first-listed position, and the same-name
    // replacement surface: the three cells an architecture discovery task compares.
    arms: [armById("A"), armById("C"), ...REPLACEMENT_ARMS],
    selectableArms: [
      ...SEARCH_WORKFLOW_ARMS,
      ...AUTOTEST_ARMS,
      ...SEARCH_ADOPTION_ARMS,
      ...SEARCH_CIE_ARMS,
      armById("S"),
      armById("Q"),
      armById("CFQ"),
      ...CODE_MODE_ARMS,
      ...SEARCH_OPERATIONS_ARMS,
      ...HIDE_TOOLS_ARMS,
    ],
  },
  hard: {
    name: "hard",
    planLabel: "Hard pilot plan (vulnerability and refactor tasks)",
    tasks: HARD_TASKS,
    arms: [armById("A"), armById("C"), ...REPLACEMENT_ARMS],
    selectableArms: [...SEARCH_WORKFLOW_ARMS, ...AUTOTEST_ARMS, ...CODE_MODE_ARMS, ...SEARCH_OPERATIONS_ARMS, ...HIDE_TOOLS_ARMS],
  },
  autotest: {
    name: "autotest",
    planLabel: "Autotest pilot plan (autoTest on/off)",
    tasks: AUTOTEST_TASKS,
    // Bare Pi, the replacement surface with the feature off, and the same surface with autoTest
    // on: the paired on/off comparison the suite exists for.
    arms: [armById("A"), armById("R"), armById("AT")],
    selectableArms: [...AUTOTEST_POLICY_ARMS],
  },
  "autotest-tdd": {
    name: "autotest-tdd",
    planLabel: "Autotest TDD paired pilot plan (normal vs TDD prompts, autoTest policies)",
    tasks: AUTOTEST_TDD_TASKS,
    // Bare Pi, replacement, replacement plus autoTest and plus no-rerun guidance by default; the
    // scope=direct and trigger=code-and-tests-only policy arms are selectable with --arms.
    arms: [armById("A"), armById("R"), armById("AT"), armById("ATG")],
    selectableArms: [...AUTOTEST_POLICY_ARMS],
  },
  workflow: {
    name: "workflow",
    planLabel: "Workflow pilot plan",
    tasks: WORKFLOW_TASKS,
    arms: [armById("A"), armById("S")],
    // The search-adoption experiments (and the CIE strict arm SC) are selectable here without
    // changing the default A/S plan.
    selectableArms: [PRODUCT_SEARCH_ONLY, ...SEARCH_ADOPTION_ARMS, ...SEARCH_CIE_ARMS, ...CONTEXT_ENGINE_ARMS, ...CONTEXT_GATE_MATRIX_ARMS, ...TOOL_GUIDANCE_MATRIX_ARMS, ...CODE_MODE_ARMS, ...CODEMODE_GUIDANCE_ARMS, ...SEARCH_OPERATIONS_ARMS, ...HIDE_TOOLS_ARMS],
  },
  tooling: {
    name: "tooling",
    planLabel: "Tooling pilot plan (rewrite, read selectors and git history)",
    tasks: TOOLING_TASKS,
    // Bare Pi against the shipped product surface, the comparison the rewrite/read-selector
    // scenarios exist for; adoption/guidance/gate arms stay selectable through --arms.
    arms: [armById("A"), armById("S")],
    selectableArms: [
      PRODUCT_SEARCH_ONLY,
      ...SEARCH_ADOPTION_ARMS,
      ...SEARCH_CIE_ARMS,
      ...CONTEXT_ENGINE_ARMS,
      ...CONTEXT_GATE_MATRIX_ARMS,
      ...TOOL_GUIDANCE_MATRIX_ARMS,
      ...CODE_MODE_ARMS,
      ...CODEMODE_GUIDANCE_ARMS,
      ...SEARCH_OPERATIONS_ARMS,
      ...HIDE_TOOLS_ARMS,
    ],
  },
};

/** The suite a command runs when no `--suite` is given, and the order the refusal names them in. */
export const DEFAULT_SUITE: SuiteName = "agents";
export const SUITE_NAMES = [
  "agents",
  "non-code",
  "repos",
  "headroom",
  "scale",
  "arch",
  "hard",
  "autotest",
  "autotest-tdd",
  "workflow",
  "tooling",
] as const;

/** The named suite, or `undefined` so the caller can refuse it with its own message. */
export function suiteByName(name: string): PilotSuite | undefined {
  return (SUITES as Readonly<Record<string, PilotSuite>>)[name];
}

export interface BuildPlanInput {
  readonly tasks: readonly AgentTask[];
  readonly arms: readonly ArmDefinition[];
  readonly model: string;
  readonly provider?: string;
  readonly thinking?: string;
  /** Defaults to the `agents` suite, so a plan built without one keeps its old heading. */
  readonly suite?: SuiteName;
  /** Cells per task x arm pair, `0` through `n - 1`; defaults to {@link DEFAULT_REPETITIONS}. */
  readonly repetitions?: number;
  /** Seed recorded with the plan and used by the paired report bootstrap. */
  readonly seed?: number;
  /** Alternate baseline checkout for a baseline-package arm (S0); recorded, never defaulted. */
  readonly baselinePackageRoot?: string;
  /** Grant workspace trust (`--approve`) to every arm in this plan, aligning trust across arms. */
  readonly approveWorkspaces?: boolean;
}

/** The pre-registered arm-order rule: task `i`, repetition `r` starts at `(i + r) mod arms.length`. */
export const COUNTERBALANCE_RULE = "(taskIndex + repetition) % arms.length";

/** Cells per task x arm pair when no `--repetitions` is given: every recorded plan so far. */
export const DEFAULT_REPETITIONS = 1;

/**
 * The repetition cap. One repetition is a full paid suite, so the flag multiplies the bill: at ten,
 * the largest suite is 640 cells. A larger value cannot be a plan — a paired read needs a handful of
 * repetitions and every extra one is paid again — so it is refused instead of being rounded or
 * trimmed.
 */
export const MAX_REPETITIONS = 10;

/** Why a repetition count is not a plan, or `undefined` when it is one. */
export function repetitionsRefusal(value: number): string | undefined {
  if (!Number.isInteger(value) || value < DEFAULT_REPETITIONS) {
    return `--repetitions must be a positive integer (got ${String(value)}); a plan has at least one repetition`;
  }
  if (value > MAX_REPETITIONS) {
    return `--repetitions is capped at ${MAX_REPETITIONS} (got ${value}): each repetition is a full paid suite, and more than ${MAX_REPETITIONS} is an accident, not a plan`;
  }
  return undefined;
}

/**
 * One cell per task, arm and repetition, with the arm order rotated per `(taskId, repetition)`:
 * task `i` repetition `r` starts at arm `(i + r) mod arms.length`. Every task still sees every arm
 * exactly once per repetition; the rotation only counterbalances which arm runs first, and at one
 * repetition (`r = 0`) it is the original per-task schedule. Repetitions are grouped inside each
 * task, in index order, so repetition `k` of every arm sits in one block and the pairs are readable
 * down the plan.
 */
export function buildPlan(input: BuildPlanInput): RunPlan {
  const repetitions = input.repetitions ?? DEFAULT_REPETITIONS;
  const refusal = repetitionsRefusal(repetitions);
  if (refusal !== undefined) {
    throw new Error(refusal);
  }
  const cells: PlannedCell[] = [];
  for (const [index, task] of input.tasks.entries()) {
    for (let repetition = 0; repetition < repetitions; repetition += 1) {
      const rotation = input.arms.length === 0 ? 0 : (index + repetition) % input.arms.length;
      for (let order = 0; order < input.arms.length; order += 1) {
        const arm = input.arms[(rotation + order) % input.arms.length];
        if (arm === undefined) {
          continue;
        }
        cells.push({ taskId: task.id, armId: arm.id, order, repetition });
      }
    }
  }
  return {
    model: input.model,
    ...(input.provider === undefined ? {} : { provider: input.provider }),
    ...(input.thinking === undefined ? {} : { thinking: input.thinking }),
    suite: input.suite ?? DEFAULT_SUITE,
    repetitions,
    seed: input.seed ?? DEFAULT_RUN_SEED,
    ...(input.baselinePackageRoot === undefined ? {} : { baselinePackageRoot: input.baselinePackageRoot }),
    ...(input.approveWorkspaces === undefined ? {} : { approveWorkspaces: input.approveWorkspaces }),
    arms: input.arms,
    tasks: input.tasks,
    cells,
  };
}

export interface LaunchOptions {
  readonly dryRun: boolean;
  readonly model?: string;
  readonly provider?: string;
  readonly thinking?: string;
  readonly maxAttempts?: number;
  readonly budgetUsd?: number;
  readonly budgetTokens?: number;
  /** Stall bound per cell in ms; `0` disables it, absent uses the runner default. */
  readonly inactivityTimeoutMs?: number;
  /** Alternate baseline checkout for a baseline-package arm; absent refuses/warns for such arms. */
  readonly baselinePackageRoot?: string;
  /** Pass the host `--approve` trust grant to every arm, aligning trust across the comparison. */
  readonly approveWorkspaces?: boolean;
}

export interface LaunchDecision {
  readonly allowed: boolean;
  readonly refusals: readonly string[];
  readonly warnings: readonly string[];
  readonly maxAttempts: number | undefined;
  readonly budgetUsd: number | undefined;
  readonly budgetTokens: number | undefined;
  readonly inactivityTimeoutMs?: number;
  readonly baselinePackageRoot?: string;
  readonly approveWorkspaces?: boolean;
}

function isPositiveInteger(value: number): boolean {
  return Number.isInteger(value) && value > 0;
}

function isPositiveNumber(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

export interface LaunchInput {
  readonly plan: RunPlan;
  readonly options: LaunchOptions;
  readonly env: Readonly<Record<string, string | undefined>>;
}

export function evaluateLaunch(input: LaunchInput): LaunchDecision {
  const { plan, options, env } = input;
  const refusals: string[] = [];
  const warnings: string[] = [];
  const cells = plan.cells.length;

  if (options.model === undefined || options.model.trim().length === 0) {
    refusals.push("live runs require --model <provider/model>; the model is never defaulted");
  }
  if (options.maxAttempts !== undefined && !isPositiveInteger(options.maxAttempts)) {
    refusals.push("--max-attempts must be a positive integer");
  }
  if (options.budgetUsd !== undefined && !isPositiveNumber(options.budgetUsd)) {
    refusals.push("--budget-usd must be a positive number");
  }
  if (options.budgetTokens !== undefined && !isPositiveInteger(options.budgetTokens)) {
    refusals.push("--budget-tokens must be a positive integer");
  }
  if (
    options.inactivityTimeoutMs !== undefined &&
    (!Number.isInteger(options.inactivityTimeoutMs) || options.inactivityTimeoutMs < 0)
  ) {
    refusals.push("--inactivity-timeout-ms must be a non-negative integer (0 disables the stall guard)");
  }
  if (
    options.maxAttempts !== undefined &&
    isPositiveInteger(options.maxAttempts) &&
    cells > options.maxAttempts
  ) {
    refusals.push(
      `the plan needs ${cells} attempts (one run per cell, no retries) but --max-attempts is ${options.maxAttempts}`,
    );
  }

  const missingExternal = plan.arms.filter(
    (arm) =>
      arm.externalProvider !== undefined &&
      (env[arm.externalProvider.envVar] ?? "").length === 0,
  );
  const externalReason = (arm: ArmDefinition): string => {
    const provider = arm.externalProvider;
    return (
      `arm ${arm.id} needs its external tool extension (${provider?.toolNames.join(", ") ?? ""}): ` +
      `set ${provider?.envVar ?? ""} to that extension's entry point`
    );
  };
  // An arm whose content policy no cell can apply is warned about, not hidden: its own cells abort
  // as `error`, so a dry run is where an operator sees that before spending an attempt on it.
  const unmeasurable = plan.arms.filter(
    (arm) => arm.contentPolicy !== undefined && arm.contentPolicy.appliedBy === "unsettable",
  );
  const unmeasurableReason = (arm: ArmDefinition): string =>
    `arm ${arm.id} cannot apply content selector \`${arm.contentPolicy?.selector ?? ""}\`: ` +
    `${arm.contentPolicy?.requirement ?? "no cell can set it"}; its cells abort instead of ` +
    "measuring another arm";

  const baselineArms = plan.arms.filter((arm) => arm.baselinePackage !== undefined);
  const baselineReason = (arm: ArmDefinition): string =>
    `arm ${arm.id} needs an explicit baseline package checkout at ${arm.baselinePackage?.commit ?? ""}: ` +
    "pass --baseline-package-root <checkout>; HEAD is never substituted silently, and a missing, " +
    "invalid or wrong-commit root fails closed instead of measuring HEAD as the baseline";
  const contextArms = plan.arms.filter(
    (arm) => arm.features.plannerBudgets !== undefined || arm.features.projectContext !== undefined,
  );
  const contextReasons = (arm: ArmDefinition): readonly string[] => [
    `arm ${arm.id} enables ${
      [
        arm.features.plannerBudgets === true ? "plannerBudgets" : undefined,
        arm.features.projectContext === true ? "projectContext" : undefined,
        arm.features.staticAnalysis === true ? "staticAnalysis" : undefined,
        arm.features.contextReuse === true ? "contextReuse" : undefined,
        arm.features.fieldedLexical === true ? "fieldedLexical" : undefined,
        arm.features.repositoryActivity === true ? "repositoryActivity" : undefined,
        arm.features.testIntelligence === true ? "testIntelligence" : undefined,
        arm.features.verificationContext === true ? "verificationContext" : undefined,
        arm.features.semanticIntelligence === true ? "semanticIntelligence" : undefined,
      ]
        .filter((name) => name !== undefined)
        .join("/")
    } with memoryContext and handoffContext off: ` +
      "the runner injects no host memory client and no handoff bundle, so those gates would deliver nothing" +
      (arm.features.repositoryActivity === true
        ? "; activity_search/activity_get answer from local git history only (no structured issue/PR provider is injected, so no network or credentials are involved)"
        : ""),
    ...(options.approveWorkspaces === true || arm.trustedWorkspace === true
      ? []
      : [
          `arm ${arm.id} staticAnalysis lint execution needs a trusted workspace and a detected lint command in the fixture: ` +
            "pass --approve-workspaces to align trust across every arm (captured-bash diagnostics still run untrusted)",
        ]),
  ];

  if (options.dryRun) {
    for (const arm of baselineArms) {
      if ((options.baselinePackageRoot ?? "").length === 0) {
        warnings.push(baselineReason(arm));
      }
    }
    for (const arm of contextArms) {
      warnings.push(...contextReasons(arm));
    }
    if (env[APPROVAL_ENV] !== "1") {
      warnings.push(`live runs need ${APPROVAL_ENV}=1 and the owner's approval; this was a dry run`);
    }
    if (options.maxAttempts === undefined) {
      warnings.push("no attempt cap given; a live run needs --max-attempts");
    }
    if (options.budgetUsd === undefined && options.budgetTokens === undefined) {
      warnings.push("no budget given; a live run needs --budget-usd or --budget-tokens");
    }
    for (const arm of missingExternal) {
      warnings.push(externalReason(arm));
    }
    for (const arm of unmeasurable) {
      warnings.push(unmeasurableReason(arm));
    }
  } else {
    if (env[APPROVAL_ENV] !== "1") {
      refusals.push(`live runs require the owner's approval: set ${APPROVAL_ENV}=1`);
    }
    if (options.maxAttempts === undefined) {
      refusals.push("live runs require --max-attempts <n>");
    }
    if (options.budgetUsd === undefined && options.budgetTokens === undefined) {
      refusals.push("live runs require --budget-usd <x> or --budget-tokens <n>");
    }
    for (const arm of missingExternal) {
      refusals.push(externalReason(arm));
    }
    for (const arm of baselineArms) {
      if ((options.baselinePackageRoot ?? "").length === 0) {
        refusals.push(baselineReason(arm));
      }
    }
    for (const arm of contextArms) {
      warnings.push(...contextReasons(arm));
    }
  }

  return {
    allowed: refusals.length === 0,
    refusals,
    warnings,
    maxAttempts: options.maxAttempts,
    budgetUsd: options.budgetUsd,
    budgetTokens: options.budgetTokens,
    ...(options.inactivityTimeoutMs === undefined ? {} : { inactivityTimeoutMs: options.inactivityTimeoutMs }),
    ...(options.baselinePackageRoot === undefined ? {} : { baselinePackageRoot: options.baselinePackageRoot }),
    ...(options.approveWorkspaces === undefined ? {} : { approveWorkspaces: options.approveWorkspaces }),
  };
}

/** The dry-run output: cells, their rotated order, the repetitions, the caps and the attempts. */
export function formatPlan(plan: RunPlan, decision: LaunchDecision): string[] {
  const cells = plan.cells.length;
  const repetitions = plan.repetitions;
  const suite = plan.suite === undefined ? SUITES[DEFAULT_SUITE] : SUITES[plan.suite];
  const heading =
    repetitions === DEFAULT_REPETITIONS
      ? `${suite.planLabel}: ${plan.tasks.length} tasks x ${plan.arms.length} arms = ${cells} cells, one run per cell`
      : `${suite.planLabel}: ${plan.tasks.length} tasks x ${plan.arms.length} arms x ${repetitions} repetitions = ${cells} cells, one run per cell`;
  const lines = [
    heading,
    `model: ${plan.model.trim().length === 0 ? "(unset: --model is required)" : plan.model}`,
    `provider: ${plan.provider ?? "(host default; identical in every arm)"}`,
    `thinking: ${plan.thinking ?? "(host default; identical in every arm)"}`,
    `repetitions: ${repetitions} (indices 0..${repetitions - 1}, grouped per task)`,
    `estimated attempts: ${cells}`,
    `caps: attempts ${decision.maxAttempts ?? "(unset)"}, budget ${budgetLabel(decision)} (per run: one cap across every cell and every repetition, never per repetition)`,
    `inactivity timeout: ${decision.inactivityTimeoutMs === undefined ? "runner default" : decision.inactivityTimeoutMs === 0 ? "disabled" : `${decision.inactivityTimeoutMs} ms`} (a cell with no RPC record for that long is killed as inactivity-timeout)`,
    repetitions === DEFAULT_REPETITIONS
      ? "order: rotated per task (every task starts one arm later than the previous one)"
      : `order: rotated per task and repetition (${COUNTERBALANCE_RULE}; every repetition starts one arm later)`,
  ];
  const baselineArms = plan.arms.filter((arm) => arm.baselinePackage !== undefined);
  for (const arm of baselineArms) {
    lines.push(
      `baseline package: arm ${arm.id} resolves extensions/index.ts from --baseline-package-root <checkout at ${arm.baselinePackage?.commit ?? ""}>; ` +
        `root: ${plan.baselinePackageRoot ?? "(unset: --baseline-package-root is required; HEAD is never substituted silently)"}`,
    );
  }
  const gatedArms = plan.arms.filter((arm) => arm.features.plannerBudgets !== undefined);
  for (const arm of gatedArms) {
    const fullGates =
      arm.features.contextReuse !== undefined ||
      arm.features.fieldedLexical !== undefined ||
      arm.features.repositoryActivity !== undefined ||
      arm.features.testIntelligence !== undefined ||
      arm.features.verificationContext !== undefined ||
      arm.features.semanticIntelligence !== undefined
        ? `contextReuse ${arm.features.contextReuse ? "on" : "off"}, ` +
          `fieldedLexical ${arm.features.fieldedLexical ? "on" : "off"}, ` +
          `repositoryActivity ${arm.features.repositoryActivity ? "on" : "off"} ` +
          `(experimental activity_search/activity_get selected in --tools; registered gate-on at session_start, local git history only, no structured provider/network), ` +
          `testIntelligence ${arm.features.testIntelligence ? "on" : "off"}, ` +
          `verificationContext ${arm.features.verificationContext ? "on" : "off"}, ` +
          `semanticIntelligence ${arm.features.semanticIntelligence ? "on" : "off"} ` +
          `(label/capture/hint gates only; nothing executes tests or verification, no LSP), `
        : "";
    lines.push(
      `context gates (arm ${arm.id}): plannerBudgets ${arm.features.plannerBudgets ? "on" : "off"}, ` +
        `projectContext ${arm.features.projectContext ? "on" : "off"}, staticAnalysis ${arm.features.staticAnalysis ? "on" : "off"}, ` +
        fullGates +
        `memoryContext ${arm.features.memoryContext ? "on" : "off"} (no host memory client seam in runner), ` +
        `handoffContext ${arm.features.handoffContext ? "on" : "off"} (no host handoff bundle seam in runner, so off delivers nothing falsely)`,
    );
  }
  if (plan.approveWorkspaces === true) {
    lines.push("workspace trust: --approve-workspaces on (--approve passed to every arm; trust aligned across arms)");
  } else if (baselineArms.length > 0 || gatedArms.length > 0) {
    lines.push(
      "workspace trust: --approve-workspaces off (only arms with trustedWorkspace are approved; " +
        "static lint execution needs --approve-workspaces plus a detected lint command)",
    );
  }
  // A plan must say what it did not measure, not only what it did (BENCHMARKS §10.2).
  if (plan.suite === "non-code") {
    for (const refusal of K_ARM_REFUSALS) {
      lines.push(refusal);
    }
  }
  for (const [index, cell] of plan.cells.entries()) {
    const arm = plan.arms.find((candidate) => candidate.id === cell.armId);
    lines.push(
      `  ${String(index + 1).padStart(2, " ")}. ${cell.taskId} / arm ${cell.armId} (${arm?.label ?? "unknown"}) order ${cell.order} repetition ${cell.repetition}`,
    );
  }
  return lines;
}

function budgetLabel(decision: LaunchDecision): string {
  const parts: string[] = [];
  if (decision.budgetUsd !== undefined) {
    parts.push(`$${decision.budgetUsd}`);
  }
  if (decision.budgetTokens !== undefined) {
    parts.push(`${decision.budgetTokens} tokens`);
  }
  return parts.length === 0 ? "(unset)" : parts.join(" and ");
}
