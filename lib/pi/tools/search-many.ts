/**
 * The `search_many` tool (typed-search-many T1, S1–S3): a typed, bounded, Codemode-only batch
 * companion to `search`. One call runs up to four independent structural queries through the same
 * auto-routing and retrieval pipeline `search` uses, under the same one-snapshot authorization,
 * and returns one typed result per query in input order.
 *
 * Exposure is the contract: the tool is registered with `exposure: "codemode"`, so the pinned
 * host never declares it to the direct model and names it only in the Codemode section.
 * Registration fails closed when the host's tool inventory does not report an `exposure` field
 * (an older host would ignore the field and declare the tool directly), and execution refuses a
 * non-nested call for the same reason. Snippets are omitted — scripts call `read` for the lines
 * they need — and nothing delivered here is recorded, so `read` never elides evidence on the
 * strength of a script result. Literal/path/glob queries are `unsupported` (direct `search`
 * owns them; host text is never parsed), and an unavailable structural provider is
 * `unavailable`, never empty-as-proof. No index is initialized, synced or maintained.
 */

import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import Type, { type Static } from "typebox";

import type { RequestContext } from "../../../contracts/workspace.ts";
import {
  EXPLORE_GROUPS,
  EXPLORE_ITEM_KINDS,
  ExploreCoverageSchema,
  type ExploreCoverage,
  type ExploreItem,
  type ExploreResult,
} from "../../../contracts/tools.ts";
import { ConfidenceSchema, FreshnessSchema } from "../../../contracts/evidence.ts";
import { mergeBudgets } from "../../intelligence/retrieval/budgets.ts";
import { retrieveExploration } from "../../intelligence/retrieval/retrieve.ts";
import { resolveReadablePath } from "../../workspace/scope.ts";
import {
  SEARCH_TOOL_NAME,
  deniedStructured,
  resolveAutoMode,
  resolveSearchPlan,
  structuralQueryFor,
  structuralUnavailable,
  type SearchToolDeps,
} from "./search.ts";
import type { ExploreContent } from "../../../contracts/tools.ts";
import { sessionIdsOf, type ToolSessionContext } from "./session-context.ts";

/** The one name this adapter registers; the composition decides whether the arm is on. */
export const SEARCH_MANY_TOOL_NAME = "search_many";
export const SEARCH_MANY_TOOL_LABEL = "Search many";
export const SEARCH_MANY_MAX_QUERIES = 4;
export const SEARCH_MANY_MAX_HITS_PER_QUERY = 24;

export const SEARCH_MANY_TOOL_DESCRIPTION =
  "Run up to four independent structural searches in one typed batch inside a Codemode script. " +
  "Each query routes automatically like `search` (bare identifier = definition, relationship " +
  "question = callers/impact/flow/related/tests/question) and returns typed hits with ranges and " +
  "per-query coverage; snippets are omitted, so call `read` for needed lines. " +
  "Literal text, path and glob queries return `unsupported` here — use direct `search` for those. " +
  "An unavailable structural index returns `unavailable`, never an empty proof. " +
  "Example in a Codemode script: `search_many({queries:[{query:\"refreshSession\"},{query:\"who calls refreshSession?\",scope:\"src\"}]})`.";

export const SEARCH_MANY_PROMPT_SNIPPET =
  "Batch structural searches with search_many in Codemode scripts";

/** Listed tools carry their guidelines into the Codemode section, which is where scripts discover it. */
export const SEARCH_MANY_PROMPT_GUIDELINES: readonly string[] = [
  "In Codemode scripts, batch independent structural questions with search_many (at most four) instead of repeated search calls; literal and path queries belong to direct search.",
  "search_many hits carry ranges only, no snippets; read the needed lines and check per-query coverage before claiming completeness.",
];

const SearchManyQuerySchema = Type.Object(
  {
    query: Type.String({
      minLength: 1,
      maxLength: 500,
      description:
        'Structural query: a bare identifier or relationship question, e.g. "refreshSession" or "who calls refreshSession?". Literal/path/glob shapes return unsupported in this batch tool.',
    }),
    scope: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: 500,
        description:
          'Workspace-relative file or directory that limits this query, e.g. "src"; omit for the whole workspace. A scope escaping the workspace is denied for that query.',
      }),
    ),
  },
  { additionalProperties: false },
);

export const SearchManyInputSchema = Type.Object(
  {
    queries: Type.Array(SearchManyQuerySchema, {
      minItems: 1,
      maxItems: SEARCH_MANY_MAX_QUERIES,
      description: "One to four independent structural queries, answered in the order given.",
    }),
  },
  { additionalProperties: false },
);
export type SearchManyInput = Static<typeof SearchManyInputSchema>;
export type SearchManyQueryInput = Static<typeof SearchManyQuerySchema>;

const nonEmpty = Type.String({ minLength: 1 });

export const SearchManyHitSchema = Type.Object(
  {
    path: nonEmpty,
    startLine: Type.Integer({ minimum: 1 }),
    endLine: Type.Integer({ minimum: 1 }),
    group: Type.Enum(EXPLORE_GROUPS),
    kind: Type.Enum(EXPLORE_ITEM_KINDS),
    symbol: Type.Optional(nonEmpty),
    relatedSymbol: Type.Optional(nonEmpty),
    signature: Type.Optional(Type.String()),
    provenance: Type.Object({ provider: nonEmpty, operation: nonEmpty }, { additionalProperties: false }),
    confidence: ConfidenceSchema,
    freshness: FreshnessSchema,
  },
  { additionalProperties: false },
);
export type SearchManyHit = Static<typeof SearchManyHitSchema>;

export const SEARCH_MANY_QUERY_MODES = [
  "text", "path", "symbol", "callers", "impact", "flow", "related", "tests", "question",
] as const;
export const SEARCH_MANY_OUTCOMES = [
  "found", "empty", "unsupported", "unavailable", "denied", "error", "timeout", "cancelled",
] as const;

export const SearchManyQueryResultSchema = Type.Object(
  {
    query: Type.String(),
    scope: Type.Optional(nonEmpty),
    mode: Type.Enum(SEARCH_MANY_QUERY_MODES),
    outcome: Type.Enum(SEARCH_MANY_OUTCOMES),
    hits: Type.Array(SearchManyHitSchema),
    omittedHits: Type.Integer({ minimum: 0 }),
    coverage: ExploreCoverageSchema,
    message: Type.Optional(nonEmpty),
  },
  { additionalProperties: false },
);
export type SearchManyQueryResult = Static<typeof SearchManyQueryResultSchema>;

export const SearchManyOutputSchema = Type.Object(
  { queries: Type.Array(SearchManyQueryResultSchema) },
  { additionalProperties: false },
);
export type SearchManyOutput = Static<typeof SearchManyOutputSchema>;

export interface SearchManyToolDetails {
  readonly outcomes: readonly string[];
}

/** Same deps as `search` (authorization, workspace, providers); `delivered` is accepted and deliberately never used. */
export type SearchManyToolDeps = SearchToolDeps;

function toHit(item: ExploreItem): SearchManyHit {
  return {
    path: item.relativePath,
    startLine: item.startLine,
    endLine: item.endLine,
    group: item.group,
    kind: item.kind,
    ...(item.symbol === undefined ? {} : { symbol: item.symbol }),
    ...(item.relatedSymbol === undefined ? {} : { relatedSymbol: item.relatedSymbol }),
    ...(item.signature === undefined ? {} : { signature: item.signature }),
    provenance: { provider: item.provenance.provider, operation: item.provenance.operation },
    confidence: item.confidence,
    freshness: item.freshness,
  };
}

function emptyCoverage(deadlineMs: number, limits: string[]): ExploreCoverage {
  return {
    completeness: "unknown",
    unresolved: [],
    limits,
    providers: [],
    estimatedTokens: 0,
    truncated: false,
    deadlineMs,
  };
}

function validateInput(params: unknown): { queries: SearchManyQueryInput[] } | { error: string } {
  if (typeof params !== "object" || params === null || Array.isArray(params)) {
    return { error: '"queries" is required: pass {queries:[{query,scope?}]}' };
  }
  const record = params as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key !== "queries") return { error: `unknown parameter "${key}"; search_many accepts only "queries"` };
  }
  const queries = record["queries"];
  if (!Array.isArray(queries) || queries.length === 0) {
    return { error: '"queries" must be a non-empty list (at most four)' };
  }
  if (queries.length > SEARCH_MANY_MAX_QUERIES) {
    return { error: `"queries" accepts at most ${SEARCH_MANY_MAX_QUERIES} queries` };
  }
  const out: SearchManyQueryInput[] = [];
  for (let i = 0; i < queries.length; i += 1) {
    const item = queries[i] as unknown;
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      return { error: `"queries" item ${i + 1} must be an object with a "query"` };
    }
    const entry = item as Record<string, unknown>;
    for (const key of Object.keys(entry)) {
      if (key !== "query" && key !== "scope") {
        return { error: `"queries" item ${i + 1} carries unknown "${key}"; only query and scope are accepted (no workdir, no mode)` };
      }
    }
    const query = entry["query"];
    if (typeof query !== "string" || query.trim().length === 0 || query.length > 500) {
      return { error: `"queries" item ${i + 1} must carry a non-empty "query"` };
    }
    const scope = entry["scope"];
    if (scope !== undefined && (typeof scope !== "string" || scope.length === 0 || scope.length > 500)) {
      return { error: `"queries" item ${i + 1} "scope" must be a non-empty string` };
    }
    out.push({ query, ...(scope === undefined ? {} : { scope: scope as string }) });
  }
  return { queries: out };
}

export function createSearchManyTool(
  deps: SearchManyToolDeps,
  exposure: "codemode" | "hidden" = "codemode",
): ToolDefinition<typeof SearchManyInputSchema, SearchManyToolDetails> {
  const budgets = mergeBudgets(deps.budgets);
  return {
    name: SEARCH_MANY_TOOL_NAME,
    label: SEARCH_MANY_TOOL_LABEL,
    description: SEARCH_MANY_TOOL_DESCRIPTION,
    promptSnippet: SEARCH_MANY_PROMPT_SNIPPET,
    promptGuidelines: [...SEARCH_MANY_PROMPT_GUIDELINES],
    parameters: SearchManyInputSchema,
    outputSchema: SearchManyOutputSchema,
    exposure,
    async execute(toolCallId, params, signal, _onUpdate, ctx) {
      const fail = (text: string) => ({
        content: [{ type: "text" as const, text }],
        details: { outcomes: [] as string[] },
        isError: true,
      });
      const checked = validateInput(params);
      if ("error" in checked) {
        return fail(`[search_many] Error: ${checked.error}`);
      }
      const queries = checked.queries;
      const toolContext = ctx as (ToolSessionContext & { parentToolCallId?: unknown }) | undefined;
      const parent = toolContext?.parentToolCallId;
      const nested =
        (typeof parent === "string" && parent.length > 0) || deps.isNestedCall?.(toolCallId) === true;
      if (!nested) {
        return fail(
          "[search_many] Error: search_many is a Codemode-only tool; call it from a codemode script, not directly",
        );
      }
      const abortSignal = signal ?? toolContext?.signal;
      // One authorization snapshot for the whole batch, before workspace resolution or any provider.
      const plan = resolveSearchPlan(deps);
      const modes = queries.map((q) => resolveAutoMode(q.query));
      if (plan.status === "denied" || !plan.tools.includes(SEARCH_TOOL_NAME)) {
        const denial = plan.status === "denied" ? plan.denial : {
          code: "tool-inactive",
          reason: "search is not active in the host's tool selection",
        };
        const results: SearchManyQueryResult[] = queries.map((q, i) => {
          const structured = deniedStructured(q.query, q.scope, denial, budgets.deadlineMs);
          return {
            query: q.query,
            ...(q.scope === undefined ? {} : { scope: q.scope }),
            mode: modes[i] ?? "question",
            outcome: "denied",
            hits: [],
            omittedHits: 0,
            coverage: structured.coverage,
            message: denial.reason,
          };
        });
        return {
          content: [{ type: "text", text: results.map((r, i) => `[search_many ${i + 1}/${results.length} mode=${r.mode} outcome=denied] Denied: ${r.message}`).join("\n") }],
          details: { outcomes: results.map((r) => r.outcome) },
          structuredContent: { queries: results } satisfies SearchManyOutput,
          isError: true,
        };
      }
      const cwd = toolContext?.cwd;
      if (cwd === undefined || cwd.length === 0) {
        const results: SearchManyQueryResult[] = queries.map((q, i) => ({
          query: q.query,
          ...(q.scope === undefined ? {} : { scope: q.scope }),
          mode: modes[i] ?? "question",
          outcome: "error",
          hits: [],
          omittedHits: 0,
          coverage: emptyCoverage(budgets.deadlineMs, []),
          message: "the host did not provide a working directory",
        }));
        return {
          content: [{ type: "text", text: "[search_many] Error: the host did not provide a working directory" }],
          details: { outcomes: results.map((r) => r.outcome) },
          structuredContent: { queries: results } satisfies SearchManyOutput,
          isError: true,
        };
      }
      const resolution = await deps.resolveWorkspace(cwd);
      if (resolution.status !== "resolved") {
        const message = `the workspace of ${cwd} cannot be resolved (${resolution.reason}): ${resolution.detail}`;
        const results: SearchManyQueryResult[] = queries.map((q, i) => ({
          query: q.query,
          ...(q.scope === undefined ? {} : { scope: q.scope }),
          mode: modes[i] ?? "question",
          outcome: "error",
          hits: [],
          omittedHits: 0,
          coverage: emptyCoverage(budgets.deadlineMs, []),
          message,
        }));
        return {
          content: [{ type: "text", text: `[search_many] Error: ${message}` }],
          details: { outcomes: results.map((r) => r.outcome) },
          structuredContent: { queries: results } satisfies SearchManyOutput,
          isError: true,
        };
      }
      const workspace = resolution.workspace;
      const authorizedScope = {
        readRoots: [workspace.root],
        allowedTools: [...plan.tools],
        policyVersion: `search:${SEARCH_TOOL_NAME}`,
      };
      const results: SearchManyQueryResult[] = [];
      for (let index = 0; index < queries.length; index += 1) {
        const input = queries[index]!;
        const mode = modes[index] ?? "question";
        const base = {
          query: input.query,
          ...(input.scope === undefined ? {} : { scope: input.scope }),
          mode,
        };
        if (mode === "text" || mode === "path") {
          results.push({
            ...base,
            outcome: "unsupported",
            hits: [],
            omittedHits: 0,
            coverage: emptyCoverage(budgets.deadlineMs, [`unsupported-route:${mode}`]),
            message:
              `search_many does not run ${mode === "text" ? "literal text" : "path/glob"} queries; ` +
              "use direct `search` for this query, then `read` for the needed ranges",
          });
          continue;
        }
        let scopePath: string | undefined;
        if (input.scope !== undefined) {
          const guarded = await resolveReadablePath(authorizedScope, workspace, input.scope);
          if (guarded.status === "denied") {
            const denial = {
              code: guarded.reason,
              reason: `scope "${input.scope}" is not readable (${guarded.detail})`,
            };
            const structured = deniedStructured(input.query, input.scope, denial, budgets.deadlineMs);
            results.push({
              ...base,
              outcome: "denied",
              hits: [],
              omittedHits: 0,
              coverage: structured.coverage,
              message: denial.reason,
            });
            continue;
          }
          scopePath = guarded.relativePath === "" ? undefined : guarded.relativePath;
        }
        const scopedBase = {
          query: input.query,
          ...(scopePath === undefined ? (input.scope === undefined ? {} : { scope: input.scope }) : { scope: scopePath }),
          mode,
        };
        const controller = new AbortController();
        const onAbort = (): void => controller.abort();
        if (abortSignal?.aborted === true) controller.abort();
        else abortSignal?.addEventListener("abort", onAbort, { once: true });
        try {
          const { sessionId, branchId } = sessionIdsOf(toolContext);
          const requestContext: RequestContext = {
            workspace,
            sessionId,
            branchId,
            callId: `${toolCallId}#${String(index + 1)}`,
            role: plan.defaults.role,
            modelProfile: plan.defaults.modelProfile,
            authorizedScope,
            deadlineMs: budgets.deadlineMs,
            signal: controller.signal,
          };
          const content: ExploreContent | undefined =
            deps.knowledgeRetrieval === true ? deps.defaultContent : undefined;
          const result: ExploreResult = await retrieveExploration(
            {
              query: structuralQueryFor(mode, input.query),
              ...(scopePath === undefined ? {} : { scope: scopePath }),
              ...(content === undefined ? {} : { content }),
              ctx: requestContext,
            },
            { ...plan.providers, budgets, ...(deps.now === undefined ? {} : { now: deps.now }) },
          );
          if (result.outcome === "denied") {
            results.push({
              ...scopedBase, outcome: "denied", hits: [], omittedHits: 0,
              coverage: result.coverage, ...(result.message === undefined ? {} : { message: result.message }),
            });
            continue;
          }
          const flat = result.groups.flatMap((group) => group.items);
          // Structural unavailability is decided independently of any hits: retrieval's own
          // textual fallback may have produced text-match items, and returning them as
          // `found` would present lexical matches as structural evidence. Discard them;
          // timeout/cancelled/error keep their own outcome semantics below.
          if (
            !controller.signal.aborted && result.outcome !== "timeout" && result.outcome !== "cancelled" &&
            result.outcome !== "error" && structuralUnavailable(result)
          ) {
            const structuralReport = result.coverage.providers.find((provider) => provider.role === "structural");
            const reason =
              structuralReport === undefined
                ? "no structural provider"
                : `structural provider ${structuralReport.status}${structuralReport.detail === undefined ? "" : `: ${structuralReport.detail}`}`;
            results.push({
              ...scopedBase, outcome: "unavailable", hits: [], omittedHits: 0,
              coverage: result.coverage,
              message:
                `structural retrieval unavailable (${reason}); any lexical fallback hits were discarded — ` +
                "use direct `search` for a literal anchor or path" +
                (result.message === undefined ? "" : `: ${result.message}`),
            });
            continue;
          }
          const hits = flat.slice(0, SEARCH_MANY_MAX_HITS_PER_QUERY).map(toHit);
          const omittedHits = flat.length - hits.length;
          const coverage: ExploreCoverage = {
            ...result.coverage,
            truncated: result.coverage.truncated || omittedHits > 0,
            ...(omittedHits > 0
              ? { limits: [...result.coverage.limits, `search-many-hit-cap:${SEARCH_MANY_MAX_HITS_PER_QUERY}; ${String(omittedHits)} omitted`] }
              : {}),
          };
          const outcome =
            result.outcome === "timeout" || result.outcome === "cancelled" || result.outcome === "error"
              ? result.outcome
              : flat.length > 0 ? "found" : "empty";
          results.push({
            ...scopedBase, outcome, hits, omittedHits, coverage,
            ...(result.message === undefined ? {} : { message: result.message }),
          });
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          results.push({
            ...scopedBase, outcome: "error", hits: [], omittedHits: 0,
            coverage: emptyCoverage(budgets.deadlineMs, []), message: detail,
          });
        } finally {
          abortSignal?.removeEventListener("abort", onAbort);
        }
      }
      const allFailed = results.length > 0 && results.every((r) => r.outcome === "denied" || r.outcome === "error");
      const text = results
        .map((r, i) => `[search_many ${i + 1}/${results.length} mode=${r.mode} outcome=${r.outcome} hits=${r.hits.length} omitted=${r.omittedHits}]${r.message === undefined ? "" : ` ${r.message}`}`)
        .join("\n");
      return {
        content: [{ type: "text", text }],
        details: { outcomes: results.map((r) => r.outcome) },
        structuredContent: { queries: results } satisfies SearchManyOutput,
        ...(allFailed ? { isError: true } : {}),
      };
    },
  };
}

/**
 * Registers the tool only when both host facts are known: the inventory demonstrably carries
 * an `exposure` field (a host that cannot report it would ignore `"codemode"` and declare the
 * tool directly), and the known active tool set contains direct `search` (the companion is
 * never advertised — in the Codemode section or `describeTool` — when `search` itself is not
 * active). Either fact unknown or absent fails closed with no registration at all.
 */
export function registerSearchManyTool(
  pi: Pick<ExtensionAPI, "registerTool"> & { getAllTools?: unknown; getActiveTools?: unknown },
  deps: SearchManyToolDeps,
): { registered: boolean } {
  try {
    const getAllTools = pi.getAllTools;
    if (typeof getAllTools !== "function") return { registered: false };
    const tools = (getAllTools as () => unknown).call(pi);
    if (!Array.isArray(tools) || !tools.some((t) => typeof (t as { exposure?: unknown } | null)?.exposure === "string")) {
      return { registered: false };
    }
    const getActiveTools = pi.getActiveTools;
    if (typeof getActiveTools !== "function") return { registered: false };
    const active = (getActiveTools as () => unknown).call(pi);
    if (!Array.isArray(active) || !active.includes(SEARCH_TOOL_NAME)) {
      return { registered: false };
    }
  } catch {
    return { registered: false };
  }
  pi.registerTool(createSearchManyTool(deps));
  return { registered: true };
}

/**
 * Withdraws an already-registered companion by re-registering it with `exposure: "hidden"`
 * (tools cannot unregister; the host registry is keyed by name, so this replaces the codemode
 * entry in place). Used when direct `search` later leaves the active set or its arm is turned
 * off on reload, so the tool stops being named while a later re-enable can restore it.
 */
export function withdrawSearchManyTool(
  pi: Pick<ExtensionAPI, "registerTool">,
  deps: SearchManyToolDeps,
): { registered: boolean } {
  pi.registerTool(createSearchManyTool(deps, "hidden"));
  return { registered: true };
}
