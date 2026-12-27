/**
 * The `search` tool: one bounded query interface for discovery (S2–S3, S5).
 *
 * One call routes by the query's shape: a quoted literal is a literal text search, a path or glob
 * lists matching files, a bare identifier finds its definition, and a relationship question
 * returns verified structural evidence with source ranges. No mode knob is published: scope and
 * workdir only restrict or target the search.
 *
 * Every route first takes the composition's authorization plan exactly once — the same snapshot
 * `explore` uses — and a denial reaches neither a provider nor a host tool. Structural modes
 * reuse the `explore` retrieval pipeline under that plan; text and path modes delegate to the
 * host's own grep/find/ls definitions with the workspace root as cwd and an explicit limit, so
 * their matching, truncation and notices stay the host's. Scope and path queries are validated
 * against the authorized read roots before anything runs: an escaping or symlink-escaping path
 * is refused, never searched. No shell is used anywhere. When the structural index cannot
 * answer, the call falls back to a literal text (or path) search and says so in the result;
 * an empty result states its scope/coverage and never claims completeness or proof of absence.
 */

import { statSync } from "node:fs";
import { lstat, readdir, readFile, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

import {
  createFindToolDefinition,
  createGrepToolDefinition,
  createLsToolDefinition,
  type ExtensionAPI,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import Type, { type Static } from "typebox";

import {
  fingerprintDeliveredLines,
  splitDeliveredLines,
  type DeliveredFunctions,
} from "../../context/delivered-functions.ts";
import type { EvidenceRegistry } from "../../context/evidence/registry.ts";
import type { AuthorizedScope, RequestContext, WorkspaceIdentity } from "../../../contracts/workspace.ts";
import type { WorkspaceResolution } from "../../workspace/identity.ts";
import {
  ExploreResultSchema,
  SearchOperationsResultSchema,
  SEARCH_OPERATIONS_RESULT_SCHEMA_VERSION,
  type ExploreContent,
  type ExploreProvenance,
  type ExploreResult,
  type SearchOperationQueryOutcome,
  type SearchOperationsCoverage,
  type SearchOperationsResult,
} from "../../../contracts/tools.ts";
import { resolveIntent } from "../../intelligence/intent/resolve.ts";
import {
  CALLERS_QUERY,
  FLOW_QUERY,
  IMPACT_QUERY,
  RELATED_QUERY,
  detectEvidenceIntents,
  type EvidenceIntent,
} from "../../intelligence/intent/requested.ts";
import { asksForTests, estimateRenderedTokens, mergeBudgets } from "../../intelligence/retrieval/budgets.ts";
import { formatExploreResult, renderItemLines } from "../../intelligence/retrieval/render.ts";
import { planSymbolQuery, retrieveSymbolFacts, type SymbolEngineRelation } from "../../intelligence/retrieval/symbol-service.ts";
import { retrieveExploration } from "../../intelligence/retrieval/retrieve.ts";
import { resolveReadablePath } from "../../workspace/scope.ts";
import { validatedToolList } from "../host/capabilities.ts";
import type { ExploreDenial, ExplorePlan, ExploreToolDeps } from "./explore.ts";
import { sessionIdsOf, type ToolSessionContext } from "./session-context.ts";

/** The one name this adapter registers; the composition decides whether the arm is on. */
export const SEARCH_TOOL_NAME = "search";

/** The resolved routes; `question` is only reachable from a free-form query. */
export type ConcreteSearchMode =
  | "text"
  | "path"
  | "symbol"
  | "callers"
  | "impact"
  | "flow"
  | "related"
  | "tests"
  | "question";
export type StructuralSearchMode = Exclude<ConcreteSearchMode, "text" | "path">;

/** The composition's deps, unchanged: the same authorization, workspace and providers `explore` takes. */
export interface SearchToolDeps extends ExploreToolDeps {
  /**
   * The session registry of blocks this tool delivered in full (S9–S10), injected by the
   * composition; absent, nothing is recorded and `read` re-delivers everything as before.
   */
  delivered?: DeliveredFunctions;
  /**
   * T8: the session evidence registry. When `contextReuse` is on, every complete delivered
   * block (the same complete/uncropped rules as `delivered`) is mirrored here with its
   * minted evidenceId and source tool/call provenance, so `read` can reuse it cross-tool.
   * Nested/codemode calls record nothing. Absent or gate-off, nothing is mirrored.
   */
  evidence?: EvidenceRegistry;
  /** `features.contextReuse` (default off); read live per call. Gate-off search output is unchanged. */
  contextReuse?: () => boolean;
  /**
   * Whether this call is nested inside another tool (a `codemode` script): nested output goes to
   * the script, not the transcript, so nothing delivered there is recorded as visible to the model.
   * The composition wires this from `tool_execution_start` events carrying `parentToolCallId`.
   */
  isNestedCall?: (toolCallId: string) => boolean;
  /**
   * Fresh workspace resolution for an explicit `workdir` target. The session cache keys by cwd
   * string and can outlive a symlink alias moved or removed between calls, so an explicit workdir
   * must resolve the current path rather than a cached answer for the alias. Absent, the ordinary
   * resolver is used (tests and uncomposed callers).
   */
  resolveWorkspaceFresh?: (cwd: string) => Promise<WorkspaceResolution>;
  /**
   * `features.searchOperations` (default off): publish the flat typed-operations surface
   * instead of the query-first one. Absent/false keeps the shipped tool byte-identical.
   */
  searchOperations?: boolean;
}

export const SEARCH_TOOL_LABEL = "Search";

/**
 * One purposeful interface (S2): the query carries the intent, and `scope`/`workdir` only restrict
 * or target. The worked examples are the routing contract, stated once where a caller decides
 * which form to write.
 */
export const SEARCH_TOOL_DESCRIPTION =
  "Search: start from the task. explain/flow: definition+chain; bugfix/debug: failing path/callers/tests; refactor/impact: callers/importers, re-export origin, what breaks; implement/review: definitions/tests. Bash stays for builds/tests/git/scripts/running. " +
  "Tests are static candidates, not proof of coverage. " +
  "Shape routes automatically: literal (quotes=literal), path/glob, identifier, whole question: who calls/imports X? (direct edges only), what breaks if I change X?, how does X reach Y?, related context?; scope/workdir restrict. " +
  "Same anchor ONE search query: search({query:\"who calls X, which tests cover X, what breaks if I change X, related context?\"}) — per-type coverage; anchors differ: parallel calls (Codemode too). Replace N Bash turns — grep chains, find+cat/sed, pipelines — with ONE scoped/combined search. " +
  "Beyond Bash: re-export origin (direct vs via re-export), verified vs textual-candidate, impact/flow/related, coverage/total/nextOffset; read outline:true or ranges for missing bodies.";

export const SearchInputSchema = Type.Object(
  {
    query: Type.String({
      minLength: 1,
      maxLength: 500,
      description:
        'grep/find: literal, path/glob, identifier, whole question.',
    }),
    scope: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: 500,
        description:
          'cd path in workspace; omit=all; workdir resolves workspace > scope > include/exclude intersect.',
      }),
    ),
    workdir: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: 500,
        description:
          'Other workspace: cd <path>.',
      }),
    ),
    regex: Type.Optional(
      Type.Boolean({
        description:
          "grep -E; default literal.",
      }),
    ),
    ignoreCase: Type.Optional(
      Type.Boolean({
        description: "grep -i.",
      }),
    ),
    context: Type.Optional(
      Type.Integer({
        minimum: 0,
        maximum: 5,
        description:
          "grep -C/-A/-B text lines (0-5); structural excerpts; omitted/0 unchanged."
      }),
    ),
    limit: Type.Optional(
      Type.Integer({
        minimum: 1,
        maximum: 1000,
        description:
          "grep head/-m (1-1000): matches/files/presentation items."
      }),
    ),
    offset: Type.Optional(
      Type.Integer({
        minimum: 0,
        maximum: 10000,
        description:
          "skip/paging (0-10000)."
      }),
    ),
    output_mode: Type.Optional(
      Type.Union([Type.Literal("content"), Type.Literal("files_with_matches"), Type.Literal("count")], {
        description:
          '"content" grep -n, "files_with_matches" grep -rl, "count" grep -c.',
      }),
    ),
    include: Type.Optional(
      Type.Array(Type.String({ minLength: 1, maxLength: 200 }), {
        minItems: 1,
        maxItems: 8,
        description:
          "grep --include ≤8."
      }),
    ),
    exclude: Type.Optional(
      Type.Array(Type.String({ minLength: 1, maxLength: 200 }), {
        minItems: 1,
        maxItems: 8,
        description:
          "grep --exclude ≤8."
      }),
    ),
  },
  { additionalProperties: false },
);
export type SearchInput = Static<typeof SearchInputSchema>;

/* -------------------------------------------------------------------------- */
/* Typed search operations (T5 base, `features.searchOperations`, default off) */
/* -------------------------------------------------------------------------- */

/** Implemented base operation types in this slice. No other type is advertised or accepted. */
export const SEARCH_OPERATION_TYPES = ["text", "glob", "directory", "symbol"] as const;
export type SearchOperationType = (typeof SEARCH_OPERATION_TYPES)[number];

/** Relations a `symbol` operation may request; each maps to an existing structural route. */
export const SEARCH_SYMBOL_RELATIONS = ["callers", "impact", "tests", "related"] as const;
export type SearchSymbolRelation = (typeof SEARCH_SYMBOL_RELATIONS)[number];

/**
 * One flat operations item. The schema carries every field of every base type (no union at any
 * level); the handler refuses a field that does not belong to the declared `type`, by name.
 */
const SearchOperationItemSchema = Type.Object(
  {
    type: Type.Enum(SEARCH_OPERATION_TYPES, {
      description: 'Operation: "text" pattern match, "glob" file paths, "directory" immediate entries, "symbol" verified definition.',
    }),
    pattern: Type.Optional(Type.String({ minLength: 1, maxLength: 500, description: "text/glob: non-empty pattern." })),
    regex: Type.Optional(Type.Boolean({ description: "text: true = regex pattern; absent/false = literal." })),
    ignoreCase: Type.Optional(Type.Boolean({ description: "text: true = case-insensitive." })),
    context: Type.Optional(Type.Integer({ minimum: 0, maximum: 5, description: "text: lines around matches (0-5)." })),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 1000, description: "Maximum entries returned (per operation)." })),
    offset: Type.Optional(Type.Integer({ minimum: 0, maximum: 10000, description: "Entries to skip before limit." })),
    output_mode: Type.Optional(Type.Union([Type.Literal("content"), Type.Literal("files_with_matches"), Type.Literal("count")], { description: 'text: "content" (default), "files_with_matches", or "count".' })),
    include: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 200 }), { minItems: 1, maxItems: 8, description: "Keep workspace-relative path/glob matches only." })),
    exclude: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 200 }), { minItems: 1, maxItems: 8, description: "Drop workspace-relative path/glob matches." })),
    path: Type.Optional(Type.String({ minLength: 1, maxLength: 500, description: "directory: workspace-relative directory; omit = scope/cwd." })),
    name: Type.Optional(Type.String({ minLength: 1, maxLength: 500, description: "symbol: exact symbol name." })),
    relations: Type.Optional(Type.Array(Type.Enum(SEARCH_SYMBOL_RELATIONS), { minItems: 1, maxItems: 4, uniqueItems: true, description: "symbol: subset of callers/impact/tests/related." })),
  },
  { additionalProperties: false },
);

/** Maximum typed operations in one gate-on call (T6a shared planner context; 1 = the T5 surface). */
export const SEARCH_OPERATIONS_MAX_QUERIES = 8;

export const SearchOperationsInputSchema = Type.Object(
  {
    queries: Type.Array(SearchOperationItemSchema, {
      minItems: 1,
      maxItems: SEARCH_OPERATIONS_MAX_QUERIES,
      description: "One to eight typed operations sharing one workspace/scope; results consolidate with per-query Q1.. attribution. A single item keeps the T5 output shape exactly.",
    }),
    scope: Type.Optional(Type.String({ minLength: 1, maxLength: 500, description: 'Restrict inside the resolved workspace, e.g. "src"; omit = all.' })),
    workdir: Type.Optional(Type.String({ minLength: 1, maxLength: 500, description: "Target workspace/worktree resolved against the call cwd." })),
  },
  { additionalProperties: false },
);
export type SearchOperationsInput = Static<typeof SearchOperationsInputSchema>;

/** Gate-on description: name each operation and its one call form, at the decision point. */
export const SEARCH_OPERATIONS_TOOL_DESCRIPTION =
  "Typed search operations: pass 1-8 queries items per call; multi-item calls share one workspace/scope and consolidate evidence once, tagged Q1, Q2, ... in order (single item unchanged). " +
  'text: search({queries:[{type:"text",pattern:"application/json"}]}) literal by default; regex:true for a regex pattern, ignoreCase/context/limit/offset/output_mode/include/exclude as named. ' +
  'glob: search({queries:[{type:"glob",pattern:"src/**/*.ts"}]}) lists matching file paths. ' +
  'directory: search({queries:[{type:"directory",path:"src"}]}) lists immediate entries only; directories end with /. ' +
  'symbol: search({queries:[{type:"symbol",name:"refreshSession",relations:["callers"]}]}) returns the verified definition and requested relations (callers/impact/tests/related). ' +
  "scope/workdir restrict or target the whole call.";

export const SEARCH_OPERATIONS_PROMPT_GUIDELINES: readonly string[] = [
  "search typed operations: 1-8 queries items per call share one workspace/scope, evidence consolidated once with Q1.. tags; text for matches, glob for paths, directory for immediate entries, symbol for definition/relations.",
];

const OPERATION_FIELDS: Readonly<Record<SearchOperationType, readonly string[]>> = {
  text: ["type", "pattern", "regex", "ignoreCase", "include", "exclude", "context", "limit", "offset", "output_mode"],
  glob: ["type", "pattern", "include", "exclude", "limit", "offset"],
  directory: ["type", "path", "include", "exclude", "limit", "offset"],
  symbol: ["type", "name", "relations"],
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const nonEmptyString = (value: unknown, field: string): string | undefined =>
  typeof value === "string" && value.length > 0 && value.length <= 500
    ? undefined
    : `"${field}" must be a non-empty string of at most 500 characters`;

/**
 * Validates a gate-on operations input before any authorization, workspace, provider or read:
 * unknown root/item fields, cross-type fields, unsupported types/relations and bad values are
 * refused by name. Every item is validated (T6a: 1..SEARCH_OPERATIONS_MAX_QUERIES items share
 * one planner context); the first named refusal wins. Returns `undefined` when usable.
 */
export function validateSearchOperationsInput(raw: unknown): string | undefined {
  if (!isRecord(raw)) return `"queries" is required: pass exactly one typed operation`;
  for (const key of Object.keys(raw)) {
    if (key !== "queries" && key !== "scope" && key !== "workdir") return `"${key}" is not allowed`;
  }
  for (const field of ["scope", "workdir"] as const) {
    if (raw[field] !== undefined) {
      const error = nonEmptyString(raw[field], field);
      if (error !== undefined) return error;
    }
  }
  const queries = raw["queries"];
  if (!Array.isArray(queries) || queries.length === 0) {
    return `"queries" must be a non-empty array of at most ${SEARCH_OPERATIONS_MAX_QUERIES} operations`;
  }
  if (queries.length > SEARCH_OPERATIONS_MAX_QUERIES) {
    return `"queries" must contain at most ${SEARCH_OPERATIONS_MAX_QUERIES} operations (got ${queries.length}); split the call`;
  }
  for (let index = 0; index < queries.length; index += 1) {
    const error = validateSearchOperationItem(queries[index], index);
    if (error !== undefined) return error;
  }
  return undefined;
}

function validateSearchOperationItem(item: unknown, index: number): string | undefined {
  const at = `queries[${index}]`;
  if (!isRecord(item)) return `"${at}" must be an object with a "type"`;
  const type = item["type"];
  if (type === undefined) return `"${at}.type" is required`;
  if (typeof type !== "string" || !(SEARCH_OPERATION_TYPES as readonly string[]).includes(type)) {
    return `"${at}.type" ${JSON.stringify(type)} is not an implemented operation; implemented types are ${SEARCH_OPERATION_TYPES.map((t) => `"${t}"`).join(", ")}`;
  }
  const operationType = type as SearchOperationType;
  for (const key of Object.keys(item)) {
    if (!OPERATION_FIELDS[operationType].includes(key)) {
      return `"${at}.${key}" is not allowed for type "${operationType}"`;
    }
  }
  if (operationType === "text" || operationType === "glob") {
    const error = nonEmptyString(item["pattern"], `${at}.pattern`);
    if (error !== undefined) return item["pattern"] === undefined ? `"${at}.pattern" is required` : error;
  }
  if (operationType === "symbol") {
    const error = nonEmptyString(item["name"], `${at}.name`);
    if (error !== undefined) return item["name"] === undefined ? `"${at}.name" is required` : error;
  }
  if (operationType === "directory" && item["path"] !== undefined) {
    const error = nonEmptyString(item["path"], `${at}.path`);
    if (error !== undefined) return error;
  }
  if (operationType === "symbol" && item["relations"] !== undefined) {
    const relations = item["relations"];
    if (!Array.isArray(relations) || relations.length === 0) {
      return `"${at}.relations" must be a non-empty subset of ${SEARCH_SYMBOL_RELATIONS.map((r) => `"${r}"`).join(", ")}; omit it for a definition only`;
    }
    const seen = new Set<string>();
    for (const relation of relations) {
      if (typeof relation !== "string" || !(SEARCH_SYMBOL_RELATIONS as readonly string[]).includes(relation)) {
        return `"${at}.relations" unsupported relation ${JSON.stringify(relation)}; supported relations are ${SEARCH_SYMBOL_RELATIONS.map((r) => `"${r}"`).join(", ")}`;
      }
      if (seen.has(relation)) return `"${at}.relations" duplicate relation "${relation}"`;
      seen.add(relation);
    }
  }
  const granularityError = validateSearchGranularity(item);
  if (granularityError !== undefined) return granularityError;
  if (operationType === "text") {
    const refusal = granularityRefusalForMode("text", item);
    if (refusal !== undefined) return refusal;
  }
  return undefined;
}

/* -------------------------------------------------------------------------- */
/* Granularity options (T1): additive text/path controls, absent = shipped   */
/* -------------------------------------------------------------------------- */

export const SEARCH_GRANULARITY_FIELDS = ["regex", "ignoreCase", "context", "limit", "offset", "output_mode", "include", "exclude"] as const;
export type SearchGranularityField = (typeof SEARCH_GRANULARITY_FIELDS)[number];
export const SEARCH_OUTPUT_MODES = ["content", "files_with_matches", "count"] as const;
export const SEARCH_MAX_OFFSET = 10000;
export const SEARCH_MAX_INCLUDE_FILTERS = 8;
export const SEARCH_MAX_CONTEXT = 5;
export const SEARCH_MAX_LIMIT = 1000;

/** The granularity options present (not `undefined`) on an input, in canonical order. */
export function presentGranularityFields(input: Readonly<Record<string, unknown>>): SearchGranularityField[] {
  return SEARCH_GRANULARITY_FIELDS.filter((field) => input[field] !== undefined);
}

function granularityPatternError(field: "include" | "exclude", pattern: unknown): string | undefined {
  if (typeof pattern !== "string" || pattern.length === 0 || pattern.length > 200) {
    return `"${field}" patterns must be non-empty strings of at most 200 characters`;
  }
  if (/[\u0000-\u001f]/.test(pattern)) return `"${field}" pattern ${JSON.stringify(pattern)} carries control characters`;
  if (pattern.includes("\\")) return `"${field}" pattern ${JSON.stringify(pattern)} uses a backslash; use forward slashes`;
  if (pattern.startsWith("/") || /^[A-Za-z]:/.test(pattern)) return `"${field}" pattern ${JSON.stringify(pattern)} is absolute; patterns must be workspace-relative`;
  if (pattern.split("/").includes("..")) return `"${field}" pattern ${JSON.stringify(pattern)} escapes the workspace ('..' segments are refused)`;
  return undefined;
}

/**
 * Validates the granularity fields of a raw input (schema-validated calls pass trivially; direct
 * `execute` callers share this one rule set). Returns one
 * named error, or `undefined` when every present field is valid.
 */
export function validateSearchGranularity(input: Readonly<Record<string, unknown>>): string | undefined {
  for (const field of ["regex", "ignoreCase"] as const) {
    if (input[field] !== undefined && typeof input[field] !== "boolean") return `"${field}" must be a boolean`;
  }
  const context = input["context"];
  if (context !== undefined && (typeof context !== "number" || !Number.isInteger(context) || context < 0 || context > SEARCH_MAX_CONTEXT)) {
    return `"context" must be an integer between 0 and ${SEARCH_MAX_CONTEXT}`;
  }
  const limit = input["limit"];
  if (limit !== undefined && (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > SEARCH_MAX_LIMIT)) {
    return `"limit" must be an integer between 1 and ${SEARCH_MAX_LIMIT}`;
  }
  const offset = input["offset"];
  if (offset !== undefined && (typeof offset !== "number" || !Number.isInteger(offset) || offset < 0 || offset > SEARCH_MAX_OFFSET)) {
    return `"offset" must be an integer between 0 and ${SEARCH_MAX_OFFSET}`;
  }
  const format = input["output_mode"];
  if (format !== undefined && !(SEARCH_OUTPUT_MODES as readonly string[]).includes(format as string)) {
    return `"output_mode" must be one of "content", "files_with_matches" or "count"`;
  }
  for (const field of ["include", "exclude"] as const) {
    const value = input[field];
    if (value === undefined) continue;
    if (!Array.isArray(value) || value.length < 1 || value.length > SEARCH_MAX_INCLUDE_FILTERS) {
      return `"${field}" must be an array of 1 to ${SEARCH_MAX_INCLUDE_FILTERS} patterns`;
    }
    for (const pattern of value) {
      const error = granularityPatternError(field, pattern);
      if (error !== undefined) return error;
    }
  }
  return undefined;
}

/**
 * Option precedence (T3, with the dual-purpose `context` refinement): the route
 * `resolveEffectiveSearchMode` returns is the only route an option set can reach, so no supplied
 * option is ever refused merely for the hidden route a query auto-resolved to. `limit`/`offset`
 * are generic pagination and never reroute. `regex`/`ignoreCase` select the text route;
 * `output_mode`/`include`/`exclude` select text on a structural-looking query and keep the path
 * route on a path query they can already honour. `context` alone never reroutes a structural
 * auto-mode (symbol/callers/impact/flow/related/tests/question): it expands the structural
 * excerpts instead. On a text or path-like query, positive `context` keeps its shipped text selection.
 *
 * Neutral values never select a route (T1): a field supplied at its shipped default —
 * `regex:false`, `ignoreCase:false`, `context:0`, `output_mode:"content"` — has the same
 * route-selection effect as omitting it, so it cannot reroute a structural or path-like query
 * to text. Route identity is not output identity: this filter owns selection only, and
 * `presentGranularityFields` keeps its shipped meaning for text/path execution, so any present
 * option still takes the option execution paths (path via the bounded walker with
 * workspace-relative paths) and the rendered answer may differ from the omitted-option host
 * answer on the same route. On an already-effective text route an explicit neutral keeps its
 * equivalent provider semantics — `regex:false` searches literally and `ignoreCase:false`
 * leaves the provider's case-sensitive default in place (no `caseSensitive` argument is
 * forced) — and a neutral beside an active sibling never neutralizes the sibling. One path
 * precedence exception: an explicit `output_mode` on a path query (including `"content"`)
 * keeps the path route ahead of positive-`context` text selection, as the shipped T3
 * output-mode branch did; on a structural query `output_mode:"content"` stays neutral.
 */
export function resolveEffectiveSearchMode(autoMode: ConcreteSearchMode, input: Readonly<Record<string, unknown>>): ConcreteSearchMode {
  const present = presentGranularityFields(input).filter((field) => {
    switch (field) {
      case "regex":
      case "ignoreCase":
        return input[field] !== false;
      case "context":
        return input[field] !== 0;
      case "output_mode":
        return input[field] !== "content";
      default:
        return true;
    }
  });
  const structural = autoMode !== "text" && autoMode !== "path";
  if (present.some((f) => f === "regex" || f === "ignoreCase")) return "text";
  if (present.some((f) => f === "output_mode" || f === "include" || f === "exclude")) {
    return structural ? "text" : autoMode;
  }
  // Path precedence (T3 branch above, preserved for the neutral content mode): an explicit
  // `output_mode` on a path query keeps the path route ahead of positive-context text selection.
  if (autoMode === "path" && input["output_mode"] !== undefined) return "path";
  if (present.includes("context") && !structural) return "text";
  return autoMode;
}

/**
 * The named refusal for a genuinely contradictory granularity combination, or `undefined`.
 * Route mismatch is no longer a refusal (T3 precedence above owns routing); `context > 0` with a
 * non-`content` output mode remains impossible to honour on any route.
 */
export function granularityRefusalForMode(mode: ConcreteSearchMode, input: Readonly<Record<string, unknown>>): string | undefined {
  void mode;
  if ((input["context"] as number | undefined) !== undefined && (input["context"] as number) > 0 && input["output_mode"] !== undefined && input["output_mode"] !== "content") {
    return `"context" cannot be combined with output_mode ${JSON.stringify(input["output_mode"])}; context lines are shown only in content output_mode`;
  }
  return undefined;
}

function granularitySegmentMatches(patternSegment: string, value: string): boolean {
  let source = "";
  for (let i = 0; i < patternSegment.length; i += 1) {
    const ch = patternSegment[i]!;
    if (ch === "*") source += "[^/]*";
    else if (ch === "?") source += "[^/]";
    else if (ch === "[") {
      let j = i + 1;
      let negated = false;
      if (patternSegment[j] === "!" || patternSegment[j] === "^") { negated = true; j += 1; }
      let cls = "";
      let closed = false;
      while (j < patternSegment.length) {
        const c = patternSegment[j]!;
        if (c === "]" && cls.length > 0) { closed = true; break; }
        cls += c === "\\" ? "\\\\" : c;
        j += 1;
      }
      if (!closed || cls.length === 0) source += "\\[";
      else { source += `[${negated ? "^" : ""}${cls}]`; i = j; }
    } else if (/[.+^${}()|\\]/.test(ch)) source += `\\${ch}`;
    else source += ch;
  }
  return new RegExp(`^${source}$`).test(value);
}

/**
 * Glob match shared by both tools: a pattern with no slash matches the basename at any depth,
 * otherwise `**` spans whole segments and `*`/`?`/character classes stay inside one segment.
 */
export function searchGlobMatches(pattern: string, value: string): boolean {
  const normalized = pattern.replace(/^\.\//, "").replace(/\/$/, "");
  if (!normalized.includes("/")) return granularitySegmentMatches(normalized, value.slice(value.lastIndexOf("/") + 1));
  const wanted = normalized.split("/");
  const actual = value.split("/");
  const matchFrom = (pi: number, si: number): boolean => {
    if (pi === wanted.length) return si === actual.length;
    const segment = wanted[pi]!;
    if (segment === "**") {
      for (let skip = si; skip <= actual.length; skip += 1) if (matchFrom(pi + 1, skip)) return true;
      return false;
    }
    return si < actual.length && granularitySegmentMatches(segment, actual[si]!) && matchFrom(pi + 1, si + 1);
  };
  return matchFrom(0, 0);
}

/**
 * Narrow deterministic `.gitignore` support for the bounded path walker (no matcher
 * dependency): comments/blank lines, `!` negation (last matching rule wins, deeper files
 * after shallower ones), trailing-`/` directory-only patterns, leading-`/` or mid-pattern
 * `/` anchoring, `*`/`?`/`[...]` segment globs and whole-segment `**`, all matched with the
 * same segment matcher as the include/exclude filters. A pattern that uses escapes or a
 * `**` inside a segment is reported unsupported: it never excludes a candidate, and the
 * walker names it in its footer instead of silently claiming ignore parity.
 */
export interface GitignoreRule {
  readonly base: string;
  readonly pattern: string;
  readonly negated: boolean;
  readonly dirOnly: boolean;
  readonly anchored: boolean;
}

export function parseGitignore(content: string, base: string): { rules: GitignoreRule[]; unsupported: string[] } {
  const rules: GitignoreRule[] = [];
  const unsupported: string[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    let line = rawLine.replace(/(?<!\\)[ \t]+$/, "").replace(/\\ /g, " ");
    if (line === "" || line.startsWith("#")) continue;
    let negated = false;
    if (line.startsWith("\\#") || line.startsWith("\\!")) line = line.slice(1);
    else if (line.startsWith("!")) { negated = true; line = line.slice(1); }
    const dirOnly = line.endsWith("/");
    if (dirOnly) line = line.slice(0, -1);
    const anchored = line.includes("/");
    if (line.startsWith("/")) line = line.slice(1);
    const segments = line.split("/");
    if (line === "" || line.includes("\\") || segments.some((s) => s.includes("**") && s !== "**")) {
      unsupported.push(rawLine.trim());
      continue;
    }
    rules.push({ base, pattern: line, negated, dirOnly, anchored });
  }
  return { rules, unsupported };
}

/** Last matching rule decides; a directory pattern also excludes everything beneath it. */
export function gitignoreMatches(rules: readonly GitignoreRule[], workspaceRelativePath: string, isDirectory: boolean): boolean {
  let ignored = false;
  for (const rule of rules) {
    const sub = rule.base === "" ? workspaceRelativePath : workspaceRelativePath.startsWith(`${rule.base}/`) ? workspaceRelativePath.slice(rule.base.length + 1) : undefined;
    if (sub === undefined || sub === "") continue;
    const segments = sub.split("/");
    for (let i = 1; i <= segments.length; i += 1) {
      const prefixIsDirectory = i < segments.length || isDirectory;
      if (rule.dirOnly && !prefixIsDirectory) continue;
      const prefix = segments.slice(0, i).join("/");
      // Anchored single-segment patterns match the whole prefix, not any basename.
      const matched = rule.anchored && !rule.pattern.includes("/")
        ? granularitySegmentMatches(rule.pattern, prefix)
        : searchGlobMatches(rule.pattern, rule.anchored ? prefix : segments[i - 1]!);
      if (matched) {
        ignored = !rule.negated;
        break;
      }
    }
  }
  return ignored;
}

/** True when a workspace-relative candidate path survives the include/exclude filters. */
export function pathMatchesGranularityFilters(
  workspaceRelativePath: string,
  include: readonly string[] | undefined,
  exclude: readonly string[] | undefined,
): boolean {
  if (include !== undefined && include.length > 0 && !include.some((p) => searchGlobMatches(p, workspaceRelativePath))) return false;
  if (exclude !== undefined && exclude.some((p) => searchGlobMatches(p, workspaceRelativePath))) return false;
  return true;
}

/**
 * Validates the literal directory prefix of every include/exclude pattern against the authorized
 * read roots, so a pattern naming a symlink that escapes the workspace is refused before it can
 * select or hide paths. Returns the named refusal, or `undefined`.
 */
export async function validateGranularityPathFilters(
  authorizedScope: AuthorizedScope,
  workspace: WorkspaceIdentity,
  input: Readonly<Record<string, unknown>>,
): Promise<string | undefined> {
  for (const field of ["include", "exclude"] as const) {
    const value = input[field];
    if (!Array.isArray(value)) continue;
    for (const pattern of value as string[]) {
      const globIndex = pattern.search(/[*?[]/);
      const head = globIndex === -1 ? pattern : pattern.slice(0, globIndex);
      const slash = head.lastIndexOf("/");
      const prefix = slash === -1 ? "" : head.slice(0, slash);
      if (prefix.length === 0) continue;
      const guarded = await resolveReadablePath(authorizedScope, workspace, prefix);
      if (guarded.status === "denied") {
        return `"${field}" pattern ${JSON.stringify(pattern)} is outside every authorized read root (${guarded.detail})`;
      }
    }
  }
  return undefined;
}

export interface SearchToolDetails {
  /** The route actually taken (the precedence winner), visible without telemetry: adoption is not evidence. */
  readonly mode: ConcreteSearchMode;
  /** Set only for a multi-intent query, naming every explicitly requested evidence intent. */
  readonly intents?: readonly EvidenceIntent[];
  /** Set only when a structural call fell back, naming the matching that answered instead. */
  readonly fallback?: "text" | "path";
  /**
   * Set only for a multi-operation gate-on call (T6a): one entry per `queries[]` item, in
   * order, with the lane outcome and found-vs-delivered block counts after consolidation.
   */
  readonly operations?: readonly MultiOperationDetail[];
}

/** Per-query outcome of one lane of a consolidated multi-operation call (T6a). */
export interface MultiOperationDetail {
  readonly queryId: string;
  readonly type: SearchOperationType;
  readonly mode: ConcreteSearchMode;
  readonly outcome: "found" | "empty" | "error";
  readonly found: number;
  readonly delivered: number;
  readonly isError?: boolean;
}

/** The `<tools>` prompt section is built from this snippet alone; one line, naming the jobs. */
export const SEARCH_PROMPT_SNIPPET = "Search with search: task evidence";

/** At most three bullets, each naming the tool and the form it takes. */
export const SEARCH_PROMPT_GUIDELINES: readonly string[] = [
  "search task-first: task -> evidence -> exact search call(s); same-anchor = ONE combined query; Bash stays for builds, tests, git, scripts. structural results: follow the Stop line when shown — complete-within-scope = stop; partial = named limit once, never re-grep; empty/partial is not proof of absence.",
];

/** Host text/path delegation is bounded by these limits, never by a caller-supplied knob. */
const SEARCH_TEXT_LIMIT = 100;
const SEARCH_PATH_LIMIT = 1_000;

/* -------------------------------------------------------------------------- */
/* Authorization: the same one-snapshot plan `explore` takes                   */
/* -------------------------------------------------------------------------- */

const DEFAULT_DEFAULTS = Object.freeze({ role: "default", modelProfile: "universal" } as const);

const UNRESOLVED_AUTHORIZATION: ExploreDenial = {
  code: "authorization-unknown",
  reason: "this call has no authorization; an unknown authorization is denied",
};

const FAILED_AUTHORIZATION: ExploreDenial = {
  code: "guard-failed",
  reason: "the policy guard could not resolve an authorization for this call",
};

function deniedPlan(denial: ExploreDenial): ExplorePlan {
  return { status: "denied", denial };
}

function planDefaults(value: unknown): { readonly role: string; readonly modelProfile: string } {
  const candidate = value as { role?: unknown; modelProfile?: unknown } | undefined;
  const role = candidate?.role;
  const modelProfile = candidate?.modelProfile;
  if (typeof role !== "string" || role.length === 0 || typeof modelProfile !== "string" || modelProfile.length === 0) {
    return DEFAULT_DEFAULTS;
  }
  return Object.freeze({ role, modelProfile });
}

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

/** Resolves the call's plan exactly once; a decision that cannot be read has authorized nothing. */
export function resolveSearchPlan(deps: SearchToolDeps): ExplorePlan {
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

/* -------------------------------------------------------------------------- */
/* Mode routing: the query shape decides, an explicit mode only disambiguates  */
/* -------------------------------------------------------------------------- */

// The relation cues live in the requested-evidence module now, shared with multi-intent
// detection; the patterns themselves are byte-identical to the shipped routing cues.
const GLOB_CHARS = /[*?[]/;

/** A path or glob shape, read with the retrieval pipeline's own intent resolver. */
function isPathLikeOrGlob(value: string): boolean {
  const shape = resolveIntent(value).shape;
  if (shape === "file-path" || shape === "glob") {
    return true;
  }
  return GLOB_CHARS.test(value) && !/\s/.test(value);
}

/** The route a query's shape selects. */
export function resolveAutoMode(query: string): ConcreteSearchMode {
  const intent = resolveIntent(query);
  // Quoted literal punctuation (e.g. "feature*flag") is literal text, not a glob: the intent
  // resolver already classifies a quoted shape as literal, so it wins over the path/glob check.
  // An unquoted glob still resolves to shape "glob" here and falls through to path below.
  if (intent.shape === "literal" || intent.shape === "stack-trace") {
    return "text";
  }
  if (isPathLikeOrGlob(query)) {
    return "path";
  }
  // A bare identifier is an exact definition lookup even when the name is also a routing word
  // (`flow`, `impact`, `pipeline`): relation routes need phrasing around the anchor, not the
  // anchor alone. Quoted literals and paths/globs above keep their precedence.
  if (intent.shape === "identifier" || intent.shape === "qualified-identifier") {
    return "symbol";
  }
  // A test-evidence request outranks a generic relation cue so the one retrieval call can keep
  // test candidates ahead of other context; the raw query is preserved for the intrinsic intent.
  if (asksForTests(query)) {
    return "tests";
  }
  if (intent.task === "flow" || FLOW_QUERY.test(query)) {
    return "flow";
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
  if (intent.mode === "textual") {
    return "text";
  }
  // A free-form question ("which files re-export ...?") is hybrid retrieval over the raw query,
  // not a symbol lookup: pass it through unchanged so the intent resolver decides the mode.
  return "question";
}

/** True when the value carries a glob metacharacter. */
export function hasGlobChars(value: string): boolean {
  return GLOB_CHARS.test(value);
}

/**
 * The literal term a text query searches for: matching surrounding single, double or backtick
 * quotes are stripped from a trimmed copy used only for detection; never trim an unquoted input,
 * whose surrounding spaces are part of the term. An empty inner (e.g. `""`) keeps the original
 * value, so it searches the raw two-character literal instead of matching every line.
 */
export function literalSearchTerm(value: string): string {
  const trimmed = value.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
      (trimmed.startsWith("`") && trimmed.endsWith("`")))
  ) {
    const inner = trimmed.slice(1, -1);
    return inner.length > 0 ? inner : value;
  }
  return value;
}

/**
 * Validates a path/glob query against the authorized read roots before anything is listed: no
 * `..` segment, no absolute escape, and a glob's literal directory prefix must itself resolve
 * inside the workspace, so a symlinked segment cannot smuggle the search outside the scope.
 */
export async function validateSearchPathQuery(
  authorizedScope: AuthorizedScope,
  workspace: WorkspaceIdentity,
  anchor: string,
  query: string,
): Promise<{ readonly pattern: string } | { readonly denied: string }> {
  if (query.split(/[\\/]+/).includes("..")) {
    return { denied: `path query "${query}" escapes the workspace with '..'` };
  }
  if (isAbsolute(query)) {
    const guarded = await resolveReadablePath({ ...authorizedScope, readRoots: [anchor] }, workspace, query);
    if (guarded.status === "denied") {
      return { denied: `path query "${query}" is outside the search scope (${guarded.detail})` };
    }
    // Native find interprets the pattern relative to its search root, not the workspace.
    return { pattern: relative(anchor, guarded.realPath) || "." };
  }
  const literalPrefix = query.split(/[*?[]/)[0] ?? "";
  const prefixDir = literalPrefix.slice(0, Math.max(literalPrefix.lastIndexOf("/"), literalPrefix.lastIndexOf("\\")) + 1);
  const prefixPath = prefixDir.replace(/\\/g, "/").replace(/\/$/, "");
  if (prefixPath.length > 0) {
    const guarded = await resolveReadablePath(authorizedScope, workspace, prefixPath);
    if (guarded.status === "denied") {
      return { denied: `path query "${query}" is outside every authorized read root (${guarded.detail})` };
    }
  }
  return { pattern: query };
}

/** The query text each structural mode sends through the explore intent resolver.. */
export function structuralQueryFor(mode: StructuralSearchMode, raw: string): string {
  switch (mode) {
    case "question":
    case "symbol":
    case "tests":
      return raw;
    case "callers":
      return /\b(who calls|who uses|callers of)\b/i.test(raw) ? raw : `who calls ${raw}`;
    case "impact":
      return /\b(what breaks|impact|affected)\b/i.test(raw) ? raw : `what breaks if I change ${raw}`;
    case "flow":
      return /\b(flows?|reaches?|chains?|pipeline|through)\b/i.test(raw)
        ? raw
        : `how does execution flow through ${raw}`;
    case "related": {
      const { shape } = resolveIntent(raw);
      return shape === "identifier" || shape === "qualified-identifier" ? `who calls ${raw}` : raw;
    }
  }
}

const ANCHOR_TOKEN = String.raw`[A-Za-z_$][A-Za-z0-9_$]*(?:(?:\.|::)[A-Za-z_$][A-Za-z0-9_$]*)*`;
/** Words that fill the object slot of a relation but name nothing to look up (`who calls it?`). */
const NON_ANCHOR_WORDS: ReadonlySet<string> = new Set([
  "a", "an", "the", "it", "its", "this", "that", "these", "those", "them", "they", "he", "she", "him", "her",
  "i", "we", "you", "us", "one", "someone", "something", "anyone", "anything", "all", "any", "some",
  "into", "onto", "through", "thru", "across", "via", "from", "to", "by", "for", "of", "about", "with", "without",
  "using", "use", "used", "uses", "within", "inside", "outside", "on", "in", "at", "as", "is", "are", "was", "were",
  "be", "been", "being", "do", "does", "did", "done", "can", "could", "should", "would", "may", "might", "will", "shall", "must",
  "change", "changes", "changing", "changed", "modify", "modifies", "modifying", "modified", "update", "updates",
  "updating", "updated", "rename", "renames", "renaming", "renamed", "edit", "edits", "editing", "edited", "move",
  "moves", "moving", "moved", "remove", "removes", "removing", "removed", "alter", "alters", "altering", "altered",
  "add", "adds", "adding", "added", "create", "creates", "creating", "created", "include", "includes", "including", "included",
  "function", "functions", "file", "files", "method", "methods", "caller", "callers", "call", "calls", "called", "calling",
  "who", "what", "where", "which", "how", "why", "when", "if", "and", "or", "but", "not", "no", "only", "also", "just",
  "then", "than", "more", "most", "less", "least", "directly", "indirectly", "automatically", "usually",
]);
/** Relation cues: the code anchor is the first non-prose token after the cue, never a guessed term. */
const RELATION_CUES: readonly RegExp[] = [
  /\b(?:who calls|who uses|who invokes)\b/i,
  /\bcallers?\s+of\b/i,
  /\b(?:list|find|all)\s+(?:the\s+)?callers?(?:\s+of)?\b/i,
  /\b(?:what breaks if|breaks if|impact(?:ed)?(?:\s+(?:of|by))?|affected\s+by)\b/i,
  /\b(?:how does execution flow through|execution\s+(?:flow\s+)?through|flows?\s+through|flowing\s+through|trace(?:s)?\s+through|reach(?:es)?\s+through)\b/i,
  /\b(?:related\s+(?:context\s+)?(?:to|for)|context\s+(?:of|for))\b/i,
];
// Keep paths whole (`src/session.ts`) so their segments cannot pass as a plain identifier.
const SCAN_TOKEN_PATTERN = /[A-Za-z_$][A-Za-z0-9_$]*(?:(?:::|[./])[A-Za-z0-9_$-]+)*/g;

function eligibleAnchor(token: string): boolean {
  return !NON_ANCHOR_WORDS.has(token.toLowerCase()) && !isPathTerm(token);
}

function isPathTerm(token: string): boolean {
  return resolveIntent(token).shape === "file-path";
}

/** A token shaped like code (camelCase, snake_case, digit-bearing or qualified), not prose. */
function isStrongCodeToken(token: string): boolean {
  if (isPathTerm(token)) {
    return false;
  }
  const qualified = new RegExp(`^${ANCHOR_TOKEN}$`).test(token) && /(?:\.|::)/.test(token);
  return qualified || /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(token) && (token.includes("_") || /\d/.test(token) || /[a-z][A-Z]/.test(token));
}

/**
 * The one exact term the literal fallback may grep, or `undefined` when the query names no usable
 * code anchor. A bare or qualified identifier and the explicit object of a relation question
 * (`who calls stringify?`) are anchors; a filename (`index.ts` in a generic question), ordinary
 * prose and pronouns are not, so they never become a guessed search term.
 */
function fallbackAnchorFor(value: string): string | undefined {
  const intent = resolveIntent(value);
  if (intent.shape === "identifier" || intent.shape === "qualified-identifier") {
    return intent.terms[0];
  }
  for (const cue of RELATION_CUES) {
    const match = cue.exec(value);
    if (match === null) {
      continue;
    }
    const tail = value.slice(match.index + match[0].length);
    let skippedProse = false;
    for (const token of tail.match(SCAN_TOKEN_PATTERN) ?? []) {
      if (!eligibleAnchor(token)) {
        skippedProse = true;
        continue;
      }
      // A lowercase prose-shaped word directly after the cue (`who calls stringify?`) is the
      // named object; after skipping prose or a path it must be unmistakably code-shaped.
      if (!skippedProse || isStrongCodeToken(token)) {
        return token;
      }
      skippedProse = true;
    }
  }
  return intent.terms.find((candidate) => !NON_ANCHOR_WORDS.has(candidate.toLowerCase()) && isStrongCodeToken(candidate));
}

/** True when the structural provider was not composed or could not answer this call.. */
export function structuralUnavailable(result: ExploreResult): boolean {
  const report = result.coverage.providers.find((provider) => provider.role === "structural");
  if (report === undefined) {
    return true;
  }
  return report.status === "skipped" || report.status === "unavailable" || report.status === "not-initialized" ||
    report.status === "unsupported" || report.status === "failed";
}

/* -------------------------------------------------------------------------- */
/* Result shapes                                                               */
/* -------------------------------------------------------------------------- */

interface SearchOutcome {
  readonly text: string;
  readonly details: SearchToolDetails;
  readonly isError?: boolean;
  readonly structured?: ExploreResult;
  /**
   * Typed evidence carried from the producer (T6b), never re-parsed from rendered text where
   * the producer has typed hits/candidates: the found blocks, how many of them the direct
   * text delivered, and the lane's coverage notes. Absent for structural lanes (their
   * `structured` groups are the typed evidence) and for host native routes.
   */
  readonly opsEvidence?: OpsEvidence;
}

/** One producer-typed evidence block for the canonical operations result (T6b). */
interface OpsEvidenceBlock {
  readonly path: string;
  readonly startLine?: number;
  readonly endLine?: number;
  readonly lines: readonly string[];
  readonly symbols: readonly string[];
  readonly provenance?: readonly ExploreProvenance[];
}

interface OpsEvidence {
  readonly blocks: readonly OpsEvidenceBlock[];
  /** Blocks present in the direct text (the window shown), of `blocks.length` found. */
  readonly delivered: number;
  readonly limits: readonly string[];
  readonly unresolved: readonly string[];
  readonly truncated: boolean;
}

/**
 * The one planner context a multi-operation call resolves once (T6a): authorization plan,
 * workspace, authorized roots and validated scope, shared by every lane instead of each lane
 * re-resolving them. Absent on the shipped single-query path, which resolves its own as before.
 */
interface SharedSearchContext {
  readonly plan: ExplorePlan;
  readonly workspace: WorkspaceIdentity;
  readonly authorizedScope: AuthorizedScope;
  readonly scopePath?: string;
  readonly scopeRoot?: string;
  readonly scopeIsFile: boolean;
}

export function deniedStructured(query: string, scope: string | undefined, denial: ExploreDenial, deadlineMs: number): ExploreResult {
  return {
    outcome: "denied",
    query,
    ...(scope === undefined ? {} : { scope }),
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

/** Decisive tail lines, worded exactly as the explore renderer words them. */
const STOP_DENIED_LINE = "Stop: denied \u2014 fix the denied scope above; this is not an empty result.";
const STOP_ERROR_LINE = "Stop: error \u2014 do not claim evidence from this call.";
const STOP_CANCELLED_LINE = "Stop: cancelled \u2014 retry only with a narrower or explicit request; this is not an empty result.";
const STOP_TIMEOUT_LINE = "Stop: timed out \u2014 narrow the scope or query; incomplete coverage is not proof of absence.";
const STOP_FALLBACK_LINE = "Stop: partial \u2014 fallback evidence above is lexical/path matching only; do not claim verified structural completeness from it.";

/** Appends the decisive tail line unless the text already ends with it (renderer-shaped bodies). */
function appendStop(text: string, stop: string): string {
  return text.endsWith(stop) ? text : `${text}\n${stop}`;
}

/** The structured estimate of a custom-text branch prices its exact rendered bytes. */
function pricedStructured(structured: ExploreResult, text: string): ExploreResult {
  return { ...structured, coverage: { ...structured.coverage, estimatedTokens: estimateRenderedTokens(text) } };
}

const TOKEN_BUDGET_LIMIT = /^token-budget:(\d+)(?: exceeded-by:\d+)?$/;

/**
 * Prices one structural response as the COMPLETE visible text (route header and past-end
 * notice included) and recomputes its token-budget overage from the page actually shown:
 * a full-result `token-budget:<max> exceeded-by:<n>` limit is stripped and re-derived
 * against the shown page, so a paged answer never carries stale full-result overage.
 * The Budget number inside the body prices header+body to a fixed point, and the
 * structured estimate is set to that same rendered value.
 */
function priceStructuralResponse(prefix: string, result: ExploreResult, ceilingTokens: number): { text: string; structured: ExploreResult } {
  let effectiveMax = ceilingTokens;
  for (const limit of result.coverage.limits) {
    const match = TOKEN_BUDGET_LIMIT.exec(limit);
    if (match !== null) {
      effectiveMax = Number(match[1]);
      break;
    }
  }
  let limits = result.coverage.limits.filter((limit) => !TOKEN_BUDGET_LIMIT.test(limit));
  let estimated = result.coverage.estimatedTokens;
  let text = "";
  let structured = result;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const completeness =
      result.outcome === "found" || result.outcome === "empty"
        ? limits.length === 0 && result.coverage.unresolved.length === 0 && !result.coverage.truncated
          ? ("complete-within-scope" as const)
          : ("partial" as const)
        : result.coverage.completeness;
    structured = { ...result, coverage: { ...result.coverage, limits, completeness, estimatedTokens: estimated } };
    text = prefix + formatExploreResult(structured, prefix);
    const tokens = estimateRenderedTokens(text);
    const over = tokens - effectiveMax;
    const desired = over > 0 && (result.outcome === "found" || result.outcome === "empty")
      ? `token-budget:${String(effectiveMax)} exceeded-by:${String(over)}`
      : undefined;
    const current = limits.find((limit) => TOKEN_BUDGET_LIMIT.test(limit));
    if (desired === current && tokens === estimated) {
      break;
    }
    limits = limits.filter((limit) => !TOKEN_BUDGET_LIMIT.test(limit));
    if (desired !== undefined) {
      limits = [...limits, desired];
    }
    estimated = tokens;
  }
  structured = { ...structured, coverage: { ...structured.coverage, estimatedTokens: estimateRenderedTokens(text) } };
  return { text, structured };
}

function resultText(value: { readonly content?: unknown }): string {
  const content = value.content;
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

const EMPTY_NOTE = "[search: no match within scope/coverage; empty is not proof of absence]";

/**
 * A literal query that looks like a regular expression is the common footgun (`res\\.|proto\\.`):
 * explain the missing `regex: true` on an empty result instead of leaving the model to guess why
 * literal search found nothing. The actual matching stays literal, unchanged.
 */
function regexLiteralHint(query: string, regex: boolean | undefined): string {
  if (regex === true) {
    return "";
  }
  if (!/(?:\\[.\\+*?()\[\]{}|^$]|\||\.\*|\.\+|\[[^\]]+\]|\([^)]*\))/u.test(query)) {
    return "";
  }
  return "[search hint: query looks like a regex; pass regex:true to treat it as a pattern (current match was literal)]";
}

/* -------------------------------------------------------------------------- */
/* The tool                                                                    */
/* -------------------------------------------------------------------------- */

/* -------------------------------------------------------------------------- */
/* Multi-operation consolidation (T6a, gate-on only)                          */
/* -------------------------------------------------------------------------- */

/** One lane of a multi-operation call: the shipped per-item outcome, kept intact for attribution. */
interface OperationLaneOutcome {
  readonly index: number;
  readonly queryId: string;
  readonly type: SearchOperationType;
  readonly label: string;
  readonly mode: ConcreteSearchMode;
  outcome: SearchOutcome;
}

/**
 * One consolidated evidence block: a merged line range in one file, or one path-only entry
 * (glob/directory/files_with_matches — never a fabricated line range). Ranges merge only
 * within the same path (one shared snapshot per call, so one version); distinct paths never
 * merge, even when their bytes are identical.
 */
interface ConsolidatedBlock {
  readonly path: string;
  start?: number;
  end?: number;
  readonly lines: string[];
  readonly lineSet: Set<string>;
  readonly symbols: Set<string>;
  readonly queryIds: Set<number>;
  readonly provenance: Map<string, ExploreProvenance>;
  protectedAnchor: boolean;
  readonly order: number;
}

interface LaneEvidence {
  readonly blocks: ConsolidatedBlock[];
  readonly notes: string[];
  readonly countNote?: string;
  readonly errorDetail?: string;
}

function addEvidenceLine(block: ConsolidatedBlock, line: string): void {
  if (block.lineSet.has(line)) return;
  block.lineSet.add(line);
  block.lines.push(line);
}

/**
 * Extracts one lane's evidence into shared blocks. Structural lanes contribute their typed
 * items (rendered with the shipped per-item renderer); text/path lanes contribute their
 * rendered match/path lines. Overlapping or adjacent ranges in the same path union into one
 * block carrying every contributing query id; error lanes contribute no evidence.
 */
function extractLaneEvidence(lane: OperationLaneOutcome, blocks: ConsolidatedBlock[]): LaneEvidence {
  const notes: string[] = [];
  const addBlock = (
    path: string,
    range: { readonly start: number; readonly end: number } | undefined,
    lines: readonly string[],
    symbols: readonly string[],
    protectedAnchor: boolean,
    provenance: readonly ExploreProvenance[] = [],
  ): void => {
    const mergeProvenance = (target: ConsolidatedBlock, sources: readonly ExploreProvenance[]): void => {
      for (const p of sources) target.provenance.set(`${p.provider}\u0000${p.operation}`, p);
    };
    let block: ConsolidatedBlock | undefined;
    if (range !== undefined) {
      // Union every block this range overlaps or touches: a bridging range must merge
      // the blocks it joins, not duplicate the shared lines under both.
      {
        const touched = blocks.filter((b) => b.path === path && b.start !== undefined && range.start <= (b.end ?? 0) + 1 && b.start - 1 <= range.end);
        block = touched[0];
        for (const other of touched.slice(1)) {
          for (const line of other.lines) addEvidenceLine(block!, line);
          for (const symbol of other.symbols) block!.symbols.add(symbol);
          mergeProvenance(block!, [...other.provenance.values()]);
          for (const qi of other.queryIds) block!.queryIds.add(qi);
          block!.protectedAnchor = block!.protectedAnchor || other.protectedAnchor;
          block!.start = Math.min(block!.start!, other.start!);
          block!.end = Math.max(block!.end!, other.end!);
          blocks.splice(blocks.indexOf(other), 1);
        }
      }
    } else {
      block = blocks.find((b) => b.path === path && b.start === undefined);
    }
    if (block === undefined) {
      block = {
        path,
        ...(range === undefined ? {} : { start: range.start, end: range.end }),
        lines: [], lineSet: new Set(), symbols: new Set(), queryIds: new Set(), provenance: new Map(),
        protectedAnchor: false, order: blocks.length,
      };
      blocks.push(block);
    }
    if (range !== undefined) {
      block.start = Math.min(block.start ?? range.start, range.start);
      block.end = Math.max(block.end ?? range.end, range.end);
    }
    for (const line of lines) addEvidenceLine(block, line);
    for (const symbol of symbols) block.symbols.add(symbol);
    mergeProvenance(block, provenance);
    block.queryIds.add(lane.index);
    block.protectedAnchor = block.protectedAnchor || protectedAnchor;
  };

  const outcome = lane.outcome;
  if (outcome.isError === true) {
    const detail = outcome.text.split("\n").find((line) => /^(?:Error:|Denied:)/.test(line))
      ?? outcome.text.split("\n").slice(1).find((line) => line.trim().length > 0);
    return { blocks, notes, ...(detail === undefined ? {} : { errorDetail: detail }) };
  }

  // Producer-typed evidence (T6b) wins over re-parsing rendered lines: the textual
  // provider's hits and the walker/directory candidates arrive typed, with their own
  // delivered window and coverage notes. Host native routes (no typed evidence) and any
  // lane the producer did not annotate fall through to the rendered-line extraction below.
  if (outcome.opsEvidence !== undefined) {
    const evidence = outcome.opsEvidence;
    for (const limit of evidence.limits) notes.push(limit);
    for (const unresolved of evidence.unresolved) notes.push(`unresolved: ${unresolved}`);
    for (const block of evidence.blocks) {
      addBlock(
        block.path,
        block.startLine === undefined ? undefined : { start: block.startLine, end: block.endLine ?? block.startLine },
        block.lines,
        block.symbols,
        lane.type === "symbol",
        block.provenance ?? [],
      );
    }
    return { blocks, notes };
  }

  let countNote: string | undefined;
  if (outcome.structured !== undefined) {
    const structured = outcome.structured;
    for (const limit of structured.coverage.limits) notes.push(limit);
    for (const unresolved of structured.coverage.unresolved) notes.push(`unresolved: ${unresolved}`);
    notes.push(`completeness: ${structured.coverage.completeness}`);
    for (const group of structured.groups) {
      for (const item of group.items) {
        addBlock(
          item.relativePath,
          { start: item.startLine, end: item.endLine },
          renderItemLines(group, item, new Set()),
          [item.symbol, item.relatedSymbol].filter((v): v is string => v !== undefined),
          lane.type === "symbol",
          [item.provenance],
        );
      }
    }
    return { blocks, notes };
  }

  const bodyLines = outcome.text.split("\n").slice(1);
  for (const rawLine of bodyLines) {
    const line = rawLine.replace(/\r$/, "");
    if (line === "--" || line === "") continue;
    if (line.startsWith("[search:") || line.startsWith("Stop:") || line.startsWith("[search hint:")) {
      if (!notes.includes(line)) notes.push(line);
      continue;
    }
    if (/^(?:No matches found|No files found|No entries found)/.test(line)) {
      if (!notes.includes(line)) notes.push(line);
      continue;
    }
    const countTotal = /^count: (\d+)$/.exec(line);
    if (countTotal !== null) { countNote = line; continue; }
    const perFileCount = /^(.+): (\d+)$/.exec(line);
    const ranged = /^(.+?)[:-](\d+)[:-](?: (.*))?$/.exec(line);
    if (ranged !== null && perFileCount === null) {
      const [, path, lineNo] = ranged;
      const n = Number(lineNo);
      addBlock(path!, { start: n, end: n }, [line], [], false);
      continue;
    }
    // Path-only entries (glob/directory listings, files_with_matches, per-file counts):
    // rendered as the bare path, never with an invented line range.
    addBlock(line, undefined, [], [], false);
  }
  return { blocks, notes, ...(countNote === undefined ? {} : { countNote }) };
}

const queryTag = (block: ConsolidatedBlock): string =>
  [...block.queryIds].sort((a, b) => a - b).map((i) => `Q${i + 1}`).join(",");

const blockPointer = (block: ConsolidatedBlock): string => {
  const range = block.start === undefined ? "" : `:${block.start}-${block.end}`;
  const symbols = block.symbols.size > 0 ? ` symbols: ${[...block.symbols].sort().join(", ")}` : "";
  return `${block.path}${range} [${queryTag(block)}]${symbols}`;
};

function renderConsolidatedBlock(block: ConsolidatedBlock, trimmedLines?: number): string {
  if (block.start === undefined) return block.path;
  const symbols = block.symbols.size > 0 ? ` [symbols: ${[...block.symbols].sort().join(", ")}]` : "";
  const anchor = block.protectedAnchor ? " [anchor]" : "";
  const header = `${block.path}:${block.start}-${block.end} [${queryTag(block)}]${symbols}${anchor}`;
  const shown = trimmedLines === undefined ? block.lines : block.lines.slice(0, trimmedLines);
  const lines = [header, ...shown.map((line) => `  ${line}`)];
  if (trimmedLines !== undefined && trimmedLines < block.lines.length) {
    lines.push(`  [search: elided ${block.lines.length - trimmedLines} lines in ${block.path}:${block.start}-${block.end} (symbols: ${[...block.symbols].sort().join(", ") || "none"}); budget cliff — read that range for the rest]`);
  }
  return lines.join("\n");
}

/**
 * Deterministic multi-query presentation (T6a): hybrid file/evidence grouping (blocks sorted
 * by path then range, paths without fabricated ranges listed bare), per-query status lines
 * preserving outcome/coverage/limits and found-vs-delivered counts, and a hard token envelope
 * (the shipped `maxModelTokens`) allocated by simple rules — protected symbol anchors first,
 * then a one-block floor per query, then round-robin by query order (leftover from short
 * queries redistributes to later blocks of the others in the next rounds). A block that does
 * not fit is cliffed to a named pointer; an oversized floor/anchor block is trimmed at line
 * boundaries with a gap marker naming the elided lines/symbols. Nothing disappears silently:
 * every query id is named and every undelivered block keeps its pointer.
 */
function consolidateOperationLanes(
  lanes: readonly OperationLaneOutcome[],
  envelopeTokens: number,
): {
  text: string;
  operations: MultiOperationDetail[];
  blocks: ConsolidatedBlock[];
  deliveredBlocks: Set<ConsolidatedBlock>;
  laneNotes: string[][];
  laneCountNotes: string[];
  laneErrors: string[];
} {
  const blocks: ConsolidatedBlock[] = [];
  const laneNotes: string[][] = [];
  const laneCountNotes: string[] = [];
  const laneErrors: string[] = [];
  for (const lane of lanes) {
    const evidence = extractLaneEvidence(lane, blocks);
    laneNotes.push(evidence.notes);
    laneCountNotes.push(evidence.countNote ?? "");
    laneErrors.push(evidence.errorDetail ?? "");
  }
  const foundByQuery = lanes.map((lane) => blocks.filter((b) => b.queryIds.has(lane.index)).length);
  const outcomeOf = (lane: OperationLaneOutcome, qi: number): MultiOperationDetail["outcome"] => {
    if (lane.outcome.isError === true) return "error";
    const structuredOutcome = lane.outcome.structured?.outcome;
    if (structuredOutcome === "denied" || structuredOutcome === "error" || structuredOutcome === "timeout" || structuredOutcome === "cancelled") return "error";
    return foundByQuery[qi]! > 0 || laneCountNotes[qi] !== "" ? "found" : "empty";
  };

  const header = `[search: operations queries=${lanes.length}]`;
  const statusLine = (lane: OperationLaneOutcome, qi: number, delivered: number): string => {
    const notes = laneNotes[qi] ?? [];
    const bits = [
      `Q${qi + 1} ${lane.type} ${lane.label}: outcome=${outcomeOf(lane, qi)} found=${foundByQuery[qi]} delivered=${delivered}`,
      ...(laneCountNotes[qi] === "" ? [] : [laneCountNotes[qi]!]),
      ...(laneErrors[qi] === "" ? [] : [laneErrors[qi]!]),
      ...(notes.length === 0 ? [] : [`coverage/limits: ${notes.map((n) => n.slice(0, 200)).join("; ")}`]),
    ];
    return bits.join(" ");
  };

  const delivered = new Set<ConsolidatedBlock>();
  const deliveryOrder: ConsolidatedBlock[] = [];
  const deliveredTrimmed = new Map<ConsolidatedBlock, number>();
  const cliffed = new Set<ConsolidatedBlock>();
  const pointerCost = (block: ConsolidatedBlock): number => estimateRenderedTokens(`${blockPointer(block)}\n`);
  const fullCost = (block: ConsolidatedBlock): number => estimateRenderedTokens(`${renderConsolidatedBlock(block)}\n`);

  const skeleton = [
    header,
    ...lanes.map((lane, qi) => statusLine(lane, qi, 0)),
    ...(blocks.some((b) => b.start !== undefined) ? ["Evidence:"] : []),
    ...(blocks.some((b) => b.start === undefined) ? ["Paths:"] : []),
    ...(blocks.length > 0 ? [`Elided by budget (${blocks.length}):`, ...blocks.map(blockPointer)] : []),
    `[search: budget: envelope ${envelopeTokens} estimated tokens; delivered 0 of ${blocks.length} blocks]`,
  ].join("\n");
  let remaining = Math.max(0, envelopeTokens - estimateRenderedTokens(skeleton));

  const tryDeliver = (block: ConsolidatedBlock, floor: boolean): boolean => {
    if (delivered.has(block) || cliffed.has(block)) return false;
    const gain = fullCost(block) - pointerCost(block);
    if (gain <= remaining) {
      delivered.add(block);
      deliveryOrder.push(block);
      remaining -= gain;
      return true;
    }
    if (floor || block.protectedAnchor) {
      // Trim this oversized floor/anchor block at line boundaries within what remains.
      for (let keep = block.lines.length - 1; keep >= 0; keep -= 1) {
        const cost = estimateRenderedTokens(`${renderConsolidatedBlock(block, keep)}\n`) - pointerCost(block);
        if (cost <= remaining) {
          delivered.add(block);
          deliveryOrder.push(block);
          deliveredTrimmed.set(block, keep);
          remaining -= cost;
          return true;
        }
      }
    }
    cliffed.add(block);
    return false;
  };

  // 1) Protected explicit anchors (symbol lanes), in first-seen order.
  for (const block of blocks) {
    if (block.protectedAnchor) tryDeliver(block, true);
  }
  // 2) One-block floor per query so no query silently disappears.
  lanes.forEach((lane, qi) => {
    const first = blocks.find((b) => b.queryIds.has(qi));
    if (first !== undefined) tryDeliver(first, true);
    void lane;
  });
  // 3) Round-robin remainder in query order; unspent shares flow to later queries' blocks.
  let progress = true;
  while (progress) {
    progress = false;
    for (let qi = 0; qi < lanes.length; qi += 1) {
      const next = blocks.find((b) => b.queryIds.has(qi) && !delivered.has(b) && !cliffed.has(b));
      if (next !== undefined && tryDeliver(next, false)) progress = true;
    }
  }

  const renderOrder = [...blocks].sort((a, b) => {
    if (a.path !== b.path) return a.path < b.path ? -1 : 1;
    const aStart = a.start ?? Number.POSITIVE_INFINITY;
    const bStart = b.start ?? Number.POSITIVE_INFINITY;
    return aStart - bStart || a.order - b.order;
  });
  const renderAll = (): string => {
    const byQuery = lanes.map((_, qi) => blocks.filter((b) => b.queryIds.has(qi) && delivered.has(b)).length);
    const rangedDelivered = renderOrder.filter((b) => b.start !== undefined && delivered.has(b));
    const pathDelivered = renderOrder.filter((b) => b.start === undefined && delivered.has(b));
    const elidedNow = renderOrder.filter((b) => !delivered.has(b));
    const sections: string[] = [
      header,
      ...lanes.map((lane, qi) => statusLine(lane, qi, byQuery[qi] ?? 0)),
    ];
    if (rangedDelivered.length > 0) {
      sections.push("Evidence:", ...rangedDelivered.map((b) => renderConsolidatedBlock(b, deliveredTrimmed.get(b))));
    }
    if (pathDelivered.length > 0) {
      sections.push("Paths:", ...pathDelivered.map((b) => `${b.path} [${queryTag(b)}]`));
    }
    if (elidedNow.length > 0) {
      sections.push(`Elided by budget (${elidedNow.length}):`, ...elidedNow.map(blockPointer));
    }
    sections.push(`[search: budget: envelope ${envelopeTokens} estimated tokens; delivered ${delivered.size} of ${blocks.length} blocks${elidedNow.length === 0 ? "" : "; elided blocks keep named pointers above"}]`);
    return sections.join("\n");
  };
  // Final hard-envelope pass: per-piece estimates can drift a few tokens from the whole-text
  // estimate, so cliff the lowest-priority delivered blocks (latest first, anchors last) to
  // their named pointers until the exact rendered text fits the envelope.
  let text = renderAll();
  while (estimateRenderedTokens(text) > envelopeTokens && deliveryOrder.length > 0) {
    let victimIndex = -1;
    for (let k = deliveryOrder.length - 1; k >= 0; k -= 1) {
      if (!deliveryOrder[k]!.protectedAnchor) { victimIndex = k; break; }
    }
    if (victimIndex === -1) victimIndex = deliveryOrder.length - 1;
    const [victim] = deliveryOrder.splice(victimIndex, 1);
    delivered.delete(victim!);
    deliveredTrimmed.delete(victim!);
    cliffed.add(victim!);
    text = renderAll();
  }
  const deliveredByQuery = lanes.map((_, qi) => blocks.filter((b) => b.queryIds.has(qi) && delivered.has(b)).length);
  const operations: MultiOperationDetail[] = lanes.map((lane, qi) => ({
    queryId: lane.queryId,
    type: lane.type,
    mode: lane.mode,
    outcome: outcomeOf(lane, qi),
    found: foundByQuery[qi] ?? 0,
    delivered: deliveredByQuery[qi] ?? 0,
    ...(lane.outcome.isError === true ? { isError: true } : {}),
  }));
  return { text, operations, blocks, deliveredBlocks: delivered, laneNotes, laneCountNotes, laneErrors };
}

/**
 * Builds the canonical T6b result (`search-operations.v1`) from already-extracted lane
 * outcomes: consolidated blocks (full, pre-cliff) with per-block delivered flags, per-query
 * outcome/found/delivered/coverage/message, and one overall outcome/coverage. Single-item
 * callers extract their one lane into fresh blocks and pass no delivered set (the lane's
 * own delivered window applies); multi callers pass the consolidator's blocks and delivered
 * set so the object and the hybrid text describe exactly the same evidence.
 */
function buildOperationsResult(input: {
  readonly lanes: readonly OperationLaneOutcome[];
  readonly blocks: readonly ConsolidatedBlock[];
  readonly deliveredBlocks?: ReadonlySet<ConsolidatedBlock>;
  readonly laneNotes: readonly (readonly string[])[];
  readonly laneCountNotes: readonly string[];
  readonly laneErrors: readonly string[];
  readonly scope?: string;
  readonly deadlineMs: number;
  readonly text: string;
}): SearchOperationsResult {
  const { lanes, blocks } = input;
  const attributed = (qi: number): ConsolidatedBlock[] => blocks.filter((b) => b.queryIds.has(qi));
  const laneDeliveredCount = (qi: number): number => {
    if (input.deliveredBlocks !== undefined) {
      return attributed(qi).filter((b) => input.deliveredBlocks!.has(b)).length;
    }
    const lane = lanes[qi]!;
    const found = attributed(qi).length;
    if (lane.outcome.structured !== undefined) return found;
    if (lane.outcome.opsEvidence !== undefined) return Math.min(found, lane.outcome.opsEvidence.delivered);
    return found;
  };
  const deliveredSet = new Set<ConsolidatedBlock>();
  if (input.deliveredBlocks !== undefined) {
    for (const b of input.deliveredBlocks) deliveredSet.add(b);
  } else {
    lanes.forEach((lane, qi) => {
      void lane;
      for (const b of attributed(qi).slice(0, laneDeliveredCount(qi))) deliveredSet.add(b);
    });
  }
  const laneCoverage = (qi: number): SearchOperationsCoverage => {
    const lane = lanes[qi]!;
    const structured = lane.outcome.structured;
    if (structured !== undefined) {
      return {
        completeness: structured.coverage.completeness,
        unresolved: [...structured.coverage.unresolved],
        limits: [...structured.coverage.limits],
        truncated: structured.coverage.truncated,
        estimatedTokens: structured.coverage.estimatedTokens,
      };
    }
    const notes = input.laneNotes[qi] ?? [];
    const evidence = lane.outcome.opsEvidence;
    if (evidence !== undefined) {
      const incomplete = evidence.truncated || (evidence.delivered < evidence.blocks.length) || evidence.limits.length > 0 || evidence.unresolved.length > 0;
      return {
        completeness: lane.outcome.isError === true ? "unknown" : incomplete ? "partial" : "complete-within-scope",
        unresolved: [...evidence.unresolved],
        limits: [...evidence.limits],
        truncated: evidence.truncated,
        estimatedTokens: estimateRenderedTokens(lane.outcome.text),
      };
    }
    return {
      completeness: lane.outcome.isError === true ? "unknown" : notes.length > 0 ? "partial" : "complete-within-scope",
      unresolved: notes.filter((n) => n.startsWith("unresolved: ")).map((n) => n.slice("unresolved: ".length)),
      limits: notes.filter((n) => !n.startsWith("unresolved: ") && !n.startsWith("completeness: ")),
      truncated: false,
      estimatedTokens: estimateRenderedTokens(lane.outcome.text),
    };
  };
  const queries: SearchOperationsResult["queries"] = lanes.map((lane, qi) => {
    const found = attributed(qi).length;
    const delivered = laneDeliveredCount(qi);
    const coverage = laneCoverage(qi);
    const structuredOutcome = lane.outcome.structured?.outcome;
    let outcome: SearchOperationQueryOutcome;
    if (structuredOutcome === "denied") outcome = "denied";
    else if (structuredOutcome === "timeout") outcome = "timeout";
    else if (structuredOutcome === "cancelled") outcome = "cancelled";
    else if (lane.outcome.isError === true) outcome = /^Denied:/.test((input.laneErrors[qi] ?? "")) || /^Denied:/m.test(lane.outcome.text) ? "denied" : "error";
    else if (found === 0) outcome = "empty";
    else if (delivered < found || coverage.truncated || coverage.completeness === "partial" || coverage.limits.length > 0 || coverage.unresolved.length > 0) outcome = "partial";
    else outcome = "found";
    const message = input.laneErrors[qi] !== "" && input.laneErrors[qi] !== undefined
      ? input.laneErrors[qi]
      : lane.outcome.structured?.message;
    return {
      queryId: lane.queryId,
      type: lane.type,
      mode: lane.mode as SearchOperationsResult["queries"][number]["mode"],
      label: lane.label.length > 0 ? lane.label : lane.queryId,
      outcome,
      found,
      delivered,
      ...(lane.outcome.isError === true ? { isError: true } : {}),
      ...(message === undefined || message === "" ? {} : { message }),
      coverage,
    };
  });
  const outcomes = queries.map((q) => q.outcome);
  const overall: SearchOperationsResult["outcome"] = outcomes.every((o) => o === "denied")
    ? "denied"
    : outcomes.every((o) => o === "error" || o === "cancelled" || o === "timeout" || o === "denied")
      ? "error"
      : outcomes.every((o) => o === "empty")
        ? "empty"
        : outcomes.every((o) => o === "found")
          ? "found"
          : "partial";
  const completeness: SearchOperationsResult["coverage"]["completeness"] = queries.some((q) => q.coverage.completeness === "unknown") && (overall === "error" || overall === "denied")
    ? "unknown"
    : queries.some((q) => q.coverage.completeness === "partial") || overall === "partial"
      ? "partial"
      : queries.some((q) => q.coverage.completeness === "unknown")
        ? "unknown"
        : "complete-within-scope";
  const dedupe = (values: string[]): string[] => [...new Set(values)];
  return {
    schemaVersion: SEARCH_OPERATIONS_RESULT_SCHEMA_VERSION,
    outcome: overall,
    ...(input.scope === undefined ? {} : { scope: input.scope }),
    queries,
    blocks: blocks.map((b) => ({
      path: b.path,
      ...(b.start === undefined ? {} : { range: { startLine: b.start, endLine: b.end ?? b.start } }),
      lines: [...b.lines],
      symbols: [...b.symbols].sort(),
      queryIds: [...b.queryIds].sort((a, b2) => a - b2).map((i) => `Q${i + 1}`),
      provenance: [...b.provenance.values()],
      delivered: deliveredSet.has(b),
    })),
    coverage: {
      completeness,
      unresolved: dedupe(queries.flatMap((q) => q.coverage.unresolved)),
      limits: dedupe(queries.flatMap((q) => q.coverage.limits)),
      truncated: queries.some((q) => q.coverage.truncated),
      estimatedTokens: estimateRenderedTokens(input.text),
      deadlineMs: input.deadlineMs,
    },
    ...(queries.length === 1 && queries[0]?.message !== undefined ? { message: queries[0].message } : {}),
  };
}

/**
 * Extracts one gate-on lane into fresh blocks for the canonical result (single-item path):
 * the same extraction the multi consolidator uses, without any budget cliff.
 */
function extractSingleLane(lane: OperationLaneOutcome): {
  readonly blocks: ConsolidatedBlock[];
  readonly notes: string[];
  readonly countNote: string;
  readonly errorDetail: string;
} {
  const blocks: ConsolidatedBlock[] = [];
  const evidence = extractLaneEvidence(lane, blocks);
  return { blocks, notes: evidence.notes, countNote: evidence.countNote ?? "", errorDetail: evidence.errorDetail ?? "" };
}

export function createSearchTool(
  deps: SearchToolDeps,
): ToolDefinition<typeof SearchInputSchema, SearchToolDetails> {
  const budgets = mergeBudgets(deps.budgets);

  /**
   * Records every block this result is about to show the agent in full (S9–S10): a snippet is
   * complete only when it is present, not truncated, and carries exactly the item's line count —
   * a partial snippet proves only those lines were seen, so it records nothing. A call nested
   * inside a codemode script delivers to the script, not the transcript; `ToolSessionContext`
   * exposes no marker for that today, and a `parentToolCallId` on the context is honoured if one
   * is ever added.
   */
  const recordDelivered = (
    result: ExploreResult,
    workspaceRoot: string,
    ctx: unknown,
    toolCallId: string,
    evidenceGeneration?: number,
    deliveredGeneration?: number,
  ): void => {
    const delivered = deps.delivered;
    if (delivered === undefined) {
      return;
    }
    const parent = (ctx as { parentToolCallId?: unknown } | undefined)?.parentToolCallId;
    if (typeof parent === "string" && parent.length > 0) {
      return;
    }
    if (deps.isNestedCall?.(toolCallId) === true) {
      return;
    }
    let reuseOn = false;
    try {
      reuseOn = deps.contextReuse?.() === true;
    } catch {
      reuseOn = false;
    }
    const { sessionId, branchId } = sessionIdsOf(ctx as ToolSessionContext | undefined);
    for (const group of result.groups) {
      for (const item of group.items) {
        if (item.snippet === undefined || item.snippetTruncated === true) {
          continue;
        }
        const lines = splitDeliveredLines(item.snippet);
        if (lines.length !== item.endLine - item.startLine + 1) {
          continue;
        }
        const fingerprint = fingerprintDeliveredLines(lines);
        let evidenceId: string | undefined;
        if (reuseOn && deps.evidence !== undefined) {
          evidenceId = deps.evidence.record({
            workspace: workspaceRoot,
            path: item.relativePath,
            startLine: item.startLine,
            endLine: item.endLine,
            contentHash: fingerprint,
            sourceTool: "search",
            toolCallId,
            ...(item.symbol === undefined ? {} : { symbol: item.symbol }),
            complete: true,
            freshnessClass: "verified-range",
            sessionId,
            branchId,
            observedInTranscript: true,
            ...(evidenceGeneration === undefined ? {} : { generation: evidenceGeneration }),
          });
        }
        delivered.record(workspaceRoot, item.relativePath, {
          startLine: item.startLine,
          endLine: item.endLine,
          ...(item.symbol === undefined ? {} : { symbol: item.symbol }),
          fingerprint,
          ...(evidenceId === undefined ? {} : { evidenceId }),
          // F15 guard input only: pass it when stale (the registry drops the write);
          // when still current omit it so the stored block keeps its shipped shape.
          ...(deliveredGeneration === undefined || deliveredGeneration === delivered.generation()
            ? {}
            : { generation: deliveredGeneration }),
        });
      }
    }
  };

  async function run(
    toolCallId: string,
    params: SearchInput,
    mode: ConcreteSearchMode,
    signal: AbortSignal | undefined,
    ctx: unknown,
    intents: readonly EvidenceIntent[],
    runOpts?: { readonly directoryListing?: boolean; readonly suppressStructuralFallback?: boolean; readonly symbolName?: string; readonly symbolRelations?: readonly SymbolEngineRelation[] },
    shared?: SharedSearchContext,
  ): Promise<SearchOutcome> {
    // F15: capture the generations this operation started in, before any await below;
    // a clear meanwhile advances them and the recordDelivered writes drop (late result).
    const evidenceGeneration = typeof deps.evidence?.generation === "function" ? deps.evidence.generation() : undefined;
    const deliveredGeneration = typeof deps.delivered?.generation === "function" ? deps.delivered.generation() : undefined;
    // A multi-intent query appends its canonical intents to the route header; a single-intent
    // query keeps the shipped header byte-identical.
    const header =
      intents.length > 1 ? `[search: mode=${mode} intents=${intents.join("+")}]` : `[search: mode=${mode}]`;
    const toolContext = ctx as ToolSessionContext | undefined;
    let plan: ExplorePlan;
    let workspace: WorkspaceIdentity;
    let authorizedScope: AuthorizedScope;
    let scopePath: string | undefined;
    let scopeRoot: string | undefined;
    let scopeIsFile = false;
    if (shared !== undefined) {
      // T6a multi-operation lane: the planner context was resolved once for the whole call.
      plan = shared.plan;
      workspace = shared.workspace;
      authorizedScope = shared.authorizedScope;
      scopePath = shared.scopePath;
      scopeRoot = shared.scopeRoot;
      scopeIsFile = shared.scopeIsFile;
    } else {
    // The authorization snapshot is taken exactly once, before the workspace and before every
    // provider or host tool, so a session change during the call cannot widen what it uses.
    plan = resolveSearchPlan(deps);
    if (plan.status === "denied" || !plan.tools.includes(SEARCH_TOOL_NAME)) {
      const denial = plan.status === "denied" ? plan.denial : {
        code: "tool-inactive",
        reason: "search is not active in the host's tool selection",
      };
      const structured = deniedStructured(params.query, params.scope, denial, budgets.deadlineMs);
      const priced = priceStructuralResponse(`${header}\n`, structured, budgets.maxModelTokens);
      return {
        text: priced.text,
        details: { mode },
        isError: true,
        structured: priced.structured,
      };
    }
    const cwd = toolContext?.cwd;
    if (cwd === undefined || cwd.length === 0) {
      return {
        text: appendStop(`${header}\nError: the host did not provide a working directory`, STOP_ERROR_LINE),
        details: { mode },
        isError: true,
      };
    }
    const workdir = params.workdir;
    const searchDirectory = workdir === undefined ? cwd : isAbsolute(workdir) ? workdir : resolve(cwd, workdir);
    const resolveTarget = workdir === undefined
      ? deps.resolveWorkspace
      : (deps.resolveWorkspaceFresh ?? deps.resolveWorkspace);
    const resolution = await resolveTarget(searchDirectory);
    if (resolution.status !== "resolved") {
      return {
        text: appendStop(`${header}\nError: the workspace of ${workdir ?? cwd} cannot be resolved (${resolution.reason}): ${resolution.detail}`, STOP_ERROR_LINE),
        details: { mode },
        isError: true,
      };
    }
    workspace = resolution.workspace;
    authorizedScope = {
      readRoots: [workspace.root],
      allowedTools: [...plan.tools],
      policyVersion: `search:${SEARCH_TOOL_NAME}`,
    };

    // A caller scope is validated against the canonical read roots — `..`, absolute escapes and
    // symlink escapes are refused — and only its workspace-relative form is ever handed on.
    if (params.scope !== undefined) {
      const guarded = await resolveReadablePath(authorizedScope, workspace, params.scope);
      if (guarded.status === "denied") {
        const denial: ExploreDenial = {
          code: guarded.reason,
          reason: `scope "${params.scope}" is not readable (${guarded.detail})`,
        };
        const structured = deniedStructured(params.query, params.scope, denial, budgets.deadlineMs);
        const priced = priceStructuralResponse(`${header}\n`, structured, budgets.maxModelTokens);
        return {
          text: priced.text,
          details: { mode },
          isError: true,
          structured: priced.structured,
        };
      }
      scopePath = guarded.relativePath === "" ? undefined : guarded.relativePath;
      scopeRoot = guarded.realPath;
    }
    scopeIsFile =
      scopeRoot !== undefined && (await stat(scopeRoot).catch(() => undefined))?.isFile() === true;
    }

    if (plan.status === "denied") {
      // Unreachable: a shared context is only built from an authorized plan, and the
      // per-call branch above returns on denial before reaching here.
      return {
        text: appendStop(`${header}\nDenied: ${plan.denial.reason}`, STOP_DENIED_LINE),
        details: { mode },
        isError: true,
      };
    }

    // Include/exclude patterns are validated against the authorized roots before anything runs:
    // a pattern whose literal prefix escapes (including through a symlink) is refused by name.
    // Structural refusals already happened in `execute`, so only text/path reach this point.
    if (presentGranularityFields(params).length > 0) {
      const filterError = await validateGranularityPathFilters(authorizedScope, workspace, params);
      if (filterError !== undefined) {
        return {
          text: appendStop(`${header}\nDenied: ${filterError}`, STOP_DENIED_LINE),
          details: { mode },
          isError: true,
        };
      }
    }

    const hostCtx = { ...(ctx as Record<string, unknown>), cwd: workspace.root };

    // Host text/path results are relative to their search root, so the validated scope is
    // stated in the route line wherever one was given.
    const scopedHeader =
      scopePath === undefined ? header : header.replace(/\]$/, ` scope=${scopePath}]`);

    const literalTerm = literalSearchTerm;

    const hostText = async (pattern: string): Promise<string> => {
      const definition = createGrepToolDefinition(workspace.root);
      const result = await definition.execute(
        toolCallId,
        {
          pattern,
          literal: true,
          limit: SEARCH_TEXT_LIMIT,
          // Pi interprets a leading @ on relative tool paths. Pass the validated real path.
          ...(scopeRoot === undefined ? {} : { path: scopeRoot }),
        },
        signal,
        undefined,
        hostCtx as never,
      );
      return resultText(result);
    };

    const hostFind = async (pattern: string): Promise<string> => {
      const definition = createFindToolDefinition(workspace.root);
      const result = await definition.execute(
        toolCallId,
        {
          pattern,
          limit: SEARCH_PATH_LIMIT,
          ...(scopeRoot === undefined ? {} : { path: scopeRoot }),
        },
        signal,
        undefined,
        hostCtx as never,
      );
      return resultText(result);
    };

    const hostList = async (path: string): Promise<string> => {
      const definition = createLsToolDefinition(workspace.root);
      const result = await definition.execute(
        toolCallId,
        { path, limit: SEARCH_PATH_LIMIT },
        signal,
        undefined,
        hostCtx as never,
      );
      return resultText(result);
    };

    const deniedPath = (reason: string): SearchOutcome => ({
      text: appendStop(`${header}\nDenied: ${reason}`, STOP_DENIED_LINE),
      details: { mode: "path" },
      isError: true,
    });

    /** A path query may not escape; the shared validator states the same refusals for both tools. */
    const validatePathQuery = (query: string) =>
      validateSearchPathQuery(authorizedScope, workspace, scopeRoot ?? workspace.root, query);

    const noteIfEmpty = (text: string): string => /^(?:no matches|no files)/i.test(text) ? `\n${EMPTY_NOTE}` : "";
    // Paginated fallback bodies decide emptiness from the parsed outcome (`empty`): a valid
    // row must never trip the omitted-route prefix check (e.g. a scope literally named
    // `no files here` restores a row starting with `no files`). With options omitted the
    // paginator leaves `empty` undefined and the legacy prefix note stays byte-identical.
    const fallbackNote = (paged: { readonly body: string; readonly empty?: boolean }): string =>
      paged.empty === undefined ? noteIfEmpty(paged.body) : paged.empty ? `\n${EMPTY_NOTE}` : "";

    /**
     * Generic `limit`/`offset` pagination for a structural fallback body (T3): the host body is
     * parsed structurally — grep match lines (`path:line:text`), context lines
     * (`path-line-text`), `--` group separators and the host's own bracketed limit/truncation
     * notices — never by a leading-character guess, so a bracket-leading filename such as
     * `[entry].ts` is an entry, not a footer. Scoped rows regain their workspace prefix (the
     * host answered relative to the scope root). A capped/truncated host body proves no exact
     * total: an offset beyond the delivered entries surfaces the host cap footer plus an
     * unresolved notice instead of a false past-end claim. With no pagination option present
     * the body is returned byte-identical.
     */
    const paginateFallbackBody = (
      body: string,
      unit: "matches" | "files",
    ): { readonly body: string; readonly pastEndTotal?: number; readonly empty?: boolean } => {
      if (params.limit === undefined && params.offset === undefined) return { body };
      // Empty host responses are standalone whole-body notices only ("No matches found" /
      // "No files found matching pattern"): a body that parses as a match row — including
      // one whose filename merely starts with "no matches", such as `no matches.ts:1: …` —
      // is never an empty response. The whole-body equality makes a parsed row impossible.
      const trimmedBody = body.trim();
      if (trimmedBody === "" || /^(?:No matches found|No files found matching pattern)$/i.test(trimmedBody)) {
        return offset > 0 ? { body, pastEndTotal: 0 } : { body, empty: true };
      }
      // Genuine host cap/truncation notices are a single bracketed line whose segments are
      // the host's own notice forms (grep: "<n> matches limit reached. Use limit=<2n> for
      // more, or refine pattern", "<size> limit reached", "Some lines truncated to <n>
      // chars. Use read tool to see full lines"; find: "<n> results limit reached…"),
      // joined with ". ". Anchored to those exact segment forms — never a substring search:
      // a match row such as `[entry].ts:1: refreshSession [limit reached]` is a row (it is
      // parsed as one below, before any notice check), not a footer.
      const hostNoticeSegment =
        String.raw`\d+ (?:matches|results) limit reached(?:\. Use limit=\d+ for more, or refine pattern)?|\d+(?:\.\d+)?\s?(?:KB|MB|B) limit reached|Some lines truncated to \d+ chars\. Use read tool to see full lines`;
      const hostNoticePattern = new RegExp(
        `^\\[(?:${hostNoticeSegment})(?:\\. (?:${hostNoticeSegment}))*\\]$`,
      );
      const isHostNotice = (line: string): boolean => hostNoticePattern.test(line);
      const isCapNotice = (line: string): boolean =>
        isHostNotice(line) &&
        /\d+ (?:matches|results) limit reached|\d+(?:\.\d+)?\s?(?:KB|MB|B) limit reached/.test(line);
      const basename = (p: string): string => p.slice(p.lastIndexOf("/") + 1);
      const scopedPathOf = (p: string): string => {
        if (scopePath === undefined) return p;
        if (scopeIsFile) {
          // Host grep on a single file reports just its basename; that file is the scope.
          if (p === basename(scopePath) || p === "" || p === "." || p === scopePath) return scopePath;
          return `${scopePath}/${p}`;
        }
        // Directory scope: host rows are relative to the scope root, so the workspace
        // prefix is restored unconditionally — never guessed from the string, since a
        // scope-relative path may itself start with the scope's spelling (a nested
        // `packages/repeat/...` under scope `packages/repeat`) and must not collapse
        // onto the unrelated workspace sibling of that name.
        if (p === "" || p === ".") return scopePath;
        return `${scopePath}/${p}`;
      };
      interface FallbackGroup { readonly lines: string[]; readonly sortPath: string; readonly sortLine: number }
      const footers: string[] = [];
      let capped = false;
      let sawSeparator = false;
      const groups: FallbackGroup[] = [];
      if (unit === "matches") {
        // Host rows are `${path}:${line}: ${text}` (match) / `${path}-${line}- ${text}`
        // (context): the real delimiter is `:<digits>: ` / `-<digits>- ` (space or end
        // after the closing separator), never a bare `:<digits>:` inside the path, so a
        // timestamped filename such as `2026-12-20T10:30:00Z.txt` keeps its embedded
        // colons. The format stays ambiguous when the path itself — or the matched
        // text — contains a `:<digits>: ` run, so every candidate delimiter is verified
        // against the scope root and the earliest candidate naming a real file wins;
        // with no verified candidate the earliest anchored delimiter is the
        // deterministic fallback (match before context, as before). The sort key is
        // captured here at parse time, never re-parsed from the rendered line.
        interface RowCandidate { readonly path: string; readonly line: number; readonly text: string; readonly isMatch: boolean; readonly index: number }
        const hostBase = scopeIsFile && scopeRoot !== undefined ? dirname(scopeRoot) : (scopeRoot ?? workspace.root);
        const hostFileExists = (p: string): boolean => {
          if (p.length === 0 || p.split("/").includes("..")) return false;
          try { return statSync(join(hostBase, p)).isFile(); } catch { return false; }
        };
        const parseHostRow = (line: string): RowCandidate | undefined => {
          const candidates: RowCandidate[] = [];
          for (const [pattern, isMatch] of [[/:(\d+):(?: |$)/g, true], [/-\(\d+\)-(?: |$)/g, false]] as const) {
            for (const m of line.matchAll(pattern)) {
              candidates.push({ path: line.slice(0, m.index), line: Number(m[1]), text: line.slice(m.index + m[0].length), isMatch, index: m.index });
            }
          }
          if (candidates.length === 0) return undefined;
          candidates.sort((a, b) => a.index - b.index);
          return candidates.find((c) => hostFileExists(c.path))
            ?? candidates.find((c) => c.isMatch)
            ?? candidates[0];
        };
        let current: FallbackGroup | undefined;
        let leadContext: string[] = [];
        for (const line of body.split("\n")) {
          if (line === "") continue;
          if (line === "--") {
            sawSeparator = true;
            if (current !== undefined) { groups.push(current); current = undefined; }
            leadContext = [];
            continue;
          }
          // Rows parse before any notice classification: a structurally valid
          // match/context row is an entry even when its text or filename looks
          // like a host notice (e.g. `[entry].ts:1: refreshSession [limit reached]`).
          const parsed = parseHostRow(line);
          if (parsed === undefined) {
            if (isHostNotice(line)) { footers.push(line); capped = capped || isCapNotice(line); continue; }
            // Unrecognised host line: keep it with the group it trails rather than counting it.
            if (current !== undefined) current.lines.push(line); else leadContext.push(line);
            continue;
          }
          const scoped = scopedPathOf(parsed.path);
          const sep = parsed.isMatch ? ":" : "-";
          const rendered = `${scoped}${sep}${String(parsed.line)}${sep} ${parsed.text}`;
          if (parsed.isMatch) {
            if (current !== undefined) groups.push(current);
            current = { lines: [...leadContext, rendered], sortPath: scoped, sortLine: parsed.line };
            leadContext = [];
          } else if (current !== undefined) {
            current.lines.push(rendered);
          } else {
            leadContext.push(rendered);
          }
        }
        if (current !== undefined) groups.push(current);
        else if (leadContext.length > 0 && groups.length === 0) groups.push({ lines: leadContext, sortPath: leadContext[0] ?? "", sortLine: 0 });
      } else {
        for (const line of body.split("\n")) {
          if (line === "") continue;
          if (isHostNotice(line)) { footers.push(line); capped = capped || isCapNotice(line); continue; }
          const scoped = scopedPathOf(line);
          groups.push({ lines: [scoped], sortPath: scoped, sortLine: 0 });
        }
      }
      // Host multi-file order varies between invocations (parallel traversal), so pages
      // sliced in host order can repeat or skip rows across calls. Sort the structurally
      // parsed entries by workspace-relative path, then line (stable within a file),
      // keeping each match's context lines attached to its group. The sort is stable, so
      // equal keys keep host order. A capped body sorts only what was delivered; the
      // capped handling below still refuses an exact past-end total for it.
      groups.sort((a, b) => {
        if (a.sortPath !== b.sortPath) return a.sortPath < b.sortPath ? -1 : 1;
        return a.sortLine - b.sortLine;
      });
      const total = groups.length;
      if (offset > 0 && offset >= total) {
        if (capped) {
          return {
            body: [
              ...footers,
              `[search: offset=${String(offset)} lies beyond the ${String(total)} ${unit} delivered by the capped host fallback; the exact total is unresolved]`,
            ].join("\n"),
            empty: false,
          };
        }
        return { body, pastEndTotal: total };
      }
      const windowed = groups.slice(offset, params.limit === undefined ? undefined : offset + params.limit);
      const omitted = total - offset - windowed.length;
      const windowedLines: string[] = [];
      windowed.forEach((group, i) => {
        if (i > 0 && sawSeparator) windowedLines.push("--");
        windowedLines.push(...group.lines);
      });
      const extraFooters: string[] = [];
      if (params.limit !== undefined && omitted > 0) {
        extraFooters.push(
          capped
            ? `[search: limit=${String(params.limit)} reached; more ${unit} omitted (host fallback capped)]`
            : `[search: limit=${String(params.limit)} reached; ${String(omitted)} more ${unit} omitted]`,
        );
      }
      return { body: [...windowedLines, ...footers, ...extraFooters].join("\n"), empty: total === 0 && footers.length === 0 };
    };

    const hasGranularity = presentGranularityFields(params).length > 0;
    const outputMode = (params.output_mode ?? "content") as "content" | "files_with_matches" | "count";
    const offset = params.offset ?? 0;
    const truncateLineForDisplay = (line: string): string => {
      const clean = line.replace(/\r$/, "");
      return clean.length > 500 ? `${clean.slice(0, 500)}\u2026` : clean;
    };

    /**
     * The granularity text route: the composed textual provider answers with typed
     * evidence — host grep display text is never parsed. Regex,
     * case and the match bound go to the provider natively; include/exclude filter its
     * verified hits by workspace-relative path; context lines are read back through the
     * scope guard. A missing/unavailable provider is a named error, never empty proof;
     * omitting every option keeps the host literal route above/below.
     */
    const providerTextOutcome = async (): Promise<SearchOutcome> => {
      const textual = plan.providers.textual;
      const unavailable = (detail: string): SearchOutcome => ({
        text: appendStop(`${scopedHeader} literal\nError: textual provider unavailable (${detail}); retry without text options to use the host literal search`, STOP_ERROR_LINE),
        details: { mode },
        isError: true,
      });
      if (textual === undefined) return unavailable("no textual provider is composed");
      const pattern = literalTerm(params.query);
      if (params.regex === true) {
        try { new RegExp(pattern); } catch (error) {
          return {
            text: appendStop(`${scopedHeader} literal\nError: regex ${JSON.stringify(pattern)} is invalid: ${error instanceof Error ? error.message : String(error)}`, STOP_ERROR_LINE),
            details: { mode },
            isError: true,
          };
        }
      }
      const { sessionId, branchId } = sessionIdsOf(toolContext);
      const controller = new AbortController();
      const abort = (): void => controller.abort();
      if (signal?.aborted === true) controller.abort();
      else signal?.addEventListener("abort", abort, { once: true });
      try {
        const requestContext: RequestContext = {
          workspace, sessionId, branchId, callId: toolCallId,
          role: plan.defaults.role, modelProfile: plan.defaults.modelProfile,
          authorizedScope, deadlineMs: budgets.deadlineMs, signal: controller.signal,
        };
        const limit = params.limit ?? SEARCH_TEXT_LIMIT;
        const outcome = await textual.search(requestContext, {
          pattern,
          mode: params.regex === true ? "regex" : "literal",
          ...(params.ignoreCase === true ? { caseSensitive: false } : {}),
          maxMatches: offset + limit,
          ...(scopePath === undefined ? {} : { paths: [scopePath] }),
        });
        if (controller.signal.aborted) {
          return { text: appendStop(`${scopedHeader} literal\nError: textual search cancelled`, STOP_CANCELLED_LINE), details: { mode }, isError: true };
        }
        const emptyBody = outputMode === "count" ? "count: 0" : "No matches found";
        const pastEndOutcome = (total: number, unit: string): SearchOutcome => ({
          text: `${scopedHeader} literal\n[search: offset=${String(offset)} is past the end (${String(total)} ${unit}); no entries at this offset]`,
          details: { mode },
        });
        const emptyOutcome = (footer: string): SearchOutcome => ({
          text: `${scopedHeader} literal\n${emptyBody}${footer}\n${regexLiteralHint(params.query, params.regex) === "" ? "" : `${regexLiteralHint(params.query, params.regex)}\n`}${EMPTY_NOTE}`,
          details: { mode },
        });
        switch (outcome.status) {
          case "ok":
          case "partial":
          case "stale": {
            interface Hit { readonly path: string; readonly line: number; readonly preview: string; readonly provenance: ExploreProvenance }
            const withEvidence = (outcome: SearchOutcome, evidence: OpsEvidence): SearchOutcome => ({ ...outcome, opsEvidence: evidence });
            const emptyEvidence = (limits: readonly string[] = []): OpsEvidence => ({ blocks: [], delivered: 0, limits: [...limits], unresolved: [], truncated: false });
            const seen = new Set<string>();
            const hits: Hit[] = [];
            for (const item of outcome.value.items) {
              const ref = item.refs[0];
              if (ref === undefined) continue;
              const key = `${ref.relativePath}:${String(ref.startLine)}`;
              if (seen.has(key)) continue;
              seen.add(key);
              if (!pathMatchesGranularityFilters(ref.relativePath, params.include, params.exclude)) continue;
              hits.push({ path: ref.relativePath, line: ref.startLine, preview: item.kind === "text-match" ? item.preview : "", provenance: { provider: item.provenance.provider, operation: item.provenance.operation } });
            }
            hits.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
            const providerFooter = outcome.value.limits.length > 0 ? [`[search: ${outcome.value.limits.join("; ")}]`] : [];
            const makeFooter = (omitted: number): string => {
              const footers = [...providerFooter];
              if (omitted > 0) footers.push(`[search: limit=${String(limit)} reached; ${String(omitted)} more matches omitted]`);
              return footers.length > 0 ? `\n${footers.join("\n")}` : "";
            };
            if (outputMode === "files_with_matches") {
              const files = [...new Set(hits.map((h) => h.path))];
              const fileBlocks: OpsEvidenceBlock[] = files.map((path) => ({ path, lines: [], symbols: [], provenance: [hits.find((h) => h.path === path)!.provenance] }));
              if (offset > 0 && offset >= files.length) return withEvidence(pastEndOutcome(files.length, files.length === 1 ? "file" : "files"), { blocks: fileBlocks, delivered: 0, limits: [...outcome.value.limits], unresolved: [], truncated: false });
              if (files.length === 0) return withEvidence(emptyOutcome(makeFooter(0)), emptyEvidence(outcome.value.limits));
              const windowFiles = files.slice(offset, offset + limit);
              return withEvidence({ text: `${scopedHeader} literal\n${windowFiles.join("\n")}${makeFooter(Math.max(0, files.length - offset - windowFiles.length))}`, details: { mode } }, { blocks: fileBlocks, delivered: windowFiles.length, limits: [...outcome.value.limits], unresolved: [], truncated: files.length > offset + windowFiles.length });
            }
            if (outputMode === "count") {
              const counts = new Map<string, number>();
              for (const hit of hits) counts.set(hit.path, (counts.get(hit.path) ?? 0) + 1);
              const entries = [...counts.entries()].sort(([a], [b]) => (a < b ? -1 : 1));
              const entryBlocks: OpsEvidenceBlock[] = entries.map(([path]) => ({ path, lines: [], symbols: [], provenance: [hits.find((h) => h.path === path)!.provenance] }));
              if (offset > 0 && offset >= entries.length) return withEvidence(pastEndOutcome(entries.length, entries.length === 1 ? "file" : "files"), { blocks: entryBlocks, delivered: 0, limits: [...outcome.value.limits], unresolved: [], truncated: false });
              if (entries.length === 0) return withEvidence(emptyOutcome(makeFooter(0)), emptyEvidence(outcome.value.limits));
              const windowEntries = entries.slice(offset, offset + limit);
              const body = windowEntries.map(([p, n]) => `${p}: ${String(n)}`).join("\n");
              return withEvidence({ text: `${scopedHeader} literal\n${body}${makeFooter(Math.max(0, entries.length - offset - windowEntries.length))}`, details: { mode } }, { blocks: entryBlocks, delivered: windowEntries.length, limits: [...outcome.value.limits], unresolved: [], truncated: entries.length > offset + windowEntries.length });
            }
            const hitBlocks: OpsEvidenceBlock[] = hits.map((h) => ({ path: h.path, startLine: h.line, endLine: h.line, lines: [`${h.path}:${String(h.line)}: ${truncateLineForDisplay(h.preview)}`], symbols: [], provenance: [h.provenance] }));
            if (offset > 0 && offset >= hits.length) return withEvidence(pastEndOutcome(hits.length, hits.length === 1 ? "match" : "matches"), { blocks: hitBlocks, delivered: 0, limits: [...outcome.value.limits], unresolved: [], truncated: false });
            if (hits.length === 0) return withEvidence(emptyOutcome(makeFooter(0)), emptyEvidence(outcome.value.limits));
            const capped = hits.slice(offset, offset + limit);
            const footer = makeFooter(Math.max(0, hits.length - offset - capped.length));
            const contextLines = params.context ?? 0;
            if (contextLines === 0) {
              const body = capped.map((h) => `${h.path}:${String(h.line)}: ${truncateLineForDisplay(h.preview)}`).join("\n");
              return withEvidence({ text: `${scopedHeader} literal\n${body}${footer}`, details: { mode } }, { blocks: hitBlocks, delivered: capped.length, limits: [...outcome.value.limits], unresolved: [], truncated: hits.length > offset + capped.length });
            }
            const byPath = new Map<string, Hit[]>();
            for (const hit of capped) {
              const group = byPath.get(hit.path) ?? [];
              group.push(hit);
              byPath.set(hit.path, group);
            }
            const rendered: string[] = [];
            for (const [path, group] of [...byPath.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
              const guarded = await resolveReadablePath(authorizedScope, workspace, path);
              const raw = guarded.status === "allowed" ? await readFile(guarded.realPath, "utf8").catch(() => undefined) : undefined;
              if (raw === undefined) {
                for (const hit of group) rendered.push(`${hit.path}:${String(hit.line)}: ${truncateLineForDisplay(hit.preview)}`);
                continue;
              }
              const lines = raw.split("\n");
              const matchLines = new Set(group.map((h) => h.line));
              const shown = new Set<number>();
              for (const hit of group) {
                for (let n = Math.max(1, hit.line - contextLines); n <= Math.min(lines.length, hit.line + contextLines); n += 1) {
                  if (shown.has(n)) continue;
                  shown.add(n);
                  const text = truncateLineForDisplay(lines[n - 1] ?? "");
                  rendered.push(matchLines.has(n) ? `${path}:${String(n)}: ${text}` : `${path}-${String(n)}- ${text}`);
                }
              }
            }
            rendered.sort((a, b) => a.localeCompare(b));
            // Re-sort rendered lines by (path, numeric line) for stable grouped output.
            const parsed = rendered.map((line) => {
              const m = /^(.+?)[:\-](\d+)[:\-](?: |$)/.exec(line);
              return { line, path: m?.[1] ?? line, n: m === null ? 0 : Number(m[2]) };
            });
            parsed.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.n - b.n));
            return { text: `${scopedHeader} literal\n${parsed.map((p) => p.line).join("\n")}${footer}`, details: { mode } };
          }
          case "no-matches":
            return offset > 0 ? pastEndOutcome(0, "matches") : emptyOutcome("");
          case "denied":
            return { text: appendStop(`${scopedHeader} literal\nDenied: textual provider refused this search (${outcome.detail})`, STOP_DENIED_LINE), details: { mode }, isError: true };
          case "timeout":
            return { text: appendStop(`${scopedHeader} literal\nError: textual search timed out after ${String(outcome.deadlineMs)} ms`, STOP_TIMEOUT_LINE), details: { mode }, isError: true };
          case "cancelled":
            return { text: appendStop(`${scopedHeader} literal\nError: textual search cancelled`, STOP_CANCELLED_LINE), details: { mode }, isError: true };
          case "unsupported":
            return unavailable(`unsupported capability ${outcome.capability}: ${outcome.detail}`);
          case "backend-failure":
            return unavailable(`${outcome.reason}: ${outcome.detail}`);
        }
      } finally {
        signal?.removeEventListener("abort", abort);
      }
    };

    /**
     * The granularity path route: a bounded typed walk of the validated anchor (symlinks and
     * `.git`/`node_modules` never descended), never host find/ls display text. Candidates are
     * workspace-relative file paths (plain directory: its immediate entries), filtered by
     * include/exclude on their workspace-relative spelling, sorted, deduped and capped.
     */
    const walkerPathOutcome = async (patternIn: string): Promise<SearchOutcome> => {
      const anchor = scopeRoot ?? workspace.root;
      const cap = params.limit ?? SEARCH_PATH_LIMIT;
      const emptyOutcome = (footer: string): SearchOutcome => ({
        text: `${scopedHeader}\n${outputMode === "count" ? "count: 0" : "No matches found"}${footer}\n${regexLiteralHint(params.query, params.regex) === "" ? "" : `${regexLiteralHint(params.query, params.regex)}\n`}${EMPTY_NOTE}`,
        details: { mode },
      });
      interface Candidate { readonly abs: string; readonly display: string }
      const ignoreUnsupported: string[] = [];
      const loadGitignore = async (absDir: string): Promise<GitignoreRule[]> => {
        const content = await readFile(join(absDir, ".gitignore"), "utf8").catch(() => undefined);
        if (content === undefined) return [];
        const base = relative(workspace.root, absDir).split("\\").join("/");
        const parsed = parseGitignore(content, base === "." ? "" : base);
        ignoreUnsupported.push(...parsed.unsupported);
        return parsed.rules;
      };
      // Rules from the workspace root down to the anchor, shallow first (deeper wins).
      const anchorRules = async (end: string = anchor): Promise<GitignoreRule[]> => {
        const rel = relative(workspace.root, end).split("\\").join("/");
        if (rel.startsWith("../") || rel === "..") return loadGitignore(end);
        const rules: GitignoreRule[] = [];
        let dir = workspace.root;
        rules.push(...await loadGitignore(dir));
        if (rel !== "" && rel !== ".") {
          for (const segment of rel.split("/")) {
            dir = join(dir, segment);
            rules.push(...await loadGitignore(dir));
          }
        }
        return rules;
      };
      const wsRel = (abs: string): string => relative(workspace.root, abs).split("\\").join("/");
      const finish = (candidates: Candidate[], walkTruncated: boolean): SearchOutcome => {
        const seen = new Set<string>();
        const unique: Candidate[] = [];
        for (const c of candidates) {
          if (seen.has(c.display)) continue;
          seen.add(c.display);
          unique.push(c);
        }
        unique.sort((a, b) => (a.display < b.display ? -1 : a.display > b.display ? 1 : 0));
        const filtered = unique.filter((c) => pathMatchesGranularityFilters(relative(workspace.root, c.abs).split("\\").join("/"), params.include, params.exclude));
        if (offset > 0 && offset >= filtered.length) {
          return { text: `${scopedHeader}\n[search: offset=${String(offset)} is past the end (${String(filtered.length)} ${filtered.length === 1 ? "file" : "files"}); no entries at this offset]`, details: { mode } };
        }
        const windowed = filtered.slice(offset, offset + cap);
        const footers: string[] = [];
        if (filtered.length > offset + windowed.length) footers.push(`[search: limit=${String(cap)} reached; ${String(filtered.length - offset - windowed.length)} more paths omitted]`);
        if (walkTruncated) footers.push("[search: path walk limit reached]");
        if (ignoreUnsupported.length > 0) footers.push(`[search: unsupported .gitignore pattern(s) not applied: ${[...new Set(ignoreUnsupported)].join(", ")}]`);
        const footer = footers.length > 0 ? `\n${footers.join("\n")}` : "";
        const evidence = (deliveredCount: number): OpsEvidence => ({
          blocks: filtered.map((c) => ({ path: c.display, lines: [], symbols: [] })),
          delivered: deliveredCount,
          limits: [...footers],
          unresolved: walkTruncated ? [`path walk limit reached after ${String(filtered.length)} candidates; exact total unresolved`] : [],
          truncated: walkTruncated || filtered.length > offset + windowed.length,
        });
        if (windowed.length === 0) return { ...emptyOutcome(footer), opsEvidence: evidence(0) };
        if (outputMode === "count") return { text: `${scopedHeader}\ncount: ${String(filtered.length)}${footer}`, details: { mode }, opsEvidence: evidence(windowed.length) };
        return { text: `${scopedHeader}\n${windowed.map((c) => c.display).join("\n")}${footer}`, details: { mode }, opsEvidence: evidence(windowed.length) };
      };
      const toCandidate = (abs: string): Candidate => ({ abs, display: relative(workspace.root, abs).split("\\").join("/") });
      if (!GLOB_CHARS.test(patternIn)) {
        const target = patternIn === "." ? anchor : join(anchor, patternIn);
        const workspaceRelative = relative(workspace.root, target).split("\\").join("/");
        const guarded = await resolveReadablePath({ ...authorizedScope, readRoots: [anchor] }, workspace, workspaceRelative === "" ? "." : workspaceRelative);
        if (guarded.status === "denied") return deniedPath(`path query "${params.query}" is not readable (${guarded.detail})`);
        const info = await lstat(target).catch(() => undefined);
        if (info === undefined || info.isSymbolicLink()) return finish([], false);
        if (info.isFile()) return finish([toCandidate(target)], false);
        if (!info.isDirectory()) return finish([], false);
        const entries = await readdir(target, { withFileTypes: true }).catch(() => undefined);
        if (entries === undefined) return finish([], false);
        entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        const rules = await anchorRules(target);
        const listed = entries.filter((e) => !e.isSymbolicLink() && e.name !== ".git" && e.name !== "node_modules"
          && !gitignoreMatches(rules, wsRel(join(target, e.name)), e.isDirectory()));
        return finish(listed.map((e) => toCandidate(join(target, e.name))), false);
      }
      const matches: Candidate[] = [];
      let scanned = 0;
      let walkTruncated = false;
      const pending: Array<{ abs: string; rules: GitignoreRule[] }> = [{ abs: anchor, rules: await anchorRules() }];
      while (pending.length > 0) {
        const { abs: current, rules } = pending.shift()!;
        const entries = await readdir(current, { withFileTypes: true }).catch(() => undefined);
        if (entries === undefined) continue;
        entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        for (const entry of entries) {
          scanned += 1;
          if (scanned > 10_000) { walkTruncated = true; pending.length = 0; break; }
          if (entry.isSymbolicLink()) continue;
          const abs = join(current, entry.name);
          if (entry.isDirectory()) {
            if (entry.name === ".git" || entry.name === "node_modules") continue;
            if (gitignoreMatches(rules, wsRel(abs), true)) continue;
            pending.push({ abs, rules: [...rules, ...await loadGitignore(abs)] });
            continue;
          }
          if (!entry.isFile()) continue;
          if (gitignoreMatches(rules, wsRel(abs), false)) continue;
          const anchorRelative = relative(anchor, abs).split("\\").join("/");
          if (searchGlobMatches(patternIn, anchorRelative)) matches.push({ abs, display: wsRel(abs) });
        }
      }
      return finish(matches, walkTruncated);
    };

    /**
     * The gate-on `directory` operation: immediate, non-recursive entries of the validated
     * target (scope/cwd by default), dotfiles included (the walk-excluded names aside),
     * symlinks never followed or listed, include/exclude applied on workspace-relative
     * paths, directories marked with a trailing `/`. No provider is consulted.
     */
    const directoryOutcome = async (patternIn: string): Promise<SearchOutcome> => {
      const anchor = scopeRoot ?? workspace.root;
      const cap = params.limit ?? SEARCH_PATH_LIMIT;
      const target = patternIn === "." || patternIn === "" ? anchor : join(anchor, patternIn);
      const workspaceRelative = relative(workspace.root, target).split("\\").join("/");
      const guarded = await resolveReadablePath({ ...authorizedScope, readRoots: [anchor] }, workspace, workspaceRelative === "" ? "." : workspaceRelative);
      if (guarded.status === "denied") return deniedPath(`path query "${params.query}" is not readable (${guarded.detail})`);
      const render = (abs: string, isDir: boolean): string => {
        const rel = relative(workspace.root, abs).split("\\").join("/");
        return isDir ? `${rel}/` : rel;
      };
      const finishEntries = (entries: Array<{ readonly abs: string; readonly isDir: boolean }>): SearchOutcome => {
        const filtered = entries
          .filter((e) => pathMatchesGranularityFilters(relative(workspace.root, e.abs).split("\\").join("/"), params.include, params.exclude))
          .sort((a, b) => (render(a.abs, a.isDir) < render(b.abs, b.isDir) ? -1 : 1));
        if (offset > 0 && offset >= filtered.length) {
          return { text: `${scopedHeader}\n[search: offset=${String(offset)} is past the end (${String(filtered.length)} ${filtered.length === 1 ? "entry" : "entries"}); no entries at this offset]`, details: { mode } };
        }
        const windowed = filtered.slice(offset, offset + cap);
        const footer = filtered.length > offset + windowed.length ? `\n[search: limit=${String(cap)} reached; ${String(filtered.length - offset - windowed.length)} more entries omitted]` : "";
        const evidence = (deliveredCount: number): OpsEvidence => ({
          blocks: filtered.map((e) => ({ path: render(e.abs, e.isDir), lines: [], symbols: [] })),
          delivered: deliveredCount,
          limits: footer === "" ? [] : [footer.slice(1)],
          unresolved: [],
          truncated: filtered.length > offset + windowed.length,
        });
        if (windowed.length === 0) return { text: `${scopedHeader}\nNo entries found${footer}\n${EMPTY_NOTE}`, details: { mode }, opsEvidence: evidence(0) };
        return { text: `${scopedHeader}\n${windowed.map((e) => render(e.abs, e.isDir)).join("\n")}${footer}`, details: { mode }, opsEvidence: evidence(windowed.length) };
      };
      const info = await lstat(guarded.realPath).catch(() => undefined);
      if (info === undefined || info.isSymbolicLink()) return finishEntries([]);
      if (info.isFile()) return finishEntries([{ abs: guarded.realPath, isDir: false }]);
      if (!info.isDirectory()) return finishEntries([]);
      const entries = await readdir(guarded.realPath, { withFileTypes: true }).catch(() => undefined);
      if (entries === undefined) return finishEntries([]);
      const listed = entries
        .filter((e) => !e.isSymbolicLink() && e.name !== ".git" && e.name !== "node_modules")
        .map((e) => ({ abs: join(guarded.realPath, e.name), isDir: e.isDirectory() }));
      return finishEntries(listed);
    };

    if (mode === "text") {
      if (hasGranularity) return providerTextOutcome();
      const text = await hostText(literalTerm(params.query));
      const emptyHint = /^(?:no matches|no files)/i.test(text) ? regexLiteralHint(params.query, params.regex) : "";
      // Host grep exposes display lines only; parse its match rows (the same anchored
      // `path:line:` rows the fallback paginator verifies) into typed blocks for T6b.
      const hostBlocks: OpsEvidenceBlock[] = [];
      for (const line of text.split("\n")) {
        const clean = line.replace(/\r$/, "");
        const ranged = /^(.+?)[:-](\d+)[:-](?: (.*))?$/.exec(clean);
        if (ranged !== null) hostBlocks.push({ path: ranged[1]!, startLine: Number(ranged[2]), endLine: Number(ranged[2]), lines: [clean], symbols: [] });
      }
      return {
        text: `${scopedHeader} literal\n${text}${noteIfEmpty(text)}${emptyHint === "" ? "" : `\n${emptyHint}`}`,
        details: { mode },
        opsEvidence: { blocks: hostBlocks, delivered: hostBlocks.length, limits: [], unresolved: [], truncated: false },
      };
    }

    if (mode === "path") {
      const checked = await validatePathQuery(params.query);
      if ("denied" in checked) {
        return deniedPath(checked.denied);
      }
      if (runOpts?.directoryListing === true) return directoryOutcome(checked.pattern);
      if (hasGranularity) return walkerPathOutcome(checked.pattern);
      let text: string;
      if (!GLOB_CHARS.test(checked.pattern) && scopePath === undefined) {
        // A plain path names one place: a directory is listed, a file is found by its path.
        const guarded = await resolveReadablePath(authorizedScope, workspace, checked.pattern);
        if (guarded.status === "denied") {
          return deniedPath(`path query "${params.query}" is not readable (${guarded.detail})`);
        }
        const info = await stat(guarded.realPath).catch(() => undefined);
        text =
          info?.isDirectory() === true
            ? await hostList(guarded.realPath)
            : await hostFind(checked.pattern);
      } else {
        text = await hostFind(checked.pattern);
      }
      const hostPathBlocks: OpsEvidenceBlock[] = text.split("\n")
        .map((line) => line.replace(/\r$/, "").trim())
        .filter((line) => line !== "" && !line.startsWith("[") && !/^(?:no files|no matches)/i.test(line))
        .map((path) => ({ path, lines: [], symbols: [] }));
      return {
        text: `${scopedHeader}\n${text}${noteIfEmpty(text)}`,
        details: { mode },
        opsEvidence: { blocks: hostPathBlocks, delivered: hostPathBlocks.length, limits: [], unresolved: [], truncated: false },
      };
    }

    // Structural modes: the explore pipeline under this call's one authorization snapshot.
    const { sessionId, branchId } = sessionIdsOf(toolContext);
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
      role: plan.defaults.role,
      modelProfile: plan.defaults.modelProfile,
      authorizedScope,
      deadlineMs: budgets.deadlineMs,
      signal: controller.signal,
    };
    // Search publishes no content selector of its own; while knowledge retrieval is on it uses
    // the composition's default, exactly as an omitted `explore` selector does.
    const content: ExploreContent | undefined =
      deps.knowledgeRetrieval === true ? deps.defaultContent : undefined;
    const retrieveDeps = {
      ...plan.providers,
      budgets,
      // Slice 1 planner gate, inherited from the shared explore deps and set at registration
      // by the composition; absent/false keeps the shipped search budgets and expansion.
      ...(deps.plannerBudgets === true ? { plannerBudgets: true } : {}),
      ...(deps.now === undefined ? {} : { now: deps.now }),
    };
    try {
      // T32: a typed symbol lane delegates to the shared symbol service (same authorization
      // snapshot, scope, signal/deadline and session/worktree in `requestContext`); the
      // service returns the engine result itself, so pricing/rendering/delivery below are
      // byte-identical. Query-first structural routes keep the shipped call.
      const result = runOpts?.symbolName !== undefined
        ? (await retrieveSymbolFacts(
            {
              identifier: runOpts.symbolName,
              relations: runOpts.symbolRelations,
              ...(scopePath === undefined ? {} : { scope: scopePath }),
              ...(content === undefined ? {} : { content }),
              ...(params.context === undefined || params.context === 0 ? {} : { contextLines: params.context }),
              ctx: requestContext,
            },
            retrieveDeps,
          )).engineResult
        : await retrieveExploration(
            {
              query: structuralQueryFor(mode, params.query),
              ...(scopePath === undefined ? {} : { scope: scopePath }),
              ...(content === undefined ? {} : { content }),
              // Requested evidence is detected from the raw query, so the precedence-winning
              // route's transformed query cannot lose the other explicit asks.
              ...(intents.length > 1 ? { requestedEvidence: intents } : {}),
              // Dual-purpose context: on a structural route it expands non-primary excerpts;
              // omitted/0 passes nothing, so the shipped shaping is unchanged.
              ...(params.context === undefined || params.context === 0 ? {} : { context: params.context }),
              ctx: requestContext,
            },
            retrieveDeps,
          );

      if (result.outcome === "denied") {
        const priced = priceStructuralResponse(`${header}\n`, result, budgets.maxModelTokens);
        return {
          text: priced.text,
          details: { mode },
          isError: true,
          structured: priced.structured,
        };
      }
      if (
        runOpts?.suppressStructuralFallback !== true &&
        !controller.signal.aborted && result.outcome !== "timeout" && result.outcome !== "cancelled" &&
        result.groups.length === 0 && structuralUnavailable(result)
      ) {
        const term = fallbackAnchorFor(params.query);
        if (isPathLikeOrGlob(params.query)) {
          const checked = await validatePathQuery(params.query);
          if (!("denied" in checked)) {
            const text = await hostFind(checked.pattern);
            const paged = paginateFallbackBody(text, "files");
            if (paged.pastEndTotal !== undefined) {
              const text = appendStop(
                `${scopedHeader} fallback=path\n` +
                `[search: structural retrieval unavailable; fell back to path matching for "${params.query}"]\n` +
                `[search: offset=${String(offset)} is past the end (${String(paged.pastEndTotal)} ${paged.pastEndTotal === 1 ? "file" : "files"}); no entries at this offset]`,
                STOP_FALLBACK_LINE,
              );
              return { text, details: { mode, fallback: "path" }, structured: pricedStructured(result, text) };
            }
            const fallbackText = appendStop(
              `${scopedHeader} fallback=path\n` +
              `[search: structural retrieval unavailable; fell back to path matching for "${params.query}"]\n${paged.body}${fallbackNote(paged)}`,
              STOP_FALLBACK_LINE,
            );
            return { text: fallbackText, details: { mode, fallback: "path" }, structured: pricedStructured(result, fallbackText) };
          }
          return deniedPath(checked.denied);
        }
        if (term === undefined) {
          // No usable code anchor: say so and name the next action instead of grepping a
          // filename or the whole sentence and presenting generic hits as an answer.
          const text = appendStop(
            `${scopedHeader}\n` +
            `[search: structural retrieval unavailable; lexical-only fallback not run because the query names no usable code anchor]\n` +
            `No literal text search was run for "${params.query}". Search an exact identifier (for example "refreshSession") for lexical matches, or list a bounded glob (for example "src/**/*.ts") and read only the necessary ranges.`,
            STOP_FALLBACK_LINE,
          );
          return { text, details: { mode }, structured: pricedStructured(result, text) };
        }
        const text = await hostText(term);
        const paged = paginateFallbackBody(text, "matches");
        if (paged.pastEndTotal !== undefined) {
          const text = appendStop(
            `${scopedHeader} fallback=text\n` +
            `[search: structural retrieval unavailable; fell back to literal text search for "${term}" (lexical-only; not verified structural evidence)]\n` +
            `[search: offset=${String(offset)} is past the end (${String(paged.pastEndTotal)} ${paged.pastEndTotal === 1 ? "match" : "matches"}); no entries at this offset]`,
            STOP_FALLBACK_LINE,
          );
          return { text, details: { mode, fallback: "text" }, structured: pricedStructured(result, text) };
        }
        const fallbackText = appendStop(
          `${scopedHeader} fallback=text\n` +
          `[search: structural retrieval unavailable; fell back to literal text search for "${term}" (lexical-only; not verified structural evidence)]\n${paged.body}${fallbackNote(paged)}`,
          STOP_FALLBACK_LINE,
        );
        return { text: fallbackText, details: { mode, fallback: "text" }, structured: pricedStructured(result, fallbackText) };
      }
      // Generic pagination (T3): slice the presentation-ordered groups/items; coverage stays
      // attached, so a paginated structural answer never loses its completeness statement.
      let shown = result;
      let pastEndNotice: string | undefined;
      if (params.limit !== undefined || params.offset !== undefined) {
        const totalEntries = result.groups.reduce((n, group) => n + group.items.length, 0);
        const endExclusive = params.limit === undefined ? Number.POSITIVE_INFINITY : offset + params.limit;
        let index = 0;
        const groups = result.groups.map((group) => {
          const items = group.items.filter(() => {
            const at = index;
            index += 1;
            return at >= offset && at < endExclusive;
          });
          return { ...group, items };
        });
        const shownCount = groups.reduce((n, group) => n + group.items.length, 0);
        const omitted = Math.max(0, totalEntries - offset - shownCount);
        if (offset > 0 && offset >= totalEntries) {
          pastEndNotice = `[search: offset=${String(offset)} is past the end (${String(totalEntries)} ${totalEntries === 1 ? "entry" : "entries"}); no entries at this offset]`;
        }
        // An offset page never claims complete-within-scope: leading entries were skipped
        // (or the offset is past the end), so the page is partial behind a named limit.
        const paginationLimits: string[] = [];
        if (offset > 0 && offset >= totalEntries) {
          paginationLimits.push(`search-pagination:offset-past-end offset=${String(offset)} is past the end (${String(totalEntries)} ${totalEntries === 1 ? "entry" : "entries"})`);
        } else if (offset > 0) {
          paginationLimits.push(`search-pagination:offset-skipped offset=${String(offset)} skipped ${String(offset)} leading entries`);
        }
        if (omitted > 0) {
          paginationLimits.push(`search-pagination: ${String(omitted)} entries omitted (offset=${String(offset)}, limit=${String(params.limit ?? "all")})`);
        }
        shown = {
          ...result,
          groups,
          coverage: {
            ...result.coverage,
            truncated: result.coverage.truncated || omitted > 0,
            limits: [...new Set([...result.coverage.limits, ...paginationLimits])],
            ...(omitted > 0 || offset > 0 ? { completeness: "partial" as const } : {}),
          },
        };
      }
      recordDelivered(shown, workspace.root, ctx, toolCallId, evidenceGeneration, deliveredGeneration);
      // Price the COMPLETE visible response (route header and past-end notice included) and
      // recompute any token-budget overage from this shown page only.
      const priced = priceStructuralResponse(
        pastEndNotice === undefined ? `${header}\n` : `${header}\n${pastEndNotice}\n`,
        shown,
        budgets.maxModelTokens,
      );
      return {
        text: priced.text,
        details: { mode },
        ...(result.outcome === "error" ? { isError: true } : {}),
        structured: priced.structured,
      };
    } finally {
      signal?.removeEventListener("abort", abort);
    }
  }

  const operationsOn = deps.searchOperations === true;

  /**
   * Resolves the one planner context a multi-operation call shares (T6a): the authorization
   * snapshot, workspace and validated scope, exactly as `run` resolves them per single call —
   * but once for the whole call, before any lane reaches a provider. A failure here denies or
   * errors every lane by name and reaches no provider.
   */
  async function resolveSharedContext(
    input: { readonly scope?: string; readonly workdir?: string },
    ctx: unknown,
  ): Promise<{ readonly status: "ok"; readonly shared: SharedSearchContext } | { readonly status: "failed"; readonly kind: "denied" | "error"; readonly detail: string }> {
    const plan = resolveSearchPlan(deps);
    if (plan.status === "denied" || !plan.tools.includes(SEARCH_TOOL_NAME)) {
      const denial = plan.status === "denied" ? plan.denial : {
        code: "tool-inactive",
        reason: "search is not active in the host's tool selection",
      };
      return { status: "failed", kind: "denied", detail: `Denied: ${denial.reason}` };
    }
    const toolContext = ctx as ToolSessionContext | undefined;
    const cwd = toolContext?.cwd;
    if (cwd === undefined || cwd.length === 0) {
      return { status: "failed", kind: "error", detail: "Error: the host did not provide a working directory" };
    }
    const workdir = input.workdir;
    const searchDirectory = workdir === undefined ? cwd : isAbsolute(workdir) ? workdir : resolve(cwd, workdir);
    const resolveTarget = workdir === undefined
      ? deps.resolveWorkspace
      : (deps.resolveWorkspaceFresh ?? deps.resolveWorkspace);
    const resolution = await resolveTarget(searchDirectory);
    if (resolution.status !== "resolved") {
      return { status: "failed", kind: "error", detail: `Error: the workspace of ${workdir ?? cwd} cannot be resolved (${resolution.reason}): ${resolution.detail}` };
    }
    const workspace = resolution.workspace;
    const authorizedScope: AuthorizedScope = {
      readRoots: [workspace.root],
      allowedTools: [...plan.tools],
      policyVersion: `search:${SEARCH_TOOL_NAME}`,
    };
    let scopePath: string | undefined;
    let scopeRoot: string | undefined;
    if (input.scope !== undefined) {
      const guarded = await resolveReadablePath(authorizedScope, workspace, input.scope);
      if (guarded.status === "denied") {
        return { status: "failed", kind: "denied", detail: `Denied: scope "${input.scope}" is not readable (${guarded.detail})` };
      }
      scopePath = guarded.relativePath === "" ? undefined : guarded.relativePath;
      scopeRoot = guarded.realPath;
    }
    const scopeIsFile = scopeRoot !== undefined && (await stat(scopeRoot).catch(() => undefined))?.isFile() === true;
    return {
      status: "ok",
      shared: {
        plan, workspace, authorizedScope, scopeIsFile,
        ...(scopePath === undefined ? {} : { scopePath }),
        ...(scopeRoot === undefined ? {} : { scopeRoot }),
      },
    };
  }

  /**
   * Gate-on execution: validate first (no authorization/workspace/provider is consulted for a
   * refused input), then translate the single typed operation onto the shipped routes with a
   * forced mode — text never degrades to structural auto-routing, glob/directory take the
   * path route, and symbol takes the structural pipeline with fallback suppressed.
   */
  async function executeOperations(
    toolCallId: string,
    rawParams: unknown,
    signal: AbortSignal | undefined,
    ctx: unknown,
  ): Promise<{ content: Array<{ type: "text"; text: string }>; details: SearchToolDetails; structuredContent?: SearchOperationsResult; isError?: boolean }> {
    const toolContext = ctx as ToolSessionContext | undefined;
    const rawItem = isRecord(rawParams) && Array.isArray(rawParams["queries"]) ? rawParams["queries"][0] : undefined;
    const rawType = isRecord(rawItem) ? rawItem["type"] : undefined;
    const fallbackMode: ConcreteSearchMode =
      rawType === "text" ? "text" : rawType === "glob" || rawType === "directory" ? "path" : "symbol";
    const errorResult = (text: string, mode: ConcreteSearchMode) => ({
      content: [{ type: "text" as const, text }],
      details: { mode },
      isError: true,
    });
    const validationError = validateSearchOperationsInput(rawParams);
    if (validationError !== undefined) {
      return errorResult(`[search: mode=${fallbackMode}]\nError: ${validationError}\n${STOP_ERROR_LINE}`, fallbackMode);
    }
    const input = rawParams as { queries: Array<Record<string, unknown>>; scope?: string; workdir?: string };
    const item = input.queries[0]!;
    const shared = {
      ...(input.scope === undefined ? {} : { scope: input.scope }),
      ...(input.workdir === undefined ? {} : { workdir: input.workdir }),
    };
    const laneSpec = (laneItem: Record<string, unknown>): {
      readonly params: SearchInput;
      readonly mode: ConcreteSearchMode;
      readonly intents: readonly EvidenceIntent[];
      readonly runOpts?: { readonly directoryListing?: boolean; readonly suppressStructuralFallback?: boolean };
    } => {
      const pick = <K extends string>(keys: readonly K[]): Partial<Record<K, unknown>> => {
        const out: Partial<Record<K, unknown>> = {};
        for (const key of keys) if (laneItem[key] !== undefined) out[key] = laneItem[key];
        return out;
      };
      const laneType = laneItem["type"] as SearchOperationType;
      let params: SearchInput;
      let mode: ConcreteSearchMode;
      let intents: readonly EvidenceIntent[] = [];
      let runOpts: { readonly directoryListing?: boolean; readonly suppressStructuralFallback?: boolean; readonly symbolName?: string; readonly symbolRelations?: readonly SymbolEngineRelation[] } | undefined;
      if (laneType === "text") {
        mode = "text";
        params = { query: laneItem["pattern"] as string, ...shared, ...pick(["regex", "ignoreCase", "context", "limit", "offset", "output_mode", "include", "exclude"] as const) } as SearchInput;
      } else if (laneType === "glob") {
        mode = "path";
        params = { query: laneItem["pattern"] as string, ...shared, ...pick(["include", "exclude", "limit", "offset"] as const) } as SearchInput;
      } else if (laneType === "directory") {
        mode = "path";
        params = { query: (laneItem["path"] as string | undefined) ?? ".", ...shared, ...pick(["include", "exclude", "limit", "offset"] as const) } as SearchInput;
        runOpts = { directoryListing: true };
      } else {
        const relations = ((laneItem["relations"] as string[] | undefined) ?? []) as SearchSymbolRelation[];
        const name = laneItem["name"] as string;
        // T32: the shared symbol service owns the relation→route translation (mode, intents,
        // query phrasing) once; this lane only forwards name + relations (see `run`).
        const plan = planSymbolQuery(name, relations);
        intents = plan.intents as EvidenceIntent[];
        mode = plan.mode;
        // A tests relation must carry the same tests-demand semantics as the query-first
        // "which tests cover X?" question: a bare-name query is a structural definition
        // lookup, so the pipeline skips textual search once the definition answers and
        // the only reachable test evidence is the test file's import line. Phrasing the
        // ask (as callers/impact already do via `structuralQueryFor`) reaches the calls
        // inside test blocks; multiple relations still travel as `intents` above.
        params = { query: relations.includes("tests") ? plan.query : name, ...shared } as SearchInput;
        runOpts = { suppressStructuralFallback: true, symbolName: name, symbolRelations: plan.engineRelations };
      }
      return { params, mode, intents, ...(runOpts === undefined ? {} : { runOpts }) };
    };
    const laneLabel = (laneItem: Record<string, unknown>): string => {
      const laneType = laneItem["type"] as SearchOperationType;
      if (laneType === "symbol") {
        const relations = laneItem["relations"] as string[] | undefined;
        const name = JSON.stringify(laneItem["name"] as string);
        return relations === undefined ? name : `${name} relations:${relations.join("+")}`;
      }
      if (laneType === "directory") return JSON.stringify((laneItem["path"] as string | undefined) ?? ".");
      return JSON.stringify(laneItem["pattern"] as string);
    };
    const withIntentsFor = (details: SearchToolDetails, laneIntents: readonly EvidenceIntent[]): SearchToolDetails =>
      laneIntents.length > 1 ? { ...details, intents: laneIntents } : details;

    /**
     * The canonical T6b object for one lane (T6b): the direct text/details above stay
     * byte-identical; `structuredContent` now matches the gate-on declared outputSchema on
     * every route, errors included (a fulfilled object in Code Mode, `isError` kept
     * direct). Pre-routing validation above remains text-only by deliberate exception.
     */
    const canonicalSingle = (outcome: SearchOutcome, mode: ConcreteSearchMode, type: SearchOperationType, label: string): SearchOperationsResult => {
      const lane: OperationLaneOutcome = { index: 0, queryId: "Q1", type, label, mode, outcome };
      const extracted = extractSingleLane(lane);
      return buildOperationsResult({
        lanes: [lane],
        blocks: extracted.blocks,
        laneNotes: [extracted.notes],
        laneCountNotes: [extracted.countNote],
        laneErrors: [extracted.errorDetail],
        ...(input.scope === undefined ? {} : { scope: input.scope }),
        deadlineMs: budgets.deadlineMs,
        text: outcome.text,
      });
    };
    if (input.queries.length === 1) {
      const { params, mode, intents, runOpts } = laneSpec(item);
      const itemType = item["type"] as SearchOperationType;
      try {
        const outcome = await run(toolCallId, params, mode, signal ?? toolContext?.signal, ctx, intents, runOpts);
        return {
          content: [{ type: "text", text: outcome.text }],
          details: withIntentsFor(outcome.details, intents),
          structuredContent: canonicalSingle(outcome, mode, itemType, laneLabel(item)),
          ...(outcome.isError === true ? { isError: true } : {}),
        };
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        const header = intents.length > 1 ? `[search: mode=${mode} intents=${intents.join("+")}]` : `[search: mode=${mode}]`;
        const outcome: SearchOutcome = { text: `${header}\nError: ${detail}\n${STOP_ERROR_LINE}`, details: { mode }, isError: true };
        return {
          content: [{ type: "text", text: outcome.text }],
          details: withIntentsFor(outcome.details, intents),
          structuredContent: canonicalSingle(outcome, mode, itemType, laneLabel(item)),
          isError: true,
        };
      }
    }

    // T6a multi-operation call: one shared planner context, lanes executed against it with
    // isolated per-query outcomes, then one consolidated deterministic presentation.
    const sharedContext = await resolveSharedContext(input, ctx);
    if (sharedContext.status === "failed") {
      const stop = sharedContext.kind === "denied" ? STOP_DENIED_LINE : STOP_ERROR_LINE;
      const lines = [
        `[search: operations queries=${input.queries.length}]`,
        ...input.queries.map((laneItem, index) =>
          `Q${index + 1} ${laneItem["type"] as string} ${laneLabel(laneItem)}: outcome=error found=0 delivered=0 ${sharedContext.detail}`),
        appendStop("", stop),
      ];
      const failLanes: OperationLaneOutcome[] = input.queries.map((laneItem, index) => {
        const spec = laneSpec(laneItem);
        return {
          index,
          queryId: `Q${index + 1}`,
          type: laneItem["type"] as SearchOperationType,
          label: laneLabel(laneItem),
          mode: spec.mode,
          outcome: { text: `[search: mode=${spec.mode}]\n${sharedContext.detail}\n${stop}`, details: { mode: spec.mode }, isError: true } as SearchOutcome,
        };
      });
      const failText = lines.filter((line) => line !== "").join("\n");
      return {
        content: [{ type: "text", text: failText }],
        structuredContent: buildOperationsResult({
          lanes: failLanes,
          blocks: [],
          laneNotes: failLanes.map(() => []),
          laneCountNotes: failLanes.map(() => ""),
          laneErrors: failLanes.map(() => sharedContext.detail),
          ...(input.scope === undefined ? {} : { scope: input.scope }),
          deadlineMs: budgets.deadlineMs,
          text: failText,
        }),
        details: {
          mode: laneSpec(input.queries[0]!).mode,
          operations: input.queries.map((laneItem, index) => ({
            queryId: `Q${index + 1}`,
            type: laneItem["type"] as SearchOperationType,
            mode: laneSpec(laneItem).mode,
            outcome: "error" as const,
            found: 0,
            delivered: 0,
            isError: true,
          })),
        },
        isError: true,
      };
    }
    const lanes: OperationLaneOutcome[] = await Promise.all(input.queries.map(async (laneItem, index) => {
      const spec = laneSpec(laneItem);
      let outcome: SearchOutcome;
      try {
        outcome = await run(toolCallId, spec.params, spec.mode, signal ?? toolContext?.signal, ctx, spec.intents, spec.runOpts, sharedContext.shared);
        outcome = { ...outcome, details: withIntentsFor(outcome.details, spec.intents) };
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        const header = spec.intents.length > 1 ? `[search: mode=${spec.mode} intents=${spec.intents.join("+")}]` : `[search: mode=${spec.mode}]`;
        outcome = {
          text: `${header}\nError: ${detail}\n${STOP_ERROR_LINE}`,
          details: withIntentsFor({ mode: spec.mode }, spec.intents),
          isError: true,
        };
      }
      return {
        index,
        queryId: `Q${index + 1}`,
        type: laneItem["type"] as SearchOperationType,
        label: laneLabel(laneItem),
        mode: spec.mode,
        outcome,
      };
    }));
    const consolidated = consolidateOperationLanes(lanes, budgets.maxModelTokens);
    return {
      content: [{ type: "text", text: consolidated.text }],
      structuredContent: buildOperationsResult({
        lanes,
        blocks: consolidated.blocks,
        deliveredBlocks: consolidated.deliveredBlocks,
        laneNotes: consolidated.laneNotes,
        laneCountNotes: consolidated.laneCountNotes,
        laneErrors: consolidated.laneErrors,
        ...(input.scope === undefined ? {} : { scope: input.scope }),
        deadlineMs: budgets.deadlineMs,
        text: consolidated.text,
      }),
      details: { mode: lanes[0]!.mode, operations: consolidated.operations },
      ...(lanes.every((lane) => lane.outcome.isError === true) ? { isError: true } : {}),
    };

  }


  return {
    name: SEARCH_TOOL_NAME,
    label: SEARCH_TOOL_LABEL,
    description: operationsOn ? SEARCH_OPERATIONS_TOOL_DESCRIPTION : SEARCH_TOOL_DESCRIPTION,
    promptSnippet: SEARCH_PROMPT_SNIPPET,
    promptGuidelines: operationsOn ? [...SEARCH_OPERATIONS_PROMPT_GUIDELINES] : [...SEARCH_PROMPT_GUIDELINES],
    parameters: (operationsOn ? SearchOperationsInputSchema : SearchInputSchema) as typeof SearchInputSchema,
    // Gate-on declares the canonical operations schema (T6b); gate-off/query-first keeps
    // ExploreResultSchema byte-identical. The host renders either declaration for scripts
    // and passes `structuredContent` through untouched (T2 audit).
    outputSchema: operationsOn ? SearchOperationsResultSchema : ExploreResultSchema,
    async execute(toolCallId, params, signal, _onUpdate, ctx) {
      if (operationsOn) return executeOperations(toolCallId, params, signal, ctx);
      const toolContext = ctx as ToolSessionContext | undefined;
      const mode: ConcreteSearchMode =
        params.query === undefined || params.query.trim().length === 0
          ? "symbol"
          : resolveAutoMode(params.query);
      if (params.query === undefined || params.query.trim().length === 0) {
        return {
          content: [{ type: "text", text: `[search: mode=${mode}]\nError: "query" is required\n${STOP_ERROR_LINE}` }],
          details: { mode },
          isError: true,
        };
      }
      const granularityError = validateSearchGranularity(params as Record<string, unknown>);
      if (granularityError !== undefined) {
        return {
          content: [{ type: "text", text: `[search: mode=${mode}]\nError: ${granularityError}\n${STOP_ERROR_LINE}` }],
          details: { mode },
          isError: true,
        };
      }
      // T3 precedence: explicit text controls reroute to text; limit/offset never reroute.
      const effectiveMode = resolveEffectiveSearchMode(mode, params as Record<string, unknown>);
      const refusal = granularityRefusalForMode(effectiveMode, params as Record<string, unknown>);
      if (refusal !== undefined) {
        return {
          content: [{ type: "text", text: `[search: mode=${effectiveMode}]\nError: ${refusal}\n${STOP_ERROR_LINE}` }],
          details: { mode: effectiveMode },
          isError: true,
        };
      }
      const detectedIntents = detectEvidenceIntents(params.query, resolveIntent(params.query));
      const intents = effectiveMode !== mode ? [] : detectedIntents;
      const withIntents = (details: SearchToolDetails): SearchToolDetails =>
        intents.length > 1 ? { ...details, intents } : details;
      try {
        const outcome = await run(
          toolCallId, params, effectiveMode, signal ?? toolContext?.signal, ctx, intents,
        );
        return {
          content: [{ type: "text", text: outcome.text }],
          details: withIntents(outcome.details),
          ...(outcome.structured === undefined ? {} : { structuredContent: outcome.structured }),
          ...(outcome.isError === true ? { isError: true } : {}),
        };
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        const header =
          intents.length > 1 ? `[search: mode=${effectiveMode} intents=${intents.join("+")}]` : `[search: mode=${effectiveMode}]`;
        return {
          content: [{ type: "text", text: `${header}\nError: ${detail}\n${STOP_ERROR_LINE}` }],
          details: withIntents({ mode: effectiveMode }),
          isError: true,
        };
      }
    },
  };
}

/** Registers the tool; the caller decides whether the search arm is on. */
export function registerSearchTool(
  pi: Pick<ExtensionAPI, "registerTool">,
  deps: SearchToolDeps,
): { registered: boolean } {
  pi.registerTool(createSearchTool(deps));
  return { registered: true };
}
