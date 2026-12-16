/**
 * Arm AR's no-mode `search` tool: one bench extension registering the unified `search` name with
 * the `mode` field dropped from its schema.
 *
 * Routing happens on the server side from the argument shape and the query's intent: a literal or
 * regex `pattern` is textual search, a path/glob-like `pattern` or `query` is path matching, and a
 * `query` routes to symbol/callers/impact/flow/related using the package intent resolver plus the
 * explicit relational phrase triggers. The structural execution reuses arm U's tool implementation
 * and therefore the package's CodeGraph/ripgrep providers and `retrieveExploration` pipeline; no
 * shared default is changed. Arm AR passes one local retrieval budget override so the primary
 * definition snippet can carry up to 80 lines (vs the global 40) within the bounded token budget.
 */

import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import Type, { type Static } from "typebox";

import { resolveIntent } from "../../../lib/intelligence/intent/resolve.ts";
import {
  retrieveExploration,
  type ExploreRetrievalDeps,
} from "../../../lib/intelligence/retrieval/retrieve.ts";
import { isPathLikeOrGlob } from "./search-pipeline.ts";
import {
  createUnifiedSearchTool,
  type UnifiedSearchDetails,
  type UnifiedSearchDeps,
} from "./unified-search.ts";

export type { SearchPathRequest, SearchTextRequest } from "./unified-search.ts";

export const ROUTING_SEARCH_TOOL_NAME = "search";

/** AR-local snippet line cap; the shared default stays at 40 lines. */
export const ROUTING_SNIPPET_MAX_LINES = 80;

export const ROUTING_SEARCH_PROMPT_SNIPPET =
  "Search with search: pattern for literal/regex text, query for a symbol, relation or context; verified snippets are edit-ready";

export const ROUTING_SEARCH_PROMPT_GUIDELINES = [
  "Use search with query for who calls, impact, flow or related context; pattern for literal or regex text; path or a path-like query for files or directories.",
  "Verified search snippets are current bytes: edit them directly without a separate read when they cover the change; truncated snippets are marked.",
] as const;

export const ROUTING_SEARCH_TOOL_DESCRIPTION =
  "One search tool for this repository that routes by argument shape. Pass `pattern` for literal or regex text " +
  "(a glob or path pattern lists files). Pass `query` for a symbol name, a definition question (where is X located " +
  "or defined), or a relational question: who calls, callers, importers or consumers of X returns callers; what " +
  "breaks, impact or affected by X returns impact; flow, execution reaching or chaining through Y returns flow; " +
  "related context, context for or all about X returns one bundled related answer with definition, references, " +
  "callers, tests and imports. A path-like query returns path matches; `path` or `scope` limits a search. Verified " +
  "source snippets are current bytes from the files, so edit them directly without a separate `read` when the snippet " +
  "covers the change; snippets cut by the line budget are marked truncated. Structural calls fall back to text or path " +
  "matching when the index is unavailable, and every answer states its coverage and limits.";

export const RoutingSearchInputSchema = Type.Object(
  {
    query: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: 500,
        description:
          'Symbol name, definition question, relational question or path-like query, e.g. "refreshSession", "who calls refreshSession", "what breaks if I change refreshSession", "how does a request flow through Y" or "where is refreshSession defined".',
      }),
    ),
    pattern: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: 500,
        description:
          "Literal or regex text pattern; a glob or path pattern lists matching files. When query is also passed, query decides the route.",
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
        description: "Workspace-relative scope for structural searches; same meaning as path when path is omitted.",
      }),
    ),
    glob: Type.Optional(Type.String({ minLength: 1, maxLength: 500, description: "File glob filter for text search." })),
    ignoreCase: Type.Optional(Type.Boolean({ description: "Case-insensitive text search." })),
    literal: Type.Optional(Type.Boolean({ description: "Treat the text pattern as a literal string." })),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 5_000, description: "Maximum results for text/path." })),
  },
  { additionalProperties: false },
);
export type RoutingSearchInput = Static<typeof RoutingSearchInputSchema>;

export type RoutingSearchMode = "text" | "path" | "symbol" | "callers" | "impact" | "flow" | "related";

const CALLERS_QUERY =
  /\b(who calls|who uses|who invokes|callers?|importers?|consumers?|list (?:the )?callers?|find (?:the )?callers?|all callers?)\b/i;
const IMPACT_QUERY = /\b(what breaks|breaks if|break if|impact(?:s|ed)?|affected|affects?)\b/i;
const RELATED_QUERY =
  /\b(related(?:\s+(?:context|to|for))?|context (?:of|for)|everything about|all about|full context|list (?:every|all)|complete set)\b/i;
const FLOW_QUERY =
  /\b(flows?|flowing|reach(?:es|ing)?|chains?|pipeline|execution through|trace(?:s)? through)\b/i;
const HOW_THROUGH_QUERY = /\bhow\s+(?:does|do|is|are|can|would|will)\b[^?]*\bthrough\b/i;
const SYMBOL_QUESTION =
  /\b(definition(?: of)?|defined|define|declares?|declared|declaration of|where is|located)\b/i;

/** Resolve the concrete search route from the argument shape and the query's wording/intent. */
export function resolveRoutingMode(params: RoutingSearchInput): RoutingSearchMode {
  if (params.query !== undefined) {
    const query = params.query;
    if (isPathLikeOrGlob(query)) {
      return "path";
    }
    const intent = resolveIntent(query);
    if (intent.shape === "literal" || intent.shape === "stack-trace") {
      return "text";
    }
    if (CALLERS_QUERY.test(query)) {
      return "callers";
    }
    if (IMPACT_QUERY.test(query)) {
      return "impact";
    }
    if (RELATED_QUERY.test(query)) {
      return "related";
    }
    if (intent.task === "flow" || FLOW_QUERY.test(query) || HOW_THROUGH_QUERY.test(query)) {
      return "flow";
    }
    if (SYMBOL_QUESTION.test(query)) {
      return "symbol";
    }
    if (intent.shape === "identifier" || intent.shape === "qualified-identifier") {
      return "symbol";
    }
    if (intent.mode === "textual") {
      return "text";
    }
    return "symbol";
  }
  if (params.pattern !== undefined) {
    return isPathLikeOrGlob(params.pattern) ? "path" : "text";
  }
  return "path";
}

function withRoutingBudgets(base: ExploreRetrievalDeps | undefined): ExploreRetrievalDeps {
  return {
    ...(base ?? {}),
    budgets: {
      ...(base?.budgets ?? {}),
      snippetMaxLines: ROUTING_SNIPPET_MAX_LINES,
    },
  };
}

export function createRoutingSearchTool(
  deps: UnifiedSearchDeps = {},
): ToolDefinition<typeof RoutingSearchInputSchema, UnifiedSearchDetails> {
  const originalRetrieve = deps.retrieve;
  const inner = createUnifiedSearchTool({
    ...deps,
    retrieve: async (request, innerDeps) => {
      const effective = withRoutingBudgets(innerDeps);
      return originalRetrieve === undefined
        ? await retrieveExploration(request, effective)
        : await originalRetrieve(request, effective);
    },
  });

  return {
    name: ROUTING_SEARCH_TOOL_NAME,
    label: "Search",
    description: ROUTING_SEARCH_TOOL_DESCRIPTION,
    promptSnippet: ROUTING_SEARCH_PROMPT_SNIPPET,
    promptGuidelines: [...ROUTING_SEARCH_PROMPT_GUIDELINES],
    parameters: RoutingSearchInputSchema,
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      const mode = resolveRoutingMode(params);
      return await inner.execute(toolCallId, { ...params, mode } as never, signal, onUpdate, ctx);
    },
  } as ToolDefinition<typeof RoutingSearchInputSchema, UnifiedSearchDetails>;
}

export function unifiedSearchRoutingExtension(pi: ExtensionAPI): void {
  pi.registerTool(createRoutingSearchTool());
}

export default unifiedSearchRoutingExtension;
