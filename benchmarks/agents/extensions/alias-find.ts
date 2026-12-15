/**
 * Arm F's same-name `find` alias: the model keeps the native `find` name and habit, while patterns
 * that name a symbol, identifier or question are answered by the package's structural/explore
 * pipeline. Glob and path patterns keep native path matching, and an empty or unavailable
 * structural answer falls back to path matching for the pattern's term.
 */

import {
  createFindToolDefinition,
  type ExtensionAPI,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import Type, { type Static } from "typebox";

import { formatExploreResult } from "../../../lib/intelligence/retrieval/render.ts";
import { cwdOf } from "../../../lib/pi/tools/session-context.ts";
import type { WorkspaceResolution } from "../../../lib/workspace/identity.ts";
import {
  STRUCTURAL_RETRIEVAL_DEADLINE_MS,
  defaultResolveWorkspace,
  defaultSearchProviders,
  fallbackTermFor,
  isPathLikeOrGlob,
  openRequestContext,
  retrievalDeps,
  runRetrieval,
  type RetrieveFn,
  type SearchProviders,
} from "./search-pipeline.ts";

export const FIND_ALIAS_TOOL_NAME = "find";

export const FindAliasInputSchema = Type.Object(
  {
    pattern: Type.String({
      minLength: 1,
      maxLength: 500,
      description:
        "Glob or path to find files (native find), or a symbol, identifier or question for the structural/explore pipeline; falls back to path matching.",
    }),
    path: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: 500,
        description: "Workspace-relative directory to search in (default: current directory).",
      }),
    ),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 2_000, description: "Maximum number of results." })),
  },
  { additionalProperties: false },
);
export type FindAliasInput = Static<typeof FindAliasInputSchema>;

export interface FindPathRequest {
  readonly cwd: string;
  readonly toolCallId: string;
  readonly pattern: string;
  readonly path?: string;
  readonly limit?: number;
  readonly signal: AbortSignal | undefined;
  readonly ctx: unknown;
}

export interface FindAliasDeps {
  readonly resolveWorkspace?: (cwd: string) => Promise<WorkspaceResolution>;
  readonly providers?: () => SearchProviders;
  readonly retrieve?: RetrieveFn;
  readonly pathSearch?: (request: FindPathRequest) => Promise<string>;
  readonly now?: () => number;
}

export interface FindAliasDetails {
  readonly source: "structural" | "path" | "fallback";
  readonly query: string;
}

function resultText(value: unknown): string {
  const content = (value as { content?: unknown }).content;
  if (!Array.isArray(content)) {
    return "";
  }
  return content
    .map((block) => {
      const text = (block as { text?: unknown }).text;
      return typeof text === "string" ? text : "";
    })
    .join("");
}

async function nativePathSearch(request: FindPathRequest): Promise<string> {
  const definition = createFindToolDefinition(request.cwd);
  const result = await definition.execute(
    request.toolCallId,
    {
      pattern: request.pattern,
      ...(request.path === undefined ? {} : { path: request.path }),
      ...(request.limit === undefined ? {} : { limit: request.limit }),
    },
    request.signal,
    undefined,
    request.ctx as never,
  );
  return resultText(result);
}

function fallbackGlob(pattern: string): string {
  if (isPathLikeOrGlob(pattern)) {
    return pattern;
  }
  return `*${fallbackTermFor(pattern)}*`;
}

export function createFindAliasTool(
  deps: FindAliasDeps = {},
): ToolDefinition<typeof FindAliasInputSchema, FindAliasDetails> {
  const resolveWorkspace = deps.resolveWorkspace ?? defaultResolveWorkspace;
  const runPath = deps.pathSearch ?? nativePathSearch;

  async function pathResult(
    pattern: string,
    params: FindAliasInput,
    cwd: string,
    toolCallId: string,
    signal: AbortSignal | undefined,
    ctx: unknown,
  ): Promise<string> {
    return await runPath({
      cwd,
      toolCallId,
      pattern,
      ...(params.path === undefined ? {} : { path: params.path }),
      ...(params.limit === undefined ? {} : { limit: params.limit }),
      signal,
      ctx,
    });
  }

  async function search(params: FindAliasInput, toolCallId: string, signal: AbortSignal | undefined, ctx: unknown): Promise<{
    readonly text: string;
    readonly source: FindAliasDetails["source"];
  }> {
    const cwd = cwdOf(ctx) ?? process.cwd();
    if (isPathLikeOrGlob(params.pattern)) {
      return { text: await pathResult(params.pattern, params, cwd, toolCallId, signal, ctx), source: "path" };
    }
    const resolution = await resolveWorkspace(cwd);
    if (resolution.status === "resolved") {
      const providers = deps.providers?.() ?? defaultSearchProviders();
      const opened = openRequestContext({
        workspace: resolution.workspace,
        ctx,
        toolCallId,
        toolName: FIND_ALIAS_TOOL_NAME,
        policyVersion: `${FIND_ALIAS_TOOL_NAME}:structural`,
        deadlineMs: STRUCTURAL_RETRIEVAL_DEADLINE_MS,
        signal,
      });
      try {
        const result = await runRetrieval(
          deps.retrieve,
          {
            query: params.pattern,
            ...(params.path === undefined ? {} : { scope: params.path }),
            ctx: opened.request,
          },
          retrievalDeps(providers, deps.now),
        );
        if (result.groups.length > 0) {
          return { text: formatExploreResult(result), source: "structural" };
        }
      } catch {
        // A structural failure is the same observable gap as an unavailable graph: path fallback.
      } finally {
        opened.close();
      }
    }
    const glob = fallbackGlob(params.pattern);
    const text = await pathResult(glob, params, cwd, toolCallId, signal, ctx);
    return {
      text: `[find: structural retrieval unavailable or empty; fell back to path matching for "${params.pattern}"]\n${text}`,
      source: "fallback",
    };
  }

  return {
    name: FIND_ALIAS_TOOL_NAME,
    label: "Find",
    description:
      "Find files or code: native find path/glob patterns, or pass a symbol, identifier or question to resolve it through the structural/explore pipeline (definition, callers and tests); an empty or unavailable structural answer falls back to path matching.",
    promptSnippet: "Find files or symbols with find (glob, symbol, identifier or question)",
    promptGuidelines: [
      "Use find with a symbol, identifier or question for structural discovery instead of bash grep/find; use a glob or path for file matching.",
    ],
    parameters: FindAliasInputSchema,
    async execute(toolCallId, params, signal, _onUpdate, ctx) {
      try {
        const outcome = await search(params, toolCallId, signal, ctx);
        const details: FindAliasDetails = { source: outcome.source, query: params.pattern };
        return { content: [{ type: "text" as const, text: outcome.text }], details };
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        return {
          content: [{ type: "text" as const, text: `find: ${detail}` }],
          details: { source: "path", query: params.pattern } as FindAliasDetails,
          isError: true,
        };
      }
    },
  } as ToolDefinition<typeof FindAliasInputSchema, FindAliasDetails>;
}

export function aliasFindExtension(pi: ExtensionAPI): void {
  pi.registerTool(createFindAliasTool());
}

export default aliasFindExtension;
