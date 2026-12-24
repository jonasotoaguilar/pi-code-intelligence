import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";

import type { KnowledgeProvider, StructuralProvider, TextSearchProvider } from "../../../contracts/ports.ts";
import {
  EXPLORE_TOOL_NAME,
  ExploreInputSchema,
  ExploreResultSchema,
  exploreToolSurface,
  type ExploreContent,
  type ExploreInput,
  type ExploreInputWithContent,
  type ExploreResult,
} from "../../../contracts/tools.ts";
import type { RequestContext } from "../../../contracts/workspace.ts";
import type { TelemetryOutcome } from "../../../contracts/telemetry.ts";
import type { WorkspaceResolution } from "../../workspace/identity.ts";
import { estimateRenderedTokens, mergeBudgets, type ExploreBudgets } from "../../intelligence/retrieval/budgets.ts";
import { formatExploreResult } from "../../intelligence/retrieval/render.ts";
import { retrieveExploration } from "../../intelligence/retrieval/retrieve.ts";
import type { TelemetryRecorder, TelemetrySpan } from "../../telemetry/recorder.ts";
import { validatedToolList } from "../host/capabilities.ts";
import { instrumentProviders } from "./instrumented-providers.ts";
import { sessionIdsOf, type ToolSessionContext } from "./session-context.ts";

/**
 * The `explore` tool: read-only structural and textual discovery in one call.
 *
 * The adapter owns nothing but the request context: it resolves the workspace of the call, hands
 * the pipeline an authorized read scope equal to that root and the host's active tool set, and
 * renders the result. A failure is an explicit error result, never an exception in the host loop.
 */

export const EXPLORE_TOOL_LABEL = "Explore";

export interface ExploreProviderBundle {
  readonly structural?: StructuralProvider;
  readonly textual?: TextSearchProvider;
  /** Composed only while `features.knowledgeRetrieval` is on; absent means code evidence only. */
  readonly knowledge?: KnowledgeProvider;
  readonly lazyIndex?: boolean;
  readonly lazyIndexMs?: number;
}

export interface ExploreToolDeps {
  /**
   * Set from `features.knowledgeRetrieval` when the tool is registered. It decides the published
   * surface: with it off, the shipped description and input schema are registered unchanged and an
   * unexpected `content` argument is ignored, so no provider and no result byte changes.
   */
  knowledgeRetrieval?: boolean;
  /**
   * What an omitted `content` argument resolves to while `knowledgeRetrieval` is on. Absent keeps the
   * historical behaviour: the routing restricts evidence to code.
   */
  defaultContent?: ExploreContent;
  /** Providers for one call, used only when the composition supplies no `authorization`. */
  providers?(): ExploreProviderBundle;
  /** Canonical workspace of the call cwd. */
  resolveWorkspace(cwd: string): Promise<WorkspaceResolution>;
  /**
   * Active tool names for the authorized scope, used only when the composition supplies no
   * `authorization`. It is never read a second time for a decision.
   */
  allowedTools?(): readonly string[];
  /**
   * The composed plan for one call: authorization, providers and defaults captured together at this
   * instant. It is called exactly once per call, and nothing outside the plan is consulted later, so
   * a session change during the call can neither widen nor swap what the call uses.
   */
  authorization?(): ExplorePlan;
  /** Role and model profile recorded on the request; configuration owns the values. */
  defaults?(): { role: string; modelProfile: string };
  budgets?: Partial<ExploreBudgets>;
  /**
   * Slice 1 planner gate (`features.plannerBudgets`), set at registration like
   * `knowledgeRetrieval`. Absent/false: the shipped budgets and expansion, byte for byte.
   */
  plannerBudgets?: boolean;
  now?: () => number;
  /** Injected by the composition root; absent, nothing is measured. */
  telemetry?: () => TelemetryRecorder | undefined;
}

/** Why this call may not reach a provider; the code is recorded as the denial limit. */
export interface ExploreDenial {
  readonly code: string;
  readonly reason: string;
}

/**
 * Everything one call uses, captured once when its authorization is taken: the tool set, the
 * providers it may reach and the role/profile it is recorded under.
 */
export type ExplorePlan =
  | { readonly status: "denied"; readonly denial: ExploreDenial }
  | {
      readonly status: "authorized";
      readonly tools: readonly string[];
      readonly providers: ExploreProviderBundle;
      readonly defaults: { readonly role: string; readonly modelProfile: string };
    };

export interface ExploreToolDetails {
  outcome: ExploreResult["outcome"];
  groups: number;
  items: number;
}

function errorResult(
  params: ExploreInput,
  message: string,
  deadlineMs: number,
): ExploreResult {
  return {
    outcome: "error",
    query: params.query,
    ...(params.scope === undefined ? {} : { scope: params.scope }),
    intent: { shape: "unknown", mode: "hybrid" },
    groups: [],
    coverage: {
      completeness: "unknown",
      unresolved: [],
      limits: [`tool-error:${message}`],
      providers: [],
      estimatedTokens: 0,
      truncated: false,
      deadlineMs,
    },
    message,
  };
}

/** A refused call names the guard and the reason; no provider was consulted for it. */
function deniedResult(params: ExploreInput, denial: ExploreDenial, deadlineMs: number): ExploreResult {
  return {
    outcome: "denied",
    query: params.query,
    ...(params.scope === undefined ? {} : { scope: params.scope }),
    intent: { shape: "unknown", mode: "hybrid" },
    groups: [],
    coverage: {
      completeness: "unknown",
      unresolved: [],
      limits: [`policy-guard:${denial.code}`],
      providers: [],
      estimatedTokens: 0,
      truncated: false,
      deadlineMs,
    },
    message: denial.reason,
  };
}

/** A denial that neither the composition nor the call could resolve. */
const UNRESOLVED_AUTHORIZATION: ExploreDenial = {
  code: "authorization-unknown",
  reason: "this call has no authorization; an unknown authorization is denied",
};

const FAILED_AUTHORIZATION: ExploreDenial = {
  code: "guard-failed",
  reason: "the policy guard could not resolve an authorization for this call",
};

/** The role and profile recorded when the composition does not name them. */
const DEFAULT_DEFAULTS = Object.freeze({ role: "default", modelProfile: "universal" } as const);

function deniedPlan(denial: ExploreDenial): ExplorePlan {
  return { status: "denied", denial };
}

/**
 * The role and profile of one call, copied so a caller that keeps its own object cannot rename the
 * call while it runs; anything that is not two non-empty strings falls back to the defaults.
 */
function planDefaults(value: unknown): { readonly role: string; readonly modelProfile: string } {
  const candidate = value as { role?: unknown; modelProfile?: unknown } | undefined;
  const role = candidate?.role;
  const modelProfile = candidate?.modelProfile;
  if (typeof role !== "string" || role.length === 0 || typeof modelProfile !== "string" || modelProfile.length === 0) {
    return DEFAULT_DEFAULTS;
  }
  return Object.freeze({ role, modelProfile });
}

/**
 * The decision is re-validated here rather than trusted: its tool list is checked and frozen, and
 * its providers and defaults are copied, so a caller that keeps mutating its own objects cannot
 * reach a call that is already running.
 */
function planFromDecision(verdict: ExplorePlan | undefined): ExplorePlan {
  if (verdict?.status === "denied") {
    const denial = verdict.denial;
    if (typeof denial?.code === "string" && typeof denial.reason === "string") {
      return deniedPlan({ code: denial.code, reason: denial.reason });
    }
    return deniedPlan(UNRESOLVED_AUTHORIZATION);
  }
  if (verdict?.status !== "authorized") {
    return deniedPlan(UNRESOLVED_AUTHORIZATION);
  }
  const tools = validatedToolList(verdict.tools);
  if (tools === undefined) {
    return deniedPlan(UNRESOLVED_AUTHORIZATION);
  }
  return {
    status: "authorized",
    tools,
    providers: Object.freeze({ ...(verdict.providers ?? {}) }),
    defaults: planDefaults(verdict.defaults),
  };
}

/**
 * Resolves the call's plan exactly once. A decision that cannot be read, or that is not a validated
 * tool list, has authorized nothing.
 */
function resolvePlan(deps: ExploreToolDeps): ExplorePlan {
  const decide = deps.authorization;
  if (decide !== undefined) {
    try {
      return planFromDecision(decide());
    } catch {
      return deniedPlan(FAILED_AUTHORIZATION);
    }
  }
  const fallback = deps.allowedTools;
  if (fallback === undefined) {
    return deniedPlan(UNRESOLVED_AUTHORIZATION);
  }
  try {
    const tools = validatedToolList(fallback());
    if (tools === undefined) {
      return deniedPlan(UNRESOLVED_AUTHORIZATION);
    }
    return {
      status: "authorized",
      tools,
      providers: Object.freeze({ ...(deps.providers === undefined ? {} : deps.providers()) }),
      defaults: planDefaults(deps.defaults?.()),
    };
  } catch {
    return deniedPlan(FAILED_AUTHORIZATION);
  }
}

/**
 * The `<tools>` prompt section is built from this snippet alone and a tool without one is dropped
 * from it, so the one line that keeps `explore` in the prompt states what it answers (S4, S11).
 */
export const EXPLORE_PROMPT_SNIPPET =
  "Use explore for callers, impact of a change, how a request flows and complete sets — one call before grepping or reading";

/** At most three bullets, each naming the tool and the job it does better than a pattern (S7). */
export const EXPLORE_PROMPT_GUIDELINES: readonly string[] = [
  'Use explore for "who calls X?" and "what breaks if I change X?" — callers, blast radius and affected tests.',
  'Use explore for "how does a request reach Y?" and "list every X" — complete sets in one call.',
  "Use explore instead of grepping several files to rebuild the chain.",
];

export function createExploreTool(
  deps: ExploreToolDeps,
): ToolDefinition<typeof ExploreInputSchema, ExploreToolDetails> {
  const budgets = mergeBudgets(deps.budgets);
  // The published surface is chosen once, at registration: with the flag off it is the shipped
  // description and schema byte for byte, because tool metadata is part of the prompt prefix.
  const surface = exploreToolSurface(deps.knowledgeRetrieval === true);
  return {
    name: EXPLORE_TOOL_NAME,
    label: EXPLORE_TOOL_LABEL,
    description: surface.description,
    promptSnippet: EXPLORE_PROMPT_SNIPPET,
    promptGuidelines: [...EXPLORE_PROMPT_GUIDELINES],
    // The local type stays the shipped one; the selector is read through the gated schema below.
    parameters: surface.parameters as typeof ExploreInputSchema,
    outputSchema: ExploreResultSchema,
    async execute(toolCallId, params, signal, _onUpdate, ctx) {
      const toolContext = ctx as unknown as ToolSessionContext | undefined;
      const recorder = telemetryRecorder(deps);
      const span = beginExploreSpan(recorder, toolCallId, params);
      let result: ExploreResult;
      try {
        result = await run(toolCallId, params, signal ?? toolContext?.signal, toolContext, recorder, span);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        result = errorResult(params, detail, budgets.deadlineMs);
      }
      const text = formatExploreResult(result);
      // The structured estimate prices the exact rendered text for every outcome branch
      // (denied/error included), matching the Budget number printed in that text.
      const renderedTokens = estimateRenderedTokens(text);
      if (renderedTokens !== result.coverage.estimatedTokens) {
        result = { ...result, coverage: { ...result.coverage, estimatedTokens: renderedTokens } };
      }
      endExploreSpan(span, result, text);
      const details: ExploreToolDetails = {
        outcome: result.outcome,
        groups: result.groups.length,
        items: result.groups.reduce((count, group) => count + group.items.length, 0),
      };
      return {
        content: [{ type: "text", text }],
        details,
        structuredContent: result,
        ...(result.outcome === "denied" || result.outcome === "error" ? { isError: true } : {}),
      };
    },
  };

  async function run(
    toolCallId: string,
    params: ExploreInput,
    signal: AbortSignal | undefined,
    toolContext: ToolSessionContext | undefined,
    recorder: TelemetryRecorder | undefined,
    span: TelemetrySpan | undefined,
  ): Promise<ExploreResult> {
    const plan = resolvePlan(deps);
    if (plan.status === "denied") {
      return deniedResult(params, plan.denial, budgets.deadlineMs);
    }
    const cwd = toolContext?.cwd;
    if (cwd === undefined || cwd.length === 0) {
      return errorResult(params, "the host did not provide a working directory", budgets.deadlineMs);
    }
    const resolution = await deps.resolveWorkspace(cwd);
    if (resolution.status !== "resolved") {
      return errorResult(
        params,
        `the workspace of ${cwd} cannot be resolved (${resolution.reason}): ${resolution.detail}`,
        budgets.deadlineMs,
      );
    }
    const workspace = resolution.workspace;
    const { sessionId, branchId } = sessionIdsOf(toolContext);
    const defaults = plan.defaults;
    const controller = new AbortController();
    const abort = (): void => controller.abort();
    if (signal?.aborted === true) {
      controller.abort();
    } else {
      signal?.addEventListener("abort", abort, { once: true });
    }
    const requestContext: RequestContext = {
      workspace,
      sessionId,
      branchId,
      callId: toolCallId,
      role: defaults.role,
      modelProfile: defaults.modelProfile,
      authorizedScope: {
        readRoots: [workspace.root],
        allowedTools: [...plan.tools],
        policyVersion: `explore:${EXPLORE_TOOL_NAME}`,
      },
      deadlineMs: budgets.deadlineMs,
      signal: controller.signal,
    };
    const bundle = plan.providers;
    // Only a recording span pays for the wrappers; the provider itself is otherwise untouched.
    const providers =
      recorder !== undefined && span !== undefined && span.recording
        ? { ...bundle, ...instrumentProviders(bundle, recorder, span) }
        : bundle;
    // The selector exists only while the flag that registered this tool is on: a `content` argument
    // that reaches a flag-off registration is ignored instead of narrowing the shipped call.
    const content =
      deps.knowledgeRetrieval === true
        ? ((params as ExploreInputWithContent).content ?? deps.defaultContent)
        : undefined;
    try {
      return await retrieveExploration(
        {
          query: params.query,
          ...(params.scope === undefined ? {} : { scope: params.scope }),
          ...(content === undefined ? {} : { content }),
          ctx: requestContext,
        },
        {
          ...providers,
          budgets,
          ...(deps.plannerBudgets === true ? { plannerBudgets: true } : {}),
          ...(deps.now === undefined ? {} : { now: deps.now }),
        },
      );
    } finally {
      signal?.removeEventListener("abort", abort);
    }
  }
}

function telemetryRecorder(deps: ExploreToolDeps): TelemetryRecorder | undefined {
  try {
    return deps.telemetry?.();
  } catch {
    return undefined;
  }
}

function beginExploreSpan(
  recorder: TelemetryRecorder | undefined,
  toolCallId: string,
  params: ExploreInput,
): TelemetrySpan | undefined {
  if (recorder === undefined) {
    return undefined;
  }
  try {
    return recorder.begin({
      operation: "explore",
      callId: toolCallId,
      prompt: params.query,
      ...(params.scope === undefined ? {} : { scope: params.scope }),
    });
  } catch {
    return undefined;
  }
}

function exploreTelemetryOutcome(result: ExploreResult): TelemetryOutcome {
  switch (result.outcome) {
    case "found":
    case "empty":
      return result.coverage.completeness === "complete-within-scope" ? "ok" : "partial";
    case "denied":
      return "denied";
    case "timeout":
      return "timeout";
    default:
      return "error";
  }
}

/** Read only when source is opted in; the recorder calls it lazily. */
function shownSource(result: ExploreResult): string {
  const snippets: string[] = [];
  for (const group of result.groups) {
    for (const item of group.items) {
      if (item.snippet !== undefined) {
        snippets.push(item.snippet);
      }
    }
  }
  return snippets.join("\n");
}

function endExploreSpan(span: TelemetrySpan | undefined, result: ExploreResult, text: string): void {
  if (span === undefined) {
    return;
  }
  try {
    span.end({
      outcome: exploreTelemetryOutcome(result),
      outputBytes: Buffer.byteLength(text, "utf8"),
      limitations: result.coverage.limits,
      source: () => shownSource(result),
    });
  } catch {
    // A measurement never changes the tool result the host already has.
  }
}

/** Registers the tool; the caller decides whether the feature arm is on. */
export function registerExploreTool(
  pi: Pick<ExtensionAPI, "registerTool">,
  deps: ExploreToolDeps,
): { registered: boolean } {
  pi.registerTool(createExploreTool(deps));
  return { registered: true };
}

