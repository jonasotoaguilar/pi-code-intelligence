/**
 * Benchmark-only L1S/LN arms (T25, S64): the SEARCH_V1 declaration over the real product
 * `createSearchTool` handler — no second search implementation, no product-default change.
 *
 * Mechanism (arm SI's proven pattern): the arm's feature layer suppresses the production
 * `search` registration (`features.search: false`, plus rewrite off like L0S) so this bench
 * extension owns the name. The tool it registers wraps the production factory's tool and
 * delegates every call to it verbatim; only the declaration the model reads and the
 * forwarded argument set differ:
 *
 * - Declaration is exactly `SEARCH_V1` from `../variants/discovery-v1.ts` (name, snippet,
 *   description, empty guidelines, the 4-property query/scope/limit/offset schema with
 *   `limit` 1..40). For LN the registered name is `code_search` and no `search` alias is
 *   declared; every other model-facing field (label, description, snippet, guidelines,
 *   parameters) is identical to L1S.
 * - Only `query`/`scope`/`limit`/`offset` are forwarded; `scope` only restricts (forwarded
 *   untouched). The handler's own result-count defaults are preserved except the public
 *   maximum: an absent `limit` is forwarded as 40, and an explicit `limit` above 40 is
 *   clamped to 40, so the schema's 1..40 range is the effective cap.
 * - Backend composition is the bench provider composition (`defaultSearchProviders` /
 *   `defaultResolveWorkspace`), the documented SI confound: the factory and handler are the
 *   product's, the keeper/telemetry/delivered composition of the shipped registration is not.
 *
 * LN note: the production handler authorizes and labels evidence under its backend name
 * `search` internally (plan check, `[search: ...]` headers, evidence provenance). That is
 * unavoidable when reusing the real handler, so LN's rename is exact at the declared
 * (model-facing) surface and combined at backend-provenance level — never claim the result
 * is attributable to the name alone.
 */

import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import Type from "typebox";

import {
  SEARCH_TOOL_NAME,
  SearchInputSchema,
  createSearchTool,
  type SearchToolDeps,
  type SearchToolDetails,
} from "../../../lib/pi/tools/search.ts";
import { SEARCH_V1 } from "../variants/discovery-v1.ts";
import { DISCOVERY_V1_ENV } from "./discovery-v1.ts";
import { defaultResolveWorkspace, defaultSearchProviders } from "./search-pipeline.ts";

/** The public maximum L1S applies (also when `limit` is absent). */
export const L1S_MAX_LIMIT = 40;

/** LN's declared tool name; no simultaneous `search` alias is registered. */
export const LN_TOOL_NAME = "code_search";

/** The exact SEARCH_V1 parameters schema as a TypeBox schema (JSON-identical to the literal). */
export const L1S_SEARCH_SCHEMA = Type.Object(
  {
    query: Type.String({ minLength: 1, maxLength: 500, description: "Name, text, glob or caller question." }),
    scope: Type.Optional(
      Type.String({ minLength: 1, maxLength: 500, description: "Directory inside the workspace." }),
    ),
    limit: Type.Optional(
      Type.Integer({ minimum: 1, maximum: L1S_MAX_LIMIT, description: "Maximum results." }),
    ),
    offset: Type.Optional(
      Type.Integer({ minimum: 0, maximum: 10000, description: "Skip results already seen." }),
    ),
  },
  { additionalProperties: false },
);
export type L1SSearchInput = {
  readonly query: string;
  readonly scope?: string;
  readonly limit?: number;
  readonly offset?: number;
};

export interface L1SSearchDeps extends Partial<SearchToolDeps> {
  /** Declared tool name; defaults to the SEARCH_V1 name (`search`). LN passes `code_search`. */
  readonly toolName?: string;
  /** Test seam: override the production tool instance (default constructs `createSearchTool`). */
  readonly inner?: ToolDefinition<typeof SearchInputSchema, SearchToolDetails>;
}

function createInner(
  deps: L1SSearchDeps,
): ToolDefinition<typeof SearchInputSchema, SearchToolDetails> {
  if (deps.inner !== undefined) {
    return deps.inner;
  }
  const { inner: _ignored, toolName: _toolName, ...base } = deps;
  return createSearchTool({
    ...base,
    resolveWorkspace: base.resolveWorkspace ?? defaultResolveWorkspace,
    // The production handler authorizes on its backend name `search` regardless of the
    // declared name (LN). This list is internal authorization, not a declared tool.
    allowedTools: base.allowedTools ?? (() => [SEARCH_TOOL_NAME]),
    providers: base.providers ?? defaultSearchProviders,
  });
}

/**
 * The params actually forwarded to the production handler: only the SEARCH_V1 fields, with
 * the public 40 maximum applied when `limit` is absent (and clamped above it). Exported for
 * tests; pure.
 */
export function l1sForwardedParams(
  params: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const forwarded: Record<string, unknown> = { query: params["query"] };
  if (params["scope"] !== undefined) forwarded["scope"] = params["scope"];
  const limit = params["limit"];
  forwarded["limit"] =
    typeof limit === "number" && Number.isFinite(limit) ? Math.min(limit, L1S_MAX_LIMIT) : L1S_MAX_LIMIT;
  if (params["offset"] !== undefined) forwarded["offset"] = params["offset"];
  return forwarded;
}

export function createL1SSearchTool(
  deps: L1SSearchDeps = {},
): ToolDefinition<typeof L1S_SEARCH_SCHEMA, SearchToolDetails> {
  const inner = createInner(deps);
  const toolName = deps.toolName ?? SEARCH_V1.name;
  return {
    name: toolName,
    label: inner.label ?? "Search",
    description: SEARCH_V1.description,
    promptSnippet: SEARCH_V1.promptSnippet,
    promptGuidelines: [],
    parameters: L1S_SEARCH_SCHEMA,
    outputSchema: inner.outputSchema,
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      // Verbatim delegation to the production handler; only the argument set is narrowed
      // to the SEARCH_V1 fields with the 40 cap applied (see module note).
      return (await inner.execute(
        toolCallId,
        l1sForwardedParams(params as unknown as Record<string, unknown>) as never,
        signal,
        onUpdate as never,
        ctx as never,
      )) as never;
    },
  };
}

export function l1sSearchExtension(pi: ExtensionAPI): void {
  // The arm's cellEnv carries the catalogue id (PI_DISCOVERY_V1_VARIANT, shared with the
  // textual discovery extension); LN renames the sole registration to code_search.
  const toolName = process.env[DISCOVERY_V1_ENV] === "LN" ? LN_TOOL_NAME : SEARCH_V1.name;
  pi.registerTool(createL1SSearchTool({ toolName }));
}

export default l1sSearchExtension;
