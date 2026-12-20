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
 * strength of a script result. Literal text runs through the same composed textual provider
 * `search`'s pipeline uses and path/glob patterns through a bounded workspace walk — host
 * grep/find text is never parsed — and a missing or unavailable provider is `unavailable`,
 * never empty-as-proof. No index is initialized, synced or maintained by this tool.
 */

import { lstat, readdir } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";

import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import Type, { type Static } from "typebox";

import type { TextSearchProvider } from "../../../contracts/ports.ts";
import type { AuthorizedScope, RequestContext, WorkspaceIdentity } from "../../../contracts/workspace.ts";
import {
  EXPLORE_GROUPS,
  EXPLORE_ITEM_KINDS,
  ExploreCoverageSchema,
  type ExploreCoverage,
  type ExploreItem,
  type ExploreResult,
} from "../../../contracts/tools.ts";
import { ConfidenceSchema, FreshnessSchema } from "../../../contracts/evidence.ts";
import type { Evidence, EvidenceOutcome } from "../../../contracts/evidence.ts";
import { resolveIntent } from "../../intelligence/intent/resolve.ts";
import { detectEvidenceIntents } from "../../intelligence/intent/requested.ts";
import { mergeBudgets } from "../../intelligence/retrieval/budgets.ts";
import { TEXTUAL_PROVIDER_NAME, retrieveExploration } from "../../intelligence/retrieval/retrieve.ts";
import { resolveReadablePath } from "../../workspace/scope.ts";
import {
  SEARCH_TOOL_NAME,
  deniedStructured,
  resolveEffectiveSearchMode,
  hasGlobChars,
  literalSearchTerm,
  pathMatchesGranularityFilters,
  presentGranularityFields,
  resolveAutoMode,
  resolveSearchPlan,
  searchGlobMatches,
  structuralQueryFor,
  structuralUnavailable,
  validateGranularityPathFilters,
  validateSearchGranularity,
  validateSearchPathQuery,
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
  "Run up to four independent searches in one typed batch inside a Codemode script. " +
  "Each query routes automatically like `search`: a bare identifier finds its definition, a relationship " +
  "question returns callers/impact/flow/related/tests/question evidence, a quoted literal term searches " +
  "file contents, and a path or glob lists matching files. " +
  "One query may explicitly combine evidence types for the same anchor (tests+callers, tests+impact, callers+flow) " +
  "and returns the requested groups within the shared budget with per-type coverage (no completeness is claimed); callers are direct edges only and tests are static candidates, not proof of coverage. " +
  "Each query returns typed hits with ranges and " +
  "per-query coverage; snippets are omitted, so call `read` for needed lines. " +
  "An unavailable provider returns `unavailable`, never an empty proof. " +
  "Per-query text controls select text search (a text-only option on a path-like query routes text; path-honoured options keep the path route) and limit/offset paginate any route; context and output_mode are not supported here (named per-query error). " +
  "Example in a Codemode script: `search_many({queries:[{query:\"refreshSession\"},{query:\"who calls refreshSession?\",scope:\"src\"},{query:\"src/**/*.ts\"}]})`.";

export const SEARCH_MANY_PROMPT_SNIPPET =
  "Batch searches with search_many in Codemode scripts";

/** Listed tools carry their guidelines into the Codemode section, which is where scripts discover it. */
export const SEARCH_MANY_PROMPT_GUIDELINES: readonly string[] = [
  "In Codemode scripts, batch independent questions with search_many (at most four) instead of repeated search calls; literal text and path/glob queries return the same typed hits.",
  "search_many hits carry ranges only, no snippets; read the needed lines and check per-query coverage before claiming completeness.",
];

const SearchManyQuerySchema = Type.Object(
  {
    query: Type.String({
      minLength: 1,
      maxLength: 500,
      description:
        'Query like `search`: a quoted literal or exact term, a path/glob, a bare identifier or relationship question, e.g. "application/json", "src/**/*.ts", "refreshSession" or "who calls refreshSession?".',
    }),
    scope: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: 500,
        description:
          'Workspace-relative file or directory that limits this query, e.g. "src"; omit for the whole workspace. A scope escaping the workspace is denied for that query.',
      }),
    ),
    regex: Type.Optional(Type.Boolean({ description: "Selects text search: treat the query as a regular expression instead of literal text (default literal)." })),
    ignoreCase: Type.Optional(Type.Boolean({ description: "Selects text search: match case-insensitively (default case-sensitive)." })),
    context: Type.Optional(Type.Integer({ minimum: 0, maximum: 5, description: "Not supported in search_many (named per-query error); use direct search for context lines." })),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 500, description: "Any route: bound returned hits for this query (capped also by the batch hit cap of 24)." })),
    offset: Type.Optional(Type.Integer({ minimum: 0, maximum: 10000, description: "Any route: skip this many hits before returning (default 0); pair with limit to paginate. Past the end returns an empty result naming the offset." })),
    output_mode: Type.Optional(Type.Union([Type.Literal("content"), Type.Literal("files_with_matches"), Type.Literal("count")], { description: "Not supported in search_many (named per-query error); hits are always typed." })),
    include: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 200 }), { minItems: 1, maxItems: 8, description: "Up to 8 workspace-relative path/glob filters; only matching candidate paths are searched." })),
    exclude: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 200 }), { minItems: 1, maxItems: 8, description: "Up to 8 workspace-relative path/glob filters; matching candidate paths are excluded." })),
  },
  { additionalProperties: false },
);

export const SearchManyInputSchema = Type.Object(
  {
    queries: Type.Array(SearchManyQuerySchema, {
      minItems: 1,
      maxItems: SEARCH_MANY_MAX_QUERIES,
      description: "One to four independent queries, answered in the order given.",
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
  "found", "empty", "unavailable", "denied", "error", "timeout", "cancelled",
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

/** One provider evidence item as a snippet-free typed hit; the preview never crosses over. */
function evidenceToHit(evidence: Evidence): SearchManyHit | undefined {
  const ref = evidence.refs[0];
  if (ref === undefined) {
    return undefined;
  }
  const kind: SearchManyHit["kind"] =
    evidence.kind === "text-match" ? "text-match"
    : evidence.kind === "symbol" ? "symbol"
    : evidence.kind === "relation" && evidence.relation !== "references" ? "relation"
    : "source";
  const symbol =
    evidence.kind === "symbol" ? evidence.name
    : evidence.kind === "relation" ? evidence.from
    : ref.symbol;
  return {
    path: ref.relativePath,
    startLine: ref.startLine,
    endLine: ref.endLine,
    group: "primary",
    kind,
    ...(symbol === undefined || symbol.length === 0 ? {} : { symbol }),
    ...(evidence.kind === "relation" ? { relatedSymbol: evidence.to } : {}),
    ...(evidence.kind === "symbol" && evidence.signature !== undefined ? { signature: evidence.signature } : {}),
    provenance: { provider: evidence.provenance.provider, operation: evidence.provenance.operation },
    confidence: evidence.confidence,
    freshness: evidence.freshness,
  };
}

function capHits(
  hits: SearchManyHit[],
  coverage: ExploreCoverage,
  cap: number = SEARCH_MANY_MAX_HITS_PER_QUERY,
): { hits: SearchManyHit[]; omittedHits: number; coverage: ExploreCoverage } {
  const capped = hits.slice(0, cap);
  const omittedHits = hits.length - capped.length;
  return {
    hits: capped,
    omittedHits,
    coverage: {
      ...coverage,
      completeness: omittedHits > 0 && coverage.completeness === "complete-within-scope" ? "partial" : coverage.completeness,
      truncated: coverage.truncated || omittedHits > 0,
      ...(omittedHits > 0
        ? { limits: [...coverage.limits, `search-many-hit-cap:${String(cap)}; ${String(omittedHits)} omitted`] }
        : {}),
    },
  };
}

/** Directories a path walk never descends into, mirroring the host find ignore defaults. */
const PATH_WALK_IGNORED_DIRS: ReadonlySet<string> = new Set([".git", "node_modules"]);
const PATH_LIST_LIMIT = 1_000;
const PATH_WALK_MAX_ENTRIES = 10_000;

/** The per-query facts both typed branches share with the structural branch. */
interface TypedQueryFacts {
  readonly query: string;
  readonly scope?: string;
  readonly regex?: boolean;
  readonly ignoreCase?: boolean;
  readonly limit?: number;
  readonly offset?: number;
  readonly include?: readonly string[];
  readonly exclude?: readonly string[];
  readonly workspace: WorkspaceIdentity;
  readonly authorizedScope: AuthorizedScope;
  readonly scopePath?: string;
  readonly scopeRoot?: string;
  readonly ctx: RequestContext;
  readonly deadlineMs: number;
  readonly now: () => number;
}

function typedBase(facts: TypedQueryFacts, mode: "text" | "path"): { query: string; scope?: string; mode: "text" | "path" } {
  return { query: facts.query, ...(facts.scope === undefined ? {} : { scope: facts.scope }), mode };
}

function textualCoverage(
  facts: TypedQueryFacts,
  status: ExploreCoverage["providers"][number]["status"],
  detail: string | undefined,
  limits: string[],
  unresolved: string[],
  completeness: ExploreCoverage["completeness"],
  truncated = false,
): ExploreCoverage {
  return {
    completeness,
    unresolved,
    limits,
    providers: [{ name: TEXTUAL_PROVIDER_NAME, role: "textual", status, ...(detail === undefined ? {} : { detail }) }],
    estimatedTokens: 0,
    truncated,
    deadlineMs: facts.deadlineMs,
  };
}

/**
 * A literal/text query through the composed textual provider — the typed counterpart of direct
 * `search`'s text route, under the same request context and validated scope. Host grep text is
 * never parsed; the provider's own verified evidence is mapped snippet-free.
 */
async function textQueryResult(
  facts: TypedQueryFacts,
  textual: TextSearchProvider | undefined,
): Promise<SearchManyQueryResult> {
  const base = typedBase(facts, "text");
  if (textual === undefined) {
    return {
      ...base, outcome: "unavailable", hits: [], omittedHits: 0,
      coverage: textualCoverage(facts, "unavailable", "no textual provider is composed", ["textual-provider-unavailable:no textual provider is composed"], [], "unknown"),
      message: "no textual provider is composed; literal text search is unavailable in this batch — use direct `search` for this query, then `read` for the needed ranges",
    };
  }
  if (facts.ctx.signal.aborted) {
    return {
      ...base, outcome: "cancelled", hits: [], omittedHits: 0,
      coverage: textualCoverage(facts, "cancelled", "cancelled", [], [], "unknown"),
      message: "cancelled",
    };
  }
  const outcome: EvidenceOutcome = await textual.search(facts.ctx, {
    pattern: literalSearchTerm(facts.query),
    mode: facts.regex === true ? "regex" : "literal",
    ...(facts.ignoreCase === true ? { caseSensitive: false } : {}),
    ...(facts.limit === undefined && facts.offset === undefined ? {} : { maxMatches: (facts.offset ?? 0) + (facts.limit ?? SEARCH_MANY_MAX_HITS_PER_QUERY) }),
    ...(facts.scopePath === undefined ? {} : { paths: [facts.scopePath] }),
  });
  if (facts.ctx.signal.aborted) {
    return {
      ...base, outcome: "cancelled", hits: [], omittedHits: 0,
      coverage: textualCoverage(facts, "cancelled", "cancelled", [], [], "unknown"),
      message: "cancelled",
    };
  }
  switch (outcome.status) {
    case "ok":
    case "partial":
    case "stale": {
      const limits = [
        ...outcome.value.limits,
        ...(outcome.status === "partial" ? outcome.limits : []),
        ...(outcome.status === "stale" ? outcome.stale.map((entry) => `stale:${entry.relativePath}:${entry.reason}`) : []),
      ];
      const sorted = [...outcome.value.items].sort((left, right) => {
        const a = left.refs[0];
        const b = right.refs[0];
        if (a === undefined || b === undefined) return left.id < right.id ? -1 : 1;
        if (a.relativePath !== b.relativePath) return a.relativePath < b.relativePath ? -1 : 1;
        return a.startLine - b.startLine || a.endLine - b.endLine || left.id.localeCompare(right.id);
      });
      const hits = sorted.flatMap((item) => {
        const hit = evidenceToHit(item);
        if (hit === undefined) return [];
        if (!pathMatchesGranularityFilters(hit.path, facts.include, facts.exclude)) return [];
        return [hit];
      });
      const coverage = textualCoverage(
        facts,
        hits.length > 0 ? "answered" : "no-matches",
        hits.length > 0 ? undefined : "no text matched the query",
        limits,
        [...outcome.value.unresolved],
        outcome.value.completeness,
      );
      const pagedHits = facts.offset === undefined ? hits : hits.slice(facts.offset);
      const capped = capHits(pagedHits, coverage, facts.limit === undefined ? SEARCH_MANY_MAX_HITS_PER_QUERY : Math.min(facts.limit, SEARCH_MANY_MAX_HITS_PER_QUERY));
      return {
        ...base,
        outcome: capped.hits.length > 0 ? "found" : "empty",
        hits: capped.hits,
        omittedHits: capped.omittedHits,
        coverage: capped.coverage,
        ...(capped.hits.length > 0 ? {} : { message: "no matching evidence was found within the requested scope and coverage" }),
      };
    }
    case "no-matches":
      return {
        ...base, outcome: "empty", hits: [], omittedHits: 0,
        coverage: textualCoverage(facts, "no-matches", "no text matched the query", [...outcome.value.limits], [...outcome.value.unresolved], outcome.value.completeness),
        message: "no matching evidence was found within the requested scope and coverage",
      };
    case "denied":
      return {
        ...base, outcome: "denied", hits: [], omittedHits: 0,
        coverage: textualCoverage(facts, "denied", outcome.detail, [`textual-denied:${outcome.reason}`], [], "unknown"),
        message: `denied: ${outcome.detail}`,
      };
    case "timeout":
      return {
        ...base, outcome: "timeout", hits: [], omittedHits: 0,
        coverage: textualCoverage(facts, "timeout", `after ${String(outcome.deadlineMs)} ms`, [`textual-timeout:${String(outcome.deadlineMs)}`], [], "unknown"),
        message: `timeout after ${String(outcome.deadlineMs)} ms`,
      };
    case "cancelled":
      return {
        ...base, outcome: "cancelled", hits: [], omittedHits: 0,
        coverage: textualCoverage(facts, "cancelled", "cancelled", [], [], "unknown"),
        message: "cancelled",
      };
    case "unsupported":
      return {
        ...base, outcome: "unavailable", hits: [], omittedHits: 0,
        coverage: textualCoverage(facts, "unsupported", outcome.detail, [`textual-unsupported:${outcome.capability}`], [], "unknown"),
        message: `unsupported capability: ${outcome.capability}: ${outcome.detail}`,
      };
    case "backend-failure": {
      const unavailable = outcome.reason === "missing-backend";
      return {
        ...base, outcome: unavailable ? "unavailable" : "error", hits: [], omittedHits: 0,
        coverage: textualCoverage(facts, unavailable ? "unavailable" : "failed", outcome.detail, [`textual-${outcome.reason}:${outcome.detail}`], [], "unknown"),
        message: unavailable
          ? `textual provider unavailable (${outcome.reason}): ${outcome.detail}`
          : `backend failure (${outcome.reason}): ${outcome.detail}`,
      };
    }
  }
}

function pathHit(workspaceRoot: string, absolutePath: string): SearchManyHit {
  return {
    path: relative(workspaceRoot, absolutePath).split("\\").join("/"),
    startLine: 1,
    endLine: 1,
    group: "primary",
    kind: "source",
    provenance: { provider: "filesystem", operation: "list" },
    confidence: "verified",
    freshness: "current",
  };
}

function pathCoverage(
  facts: TypedQueryFacts,
  found: boolean,
  limits: string[],
  truncated: boolean,
): ExploreCoverage {
  return {
    completeness: limits.length === 0 && !truncated ? "complete-within-scope" : "partial",
    unresolved: [],
    limits,
    providers: [{
      name: "filesystem",
      role: "textual",
      status: found ? "answered" : "no-matches",
      ...(found ? {} : { detail: "no path matched the query" }),
    }],
    estimatedTokens: 0,
    truncated,
    deadlineMs: facts.deadlineMs,
  };
}

/**
 * A path/glob query through a bounded typed walk of the validated anchor: sorted entries,
 * symlinks and `.git`/`node_modules` never descended, the shared query validation and the
 * call deadline honoured. Host find/ls text is never parsed.
 */
async function pathQueryResult(facts: TypedQueryFacts): Promise<SearchManyQueryResult> {
  const base = typedBase(facts, "path");
  const anchor = facts.scopeRoot ?? facts.workspace.root;
  const checked = await validateSearchPathQuery(facts.authorizedScope, facts.workspace, anchor, facts.query);
  if ("denied" in checked) {
    return {
      ...base, outcome: "denied", hits: [], omittedHits: 0,
      coverage: emptyCoverage(facts.deadlineMs, ["path-query-denied"]),
      message: checked.denied,
    };
  }
  const pattern = checked.pattern.replace(/\\/g, "/");
  const limits: string[] = [];
  const startedAt = facts.now();
  const stopReason = (): "cancelled" | "timeout" | undefined => {
    if (facts.ctx.signal.aborted) return "cancelled";
    if (facts.now() - startedAt > facts.deadlineMs) return "timeout";
    return undefined;
  };
  const stopped = (reason: "cancelled" | "timeout"): SearchManyQueryResult => ({
    ...base, outcome: reason, hits: [], omittedHits: 0,
    coverage: emptyCoverage(facts.deadlineMs, [`path-walk-${reason}`]),
    message: reason === "cancelled" ? "cancelled" : `the ${String(facts.deadlineMs)} ms budget was spent during the path walk`,
  });
  const initialStop = stopReason();
  if (initialStop !== undefined) return stopped(initialStop);
  // An explicitly scoped anchor inside an ignored directory lists nothing: the walk never
  // descends `.git`/`node_modules`, and naming one as the anchor does not change that.
  const anchorWorkspaceRelative = relative(facts.workspace.root, anchor).split("\\").join("/");
  if (anchorWorkspaceRelative.split("/").some((segment) => PATH_WALK_IGNORED_DIRS.has(segment))) {
    return {
      ...base, outcome: "empty", hits: [], omittedHits: 0,
      coverage: pathCoverage(facts, false, ["path-walk:skipped .git/node_modules directories"], false),
      message: "no matching evidence was found within the requested scope and coverage",
    };
  }
  if (!hasGlobChars(pattern)) {
    const target = pattern === "." ? anchor : join(anchor, pattern);
    const workspaceRelative = relative(facts.workspace.root, target).split("\\").join("/");
    if (workspaceRelative.split("/").some((segment) => PATH_WALK_IGNORED_DIRS.has(segment))) {
      return {
        ...base, outcome: "empty", hits: [], omittedHits: 0,
        coverage: pathCoverage(facts, false, ["path-walk:skipped .git/node_modules directories"], false),
        message: "no matching evidence was found within the requested scope and coverage",
      };
    }
    // Containment is judged against the selected anchor, not the whole workspace: a symlink
    // inside the scope that resolves outside it is denied instead of followed.
    const guarded = await resolveReadablePath({ ...facts.authorizedScope, readRoots: [anchor] }, facts.workspace, workspaceRelative === "" ? "." : workspaceRelative);
    if (guarded.status === "denied") {
      return {
        ...base, outcome: "denied", hits: [], omittedHits: 0,
        coverage: emptyCoverage(facts.deadlineMs, ["path-query-denied"]),
        message: `path query "${facts.query}" is not readable (${guarded.detail})`,
      };
    }
    const afterGuard = stopReason();
    if (afterGuard !== undefined) return stopped(afterGuard);
    // Lstat the link itself (never the resolved target): a symlinked final component is not
    // followed, whatever it points at. An accepted absolute spelling is canonicalized by the
    // shared validator to the resolved destination, so lstat the requested lexical path
    // (final symlink unresolved) instead of the canonical target.
    const statTarget = isAbsolute(facts.query) ? resolve(facts.query) : target;
    const info = await lstat(statTarget).catch(() => undefined);
    if (info === undefined) {
      return { ...base, outcome: "empty", hits: [], omittedHits: 0, coverage: pathCoverage(facts, false, limits, false), message: "no matching evidence was found within the requested scope and coverage" };
    }
    if (info.isSymbolicLink()) {
      return { ...base, outcome: "empty", hits: [], omittedHits: 0, coverage: pathCoverage(facts, false, ["path-walk:symlink-skipped"], false), message: "no matching evidence was found within the requested scope and coverage" };
    }
    const afterStat = stopReason();
    if (afterStat !== undefined) return stopped(afterStat);
    if (info.isFile()) {
      const fileHits = [pathHit(facts.workspace.root, target)].filter((h) => pathMatchesGranularityFilters(h.path, facts.include, facts.exclude)).slice(facts.offset ?? 0);
      const capped = capHits(fileHits, pathCoverage(facts, fileHits.length > 0, limits, false), facts.limit === undefined ? SEARCH_MANY_MAX_HITS_PER_QUERY : Math.min(facts.limit, SEARCH_MANY_MAX_HITS_PER_QUERY));
      return { ...base, outcome: "found", hits: capped.hits, omittedHits: capped.omittedHits, coverage: capped.coverage };
    }
    if (!info.isDirectory()) {
      return { ...base, outcome: "empty", hits: [], omittedHits: 0, coverage: pathCoverage(facts, false, limits, false), message: "no matching evidence was found within the requested scope and coverage" };
    }
    const stop = stopReason();
    if (stop !== undefined) return stopped(stop);
    const dirEntries = await readdir(target, { withFileTypes: true }).catch(() => undefined);
    if (dirEntries === undefined) {
      return {
        ...base, outcome: "error", hits: [], omittedHits: 0,
        coverage: emptyCoverage(facts.deadlineMs, ["path-list-unreadable"]),
        message: `path query "${facts.query}" could not be listed`,
      };
    }
    const afterRead = stopReason();
    if (afterRead !== undefined) return stopped(afterRead);
    dirEntries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    let symlinkSkipped = false;
    let ignoredSkipped = false;
    const names: string[] = [];
    for (const entry of dirEntries) {
      if (entry.isSymbolicLink()) {
        symlinkSkipped = true;
        continue;
      }
      if (PATH_WALK_IGNORED_DIRS.has(entry.name)) {
        ignoredSkipped = true;
        continue;
      }
      names.push(entry.name);
    }
    if (symlinkSkipped) limits.push("path-walk:symlink-skipped");
    if (ignoredSkipped) limits.push("path-walk:skipped .git/node_modules directories");
    const listed = names.slice(0, PATH_LIST_LIMIT).map((name) => pathHit(facts.workspace.root, join(target, name)))
      .filter((h) => pathMatchesGranularityFilters(h.path, facts.include, facts.exclude)).slice(facts.offset ?? 0);
    if (names.length > PATH_LIST_LIMIT) limits.push(`path-list-limit:${PATH_LIST_LIMIT}`);
    const capped = capHits(listed, pathCoverage(facts, listed.length > 0, limits, names.length > PATH_LIST_LIMIT), facts.limit === undefined ? SEARCH_MANY_MAX_HITS_PER_QUERY : Math.min(facts.limit, SEARCH_MANY_MAX_HITS_PER_QUERY));
    const beforeReturn = stopReason();
    if (beforeReturn !== undefined) return stopped(beforeReturn);
    return {
      ...base,
      outcome: capped.hits.length > 0 ? "found" : "empty",
      hits: capped.hits,
      omittedHits: capped.omittedHits,
      coverage: capped.coverage,
      ...(capped.hits.length > 0 ? {} : { message: "no matching evidence was found within the requested scope and coverage" }),
    };
  }
  const matches: string[] = [];
  let scanned = 0;
  let truncated = false;
  let ignoredSkipped = false;
  const pending: string[] = [anchor];
  while (pending.length > 0) {
    const stop = stopReason();
    if (stop !== undefined) return stopped(stop);
    const current = pending.shift()!;
    const entries = await readdir(current, { withFileTypes: true }).catch(() => undefined);
    if (entries === undefined) {
      if (current === anchor) {
        return {
          ...base, outcome: "error", hits: [], omittedHits: 0,
          coverage: emptyCoverage(facts.deadlineMs, ["path-list-unreadable"]),
          message: `path query "${facts.query}" could not be listed`,
        };
      }
      limits.push(`path-walk-unreadable:${relative(facts.workspace.root, current).split("\\").join("/")}`);
      continue;
    }
    const afterRead = stopReason();
    if (afterRead !== undefined) return stopped(afterRead);
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      scanned += 1;
      if (scanned > PATH_WALK_MAX_ENTRIES) {
        limits.push(`path-walk-limit:${PATH_WALK_MAX_ENTRIES}`);
        truncated = true;
        pending.length = 0;
        break;
      }
      if (entry.isSymbolicLink()) {
        continue;
      }
      const absolute = join(current, entry.name);
      if (entry.isDirectory()) {
        if (PATH_WALK_IGNORED_DIRS.has(entry.name)) {
          ignoredSkipped = true;
          continue;
        }
        pending.push(absolute);
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      const anchorRelative = relative(anchor, absolute).split("\\").join("/");
      if (searchGlobMatches(pattern, anchorRelative)) {
        matches.push(absolute);
        if (matches.length > PATH_LIST_LIMIT) {
          limits.push(`path-list-limit:${PATH_LIST_LIMIT}`);
          truncated = true;
          pending.length = 0;
          break;
        }
      }
    }
  }
  if (ignoredSkipped) {
    limits.push("path-walk:skipped .git/node_modules directories");
  }
  const beforeReturn = stopReason();
  if (beforeReturn !== undefined) return stopped(beforeReturn);
  matches.sort();
  if (matches.length > PATH_LIST_LIMIT) {
    matches.length = PATH_LIST_LIMIT;
  }
  const hits = matches.map((absolute) => pathHit(facts.workspace.root, absolute))
    .filter((h) => pathMatchesGranularityFilters(h.path, facts.include, facts.exclude)).slice(facts.offset ?? 0);
  const capped = capHits(hits, pathCoverage(facts, hits.length > 0, limits, truncated), facts.limit === undefined ? SEARCH_MANY_MAX_HITS_PER_QUERY : Math.min(facts.limit, SEARCH_MANY_MAX_HITS_PER_QUERY));
  return {
    ...base,
    outcome: capped.hits.length > 0 ? "found" : "empty",
    hits: capped.hits,
    omittedHits: capped.omittedHits,
    coverage: capped.coverage,
    ...(capped.hits.length > 0 ? {} : { message: "no matching evidence was found within the requested scope and coverage" }),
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
      if (!["query", "scope", "regex", "ignoreCase", "context", "limit", "offset", "output_mode", "include", "exclude"].includes(key)) {
        return { error: `"queries" item ${i + 1} carries unknown "${key}"; accepted fields are query, scope and the bounded granularity options (no workdir, no mode)` };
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
    const granularityError = validateSearchGranularity(entry);
    if (granularityError !== undefined) {
      return { error: `"queries" item ${i + 1}: ${granularityError}` };
    }
    out.push({
      query,
      ...(scope === undefined ? {} : { scope: scope as string }),
      ...(entry["regex"] === undefined ? {} : { regex: entry["regex"] as boolean }),
      ...(entry["ignoreCase"] === undefined ? {} : { ignoreCase: entry["ignoreCase"] as boolean }),
      ...(entry["context"] === undefined ? {} : { context: entry["context"] as number }),
      ...(entry["limit"] === undefined ? {} : { limit: entry["limit"] as number }),
      ...(entry["offset"] === undefined ? {} : { offset: entry["offset"] as number }),
      ...(entry["output_mode"] === undefined ? {} : { output_mode: entry["output_mode"] as "content" | "files_with_matches" | "count" }),
      ...(entry["include"] === undefined ? {} : { include: entry["include"] as string[] }),
      ...(entry["exclude"] === undefined ? {} : { exclude: entry["exclude"] as string[] }),
    });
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
      const autoModes = queries.map((q) => resolveAutoMode(q.query));
      const modes = queries.map((q, i) => resolveEffectiveSearchMode(autoModes[i] ?? resolveAutoMode(q.query), q as unknown as Record<string, unknown>));
      // Exactly as direct search: an item rerouted away from its auto mode advertises no
      // structural intents, even though the raw query phrasing detected some.
      const intentsList = queries.map((q, i) => (modes[i] !== undefined && modes[i] === autoModes[i] ? detectEvidenceIntents(q.query, resolveIntent(q.query)) : []));
      const intentsSuffix = (index: number): string => {
        const intents = intentsList[index] ?? [];
        return intents.length > 1 ? ` intents=${intents.join("+")}` : "";
      };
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
          content: [{ type: "text", text: results.map((r, i) => `[search_many ${i + 1}/${results.length} mode=${r.mode}${intentsSuffix(i)} outcome=denied] Denied: ${r.message}`).join("\n") }],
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
        // T3 precedence mirrors direct search (modes above are already effective): text
        // controls rerouted here to text, limit/offset alone stay structural. Per-query
        // refusals are named and a sibling query still answers; context/output_mode keep
        // their named search_many errors (no new capabilities).
        const presentGranularity = presentGranularityFields(input as unknown as Record<string, unknown>);
        let granularityRefusal: string | undefined;
        if (presentGranularity.length > 0) {
          if (mode === "text") {
            if (input.context !== undefined) {
              granularityRefusal = `"context" is not supported in search_many; typed hits carry ranges only \u2014 use direct search for context lines`;
            } else if (input.output_mode !== undefined) {
              granularityRefusal = `"output_mode" is not supported in search_many; typed hits are always returned as structured hits`;
            } else if (input.regex === true) {
              try { new RegExp(literalSearchTerm(input.query)); } catch (error) {
                granularityRefusal = `regex ${JSON.stringify(literalSearchTerm(input.query))} is invalid: ${error instanceof Error ? error.message : String(error)}`;
              }
            }
          } else if (mode === "path") {
            if (input.context !== undefined) {
              granularityRefusal = `"context" is not supported in search_many; typed hits carry ranges only \u2014 use direct search for context lines`;
            } else if (input.output_mode !== undefined) {
              granularityRefusal = `"output_mode" is not supported in search_many; typed hits are always returned as structured hits`;
            }
          }
        }
        if (granularityRefusal !== undefined) {
          results.push({
            ...base, outcome: "error", hits: [], omittedHits: 0,
            coverage: emptyCoverage(budgets.deadlineMs, ["search-many-granularity-refused"]),
            message: granularityRefusal,
          });
          continue;
        }
        let scopePath: string | undefined;
        let scopeRoot: string | undefined;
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
          scopeRoot = guarded.realPath;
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
          if (mode === "text" || mode === "path") {
            if (presentGranularity.length > 0) {
              const filterError = await validateGranularityPathFilters(authorizedScope, workspace, input);
              if (filterError !== undefined) {
                results.push({
                  ...base, outcome: "denied", hits: [], omittedHits: 0,
                  coverage: emptyCoverage(budgets.deadlineMs, ["path-query-denied"]),
                  message: filterError,
                });
                continue;
              }
            }
            const facts: TypedQueryFacts = {
              query: input.query,
              ...(input.regex === undefined ? {} : { regex: input.regex }),
              ...(input.ignoreCase === undefined ? {} : { ignoreCase: input.ignoreCase }),
              ...(input.limit === undefined ? {} : { limit: input.limit }),
              ...(input.offset === undefined ? {} : { offset: input.offset }),
              ...(input.include === undefined ? {} : { include: input.include }),
              ...(input.exclude === undefined ? {} : { exclude: input.exclude }),
              ...(scopedBase.scope === undefined ? {} : { scope: scopedBase.scope }),
              workspace,
              authorizedScope,
              ...(scopePath === undefined ? {} : { scopePath }),
              ...(scopeRoot === undefined ? {} : { scopeRoot }),
              ctx: requestContext,
              deadlineMs: budgets.deadlineMs,
              now: deps.now ?? Date.now,
            };
            const typedResult =
              mode === "text"
                ? await textQueryResult(facts, plan.providers.textual)
                : await pathQueryResult(facts);
            results.push(
              input.offset !== undefined && input.offset > 0 && typedResult.outcome === "empty"
                ? { ...typedResult, message: `offset=${String(input.offset)}: no entries at this offset` }
                : typedResult,
            );
            continue;
          }
          const content: ExploreContent | undefined =
            deps.knowledgeRetrieval === true ? deps.defaultContent : undefined;
          const queryIntents = intentsList[index] ?? [];
          const result: ExploreResult = await retrieveExploration(
            {
              query: structuralQueryFor(mode, input.query),
              ...(scopePath === undefined ? {} : { scope: scopePath }),
              ...(content === undefined ? {} : { content }),
              ...(queryIntents.length > 1 ? { requestedEvidence: queryIntents } : {}),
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
          // Generic pagination (T3): offset/limit slice the flattened presentation order
          // inside the batch hit cap; omitted counts entries past the shown window.
          const structuralOffset = input.offset ?? 0;
          const structuralCap =
            input.limit === undefined ? SEARCH_MANY_MAX_HITS_PER_QUERY : Math.min(input.limit, SEARCH_MANY_MAX_HITS_PER_QUERY);
          const pastEnd = structuralOffset > 0 && structuralOffset >= flat.length;
          const hits = flat.slice(structuralOffset, structuralOffset + structuralCap).map(toHit);
          const omittedHits = Math.max(0, flat.length - structuralOffset - hits.length);
          const coverage: ExploreCoverage = {
            ...result.coverage,
            truncated: result.coverage.truncated || omittedHits > 0,
            ...(omittedHits > 0
              ? { limits: [...result.coverage.limits, `search-many-hit-cap:${String(structuralCap)}; ${String(omittedHits)} omitted`] }
              : {}),
          };
          const outcome =
            result.outcome === "timeout" || result.outcome === "cancelled" || result.outcome === "error"
              ? result.outcome
              : hits.length > 0 ? "found" : "empty";
          results.push({
            ...scopedBase, outcome, hits, omittedHits, coverage,
            ...(pastEnd
              ? { message: `offset=${String(structuralOffset)}: no entries at this offset` }
              : result.message === undefined ? {} : { message: result.message }),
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
        .map((r, i) => `[search_many ${i + 1}/${results.length} mode=${r.mode}${intentsSuffix(i)} outcome=${r.outcome} hits=${r.hits.length} omitted=${r.omittedHits}]${r.message === undefined ? "" : ` ${r.message}`}`)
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
