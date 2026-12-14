import { ARMS, K_ARM_REFUSALS, MEASURABLE_K_ARMS, PROMPT_ARMS, REPLACEMENT_ARMS, armById } from "./arms.ts";
import { NON_CODE_TASKS } from "./corpus/non-code/tasks.ts";
import { HEADROOM_TASKS } from "./corpus/headroom/tasks.ts";
import { REPO_TASKS } from "./corpus/repos/tasks.ts";
import { TASKS } from "./corpus/tasks.ts";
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
};

/** The suite a command runs when no `--suite` is given, and the order the refusal names them in. */
export const DEFAULT_SUITE: SuiteName = "agents";
export const SUITE_NAMES = ["agents", "non-code", "repos", "headroom"] as const;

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
}

/**
 * One cell per task and arm pair, with the arm order rotated per task: task `i` starts at arm
 * `i mod arms.length`. Every task still sees every arm exactly once; the rotation only
 * counterbalances which arm runs first.
 */
export function buildPlan(input: BuildPlanInput): RunPlan {
  const cells: PlannedCell[] = [];
  for (const [index, task] of input.tasks.entries()) {
    const rotation = input.arms.length === 0 ? 0 : index % input.arms.length;
    for (let order = 0; order < input.arms.length; order += 1) {
      const arm = input.arms[(rotation + order) % input.arms.length];
      if (arm === undefined) {
        continue;
      }
      cells.push({ taskId: task.id, armId: arm.id, order });
    }
  }
  return {
    model: input.model,
    ...(input.provider === undefined ? {} : { provider: input.provider }),
    ...(input.thinking === undefined ? {} : { thinking: input.thinking }),
    suite: input.suite ?? DEFAULT_SUITE,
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
}

export interface LaunchDecision {
  readonly allowed: boolean;
  readonly refusals: readonly string[];
  readonly warnings: readonly string[];
  readonly maxAttempts: number | undefined;
  readonly budgetUsd: number | undefined;
  readonly budgetTokens: number | undefined;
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

  if (options.dryRun) {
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
  }

  return {
    allowed: refusals.length === 0,
    refusals,
    warnings,
    maxAttempts: options.maxAttempts,
    budgetUsd: options.budgetUsd,
    budgetTokens: options.budgetTokens,
  };
}

/** The dry-run output: cells, their rotated order, the caps and the estimated attempts. */
export function formatPlan(plan: RunPlan, decision: LaunchDecision): string[] {
  const cells = plan.cells.length;
  const suite = plan.suite === undefined ? SUITES[DEFAULT_SUITE] : SUITES[plan.suite];
  const lines = [
    `${suite.planLabel}: ${plan.tasks.length} tasks x ${plan.arms.length} arms = ${cells} cells, one run per cell`,
    `model: ${plan.model.trim().length === 0 ? "(unset: --model is required)" : plan.model}`,
    `provider: ${plan.provider ?? "(host default; identical in every arm)"}`,
    `thinking: ${plan.thinking ?? "(host default; identical in every arm)"}`,
    `estimated attempts: ${cells}`,
    `caps: attempts ${decision.maxAttempts ?? "(unset)"}, budget ${budgetLabel(decision)}`,
    "order: rotated per task (every task starts one arm later than the previous one)",
  ];
  // A plan must say what it did not measure, not only what it did (BENCHMARKS §10.2).
  if (plan.suite === "non-code") {
    for (const refusal of K_ARM_REFUSALS) {
      lines.push(refusal);
    }
  }
  for (const [index, cell] of plan.cells.entries()) {
    const arm = plan.arms.find((candidate) => candidate.id === cell.armId);
    lines.push(
      `  ${String(index + 1).padStart(2, " ")}. ${cell.taskId} / arm ${cell.armId} (${arm?.label ?? "unknown"}) order ${cell.order}`,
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
