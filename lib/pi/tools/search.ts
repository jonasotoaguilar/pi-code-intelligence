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

import { stat } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";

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
import type { AuthorizedScope, RequestContext, WorkspaceIdentity } from "../../../contracts/workspace.ts";
import type { WorkspaceResolution } from "../../workspace/identity.ts";
import type { ExploreContent, ExploreResult } from "../../../contracts/tools.ts";
import { resolveIntent } from "../../intelligence/intent/resolve.ts";
import {
  CALLERS_QUERY,
  FLOW_QUERY,
  IMPACT_QUERY,
  RELATED_QUERY,
  detectEvidenceIntents,
  type EvidenceIntent,
} from "../../intelligence/intent/requested.ts";
import { asksForTests, mergeBudgets } from "../../intelligence/retrieval/budgets.ts";
import { formatExploreResult } from "../../intelligence/retrieval/render.ts";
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
}

export const SEARCH_TOOL_LABEL = "Search";

/**
 * One purposeful interface (S2): the query carries the intent, and `scope`/`workdir` only restrict
 * or target. The worked examples are the routing contract, stated once where a caller decides
 * which form to write.
 */
export const SEARCH_TOOL_DESCRIPTION =
  "Ask search first with the whole question, or the exact term, file or path, instead of bash grep, rg, sed or cat. " +
  "The query shape routes automatically: " +
  'search({query:"application/json"}) is a literal text search inside file contents; ' +
  'search({query:"src/**/*.ts"}) lists the files matching a path or glob; ' +
  'search({query:"refreshSession"}) finds that identifier\'s definition; ' +
  'search({query:"who calls refreshSession?"}) returns verified callers with source ranges; ' +
  'search({query:"which tests cover refreshSession?"}) requests test candidates. ' +
  "Quotes mean literal contents. " +
  "One query can ask for several evidence types about the same anchor — tests, callers, impact, flow, related — " +
  "in one bounded grouped answer with per-type coverage; do not split same-anchor asks. " +
  "Split when anchors differ, the result guides the next query, or the shared budget would truncate it. " +
  "Callers are direct edges only (re-export closure is a named gap); tests are static candidates, not proof of coverage. " +
  "Then use `read` for missing ranges only. " +
  "Query any named gap before claiming a complete answer. " +
  "Empty means no match within scope/coverage, not proof of absence. " +
  "`scope` limits inside the workspace (`search({query:\"refreshSession\",scope:\"src\"})`); `workdir` targets " +
  "another workspace/worktree (`search({query:\"refreshSession\",workdir:\"../wt\",scope:\"src\"})`). " +
  "When the index cannot answer, a structural query falls back to literal text or path matching and says so.";

export const SearchInputSchema = Type.Object(
  {
    query: Type.String({
      minLength: 1,
      maxLength: 500,
      description:
        'Literal text (quote: literal), path/glob, identifier or relationship question, e.g. "application/json", "src/**/*.ts", "refreshSession" or "who calls refreshSession?".',
    }),
    scope: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: 500,
        description:
          'Workspace-relative file or directory limiting the search, e.g. "src"; omit for the whole workspace. Escaping scopes are refused.',
      }),
    ),
    workdir: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: 500,
        description:
          'Optional working directory, e.g. another linked worktree; a relative path resolves against the call cwd. Defaults to the call cwd.',
      }),
    ),
  },
  { additionalProperties: false },
);
export type SearchInput = Static<typeof SearchInputSchema>;

export interface SearchToolDetails {
  /** The route actually taken (the precedence winner), visible without telemetry: adoption is not evidence. */
  readonly mode: ConcreteSearchMode;
  /** Set only for a multi-intent query, naming every explicitly requested evidence intent. */
  readonly intents?: readonly EvidenceIntent[];
  /** Set only when a structural call fell back, naming the matching that answered instead. */
  readonly fallback?: "text" | "path";
}

/** The `<tools>` prompt section is built from this snippet alone; one line, naming the jobs. */
export const SEARCH_PROMPT_SNIPPET =
  "Search with search: literal text, paths, definitions, callers, impact and combined tests+callers in one call";

/** At most three bullets, each naming the tool and the form it takes. */
export const SEARCH_PROMPT_GUIDELINES: readonly string[] = [
  "Ask search first with the whole question or a bare literal, path/glob or identifier; combine tests, callers, impact, flow or related for one anchor in one query. No bash grep, rg, sed or cat to find or read code.",
  "After search, use read only for ranges it did not show; lines shown in full count as read. Query or inspect any named gap before claiming completeness.",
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

/** Resolves the call's plan exactly once; a decision that cannot be read has authorized nothing. Shared with `search_many`, which takes the same one snapshot for its whole batch. */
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

/** The route a query's shape selects. Shared with `search_many` so both tools route identically. */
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

/** True when the value carries a glob metacharacter. Shared with `search_many`. */
export function hasGlobChars(value: string): boolean {
  return GLOB_CHARS.test(value);
}

/**
 * The literal term a text query searches for: matching surrounding single, double or backtick
 * quotes are stripped from a trimmed copy used only for detection; never trim an unquoted input,
 * whose surrounding spaces are part of the term. An empty inner (e.g. `""`) keeps the original
 * value, so it searches the raw two-character literal instead of matching every line. Shared
 * with `search_many` so both tools search the same literal the direct tool would.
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
 * Shared with `search_many`, which lists through its own bounded walk instead of host text.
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

/** The query text each structural mode sends through the explore intent resolver. Shared with `search_many`. */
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

/** True when the structural provider was not composed or could not answer this call. Shared with `search_many`. */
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

/* -------------------------------------------------------------------------- */
/* The tool                                                                    */
/* -------------------------------------------------------------------------- */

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
    for (const group of result.groups) {
      for (const item of group.items) {
        if (item.snippet === undefined || item.snippetTruncated === true) {
          continue;
        }
        const lines = splitDeliveredLines(item.snippet);
        if (lines.length !== item.endLine - item.startLine + 1) {
          continue;
        }
        delivered.record(workspaceRoot, item.relativePath, {
          startLine: item.startLine,
          endLine: item.endLine,
          ...(item.symbol === undefined ? {} : { symbol: item.symbol }),
          fingerprint: fingerprintDeliveredLines(lines),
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
  ): Promise<SearchOutcome> {
    // A multi-intent query appends its canonical intents to the route header; a single-intent
    // query keeps the shipped header byte-identical.
    const header =
      intents.length > 1 ? `[search: mode=${mode} intents=${intents.join("+")}]` : `[search: mode=${mode}]`;
    // The authorization snapshot is taken exactly once, before the workspace and before every
    // provider or host tool, so a session change during the call cannot widen what it uses.
    const plan = resolveSearchPlan(deps);
    if (plan.status === "denied" || !plan.tools.includes(SEARCH_TOOL_NAME)) {
      const denial = plan.status === "denied" ? plan.denial : {
        code: "tool-inactive",
        reason: "search is not active in the host's tool selection",
      };
      return {
        text: `${header}\nDenied: ${denial.reason}`,
        details: { mode },
        isError: true,
        structured: deniedStructured(params.query, params.scope, denial, budgets.deadlineMs),
      };
    }
    const toolContext = ctx as ToolSessionContext | undefined;
    const cwd = toolContext?.cwd;
    if (cwd === undefined || cwd.length === 0) {
      return {
        text: `${header}\nError: the host did not provide a working directory`,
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
        text: `${header}\nError: the workspace of ${workdir ?? cwd} cannot be resolved (${resolution.reason}): ${resolution.detail}`,
        details: { mode },
        isError: true,
      };
    }
    const workspace = resolution.workspace;
    const authorizedScope = {
      readRoots: [workspace.root],
      allowedTools: [...plan.tools],
      policyVersion: `search:${SEARCH_TOOL_NAME}`,
    };

    // A caller scope is validated against the canonical read roots — `..`, absolute escapes and
    // symlink escapes are refused — and only its workspace-relative form is ever handed on.
    let scopePath: string | undefined;
    let scopeRoot: string | undefined;
    if (params.scope !== undefined) {
      const guarded = await resolveReadablePath(authorizedScope, workspace, params.scope);
      if (guarded.status === "denied") {
        const denial: ExploreDenial = {
          code: guarded.reason,
          reason: `scope "${params.scope}" is not readable (${guarded.detail})`,
        };
        return {
          text: `${header}\nDenied: ${denial.reason}`,
          details: { mode },
          isError: true,
          structured: deniedStructured(params.query, params.scope, denial, budgets.deadlineMs),
        };
      }
      scopePath = guarded.relativePath === "" ? undefined : guarded.relativePath;
      scopeRoot = guarded.realPath;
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
      text: `${header}\nDenied: ${reason}`,
      details: { mode: "path" },
      isError: true,
    });

    /** A path query may not escape; the shared validator states the same refusals for both tools. */
    const validatePathQuery = (query: string) =>
      validateSearchPathQuery(authorizedScope, workspace, scopeRoot ?? workspace.root, query);

    const noteIfEmpty = (text: string): string => /^(?:no matches|no files)/i.test(text) ? `\n${EMPTY_NOTE}` : "";

    if (mode === "text") {
      const text = await hostText(literalTerm(params.query));
      return { text: `${scopedHeader} literal\n${text}${noteIfEmpty(text)}`, details: { mode } };
    }

    if (mode === "path") {
      const checked = await validatePathQuery(params.query);
      if ("denied" in checked) {
        return deniedPath(checked.denied);
      }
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
      return { text: `${scopedHeader}\n${text}${noteIfEmpty(text)}`, details: { mode } };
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
      ...(deps.now === undefined ? {} : { now: deps.now }),
    };
    try {
      const result = await retrieveExploration(
        {
          query: structuralQueryFor(mode, params.query),
          ...(scopePath === undefined ? {} : { scope: scopePath }),
          ...(content === undefined ? {} : { content }),
          // Requested evidence is detected from the raw query, so the precedence-winning
          // route's transformed query cannot lose the other explicit asks.
          ...(intents.length > 1 ? { requestedEvidence: intents } : {}),
          ctx: requestContext,
        },
        retrieveDeps,
      );

      if (result.outcome === "denied") {
        return {
          text: `${header}\n${formatExploreResult(result)}`,
          details: { mode },
          isError: true,
          structured: result,
        };
      }
      if (
        !controller.signal.aborted && result.outcome !== "timeout" && result.outcome !== "cancelled" &&
        result.groups.length === 0 && structuralUnavailable(result)
      ) {
        const term = fallbackAnchorFor(params.query);
        if (isPathLikeOrGlob(params.query)) {
          const checked = await validatePathQuery(params.query);
          if (!("denied" in checked)) {
            const text = await hostFind(checked.pattern);
            return {
              text:
                `${scopedHeader} fallback=path\n` +
                `[search: structural retrieval unavailable; fell back to path matching for "${params.query}"]\n${text}${noteIfEmpty(text)}`,
              details: { mode, fallback: "path" },
              structured: result,
            };
          }
          return deniedPath(checked.denied);
        }
        if (term === undefined) {
          // No usable code anchor: say so and name the next action instead of grepping a
          // filename or the whole sentence and presenting generic hits as an answer.
          return {
            text:
              `${scopedHeader}\n` +
              `[search: structural retrieval unavailable; lexical-only fallback not run because the query names no usable code anchor]\n` +
              `No literal text search was run for "${params.query}". Search an exact identifier (for example "refreshSession") for lexical matches, or list a bounded glob (for example "src/**/*.ts") and read only the necessary ranges.`,
            details: { mode },
            structured: result,
          };
        }
        const text = await hostText(term);
        return {
          text:
            `${scopedHeader} fallback=text\n` +
            `[search: structural retrieval unavailable; fell back to literal text search for "${term}" (lexical-only; not verified structural evidence)]\n${text}${noteIfEmpty(text)}`,
          details: { mode, fallback: "text" },
          structured: result,
        };
      }
      recordDelivered(result, workspace.root, ctx, toolCallId);
      return {
        text: `${header}\n${formatExploreResult(result)}`,
        details: { mode },
        ...(result.outcome === "error" ? { isError: true } : {}),
        structured: result,
      };
    } finally {
      signal?.removeEventListener("abort", abort);
    }
  }

  return {
    name: SEARCH_TOOL_NAME,
    label: SEARCH_TOOL_LABEL,
    description: SEARCH_TOOL_DESCRIPTION,
    promptSnippet: SEARCH_PROMPT_SNIPPET,
    promptGuidelines: [...SEARCH_PROMPT_GUIDELINES],
    parameters: SearchInputSchema,
    async execute(toolCallId, params, signal, _onUpdate, ctx) {
      const toolContext = ctx as ToolSessionContext | undefined;
      const mode: ConcreteSearchMode =
        params.query === undefined || params.query.trim().length === 0
          ? "symbol"
          : resolveAutoMode(params.query);
      if (params.query === undefined || params.query.trim().length === 0) {
        return {
          content: [{ type: "text", text: `[search: mode=${mode}]\nError: "query" is required` }],
          details: { mode },
          isError: true,
        };
      }
      const intents = detectEvidenceIntents(params.query, resolveIntent(params.query));
      const withIntents = (details: SearchToolDetails): SearchToolDetails =>
        intents.length > 1 ? { ...details, intents } : details;
      try {
        const outcome = await run(
          toolCallId, params, mode, signal ?? toolContext?.signal, ctx, intents,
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
          intents.length > 1 ? `[search: mode=${mode} intents=${intents.join("+")}]` : `[search: mode=${mode}]`;
        return {
          content: [{ type: "text", text: `${header}\nError: ${detail}` }],
          details: withIntents({ mode }),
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
