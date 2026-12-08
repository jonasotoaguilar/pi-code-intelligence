import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";

import type { StructuralProvider, TextSearchProvider } from "../../../contracts/ports.ts";
import {
  EXPLORE_TOOL_DESCRIPTION,
  EXPLORE_TOOL_NAME,
  ExploreInputSchema,
  ExploreResultSchema,
  type ExploreInput,
  type ExploreResult,
} from "../../../contracts/tools.ts";
import type { RequestContext } from "../../../contracts/workspace.ts";
import type { WorkspaceResolution } from "../../workspace/identity.ts";
import { mergeBudgets, type ExploreBudgets } from "../../intelligence/retrieval/budgets.ts";
import { formatExploreResult } from "../../intelligence/retrieval/render.ts";
import { retrieveExploration } from "../../intelligence/retrieval/retrieve.ts";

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
  readonly lazyIndex?: boolean;
  readonly lazyIndexMs?: number;
}

export interface ExploreToolDeps {
  /** The providers this call may use; a composition root decides which exist. */
  providers(): ExploreProviderBundle;
  /** Canonical workspace of the call cwd. */
  resolveWorkspace(cwd: string): Promise<WorkspaceResolution>;
  /** Active tool names, for the authorized scope only. */
  allowedTools(): readonly string[];
  /** Role and model profile recorded on the request; configuration owns the values. */
  defaults?(): { role: string; modelProfile: string };
  budgets?: Partial<ExploreBudgets>;
  now?: () => number;
}

export interface ExploreToolDetails {
  outcome: ExploreResult["outcome"];
  groups: number;
  items: number;
}

interface ToolSessionContext {
  cwd: string;
  signal?: AbortSignal;
  sessionManager?: { getSessionId?: () => string; getLeafId?: () => string | null };
}

function sessionIds(ctx: ToolSessionContext | undefined): { sessionId: string; branchId: string } {
  try {
    const sessionId = ctx?.sessionManager?.getSessionId?.();
    const branchId = ctx?.sessionManager?.getLeafId?.();
    return {
      sessionId: typeof sessionId === "string" && sessionId.length > 0 ? sessionId : "session-unknown",
      branchId: typeof branchId === "string" && branchId.length > 0 ? branchId : "main",
    };
  } catch {
    return { sessionId: "session-unknown", branchId: "main" };
  }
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

export function createExploreTool(
  deps: ExploreToolDeps,
): ToolDefinition<typeof ExploreInputSchema, ExploreToolDetails> {
  const budgets = mergeBudgets(deps.budgets);
  return {
    name: EXPLORE_TOOL_NAME,
    label: EXPLORE_TOOL_LABEL,
    description: EXPLORE_TOOL_DESCRIPTION,
    parameters: ExploreInputSchema,
    outputSchema: ExploreResultSchema,
    async execute(toolCallId, params, signal, _onUpdate, ctx) {
      const toolContext = ctx as unknown as ToolSessionContext | undefined;
      let result: ExploreResult;
      try {
        result = await run(toolCallId, params, signal ?? toolContext?.signal, toolContext);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        result = errorResult(params, detail, budgets.deadlineMs);
      }
      const details: ExploreToolDetails = {
        outcome: result.outcome,
        groups: result.groups.length,
        items: result.groups.reduce((count, group) => count + group.items.length, 0),
      };
      return {
        content: [{ type: "text", text: formatExploreResult(result) }],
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
  ): Promise<ExploreResult> {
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
    const { sessionId, branchId } = sessionIds(toolContext);
    const defaults = deps.defaults?.() ?? { role: "default", modelProfile: "universal" };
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
        allowedTools: [...deps.allowedTools()],
        policyVersion: `explore:${EXPLORE_TOOL_NAME}`,
      },
      deadlineMs: budgets.deadlineMs,
      signal: controller.signal,
    };
    try {
      return await retrieveExploration(
        { query: params.query, ...(params.scope === undefined ? {} : { scope: params.scope }), ctx: requestContext },
        { ...deps.providers(), budgets, ...(deps.now === undefined ? {} : { now: deps.now }) },
      );
    } finally {
      signal?.removeEventListener("abort", abort);
    }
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

