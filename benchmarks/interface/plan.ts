/**
 * Plan construction and the live-run launch guard for the interface microbench.
 *
 * The guard has the same shape as the Stage B pilot's (`benchmarks/agents/plan.ts`): a live
 * invocation needs the owner's approval variable, an attempt cap and a budget, and a plan whose
 * cell count fits the cap is never granted a larger one. It is mirrored here instead of imported
 * because that guard is typed to `ArmDefinition`/`ArmId` and refuses an arm's external tool
 * provider — a refusal that has no meaning for an interface variant — so importing it would
 * require casting this bench's variants into an arm shape and reporting the wrong reason. The one
 * thing that must not be duplicated is the approval variable, and that is imported.
 *
 * A plan that names a variant which cannot be applied is refused here, before any process starts:
 * a variant silently degraded to `I0` would score the baseline twice and report it as an interface
 * effect.
 */

import { APPROVAL_ENV } from "../agents/plan.ts";
import type { InterfacePrompt } from "./prompts.ts";
import {
  RUNNABLE_VARIANTS,
  VARIANTS,
  type InterfaceVariant,
  type InterfaceVariantId,
} from "./variants.ts";

export interface InterfaceCell {
  readonly promptId: string;
  readonly variantId: InterfaceVariantId;
  /** Position inside the prompt's rotated variant order; 0 runs first. */
  readonly order: number;
}

export interface InterfacePlan {
  readonly model: string;
  readonly provider?: string;
  readonly thinking?: string;
  readonly prompts: readonly InterfacePrompt[];
  readonly variants: readonly InterfaceVariant[];
  readonly cells: readonly InterfaceCell[];
}

export interface BuildInterfacePlanInput {
  readonly prompts: readonly InterfacePrompt[];
  readonly variants: readonly InterfaceVariant[];
  readonly model: string;
  readonly provider?: string;
  readonly thinking?: string;
}

/**
 * One cell per prompt and variant pair, with the variant order rotated per prompt: prompt `i`
 * starts at variant `i mod variants.length`, so neither variant always runs first.
 */
export function buildInterfacePlan(input: BuildInterfacePlanInput): InterfacePlan {
  const cells: InterfaceCell[] = [];
  for (const [index, prompt] of input.prompts.entries()) {
    const rotation = input.variants.length === 0 ? 0 : index % input.variants.length;
    for (let order = 0; order < input.variants.length; order += 1) {
      const variant = input.variants[(rotation + order) % input.variants.length];
      if (variant === undefined) {
        continue;
      }
      cells.push({ promptId: prompt.id, variantId: variant.id, order });
    }
  }
  return {
    model: input.model,
    ...(input.provider === undefined ? {} : { provider: input.provider }),
    ...(input.thinking === undefined ? {} : { thinking: input.thinking }),
    prompts: input.prompts,
    variants: input.variants,
    cells,
  };
}

export type VariantSelection =
  | { readonly ok: true; readonly variants: readonly InterfaceVariant[] }
  | { readonly ok: false; readonly reason: string };

/**
 * `--variants I0,I1` selects the planned variants; omitting the flag plans every runnable one.
 *
 * The flag exists because a plan may not exceed the approved attempt cap (S2): the full runnable
 * matrix here is 20 prompts x 2 variants = 40 cells, and asking for a third variant would be a
 * different run with its own envelope, not a larger cap on this one.
 */
export function selectVariants(spec: string | undefined): VariantSelection {
  if (spec === undefined) {
    return { ok: true, variants: RUNNABLE_VARIANTS };
  }
  const wanted = spec
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (wanted.length === 0) {
    return { ok: false, reason: "--variants needs at least one variant id, for example I0,I1" };
  }
  const selected: InterfaceVariant[] = [];
  for (const id of wanted) {
    const variant = VARIANTS.find((candidate) => candidate.id === id);
    if (variant === undefined) {
      return {
        ok: false,
        reason: `unknown variant ${id}; runnable variants are ${RUNNABLE_VARIANTS.map((candidate) => candidate.id).join(", ")}`,
      };
    }
    if (variant.application === undefined) {
      return { ok: false, reason: `variant ${id} is refused: ${variant.refusal ?? "no application"}` };
    }
    if (!selected.includes(variant)) {
      selected.push(variant);
    }
  }
  return { ok: true, variants: selected };
}

export interface InterfaceLaunchOptions {
  readonly dryRun: boolean;
  readonly model?: string;
  readonly provider?: string;
  readonly thinking?: string;
  readonly maxAttempts?: number;
  readonly budgetUsd?: number;
}

export interface InterfaceLaunchDecision {
  readonly allowed: boolean;
  readonly refusals: readonly string[];
  readonly warnings: readonly string[];
  readonly maxAttempts: number | undefined;
  readonly budgetUsd: number | undefined;
}

function isPositiveInteger(value: number): boolean {
  return Number.isInteger(value) && value > 0;
}

function isPositiveNumber(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

export interface InterfaceLaunchInput {
  readonly plan: InterfacePlan;
  readonly options: InterfaceLaunchOptions;
  readonly env: Readonly<Record<string, string | undefined>>;
}

export function evaluateInterfaceLaunch(input: InterfaceLaunchInput): InterfaceLaunchDecision {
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
  if (
    options.maxAttempts !== undefined &&
    isPositiveInteger(options.maxAttempts) &&
    cells > options.maxAttempts
  ) {
    refusals.push(
      `the plan needs ${cells} attempts (one run per cell, no retries) but --max-attempts is ${options.maxAttempts}`,
    );
  }
  const refused = plan.variants.filter((variant) => variant.application === undefined);
  const refusalReason = (variant: InterfaceVariant): string =>
    `variant ${variant.id} cannot be applied on this host, so it is refused instead of run as I0: ${variant.refusal ?? ""}`;

  if (options.dryRun) {
    if (env[APPROVAL_ENV] !== "1") {
      warnings.push(`live runs need ${APPROVAL_ENV}=1 and the owner's approval; this was a dry run`);
    }
    if (options.maxAttempts === undefined) {
      warnings.push("no attempt cap given; a live run needs --max-attempts");
    }
    if (options.budgetUsd === undefined) {
      warnings.push("no budget given; a live run needs --budget-usd");
    }
    for (const variant of refused) {
      warnings.push(refusalReason(variant));
    }
  } else {
    if (env[APPROVAL_ENV] !== "1") {
      refusals.push(`live runs require the owner's approval: set ${APPROVAL_ENV}=1`);
    }
    if (options.maxAttempts === undefined) {
      refusals.push("live runs require --max-attempts <n>");
    }
    if (options.budgetUsd === undefined) {
      refusals.push("live runs require --budget-usd <x>");
    }
    for (const variant of refused) {
      refusals.push(refusalReason(variant));
    }
  }

  return {
    allowed: refusals.length === 0,
    refusals,
    warnings,
    maxAttempts: options.maxAttempts,
    budgetUsd: options.budgetUsd,
  };
}

/** The dry-run output: cells, their rotated order and the caps they must fit. */
export function formatInterfacePlan(plan: InterfacePlan, decision: InterfaceLaunchDecision): string[] {
  const cells = plan.cells.length;
  const lines = [
    `Interface microbench plan: ${plan.prompts.length} prompts x ${plan.variants.length} variants = ${cells} cells, one run per cell`,
    `variants: ${plan.variants.map((variant) => `${variant.id} (${variant.title})`).join(", ")}`,
    `model: ${plan.model.trim().length === 0 ? "(unset: --model is required)" : plan.model}`,
    `provider: ${plan.provider ?? "(host default; identical in every variant)"}`,
    `thinking: ${plan.thinking ?? "(host default; identical in every variant)"}`,
    `estimated attempts: ${cells}`,
    `caps: attempts ${decision.maxAttempts ?? "(unset)"}, budget ${decision.budgetUsd === undefined ? "(unset)" : `$${decision.budgetUsd}`}`,
    "order: rotated per prompt (every prompt starts one variant later than the previous one)",
  ];
  for (const [index, cell] of plan.cells.entries()) {
    const variant = plan.variants.find((candidate) => candidate.id === cell.variantId);
    lines.push(
      `  ${String(index + 1).padStart(2, " ")}. ${cell.promptId} / variant ${cell.variantId} (${variant?.title ?? "unknown"}) order ${cell.order}`,
    );
  }
  return lines;
}
