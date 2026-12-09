import type { AgentTask, ArmDefinition, PlannedCell, RunPlan } from "./types.ts";

/**
 * Plan construction and the live-run launch guard.
 *
 * The guard is the only thing between this repository and a paid run (S2: no paid model runs
 * without the owner's approval). A live invocation needs the approval variable, an attempt cap
 * and a budget, and the plan must fit the cap; without them only `--dry-run` runs, and it prints
 * the plan instead of starting anything.
 */

export const APPROVAL_ENV = "PI_CI_PILOT_APPROVED";

export interface BuildPlanInput {
  readonly tasks: readonly AgentTask[];
  readonly arms: readonly ArmDefinition[];
  readonly model: string;
  readonly provider?: string;
  readonly thinking?: string;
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
  const lines = [
    `Stage B pilot plan: ${plan.tasks.length} tasks x ${plan.arms.length} arms = ${cells} cells, one run per cell`,
    `model: ${plan.model.trim().length === 0 ? "(unset: --model is required)" : plan.model}`,
    `provider: ${plan.provider ?? "(host default; identical in every arm)"}`,
    `thinking: ${plan.thinking ?? "(host default; identical in every arm)"}`,
    `estimated attempts: ${cells}`,
    `caps: attempts ${decision.maxAttempts ?? "(unset)"}, budget ${budgetLabel(decision)}`,
    "order: rotated per task (every task starts one arm later than the previous one)",
  ];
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
