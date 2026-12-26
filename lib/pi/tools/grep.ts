/**
 * The `grep` same-name replacement (S3): the host's own matches, unchanged, plus a delimited and
 * bounded structural block per matched symbol.
 *
 * ADR-0012 is the permission: one extension registering a built-in's name supersedes it silently
 * and keeps its result shape, while the host compares neither the output nor the metadata against
 * the tool it replaced. So the matching half is delegated to the host's own definition — the
 * ripgrep stream, the grouped context, the match-limit notice, the truncation details and every
 * error message — and this file only *appends* to its text. Matching, hit order, exhaustiveness,
 * ignore semantics and limits are therefore immutable by construction (PRD.md A-03), and dropping
 * the structural block leaves today's answer readable byte for byte.
 *
 * The structural half reuses the `explore` engine: the same provider ports, the same per-call
 * authorization plan, and the same retrieval pipeline and budget helpers. Nothing here decides how
 * evidence is found; this adapter decides only whether to ask, and how to print the answer.
 *
 * The host inherits neither `promptSnippet` nor `promptGuidelines` from a replaced built-in, and it
 * builds the `<tools>` prompt section from `promptSnippet` alone — a tool without one is dropped
 * from that list. Both are therefore declared here explicitly.
 */

import { isAbsolute, relative, resolve as resolvePath } from "node:path";

import {
  createGrepToolDefinition,
  type ExtensionAPI,
  type GrepToolDetails,
  type ToolDefinition,
  type ToolExposure,
} from "@earendil-works/pi-coding-agent";
import Type, { type Static } from "typebox";

import type { Evidence } from "../../../contracts/evidence.ts";
import type { RequestContext } from "../../../contracts/workspace.ts";
import {
  GREP_ENRICHMENT_BLOCK_END,
  GREP_ENRICHMENT_BLOCK_START,
  GREP_ENRICHMENT_MAX_CALLERS,
  GREP_ENRICHMENT_MAX_HITS,
  GREP_ENRICHMENT_MAX_SYMBOLS,
  GREP_ENRICHMENT_MAX_TESTS,
  GREP_ENRICHMENT_SKIPPED_NOTE,
  GREP_TOOL_NAME,
  isIdentifierShapedGrepPattern,
  type ExploreItem,
  type ExploreResult,
} from "../../../contracts/tools.ts";
import { mergeBudgets, type ExploreBudgets } from "../../intelligence/retrieval/budgets.ts";
import { classifyPath } from "../../intelligence/ranking/select.ts";
import { retrieveExploration } from "../../intelligence/retrieval/retrieve.ts";
import type { WorkspaceResolution } from "../../workspace/identity.ts";
import { validatedToolList } from "../host/capabilities.ts";
import type { ExplorePlan, ExploreProviderBundle } from "./explore.ts";
import { cwdOf, sessionIdsOf, type ToolSessionContext } from "./session-context.ts";

export const GREP_REPLACEMENT_TOOL_NAME = GREP_TOOL_NAME;

/**
 * The system prompt lists a tool only through this snippet, and a replacement does not inherit the
 * replaced tool's metadata: without these two the tool would be dropped from the `<tools>` list.
 */
export const GREP_PROMPT_SNIPPET = "Search with grep; identifiers add definition, callers, tests";

/** One short bullet naming the tool (S7). */
export const GREP_PROMPT_GUIDELINES: readonly string[] = [
  "Use grep for patterns, not impact or caller sets.",
];

/** The host's own definition, read once for the parts that must not diverge: schema and renderers. */
const nativeGrep = createGrepToolDefinition(process.cwd());

/**
 * Every parameter the host publishes is inherited, so the familiar input keeps working and nothing
 * is invented here; the identity pattern, the hit bound and the caps are the only additions.
 */
export const GrepReplacementInputSchema = Type.Object({ ...nativeGrep.parameters.properties });
export type GrepReplacementInput = Static<typeof GrepReplacementInputSchema>;

/** The role and profile recorded when the composition does not name them. */
const DEFAULT_DEFAULTS = Object.freeze({ role: "default", modelProfile: "universal" } as const);

/** One identifier token in a matched line; the pattern is identifier-shaped, so it is a substring. */
const IDENTIFIER_TOKEN = /[A-Za-z_$][A-Za-z0-9_$]*/g;

export interface GrepReplacementDeps {
  /** Canonical workspace of the call cwd; the composition reuses its own resolver cache. */
  resolveWorkspace(cwd: string): Promise<WorkspaceResolution>;
  /**
   * The composed plan for one call, exactly as `explore` takes it: the active tool set, the provider
   * ports and the role/profile, captured together. A denial keeps the plain answer.
   */
  authorization?(): ExplorePlan;
  /** Providers for one call, used only when the composition supplies no `authorization`. */
  providers?(): ExploreProviderBundle;
  /** Active tool names for the authorized scope, used only when it supplies no `authorization`. */
  allowedTools?(): readonly string[];
  /** Role and model profile recorded on the request; configuration owns the values. */
  defaults?(): { readonly role: string; readonly modelProfile: string };
  /**
   * Declared exposure. Absent is the host's direct declaration (the active replacement). The T7
   * catalog consolidation registers `hidden` instead: same host delegation, no enrichment block,
   * and the pinned host then excludes the name from direct declarations and every Code Mode
   * discovery/catalog surface.
   */
  exposure?: ToolExposure;
  /** Same budget helper `explore` uses; the deadline bounds the whole enrichment. */
  budgets?: Partial<ExploreBudgets>;
  now?: () => number;
}

type AuthorizedPlan = Extract<ExplorePlan, { status: "authorized" }>;

type PlanRead =
  | { readonly status: "authorized"; readonly plan: AuthorizedPlan }
  | { readonly status: "refused"; readonly reason: string };

function refused(reason: string): PlanRead {
  return { status: "refused", reason };
}

/** A plan whose tool list did not validate has authorized nothing. */
function authorized(plan: AuthorizedPlan): PlanRead {
  const tools = validatedToolList(plan.tools);
  if (tools === undefined) {
    return refused("the host did not report a usable active tool set");
  }
  return {
    status: "authorized",
    plan: { ...plan, tools, providers: Object.freeze({ ...plan.providers }) },
  };
}

/** The call's plan, read once; a decision that cannot be read has authorized nothing. */
function planOf(deps: GrepReplacementDeps): PlanRead {
  try {
    const decide = deps.authorization;
    if (decide !== undefined) {
      const plan = decide();
      return plan.status === "denied" ? refused(plan.denial.reason) : authorized(plan);
    }
    const tools = deps.allowedTools === undefined ? undefined : validatedToolList(deps.allowedTools());
    if (tools === undefined) {
      return refused("the host did not report the active tool set");
    }
    return {
      status: "authorized",
      plan: {
        status: "authorized",
        tools,
        providers: Object.freeze({ ...(deps.providers?.() ?? {}) }),
        defaults: deps.defaults?.() ?? DEFAULT_DEFAULTS,
      },
    };
  } catch {
    return refused("the authorization could not be resolved");
  }
}

function skippedNote(reason: string): string {
  return `[grep enrichment skipped: ${reason}; ${GREP_ENRICHMENT_SKIPPED_NOTE}]`;
}

function locationOf(item: ExploreItem): string {
  return `${item.relativePath}:${String(item.startLine)}-${String(item.endLine)}`;
}

/** One symbol's verified groups, in the reading order the requirement names. */
function describeSymbol(symbol: string, result: ExploreResult, tests: readonly string[]): string[] {
  const itemsOf = (group: ExploreItem["group"]): readonly ExploreItem[] =>
    result.groups.find((entry) => entry.group === group)?.items ?? [];
  const lines = [`Symbol: ${symbol}`];
  const definition = itemsOf("primary")[0];
  if (definition !== undefined) {
    lines.push(`  definition: ${locationOf(definition)}`);
  }
  for (const caller of itemsOf("caller").slice(0, GREP_ENRICHMENT_MAX_CALLERS)) {
    lines.push(`  caller: ${locationOf(caller)}`);
  }
  for (const test of tests) {
    lines.push(`  test: ${test}`);
  }
  return lines;
}

/** What one call's matched lines say about the symbols they contain. */
interface MatchedSymbols {
  /** Distinct identifiers the pattern matched, in the order the matches arrived. */
  readonly symbols: readonly string[];
  /** Test-file hit locations per symbol, capped: a reference, never a claim of coverage. */
  readonly tests: ReadonlyMap<string, readonly string[]>;
}

/**
 * Whether the graph answered this symbol at all. A missing, unavailable or failed index is a skip
 * instead of a partial block: the block promises a definition, callers and tests, and printing the
 * one part the text search already knew would present an incomplete answer as the whole one.
 */
function structuralAnswer(result: ExploreResult): { readonly usable: boolean; readonly detail: string } {
  const provider = result.coverage.providers.find((entry) => entry.role === "structural");
  if (provider === undefined) {
    return { usable: false, detail: "no structural provider is composed" };
  }
  if (provider.status === "answered") {
    return { usable: true, detail: "" };
  }
  return {
    usable: false,
    detail:
      provider.detail === undefined
        ? `the structural provider ${provider.status}`
        : `the structural provider ${provider.status}: ${provider.detail}`,
  };
}

/**
 * The identifiers the matches actually contain: the pattern is one identifier, so every token it
 * matches in a matched line is a symbol the caller may want context about. A hit in a test file is
 * the test reference of that symbol, classified with the same path rule `explore` groups by.
 */
function matchedSymbols(
  items: readonly Evidence[],
  pattern: string,
  ignoreCase: boolean,
  max: number,
): MatchedSymbols {
  const matcher = new RegExp(pattern, ignoreCase ? "i" : "");
  const symbols: string[] = [];
  const tests = new Map<string, string[]>();
  for (const item of items) {
    if (item.kind !== "text-match") {
      continue;
    }
    const ref = item.refs[0];
    const isTest = ref !== undefined && classifyPath(ref.relativePath) === "test";
    for (const token of item.preview.match(IDENTIFIER_TOKEN) ?? []) {
      if (!matcher.test(token)) {
        continue;
      }
      if (!symbols.includes(token)) {
        if (symbols.length >= max) {
          continue;
        }
        symbols.push(token);
      }
      if (!isTest || ref === undefined) {
        continue;
      }
      const found = tests.get(token) ?? [];
      const location = `${ref.relativePath}:${String(ref.startLine)}-${String(ref.endLine)}`;
      if (found.length < GREP_ENRICHMENT_MAX_TESTS && !found.includes(location)) {
        found.push(location);
        tests.set(token, found);
      }
    }
  }
  return { symbols, tests };
}

/** Everything one enrichment uses, taken once so the call cannot be re-scoped while it runs. */
interface EnrichmentScope {
  readonly plan: AuthorizedPlan;
  readonly request: RequestContext;
  /** The path the caller's own grep was scoped to, workspace-relative; `.` is the whole root. */
  readonly searchPath: string;
  readonly deadlineAt: number;
  /** Read live, so an injected clock bounds the call the same way the shipped one does. */
  now(): number;
  /** Removes the abort listener; the enrichment never outlives its call. */
  close(): void;
}

interface EnrichmentCall {
  readonly toolCallId: string;
  readonly params: GrepReplacementInput;
  readonly signal: AbortSignal | undefined;
  readonly ctx: unknown;
}

type ScopeOpen =
  | { readonly status: "open"; readonly scope: EnrichmentScope }
  | { readonly status: "refused"; readonly reason: string };

/**
 * Opens the structural scope of one call: the plan, the workspace, the search scope of the native
 * call and the abort wiring. A refusal is a reason to print, never a failure of the grep answer.
 */
async function openScope(
  deps: GrepReplacementDeps,
  budgets: ExploreBudgets,
  call: EnrichmentCall,
): Promise<ScopeOpen> {
  const read = planOf(deps);
  if (read.status === "refused") {
    return read;
  }
  const cwd = cwdOf(call.ctx);
  if (cwd === undefined) {
    return { status: "refused", reason: "the host did not provide a working directory" };
  }
  const resolution = await deps.resolveWorkspace(cwd);
  if (resolution.status !== "resolved") {
    return {
      status: "refused",
      reason: `the workspace of ${cwd} cannot be resolved (${resolution.reason})`,
    };
  }
  const now = deps.now ?? Date.now;
  const workspace = resolution.workspace;
  // The structural context of a scoped grep follows the same path the caller searched; a path
  // outside the workspace authorizes nothing, so the plain answer stands.
  let searchPath = ".";
  if (call.params.path !== undefined) {
    const absolute = isAbsolute(call.params.path) ? resolvePath(call.params.path) : resolvePath(cwd, call.params.path);
    const asRelative = relative(workspace.root, absolute);
    if (asRelative.startsWith("..") || isAbsolute(asRelative)) {
      return { status: "refused", reason: `"${call.params.path}" is outside the workspace` };
    }
    searchPath = asRelative === "" ? "." : asRelative.replace(/\\/g, "/");
  }
  const controller = new AbortController();
  const abort = (): void => controller.abort();
  if (call.signal?.aborted === true) {
    controller.abort();
  } else {
    call.signal?.addEventListener("abort", abort, { once: true });
  }
  const { sessionId, branchId } = sessionIdsOf(call.ctx as ToolSessionContext | undefined);
  const defaults = read.plan.defaults;
  const remaining = Math.max(1, budgets.deadlineMs);
  return {
    status: "open",
    scope: {
      plan: read.plan,
      now,
      searchPath,
      deadlineAt: now() + remaining,
      request: {
        workspace,
        sessionId,
        branchId,
        callId: call.toolCallId,
        role: defaults.role,
        modelProfile: defaults.modelProfile,
        authorizedScope: {
          readRoots: [workspace.root],
          allowedTools: [...read.plan.tools],
          policyVersion: `grep:${GREP_REPLACEMENT_TOOL_NAME}`,
        },
        deadlineMs: remaining,
        signal: controller.signal,
      },
      close: () => call.signal?.removeEventListener("abort", abort),
    },
  };
}

function phaseContext(scope: EnrichmentScope, deadlineMs: number): RequestContext {
  return { ...scope.request, deadlineMs };
}

/**
 * The structural block of one call, or `undefined` when there is nothing to add. Every bound is
 * explicit: a pattern that is not one identifier never reaches a provider, more matches than the
 * bound reach no graph, and each symbol's categories are capped. A bound that applies states itself
 * in one line naming the alternative.
 */
async function structuralContext(
  deps: GrepReplacementDeps,
  budgets: ExploreBudgets,
  call: EnrichmentCall,
): Promise<string | undefined> {
  // A glob is the caller's scope, and the textual provider honours a path but not a glob: a symbol
  // from outside it would be a wrong answer with a confident face, so the block is not built at all.
  if (call.params.glob !== undefined) {
    return skippedNote(`the search is filtered by glob "${call.params.glob}"`);
  }
  if (!isIdentifierShapedGrepPattern(call.params.pattern)) {
    return skippedNote("the pattern is not one identifier");
  }
  const opened = await openScope(deps, budgets, call);
  if (opened.status === "refused") {
    return skippedNote(opened.reason);
  }
  const { scope } = opened;
  try {
    return await contextOf(budgets, scope, call);
  } finally {
    scope.close();
  }
}

async function contextOf(
  budgets: ExploreBudgets,
  scope: EnrichmentScope,
  call: EnrichmentCall,
): Promise<string | undefined> {
  const textual = scope.plan.providers.textual;
  if (textual === undefined) {
    return skippedNote("no text provider is composed");
  }
  const remaining = (): number => scope.deadlineAt - scope.now();
  if (remaining() <= 0) {
    return skippedNote(`the ${String(budgets.deadlineMs)} ms budget was already spent`);
  }
  const outcome = await textual.search(phaseContext(scope, Math.max(1, remaining())), {
    pattern: call.params.pattern,
    mode: call.params.literal === true ? "literal" : "regex",
    ...(call.params.ignoreCase === true ? { caseSensitive: false } : {}),
    // One past the bound, so "more than the bound" is provable instead of assumed.
    maxMatches: GREP_ENRICHMENT_MAX_HITS + 1,
    ...(scope.searchPath === "." ? {} : { paths: [scope.searchPath] }),
  });
  switch (outcome.status) {
    case "ok":
    case "partial":
    case "stale":
      break;
    case "no-matches":
    case "cancelled":
      // Nothing matched or the call is over: the plain answer is the whole answer.
      return undefined;
    case "timeout":
      return skippedNote(`the text search timed out after ${String(outcome.deadlineMs)} ms`);
    case "denied":
      return skippedNote(`the search scope was denied (${outcome.reason})`);
    case "unsupported":
      return skippedNote(`the text provider cannot search (${outcome.capability})`);
    case "backend-failure":
      return skippedNote(`the text search failed (${outcome.reason})`);
  }
  const items = outcome.value.items;
  if (items.length > GREP_ENRICHMENT_MAX_HITS) {
    return skippedNote(`the result has more than ${String(GREP_ENRICHMENT_MAX_HITS)} matches`);
  }
  const matched = matchedSymbols(items, call.params.pattern, call.params.ignoreCase === true, GREP_ENRICHMENT_MAX_SYMBOLS);
  if (matched.symbols.length === 0) {
    return undefined;
  }

  const lines: string[] = [];
  const reasons: string[] = [];
  for (const symbol of matched.symbols) {
    const left = remaining();
    if (left <= 0) {
      lines.push(`(remaining matched symbols were not enriched: the ${String(budgets.deadlineMs)} ms budget was spent)`);
      break;
    }
    const result = await retrieveExploration(
      { query: symbol, ctx: phaseContext(scope, Math.max(1, left)) },
      // A familiar tool must not pay a hidden index build: the enrichment path never asks for one,
      // so a missing index ends the block instead of creating it.
      { ...scope.plan.providers, lazyIndex: false, budgets, now: scope.now },
    );
    const answer = structuralAnswer(result);
    if (!answer.usable) {
      reasons.push(`${symbol}: ${answer.detail}`);
      continue;
    }
    const described = describeSymbol(symbol, result, matched.tests.get(symbol) ?? []);
    if (described.length > 1) {
      lines.push(...described);
    } else {
      reasons.push(`${symbol}: ${result.message ?? "only the symbol name was resolved"}`);
    }
  }
  if (lines.length === 0) {
    return skippedNote(reasons[0] ?? "no structural evidence was found for the matched symbols");
  }
  return [GREP_ENRICHMENT_BLOCK_START, ...lines, GREP_ENRICHMENT_BLOCK_END].join("\n");
}

/** The text of a native result, or `undefined` when it is not exactly one text block. */
function nativeText(result: { readonly content?: unknown }): string | undefined {
  const content = result.content;
  if (!Array.isArray(content) || content.length !== 1) {
    return undefined;
  }
  const block = content[0] as { type?: unknown; text?: unknown };
  return block.type === "text" && typeof block.text === "string" ? block.text : undefined;
}

export function createGrepReplacementTool(
  deps: GrepReplacementDeps,
): ToolDefinition<typeof GrepReplacementInputSchema, GrepToolDetails | undefined> {
  const budgets = mergeBudgets(deps.budgets);
  const execute: ToolDefinition<typeof GrepReplacementInputSchema, GrepToolDetails | undefined>["execute"] =
    async (toolCallId, params, signal, onUpdate, ctx) => {
      // The matching half is the host's own tool, for every call: its stream, its order, its
      // notices, its details and its errors are the ones the model already relies on.
      const native = createGrepToolDefinition(cwdOf(ctx) ?? process.cwd());
      const result = await native.execute(toolCallId, { ...params }, signal, onUpdate, ctx);
      if (deps.exposure === "hidden") {
        return result;
      }
      const text = nativeText(result);
      if (text === undefined) {
        return result;
      }
      let enrichment: string | undefined;
      try {
        enrichment = await structuralContext(deps, budgets, { toolCallId, params, signal, ctx });
      } catch {
        // The arm is additive: a structural failure never changes the answer already produced.
        enrichment = undefined;
      }
      if (enrichment === undefined) {
        return result;
      }
      // `details` and every other field of the native result stay exactly as the host built them.
      return { ...result, content: [{ type: "text", text: `${text}\n\n${enrichment}` }] };
    };

  return {
    ...nativeGrep,
    description: nativeGrep.description,
    promptSnippet: GREP_PROMPT_SNIPPET,
    promptGuidelines: [...GREP_PROMPT_GUIDELINES],
    parameters: GrepReplacementInputSchema,
    ...(deps.exposure === undefined ? {} : { exposure: deps.exposure }),
    execute,
  } as unknown as ToolDefinition<typeof GrepReplacementInputSchema, GrepToolDetails | undefined>;
}

/** Registers the tool; the composition decides whether the mode and the gate allow it. */
export function registerGrepReplacementTool(
  pi: Pick<ExtensionAPI, "registerTool">,
  deps: GrepReplacementDeps,
): { registered: boolean } {
  pi.registerTool(createGrepReplacementTool(deps));
  return { registered: true };
}
