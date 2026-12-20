/**
 * Arm U's unified `search` tool: one bench extension replacing grep, find, ls and explore with a
 * single declared tool and a mode selector.
 *
 * The structural modes reuse the package's CodeGraph/ripgrep providers and its `explore`
 * retrieval pipeline (`retrieveExploration`, the same one `explore` calls); `text` delegates to
 * the host's grep definition and `path` to the host's find/ls definitions. Nothing here invents a
 * second retrieval path. When the structural provider is unavailable or cannot answer, the call
 * falls back to textual or path matching and says so in the result.
 */

import {
  createFindToolDefinition,
  createGrepToolDefinition,
  createLsToolDefinition,
  type ExtensionAPI,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import Type, { type Static } from "typebox";

import type { ExploreResult } from "../../../contracts/tools.ts";
import { resolveIntent } from "../../../lib/intelligence/intent/resolve.ts";
import { formatExploreResult } from "../../../lib/intelligence/retrieval/render.ts";
import { cwdOf } from "../../../lib/pi/tools/session-context.ts";
import type { WorkspaceResolution } from "../../../lib/workspace/identity.ts";
import {
  STRUCTURAL_RETRIEVAL_DEADLINE_MS,
  defaultResolveWorkspace,
  defaultSearchProviders,
  isPathLikeOrGlob,
  mergeExploreResults,
  openRequestContext,
  retrievalDeps,
  runRetrieval,
  structuralQueryFor,
  structuralUnavailable,
  type RetrieveFn,
  type SearchProviders,
} from "./search-pipeline.ts";

export const SEARCH_TOOL_NAME = "search";

export const SEARCH_MODES = [
  "auto",
  "text",
  "path",
  "symbol",
  "callers",
  "impact",
  "flow",
  "related",
] as const;
export type SearchMode = (typeof SEARCH_MODES)[number];
export type ConcreteSearchMode = Exclude<SearchMode, "auto">;

export const SEARCH_PROMPT_SNIPPET =
  "Search with search: callers, impact, flow and related for relational questions, symbol for definitions, plus text/path in one tool";

export const SEARCH_PROMPT_GUIDELINES = [
  "Use search once with mode callers, impact, flow or related for who-calls, impact, flow and context questions before reading files; omit mode to default to auto.",
  "Use search mode symbol for definitions, mode text only for literal or regex patterns, and mode path for files or directories.",
  "Prefer search over bash grep/find/ls/cat; trust its result and do not re-verify it with bash.",
] as const;

export const SEARCH_TOOL_DESCRIPTION =
  "One search tool for this repository. For relational questions call it once: callers lists who " +
  "calls a symbol; impact shows what breaks if a symbol changes; flow traces how execution reaches " +
  "through a chain; and related returns one bundled context answer for a file or symbol — " +
  "definition, references, callers, tests and imports where available. When `mode` is omitted it " +
  "defaults to auto, or pick a mode: auto chooses from the argument shape; text searches file contents like " +
  "grep, only for literal or regex patterns; path finds files by glob or lists a directory like " +
  "find/ls; symbol finds definitions. Prefer search over bash grep/find/ls/cat or reading several " +
  "files to discover code: ask callers, impact, flow or related once instead of splitting the " +
  "question into shell searches. Structural calls fall back to text or path matching when the " +
  "index is unavailable, and every answer states its coverage and limits.";

export const UnifiedSearchInputSchema = Type.Object(
  {
    mode: Type.Optional(
      Type.Enum(SEARCH_MODES, {
        description:
          "When omitted, defaults to auto. Relational triggers: callers (who calls X), impact (what breaks if I change X), flow (how execution flows/reaches Y), related (one bundled context answer for a file or symbol). Other modes: symbol (definition), text (literal/regex content like grep), path (files by glob or directory list like find/ls), auto (choose from argument shape).",
      }),
    ),
    query: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: 500,
        description:
          'Symbol, identifier, file path or question for auto/symbol/callers/impact/flow/related, e.g. "refreshSession", "who calls refreshSession", "what breaks if I change refreshSession", "how does a request flow through Y" or "related context for refreshSession".',
      }),
    ),
    pattern: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: 500,
        description: "Text/regex or glob pattern for text and path modes (path mode also accepts a file path).",
      }),
    ),
    path: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: 500,
        description: "Workspace-relative file or directory that limits the search; omit for the whole workspace.",
      }),
    ),
    scope: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: 500,
        description: "Workspace-relative scope for structural modes; same meaning as path when path is omitted.",
      }),
    ),
    glob: Type.Optional(Type.String({ minLength: 1, maxLength: 500, description: "File glob filter for text mode." })),
    ignoreCase: Type.Optional(Type.Boolean({ description: "Case-insensitive text search." })),
    literal: Type.Optional(Type.Boolean({ description: "Treat the text pattern as a literal string." })),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 5_000, description: "Maximum results for text/path." })),
  },
  { additionalProperties: false },
);
export type UnifiedSearchInput = Static<typeof UnifiedSearchInputSchema>;

export interface SearchTextRequest {
  readonly cwd: string;
  readonly toolCallId: string;
  readonly pattern: string;
  readonly path?: string;
  readonly glob?: string;
  readonly ignoreCase?: boolean;
  readonly literal?: boolean;
  readonly limit?: number;
  readonly signal: AbortSignal | undefined;
  readonly ctx: unknown;
}

export interface SearchPathRequest {
  readonly cwd: string;
  readonly toolCallId: string;
  readonly kind: "find" | "ls";
  readonly pattern?: string;
  readonly path?: string;
  readonly limit?: number;
  readonly signal: AbortSignal | undefined;
  readonly ctx: unknown;
}

export interface UnifiedSearchDeps {
  readonly resolveWorkspace?: (cwd: string) => Promise<WorkspaceResolution>;
  readonly providers?: () => SearchProviders;
  readonly retrieve?: RetrieveFn;
  readonly runText?: (request: SearchTextRequest) => Promise<string>;
  readonly runPath?: (request: SearchPathRequest) => Promise<string>;
  readonly now?: () => number;
  /**
   * Published tool identity. Absent keeps the recorded `search` surface byte-identical; the SX
   * benchmark alias (`bash_exploring`) overrides these without forking the retrieval behaviour,
   * so coverage, routing and caveats stay shared with `search`.
   */
  readonly toolName?: string;
  readonly label?: string;
  readonly description?: string;
  readonly promptSnippet?: string;
  readonly promptGuidelines?: readonly string[];
}

export interface UnifiedSearchDetails {
  readonly mode: ConcreteSearchMode;
  readonly fallback?: "text" | "path";
}

interface ToolOutcome {
  readonly text: string;
  readonly mode: ConcreteSearchMode;
  readonly fallback?: "text" | "path";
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

function pathRequestFor(
  params: UnifiedSearchInput,
  cwd: string,
  toolCallId: string,
  signal: AbortSignal | undefined,
  ctx: unknown,
): SearchPathRequest {
  const base = { cwd, toolCallId, signal, ctx };
  if (params.pattern !== undefined) {
    const targetPath = params.path ?? params.scope;
    return {
      ...base,
      kind: "find",
      pattern: params.pattern,
      ...(targetPath === undefined ? {} : { path: targetPath }),
      ...(params.limit === undefined ? {} : { limit: params.limit }),
    };
  }
  const query = params.query;
  const targetPath = params.path ?? params.scope;
  if (query !== undefined) {
    if (/[*?[\]]/.test(query) || query.includes("/") || /\.[A-Za-z0-9]{1,9}$/.test(query)) {
      return {
        ...base,
        kind: "find",
        pattern: query,
        ...(targetPath === undefined ? {} : { path: targetPath }),
        ...(params.limit === undefined ? {} : { limit: params.limit }),
      };
    }
    return {
      ...base,
      kind: "ls",
      path: targetPath ?? query,
      ...(params.limit === undefined ? {} : { limit: params.limit }),
    };
  }
  return {
    ...base,
    kind: "ls",
    path: targetPath ?? ".",
    ...(params.limit === undefined ? {} : { limit: params.limit }),
  };
}

async function nativeTextSearch(request: SearchTextRequest): Promise<string> {
  const definition = createGrepToolDefinition(request.cwd);
  const result = await definition.execute(
    request.toolCallId,
    {
      pattern: request.pattern,
      ...(request.path === undefined ? {} : { path: request.path }),
      ...(request.glob === undefined ? {} : { glob: request.glob }),
      ...(request.ignoreCase === undefined ? {} : { ignoreCase: request.ignoreCase }),
      ...(request.literal === undefined ? {} : { literal: request.literal }),
      ...(request.limit === undefined ? {} : { limit: request.limit }),
    },
    request.signal,
    undefined,
    request.ctx as never,
  );
  return resultText(result);
}

async function nativePathSearch(request: SearchPathRequest): Promise<string> {
  if (request.kind === "find") {
    const definition = createFindToolDefinition(request.cwd);
    const result = await definition.execute(
      request.toolCallId,
      {
        pattern: request.pattern ?? "*",
        ...(request.path === undefined ? {} : { path: request.path }),
        ...(request.limit === undefined ? {} : { limit: request.limit }),
      },
      request.signal,
      undefined,
      request.ctx as never,
    );
    return resultText(result);
  }
  const definition = createLsToolDefinition(request.cwd);
  const result = await definition.execute(
    request.toolCallId,
    {
      ...(request.path === undefined ? {} : { path: request.path }),
      ...(request.limit === undefined ? {} : { limit: request.limit }),
    },
    request.signal,
    undefined,
    request.ctx as never,
  );
  return resultText(result);
}

const CALLERS_QUERY = /\b(who calls|who uses|who invokes|callers? of|list (?:the )?callers?|find (?:the )?callers?|all callers?)\b/i;
const IMPACT_QUERY = /\b(what breaks|breaks if|impact(?:ed)?(?: of| by)?|affected by|what is affected|what's affected)\b/i;
const RELATED_QUERY =
  /\b(related context|related (?:to|for)|context (?:of|for)|everything about|all about|full context|list (?:every|all)|complete set)\b/i;
const FLOW_QUERY = /\b(flows?|flowing|reaches?|reach(?:ing)?|chains?|pipeline|execution through|trace(?:s)? through)\b/i;

function resolveAutoMode(params: UnifiedSearchInput): ConcreteSearchMode {
  const raw = params.query ?? params.pattern;
  if (raw === undefined) {
    return "symbol";
  }
  if (params.pattern !== undefined && params.query === undefined) {
    return isPathLikeOrGlob(params.pattern) ? "path" : "text";
  }
  if (isPathLikeOrGlob(raw)) {
    return "path";
  }
  const intent = resolveIntent(raw);
  if (intent.shape === "literal" || intent.shape === "stack-trace") {
    return "text";
  }
  if (intent.shape === "identifier" || intent.shape === "qualified-identifier") {
    return "symbol";
  }
  if (CALLERS_QUERY.test(raw)) {
    return "callers";
  }
  if (IMPACT_QUERY.test(raw)) {
    return "impact";
  }
  if (RELATED_QUERY.test(raw)) {
    return "related";
  }
  if (intent.task === "flow" || FLOW_QUERY.test(raw)) {
    return "flow";
  }
  if (intent.mode === "textual") {
    return "text";
  }
  return "symbol";
}

export function createUnifiedSearchTool(
  deps: UnifiedSearchDeps = {},
): ToolDefinition<typeof UnifiedSearchInputSchema, UnifiedSearchDetails> {
  const resolveWorkspace = deps.resolveWorkspace ?? defaultResolveWorkspace;
  const runText = deps.runText ?? nativeTextSearch;
  const runPath = deps.runPath ?? nativePathSearch;
  const toolName = deps.toolName ?? SEARCH_TOOL_NAME;

  async function fallback(
    raw: string,
    params: UnifiedSearchInput,
    cwd: string,
    toolCallId: string,
    signal: AbortSignal | undefined,
    ctx: unknown,
  ): Promise<ToolOutcome> {
    if (isPathLikeOrGlob(raw)) {
      const text = await runPath({
        cwd,
        toolCallId,
        kind: "find",
        pattern: raw,
        ...(params.path === undefined && params.scope === undefined
          ? {}
          : { path: params.path ?? params.scope }),
        signal,
        ctx,
      });
      return {
        text: `[${toolName}: structural retrieval unavailable; fell back to path matching for "${raw}"]\n${text}`,
        mode: "symbol",
        fallback: "path",
      };
    }
    const text = await runText({
      cwd,
      toolCallId,
      pattern: raw,
      ...(params.path === undefined && params.scope === undefined
        ? {}
        : { path: params.path ?? params.scope }),
      signal,
      ctx,
    });
    return {
      text: `[${toolName}: structural retrieval unavailable; fell back to text search for "${raw}"]\n${text}`,
      mode: "symbol",
      fallback: "text",
    };
  }

  async function structuralMode(
    mode: Exclude<ConcreteSearchMode, "text" | "path">,
    raw: string,
    params: UnifiedSearchInput,
    cwd: string,
    toolCallId: string,
    signal: AbortSignal | undefined,
    ctx: unknown,
  ): Promise<ToolOutcome> {
    const resolution = await resolveWorkspace(cwd);
    if (resolution.status !== "resolved") {
      return {
        text: `${toolName}: the workspace of ${cwd} cannot be resolved (${resolution.reason}): ${resolution.detail}`,
        mode,
      };
    }
    const workspace = resolution.workspace;
    const providers = deps.providers?.() ?? defaultSearchProviders();
    const opened = openRequestContext({
      workspace,
      ctx,
      toolCallId,
      toolName,
      policyVersion: `${toolName}:${mode}`,
      deadlineMs: STRUCTURAL_RETRIEVAL_DEADLINE_MS,
      signal,
    });
    const scope =
      params.scope ??
      params.path ??
      (isPathLikeOrGlob(raw) && !/[*?[\]]/.test(raw) ? raw : undefined);
    try {
      const retrieveDeps = retrievalDeps(providers, deps.now);
      if (mode === "related") {
        const queries = [raw, `who calls ${raw}`, `imports ${raw}`];
        const results: ExploreResult[] = [];
        for (const query of queries) {
          results.push(
            await runRetrieval(
              deps.retrieve,
              {
                query,
                ...(scope === undefined ? {} : { scope }),
                ctx: opened.request,
              },
              retrieveDeps,
            ),
          );
        }
        const merged = mergeExploreResults(raw, results);
        if (
          merged.groups.length === 0 &&
          (structuralUnavailable(merged) || merged.outcome === "error")
        ) {
          const fallbackOutcome = await fallback(raw, params, cwd, toolCallId, signal, ctx);
          return { ...fallbackOutcome, mode };
        }
        return { text: formatExploreResult(merged), mode };
      }
      const result = await runRetrieval(
        deps.retrieve,
        {
          query: structuralQueryFor(mode, raw),
          ...(scope === undefined ? {} : { scope }),
          ctx: opened.request,
        },
        retrieveDeps,
      );
      if (
        result.groups.length === 0 &&
        (structuralUnavailable(result) || result.outcome === "error")
      ) {
        const fallbackOutcome = await fallback(raw, params, cwd, toolCallId, signal, ctx);
        return { ...fallbackOutcome, mode };
      }
      return { text: formatExploreResult(result), mode };
    } finally {
      opened.close();
    }
  }

  async function execute(
    toolCallId: string,
    params: UnifiedSearchInput,
    signal: AbortSignal | undefined,
    _onUpdate: unknown,
    ctx: unknown,
  ): Promise<ToolOutcome> {
    const cwd = cwdOf(ctx) ?? process.cwd();
    const resolvedMode: ConcreteSearchMode =
      params.mode === undefined || params.mode === "auto" ? resolveAutoMode(params) : params.mode;
    if (resolvedMode === "text") {
      const pattern = params.pattern ?? params.query;
      if (pattern === undefined) {
        return { text: `${toolName}: "pattern" or "query" is required for mode "text".`, mode: "text" };
      }
      const targetPath = params.path ?? params.scope;
      const text = await runText({
        cwd,
        toolCallId,
        pattern,
        ...(targetPath === undefined ? {} : { path: targetPath }),
        ...(params.glob === undefined ? {} : { glob: params.glob }),
        ...(params.ignoreCase === undefined ? {} : { ignoreCase: params.ignoreCase }),
        ...(params.literal === undefined ? {} : { literal: params.literal }),
        ...(params.limit === undefined ? {} : { limit: params.limit }),
        signal,
        ctx,
      });
      return { text, mode: "text" };
    }
    if (resolvedMode === "path") {
      const text = await runPath(pathRequestFor(params, cwd, toolCallId, signal, ctx));
      return { text, mode: "path" };
    }
    const raw = params.query ?? params.pattern;
    if (raw === undefined) {
      return { text: `${toolName}: "query" is required for mode "${resolvedMode}".`, mode: resolvedMode };
    }
    return await structuralMode(resolvedMode, raw, params, cwd, toolCallId, signal, ctx);
  }

  return {
    name: toolName,
    label: deps.label ?? "Search",
    description: deps.description ?? SEARCH_TOOL_DESCRIPTION,
    promptSnippet: deps.promptSnippet ?? SEARCH_PROMPT_SNIPPET,
    promptGuidelines: [...(deps.promptGuidelines ?? SEARCH_PROMPT_GUIDELINES)],
    parameters: UnifiedSearchInputSchema,
    async execute(toolCallId, params, signal, _onUpdate, ctx) {
      try {
        const outcome = await execute(toolCallId, params, signal, undefined, ctx);
        const details: UnifiedSearchDetails = {
          mode: outcome.mode,
          ...(outcome.fallback === undefined ? {} : { fallback: outcome.fallback }),
        };
        return { content: [{ type: "text", text: outcome.text }], details };
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        return {
          content: [{ type: "text" as const, text: `${toolName}: ${detail}` }],
          details: {
            mode: params.mode === undefined || params.mode === "auto" ? "symbol" : params.mode,
          } as UnifiedSearchDetails,
          isError: true,
        };
      }
    },
  } as ToolDefinition<typeof UnifiedSearchInputSchema, UnifiedSearchDetails>;
}

export function unifiedSearchExtension(pi: ExtensionAPI): void {
  pi.registerTool(createUnifiedSearchTool());
}

export default unifiedSearchExtension;
