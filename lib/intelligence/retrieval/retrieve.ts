import { relative } from "node:path";

import type { Evidence, Outcome, StaleLocation } from "../../../contracts/evidence.ts";
import type { KnowledgeProvider, StructuralProvider, TextSearchProvider } from "../../../contracts/ports.ts";
import type { RequestContext } from "../../../contracts/workspace.ts";
import type {
  ExploreContent,
  ExploreGroup,
  ExploreItem,
  ExploreProviderReport,
  ExploreProviderStatus,
  ExploreResult,
} from "../../../contracts/tools.ts";
import { explicitPathTerms, resolveIntent, structuralLookupTerms, wantsStructural, type ResolvedIntent } from "../intent/resolve.ts";
import {
  detectEvidenceIntents,
  distinctCodeAnchors,
  evidenceGroupsForIntents,
  type EvidenceIntent,
} from "../intent/requested.ts";
import { reciprocalRankFusion, type RankedInput } from "../ranking/rrf.ts";
import {
  dedupeCandidates,
  definesQueriedTerm,
  primaryEvidenceNames,
  selectGroups,
} from "../ranking/select.ts";
import { readSourceRange } from "../../workspace/source.ts";
import { resolveReadablePath } from "../../workspace/scope.ts";
import { DEFAULT_EXPLORE_BUDGETS, LOCATION_TOKEN_COST, asksForTests, estimateRenderedTokens, mergeBudgets, widenForEnumeration, widenForExplicitPaths, type ExploreBudgets } from "./budgets.ts";
import { TEST_GROUP_NOTE, formatExploreResult, renderItemLines, snippetLineKeys } from "./render.ts";
import { deriveContextPlan, narrowExploreBudgets, type ContextPlan } from "../context/plan.ts";
import { multilangGrammarForPath, multilangGrammarTier } from "../../code-intelligence/syntax-multilang.ts";
import { bareSymbolName, type Candidate } from "./candidates.ts";
import { combineStatus, decisionSummary, retrieveKnowledge } from "./knowledge.ts";
import {
  KNOWLEDGE_PROVIDER_NAME,
  appliedExpansion,
  applyPreliminaryResult,
  contentKindLabel,
  notedLimit,
  planExpansion,
  planPreliminarySearch,
  roundRouting,
  routeContent,
  type ContentRouting,
  type ExpansionObservation,
  type ExpansionSignal,
} from "./routing.ts";
import { selectEvidence } from "./selection.ts";
import { enrichTestCandidates } from "./test-intelligence.ts";
import { analyzeSemantics, type SemanticFileInput } from "../../code-intelligence/semantic-intelligence.ts";
import { knowledgeUnits, restatingUnits, unitVocabulary, type KnowledgeUnit } from "./units.ts";

/**
 * The one bounded retrieval call behind `explore`.
 *
 * The structural provider answers when its index is ready, ripgrep answers literal-looking queries always and
 * stands in for everything when the graph cannot, expansion is bounded and only happens while an
 * observable gap exists, and every returned range is verified against current bytes. Nothing here
 * throws: a provider failure is a limitation reported next to whatever evidence exists.
 */

/** Native JS/TS extensions served by the builtin AST extractor (verified-syntax tier). */
const JS_TS_EXTENSIONS: ReadonlySet<string> = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);

/** Default structural report label, kept for providers that declare none. */
export const STRUCTURAL_PROVIDER_NAME = "cie";
export const TEXTUAL_PROVIDER_NAME = "ripgrep";

/**
 * The structural report label for one call: an explicit deps override wins, then the
 * composed provider's declared `providerName`, then the `cie` default
 * (so unlabelled providers report under the shipped label).
 */
function structuralBaseLabel(deps: ExploreRetrievalDeps): string {
  return deps.structuralProviderName ?? deps.structural?.providerName ?? STRUCTURAL_PROVIDER_NAME;
}

/**
 * When a valued structural result reports delegation (`fallback:…` limits, as the CIE
 * provider emits), the structural coverage entry is renamed to name both providers
 * so a delegated answer is never presented as the
 * primary provider's own. Returns the entry's current (possibly upgraded) name.
 */
function upgradedStructuralName(
  state: State,
  baseLabel: string,
  provider: StructuralProvider | undefined,
  limits: readonly string[],
): string {
  const entry = state.providers.find((report) => report.role === "structural");
  const current = entry?.name ?? baseLabel;
  if (current !== baseLabel || !limits.some((limit) => limit.startsWith("fallback:"))) {
    return current;
  }
  const fallback = provider?.fallbackProviderName;
  const next = fallback === undefined ? `${baseLabel}-fallback` : `${baseLabel}+${fallback}-fallback`;
  if (entry !== undefined) {
    entry.name = next;
  }
  return next;
}

/**
 * Distinct structural candidates, whatever label their own evidence provenance carries
 * (a CIE primary and its delegated fallback items can coexist in one call). Textual and
 * knowledge candidates are the only other pools, identified by their provider names.
 */
function structuralCandidatesFrom(state: State): number {
  let count = 0;
  for (const candidate of state.candidates.values()) {
    if (candidate.provider !== TEXTUAL_PROVIDER_NAME && candidate.provider !== KNOWLEDGE_PROVIDER_NAME) {
      count += 1;
    }
  }
  return count;
}

/**
 * A query that asks for callers across re-exports (or transitive callers) names a set the one
 * bounded direct `relationships` round cannot prove: the provider reports direct callers of the
 * definition, and joining re-exported bindings to call sites would fabricate edges. Both halves
 * are required, so an ordinary "who calls X?" or a re-export-only question keeps its contract.
 */
const RE_EXPORT_DEMAND = /\b(?:re-?export(?:s|ed|ing)?|transitive(?:ly)?|barrel(?:s)?(?:\s+files?)?|indirect(?:ly)?)\b/i;
const CALLER_DEMAND = /\b(?:callers?|calls?|called|calling|imports?|importers?|invokes?|uses?|using|used)\b/i;
const EXCLUSION_CONNECTORS =
  String.raw`(?:(?:via|through|across|by|using|going\s+through|counting|including|with|any|the|all|of|from|or|and|just|only|callers?|calls?|transitive|indirect)\s+){0,4}`;
const EXCLUSIVE_CLAUSE = String.raw`re-?exports?|transitive(?:\s+callers?)?|barrel(?:\s+files?)?|indirect(?:\s+callers?)?`;
const EXPLICIT_NON_TRANSITIVE = new RegExp(
  String.raw`\b(?:not|no|without|exclude|excluding|except|omitting|omit|ignore|ignoring|rather\s+than|instead\s+of)\s+${EXCLUSION_CONNECTORS}(?:${EXCLUSIVE_CLAUSE})\b` +
    String.raw`|\b(?:${EXCLUSIVE_CLAUSE})\b[^?.]{0,24}\b(?:excluded|omitted|not\s+(?:included|required|wanted))\b`,
  "i",
);

function asksForTransitiveCallers(query: string): boolean {
  // A direct-only request excludes this limitation; common English paraphrases still name
  // either a caller/import/use demand and a re-export/transitive/barrel route to closure.
  return !EXPLICIT_NON_TRANSITIVE.test(query) && RE_EXPORT_DEMAND.test(query) && CALLER_DEMAND.test(query);
}

export interface ExploreRetrievalDeps {
  readonly structural?: StructuralProvider;
  /**
   * Report-label override for the structural provider, winning over its declared
   * `providerName`. Absent (the shipped wiring): the provider's own label, else the
   * `cie` default.
   */
  readonly structuralProviderName?: string;
  readonly textual?: TextSearchProvider;
  /** Composed only while knowledge retrieval is enabled; absent means the kinds cannot answer. */
  readonly knowledge?: KnowledgeProvider;
  /** True when the composed structural provider may create an index lazily. */
  readonly lazyIndex?: boolean;
  /** Bound of that lazy creation, for the limitation text. */
  readonly lazyIndexMs?: number;
  readonly budgets?: Partial<ExploreBudgets>;
  /**
   * Slice 1 planner gate (`features.plannerBudgets` at the composition). Absent/false is the
   * shipped call unchanged; true narrows budgets by the derived ContextPlan inside the shipped
   * hard ceilings and makes expansion tier-aware. Read once per call, never widened here.
   */
  readonly plannerBudgets?: boolean;
  /**
   * Test Intelligence gate (ADR-0020, `features.testIntelligence` at the composition).
   * Absent/false keeps the shipped call unchanged; true appends bounded signal-based
   * test-role labels for the shown items to the provider report detail. No execution,
   * no evidence, selection or completeness change.
   */
  readonly testIntelligence?: boolean;
  /**
   * Semantic Intelligence gate (ADR-0022, `features.semanticIntelligence` at the
   * composition). Absent/false keeps the shipped call unchanged; true appends bounded
   * syntactic-inferred contract hints for shown symbol signatures to the provider
   * report detail. Never a verified type; no LSP, process or dependency.
   */
  readonly semanticIntelligence?: boolean;
  readonly now?: () => number;
}

function gateOn(deps: ExploreRetrievalDeps, key: "testIntelligence" | "semanticIntelligence"): boolean {
  if (deps[key] === true) return true;
  return deps.structural?.[key] === true;
}

/**
 * Bounded gate-on annotations for the provider report detail (ADR-0020/0022): derived
 * only from the items already shown, capped, and never touching evidence, selection or
 * completeness. Gate off: this never runs and the result is byte-identical.
 */
function intelligenceDetailSuffix(request: ExploreRequest, deps: ExploreRetrievalDeps, groups: readonly ExploreGroup[]): string[] {
  void request;
  const suffixes: string[] = [];
  const items = groups.flatMap((g) => g.items);
  if (gateOn(deps, "testIntelligence") && items.length > 0) {
    const labels = enrichTestCandidates(items.map((item, i) => ({
      id: `shown-${String(i)}`,
      provider: "shown",
      operation: "shown",
      kind: item.kind,
      relativePath: item.relativePath,
      startLine: item.startLine,
      endLine: item.endLine,
      confidence: item.confidence,
      freshness: item.freshness,
      contentHash: "",
      rank: i,
      depth: 0,
      ...(item.symbol !== undefined ? { symbol: item.symbol } : {}),
      ...(item.signature !== undefined ? { signature: item.signature } : {}),
    })));

    const testish = labels.filter((l) => l.role !== "production" && l.role !== "unknown").slice(0, 5);
    suffixes.push(testish.length === 0
      ? "test-intelligence: no test roles among shown items (path/name signals only; nothing executed)"
      : `test-intelligence labels (signals only; nothing executed): ${testish.map((l) => `${l.role}/${l.framework}/${l.confidence} ${l.path}${l.symbol !== undefined ? `#${l.symbol}` : ""}`).join("; ")}`);
  }
  if (gateOn(deps, "semanticIntelligence")) {
    const symbolItems = items.filter((i) => i.kind === "symbol" && i.symbol !== undefined && i.signature !== undefined).slice(0, 10);
    if (symbolItems.length === 0) {
      suffixes.push("semantic-intelligence: no shown symbol signatures to summarize");
    } else {
      const byFile = new Map<string, SemanticFileInput["declarations"]>();
      for (const item of symbolItems) {
        const decl = { name: item.symbol as string, kind: (item.signature as string).includes("(") ? "function" : "variable", signature: item.signature as string };
        const list = [...(byFile.get(item.relativePath) ?? []), decl];
        byFile.set(item.relativePath, list);
      }
      const analysis = analyzeSemantics(
        { files: [...byFile.entries()].map(([path, declarations]) => ({ path, declarations })) },
        { maxContracts: 10, maxTypeAnnotations: 10, maxSymbolHints: 0 },
      );
      const hinted = analysis.contracts.filter((c) => c.returnType !== undefined || c.typeText !== undefined || c.generics.length > 0).slice(0, 5);
      suffixes.push(hinted.length === 0
        ? "semantic-intelligence: no parsed type annotations among shown signatures (syntactic only)"
        : `semantic-intelligence hints (syntactic-inferred, not verified): ${hinted.map((c) => `${c.file}#${c.name} ${c.confidence}${c.returnType !== undefined ? ` -> ${c.returnType.text}` : c.typeText !== undefined ? `: ${c.typeText}` : ""}`).join("; ")}`);
    }
  }
  return suffixes.map((s) => s.slice(0, 600));
}

export interface ExploreRequest {
  readonly query: string;
  readonly scope?: string;
  /**
   * The optional content selector. Absent is the shipped call: code evidence only, no knowledge
   * provider is reached and no knowledge state is reported, so the result stays what it was.
   */
  readonly content?: ExploreContent;
  /**
   * The evidence intents one query explicitly requested (multi-intent search). Absent is the
   * shipped call: expansion follows the resolved intent and selection keeps its order. When
   * present, expansion follows the requested direction union (flow callees only when flow is
   * requested), the requested groups lead selection, and a group with no evidence is named
   * unresolved instead of the answer claiming completeness.
   */
  readonly requestedEvidence?: readonly EvidenceIntent[];
  /**
   * Surrounding source lines to include with non-primary items (the `search` tool's
   * dual-purpose `context`, 0–5). Absent or 0 is the shipped shaping: only primary items
   * carry snippets. Values are clamped to 0–5 here so direct callers cannot widen the bound.
   */
  readonly context?: number;
  readonly ctx: RequestContext;
}

interface State {
  readonly limits: string[];
  readonly unresolved: string[];
  readonly stale: StaleLocation[];
  readonly providers: ExploreProviderReport[];
  readonly candidates: Map<string, Candidate>;
  readonly lists: RankedInput[];
  truncated: boolean;
}

/** What the knowledge pool of one call reported, kept so the final decision can be published. */
interface KnowledgeReportState {
  status: ExploreProviderStatus | undefined;
  /** Pool-specific detail, never the routing summary: that is read from the routing itself. */
  detail: string | undefined;
  readonly units: KnowledgeUnit[];
  /** The novelty signal, once the ranker's restatement set is known. */
  novelty: string | undefined;
}

function emptyState(): State {
  return {
    limits: [],
    unresolved: [],
    stale: [],
    providers: [],
    candidates: new Map(),
    lists: [],
    truncated: false,
  };
}

function baseResult(
  request: ExploreRequest,
  intent: ResolvedIntent,
  budgets: ExploreBudgets,
  state: State,
  outcome: ExploreResult["outcome"],
  estimatedTokens = 0,
  message?: string,
): ExploreResult {
  const unresolved = [...new Set(state.unresolved)];
  const limits = [...new Set(state.limits)];
  const known = outcome === "found" || outcome === "empty";
  const completeness = known
    ? limits.length === 0 && unresolved.length === 0 && state.stale.length === 0 && !state.truncated
      ? "complete-within-scope"
      : "partial"
    : "unknown";
  return {
    outcome,
    query: request.query,
    ...(request.scope === undefined ? {} : { scope: request.scope }),
    intent: {
      shape: intent.shape,
      mode: intent.mode,
      ...(intent.ambiguities.length === 0 ? {} : { ambiguous: true }),
    },
    groups: [],
    coverage: {
      completeness,
      unresolved,
      limits,
      providers: [...state.providers],
      estimatedTokens,
      truncated: state.truncated,
      deadlineMs: budgets.deadlineMs,
    },
    ...(message === undefined ? {} : { message }),
  };
}

/** Outcomes that explain a gap without carrying a value, plus the valued ones. */
function terminalMessage(outcome: Outcome<unknown>): string | undefined {
  switch (outcome.status) {
    case "unsupported":
      return `unsupported capability: ${outcome.capability}`;
    case "denied":
      return `denied: ${outcome.reason}`;
    case "timeout":
      return `timeout after ${String(outcome.deadlineMs)} ms`;
    case "cancelled":
      return "cancelled";
    case "backend-failure":
      return `backend failure (${outcome.reason}): ${outcome.detail}`;
    default:
      return undefined;
  }
}

function setProvider(state: State, report: ExploreProviderReport): void {
  // One report per provider name: the knowledge pool is a third provider, not a role override.
  const existing = state.providers.findIndex((provider) => provider.name === report.name);
  const next = report;
  if (existing === -1) {
    state.providers.push(next);
  } else {
    state.providers[existing] = next;
  }
}

function candidateFrom(
  evidence: Evidence,
  provider: string,
  operation: string,
  rank: number,
  depth: number,
  direction?: Candidate["direction"],
  fromProvenance = false,
): Candidate | undefined {
  const ref = evidence.refs[0];
  if (ref === undefined) {
    return undefined;
  }
  // Structural evidence carries its real provider/operation in its provenance (the
  // provider that actually answered — primary or delegated fallback); the call-site
  // values remain the default for evidence that declares none.
  const base = {
    id: evidence.id,
    provider: fromProvenance && evidence.provenance.provider.length > 0 ? evidence.provenance.provider : provider,
    operation:
      fromProvenance && evidence.provenance.operation.length > 0 ? evidence.provenance.operation : operation,
    relativePath: ref.relativePath,
    startLine: ref.startLine,
    endLine: ref.endLine,
    confidence: evidence.confidence,
    freshness: evidence.freshness,
    contentHash: ref.contentHash,
    ...(ref.contentKind === undefined ? {} : { contentKind: ref.contentKind }),
    rank,
    depth,
  } as const;
  switch (evidence.kind) {
    case "symbol":
      // An import or file node names a location, not a definition: it is a reference and is
      // never rendered as a symbol or given a primary slot.
      if (evidence.symbolKind === "import" || evidence.symbolKind === "file") {
        return { ...base, kind: "source" };
      }
      return {
        ...base,
        kind: "symbol",
        symbol: evidence.name,
        symbolKind: evidence.symbolKind,
        ...(evidence.signature === undefined ? {} : { signature: evidence.signature }),
      };
    case "source":
      return { ...base, kind: "source", ...(ref.symbol === undefined ? {} : { symbol: ref.symbol }) };
    case "relation":
      // The provider marks an import-only entry as `references`: a location that mentions the
      // symbol, not a call edge and not a caller.
      if (evidence.relation === "references") {
        return { ...base, kind: "source" };
      }
      return {
        ...base,
        kind: "relation",
        relation: evidence.relation,
        direction: direction ?? "callers",
        symbol: direction === "callees" ? evidence.to : evidence.from,
        relatedSymbol: direction === "callees" ? evidence.from : evidence.to,
      };
    case "text-match":
      return { ...base, kind: "text-match", preview: evidence.preview };
    // A knowledge extraction keeps its unit in the ref and its kind in the pool: the item is a
    // location with provenance, so it reuses the source shape without claiming to be code.
    case "document-section":
    case "configuration":
      return { ...base, kind: "source" };
    default:
      return undefined;
  }
}

function collectEvidence(
  state: State,
  items: readonly Evidence[],
  provider: string,
  operation: string,
  depth: number,
  direction?: Candidate["direction"],
  fromProvenance = false,
): string[] {
  const ids: string[] = [];
  for (const [index, evidence] of items.entries()) {
    const candidate = candidateFrom(evidence, provider, operation, index, depth, direction, fromProvenance);
    if (candidate === undefined || state.candidates.has(candidate.id)) {
      ids.push(evidence.id);
      continue;
    }
    state.candidates.set(candidate.id, candidate);
    ids.push(candidate.id);
  }
  return ids;
}

/** Distinct candidates one provider contributed; the observation the selection decides on. */
function candidatesFrom(state: State, provider: string): number {
  let count = 0;
  for (const candidate of state.candidates.values()) {
    if (candidate.provider === provider) {
      count += 1;
    }
  }
  return count;
}

function insideScope(relativePath: string, prefix: string | undefined): boolean {
  if (prefix === undefined) {
    return true;
  }
  return relativePath === prefix || relativePath.startsWith(`${prefix}/`);
}

function textPatterns(
  intent: ResolvedIntent,
  query: string,
  budgets: ExploreBudgets,
): Array<{ pattern: string; mode: "literal" }> {
  const patterns: string[] = [];
  if (intent.shape === "literal" && intent.literal !== undefined) {
    patterns.push(intent.literal);
  } else if (intent.shape === "file-path" || intent.shape === "stack-trace") {
    patterns.push(intent.path ?? query);
  } else {
    patterns.push(...intent.terms);
  }
  return [...new Set(patterns.filter((pattern) => pattern.trim().length > 0))]
    .slice(0, budgets.maxTerms)
    .map((pattern) => ({ pattern, mode: "literal" as const }));
}

/**
 * Text matches arrive in the provider's traversal order, which carries no relevance: two runs
 * over the same files can present the same matches in a different order. The pipeline therefore
 * orders them itself (path, then line, then id) and applies its own candidate bound here, so the
 * provider's arrival order can never decide which evidence survives.
 */
function orderTextMatches(items: readonly Evidence[], limit: number, limits: string[]): Evidence[] {
  const ordered = [...items].sort((left, right) => {
    const leftRef = left.refs[0];
    const rightRef = right.refs[0];
    const leftPath = leftRef?.relativePath ?? "";
    const rightPath = rightRef?.relativePath ?? "";
    if (leftPath !== rightPath) {
      return leftPath < rightPath ? -1 : 1;
    }
    return (
      (leftRef?.startLine ?? 0) - (rightRef?.startLine ?? 0) ||
      (leftRef?.endLine ?? 0) - (rightRef?.endLine ?? 0) ||
      left.id.localeCompare(right.id)
    );
  });
  if (ordered.length <= limit) {
    return ordered;
  }
  limits.push(`match-limit:${String(limit)}`);
  return ordered.slice(0, limit);
}

export async function retrieveExploration(
  request: ExploreRequest,
  deps: ExploreRetrievalDeps = {},
): Promise<ExploreResult> {
  const now = deps.now ?? Date.now;
  const state = emptyState();
  const intent = resolveIntent(request.query);
  // A question that asks for a set must not be cut by the caps that bound a lookup's relevance answer.
  const baseBudgets = widenForEnumeration(request.query, mergeBudgets(deps.budgets));
  // Explicit file names outrank the default two-term lookup window.
  const widenedBudgets = widenForExplicitPaths(explicitPathTerms(intent), baseBudgets);
  // Slice 1: only behind the gate, the plan narrows. Ceilings are the smaller of what this call
  // would otherwise have run with and the shipped hard ceilings, so the plan can never widen a
  // call (enumeration/explicit-path widening included) past either bound. Off: `widenedBudgets`
  // passes through untouched and no plan is derived.
  let plannerPlan: ContextPlan | undefined;
  let budgets = widenedBudgets;
  if (deps.plannerBudgets === true) {
    plannerPlan = deriveContextPlan({
      query: request.query,
      request: { role: request.ctx.role, modelProfile: request.ctx.modelProfile, deadlineMs: request.ctx.deadlineMs },
    });
    const ceilings: ExploreBudgets = {
      initialCandidates: Math.min(widenedBudgets.initialCandidates, DEFAULT_EXPLORE_BUDGETS.initialCandidates),
      maxModelTokens: Math.min(widenedBudgets.maxModelTokens, DEFAULT_EXPLORE_BUDGETS.maxModelTokens),
      maxItems: Math.min(widenedBudgets.maxItems, DEFAULT_EXPLORE_BUDGETS.maxItems),
      snippetMaxLines: Math.min(widenedBudgets.snippetMaxLines, DEFAULT_EXPLORE_BUDGETS.snippetMaxLines),
      snippetMaxItems: Math.min(widenedBudgets.snippetMaxItems, DEFAULT_EXPLORE_BUDGETS.snippetMaxItems),
      primarySlots: Math.min(widenedBudgets.primarySlots, DEFAULT_EXPLORE_BUDGETS.primarySlots),
      perGroupLimit: Math.min(widenedBudgets.perGroupLimit, DEFAULT_EXPLORE_BUDGETS.perGroupLimit),
      expansionTargets: Math.min(widenedBudgets.expansionTargets, DEFAULT_EXPLORE_BUDGETS.expansionTargets),
      expansionLimit: Math.min(widenedBudgets.expansionLimit, DEFAULT_EXPLORE_BUDGETS.expansionLimit),
      deadlineMs: Math.min(widenedBudgets.deadlineMs, DEFAULT_EXPLORE_BUDGETS.deadlineMs),
      lazyInitMs: Math.min(widenedBudgets.lazyInitMs, DEFAULT_EXPLORE_BUDGETS.lazyInitMs),
      maxTerms: Math.min(widenedBudgets.maxTerms, DEFAULT_EXPLORE_BUDGETS.maxTerms),
      knowledgeCandidates: Math.min(widenedBudgets.knowledgeCandidates, DEFAULT_EXPLORE_BUDGETS.knowledgeCandidates),
      knowledgeSlots: Math.min(widenedBudgets.knowledgeSlots, DEFAULT_EXPLORE_BUDGETS.knowledgeSlots),
    };
    budgets = narrowExploreBudgets(plannerPlan, ceilings);
    // Explicitly named files are the caller's own terms, not planner discretion: narrowing may
    // shrink every other budget inside the ceilings, but it never drops a named path silently.
    // Preserve the shipped explicit-path allowance (up to five named paths, within the plan's
    // hard maxTerms cap of five) and name any path still cut past it as a limit instead.
    const explicitPaths = explicitPathTerms(intent);
    const preservedTerms = Math.min(5, explicitPaths.length);
    if (budgets.maxTerms < preservedTerms) {
      budgets = { ...budgets, maxTerms: preservedTerms };
    }
    const basenameOf = (p: string): string => p.slice(p.lastIndexOf("/") + 1);
    const plannedText = textPatterns(intent, request.query, budgets);
    const plannedStructural = structuralLookupTerms(intent).slice(0, budgets.maxTerms);
    for (const dropped of explicitPaths) {
      const searched =
        plannedText.some((pattern) => pattern.pattern === dropped || basenameOf(pattern.pattern) === basenameOf(dropped)) ||
        plannedStructural.some((term) => term === dropped || basenameOf(term) === basenameOf(dropped));
      if (!searched) {
        state.limits.push(`planner-budget-dropped-explicit-path:${basenameOf(dropped)}`);
      }
    }
  }
  // The selector decides which providers this call may reach before anything is asked. Absent, it
  // is exactly the shipped call: both code providers, no knowledge provider, no knowledge report.
  let routing = routeContent(intent, request.content, budgets.maxTerms);
  const structuralProvider = routing.structural ? deps.structural : undefined;
  const structuralBaseName = structuralBaseLabel(deps);
  let structuralName = structuralBaseName;
  const textualProvider = routing.textual ? deps.textual : undefined;
  /** Shown when a composed provider was not asked, so a narrowed call is never a silent skip. */
  const restricted = `content=${routing.selection} restricted this call to ${contentKindLabel(
    routing.kinds,
  )} evidence`;
  const startedAt = now();
  const deadlineAt = startedAt + Math.min(request.ctx.deadlineMs, budgets.deadlineMs);
  const remaining = (): number => deadlineAt - now();

  const finish = (outcome: ExploreResult["outcome"], message?: string): ExploreResult => {
    // Terminal branches (denied/cancelled/timeout/error) carry no shaped items to price during
    // shaping, so price the exact rendered text here: the structured estimate must equal the
    // Budget number the renderer prints for these branches too, never a stale 0.
    let result = baseResult(request, intent, budgets, state, outcome, 0, message);
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const priced = estimateRenderedTokens(formatExploreResult(result));
      if (priced === result.coverage.estimatedTokens) {
        break;
      }
      result = { ...result, coverage: { ...result.coverage, estimatedTokens: priced } };
    }
    return result;
  };

  try {
    if (request.ctx.signal.aborted) {
      return finish("cancelled", "the call was cancelled before retrieval started");
    }

    let ctx = request.ctx;
    let scopePrefix: string | undefined = request.scope === undefined ? undefined : request.scope;
    if (request.scope !== undefined) {
      const guarded = await resolveReadablePath(request.ctx.authorizedScope, request.ctx.workspace, request.scope);
      if (guarded.status === "denied") {
        state.unresolved.push(`${request.scope}: ${guarded.detail}`);
        return finish("denied", `scope "${request.scope}" is not readable (${guarded.reason})`);
      }
      const asRelative = relative(request.ctx.workspace.root, guarded.realPath);
      scopePrefix = asRelative === "" ? undefined : asRelative;
      // Keep the caller's workspace read roots for providers: a scoped search still needs the
      // provider to scan/index the workspace, while `scopePrefix` restricts every emitted item
      // (and providers receive paths/scope filters below). Narrowing readRoots to the scope path
      // made CIE deny its own workspace root for file/dir scopes and fall back to text.
    }

    if (remaining() <= 0) {
      state.limits.push(`time-budget:exhausted:${String(budgets.deadlineMs)}ms`);
      return finish("timeout", `the ${String(budgets.deadlineMs)} ms retrieval budget was already spent`);
    }

    const phaseContext = (): RequestContext => ({ ...ctx, deadlineMs: Math.max(1, remaining()) });

    // ---- structural -------------------------------------------------------
    let structuralUsable = false;
    if (structuralProvider === undefined) {
      setProvider(state, {
        name: structuralName,
        role: "structural",
        status: "skipped",
        detail:
          deps.structural === undefined ? "no structural provider is composed" : restricted,
      });
    } else {
      const structural = structuralProvider;
      const opened = await safeCall(() => structural.open(phaseContext()));
      if (opened.status === "failed") {
        setProvider(state, {
          name: structuralName,
          role: "structural",
          status: "failed",
          detail: opened.error,
        });
        state.limits.push(`structural-error:${opened.error}`);
      } else {
        const open = opened.value;
        switch (open.status) {
          case "ready":
            structuralUsable = true;
            setProvider(state, { name: structuralName, role: "structural", status: "answered" });
            break;
          case "dirty":
            structuralUsable = true;
            setProvider(state, {
              name: structuralName,
              role: "structural",
              status: "answered",
              detail: "the index reports pending changes",
            });
            state.limits.push("index-dirty");
            break;
          case "degraded":
            structuralUsable = true;
            setProvider(state, {
              name: structuralName,
              role: "structural",
              status: "answered",
              detail: open.detail,
            });
            state.limits.push(`index-degraded:${open.detail}`);
            break;
          case "missing":
            setProvider(state, {
              name: structuralName,
              role: "structural",
              status: "not-initialized",
              detail: open.detail,
            });
            state.limits.push("structural-index-not-initialized");
            if (deps.lazyIndex === true) {
              state.limits.push(`lazy-index-attempt:${String(deps.lazyIndexMs ?? budgets.lazyInitMs)}ms`);
            }
            state.unresolved.push("the structural index is not initialized; text evidence only");
            break;
          case "unavailable":
            setProvider(state, {
              name: structuralName,
              role: "structural",
              status: "unavailable",
              detail: open.detail,
            });
            state.limits.push(`structural-provider-unavailable:${open.detail}`);
            state.unresolved.push(`the structural provider is unavailable: ${open.detail}`);
            break;
          case "failed":
            setProvider(state, {
              name: structuralName,
              role: "structural",
              status: "failed",
              detail: open.detail,
            });
            state.limits.push(`structural-failed:${open.detail}`);
            break;
        }
      }
    }

    if (request.ctx.signal.aborted) {
      return finish("cancelled", "the call was cancelled during structural retrieval");
    }

    if (structuralUsable && structuralProvider !== undefined && wantsStructural(intent)) {
      const structural = structuralProvider;
      let asked = 0;
      let found = 0;
      let terminal = false;
      for (const term of structuralLookupTerms(intent).slice(0, budgets.maxTerms)) {
        if (remaining() <= 0) {
          state.limits.push("time-budget:exhausted");
          break;
        }
        const outcome = await safeCall(() =>
          structural.search(phaseContext(), { term, limit: budgets.initialCandidates }),
        );
        if (outcome.status === "failed") {
          state.limits.push(`structural-error:${outcome.error}`);
          setProvider(state, {
            name: structuralName,
            role: "structural",
            status: "failed",
            detail: outcome.error,
          });
          terminal = true;
          break;
        }
        asked += 1;
        const value = outcome.value;
        if (value.status === "cancelled") {
          return finish("cancelled", "the structural query was cancelled");
        }
        if (value.status === "timeout") {
          state.limits.push(`structural-timeout:${String(value.deadlineMs)}`);
          setProvider(state, {
            name: structuralName,
            role: "structural",
            status: "timeout",
            detail: `after ${String(value.deadlineMs)} ms`,
          });
          terminal = true;
          break;
        }
        const message = terminalMessage(value);
        if (message !== undefined) {
          state.limits.push(`structural-${value.status}:${message}`);
          if (value.status === "backend-failure" && value.reason === "missing-index") {
            setProvider(state, {
              name: structuralName,
              role: "structural",
              status: "not-initialized",
              detail: value.detail,
            });
          } else if (value.status === "backend-failure" && value.reason === "missing-backend") {
            setProvider(state, {
              name: structuralName,
              role: "structural",
              status: "unavailable",
              detail: value.detail,
            });
          } else {
            setProvider(state, {
              name: structuralName,
              role: "structural",
              status: value.status === "unsupported" ? "unsupported" : value.status === "denied" ? "denied" : "failed",
              detail: message,
            });
          }
          structuralUsable = false;
          terminal = true;
          break;
        }
        if (value.status !== "unsupported" && "value" in value) {
          for (const limit of value.value.limits) {
            state.limits.push(limit);
          }
          for (const entry of value.value.unresolved) {
            state.unresolved.push(entry);
          }
          structuralName = upgradedStructuralName(state, structuralBaseName, deps.structural, value.value.limits);
          if (value.status === "stale") {
            for (const stale of value.stale) {
              state.stale.push(stale);
              state.limits.push(`stale:${stale.relativePath}:${stale.reason}`);
            }
          }
          const items = value.value.items.filter((item) =>
            item.refs.every((ref) => insideScope(ref.relativePath, scopePrefix)),
          );
          if (items.length < value.value.items.length) {
            state.limits.push(`scope-filtered:${scopePrefix ?? ""}`);
          }
          found += items.length;
          const ids = collectEvidence(state, items, structuralName, "query --json", 0, undefined, true);
          if (ids.length > 0) {
            state.lists.push({ source: `${structuralName}:${term}`, ids });
          }
        }
      }
      if (asked > 0 && !terminal) {
        setProvider(state, {
          name: structuralName,
          role: "structural",
          status: found > 0 ? "answered" : "no-matches",
          ...(found > 0 ? {} : { detail: "no symbol matched the query" }),
        });
      }
    }

    if (request.ctx.signal.aborted) {
      return finish("cancelled", "the call was cancelled before textual retrieval");
    }

    // ---- textual ----------------------------------------------------------
    // The graph answers definitions. A name can also occur as configuration, a member, a string
    // or a file the graph does not model, so a structural answer without an exact definition of
    // the queried name does not make the literal text path unnecessary.
    const wantsText =
      intent.mode !== "structural" ||
      !structuralUsable ||
      !definesQueriedTerm([...state.candidates.values()], structuralLookupTerms(intent));
    if (textualProvider === undefined) {
      setProvider(state, {
        name: TEXTUAL_PROVIDER_NAME,
        role: "textual",
        status: "skipped",
        detail: deps.textual === undefined ? "no textual provider is composed" : restricted,
      });
    } else if (!wantsText) {
      setProvider(state, {
        name: TEXTUAL_PROVIDER_NAME,
        role: "textual",
        status: "skipped",
        detail: "structural evidence answered the query",
      });
    } else {
      if (intent.mode === "structural" && !structuralUsable) {
        state.limits.push("text-fallback:structural-unavailable");
      }
      const textual = textualProvider;
      let asked = 0;
      let found = 0;
      let terminal = false;
      for (const pattern of textPatterns(intent, request.query, budgets)) {
        if (remaining() <= 0) {
          state.limits.push("time-budget:exhausted");
          break;
        }
        const outcome = await safeCall(() =>
          textual.search(phaseContext(), {
            pattern: pattern.pattern,
            mode: pattern.mode,
            ...(scopePrefix === undefined ? {} : { paths: [scopePrefix] }),
          }),
        );
        if (outcome.status === "failed") {
          state.limits.push(`textual-error:${outcome.error}`);
          setProvider(state, {
            name: TEXTUAL_PROVIDER_NAME,
            role: "textual",
            status: "failed",
            detail: outcome.error,
          });
          break;
        }
        asked += 1;
        const value = outcome.value;
        if (value.status === "cancelled") {
          return finish("cancelled", "the textual query was cancelled");
        }
        if (value.status === "timeout") {
          state.limits.push(`textual-timeout:${String(value.deadlineMs)}`);
          setProvider(state, {
            name: TEXTUAL_PROVIDER_NAME,
            role: "textual",
            status: "timeout",
            detail: `after ${String(value.deadlineMs)} ms`,
          });
          terminal = true;
          break;
        }
        const message = terminalMessage(value);
        if (message !== undefined) {
          state.limits.push(`textual-${value.status}:${message}`);
          setProvider(state, {
            name: TEXTUAL_PROVIDER_NAME,
            role: "textual",
            status:
              value.status === "backend-failure"
                ? value.reason === "missing-backend"
                  ? "unavailable"
                  : "failed"
                : value.status === "denied"
                  ? "denied"
                  : "failed",
            detail: message,
          });
          terminal = true;
          break;
        }
        if (value.status !== "unsupported" && "value" in value) {
          for (const limit of value.value.limits) {
            state.limits.push(limit);
          }
          for (const entry of value.value.unresolved) {
            state.unresolved.push(entry);
          }
          const items = value.value.items.filter((item) =>
            item.refs.every((ref) => insideScope(ref.relativePath, scopePrefix)),
          );
          if (items.length < value.value.items.length) {
            state.limits.push(`scope-filtered:${scopePrefix ?? ""}`);
          }
          const ordered = orderTextMatches(items, budgets.initialCandidates, state.limits);
          found += ordered.length;
          const ids = collectEvidence(state, ordered, TEXTUAL_PROVIDER_NAME, "rg --json", 0);
          if (ids.length > 0) {
            state.lists.push({ source: `${TEXTUAL_PROVIDER_NAME}:${pattern.pattern}`, ids });
          }
        }
      }
      if (asked > 0 && !terminal) {
        setProvider(state, {
          name: TEXTUAL_PROVIDER_NAME,
          role: "textual",
          status: found > 0 ? "answered" : "no-matches",
          ...(found > 0 ? {} : { detail: "no text matched the query" }),
        });
      }
    }

    // ---- knowledge --------------------------------------------------------
    // Documentation and configuration are their own candidate pool beside the code pools. The
    // selector decided whether this call may reach them; each provider state is reported next to
    // that decision, and a call without the selector reports nothing here at all. The routing's
    // third step runs here: one bounded preliminary round is spent only when the leading side
    // answered nothing and the automatic decision was ambiguous.
    const knowledge: KnowledgeReportState = {
      status: undefined,
      detail: undefined,
      units: [],
      novelty: undefined,
    };
    // True when a pool answered nothing, the observable half of the plan's "no-matches while an
    // eligible resource exists" expansion signal.
    let knowledgeNoMatches = false;

    const codeCandidates = (): number =>
      structuralCandidatesFrom(state) + candidatesFrom(state, TEXTUAL_PROVIDER_NAME);

    /**
     * One knowledge round: discovery, bounded extraction, and the evidence it produced. The two
     * later steps reuse it, so a preliminary or expanded round reports exactly like the first one
     * and no extraction state is ever summarised as a silent no-match.
     */
    const collectKnowledge = async (
      round: ContentRouting,
      depth: number,
    ): Promise<"ok" | "cancelled"> => {
      if (deps.knowledge === undefined || !round.knowledge) {
        knowledge.status = combineStatus(knowledge.status, "skipped");
        if (round.knowledge) {
          state.limits.push("knowledge-provider-missing");
          state.unresolved.push(
            "the knowledge provider is not composed; documentation and configuration were not searched",
          );
        }
        return "ok";
      }
      const pool = await retrieveKnowledge({
        provider: deps.knowledge,
        routing: round,
        ctx,
        budgets,
        remaining,
        ...(scopePrefix === undefined ? {} : { scope: scopePrefix }),
      });
      if (pool.status === "cancelled") {
        return "cancelled";
      }
      for (const limit of pool.pool.limits) {
        state.limits.push(limit);
      }
      for (const entry of pool.pool.unresolved) {
        state.unresolved.push(entry);
      }
      knowledge.status = combineStatus(knowledge.status, pool.pool.report.status);
      if (pool.pool.detail !== undefined) {
        knowledge.detail =
          knowledge.detail === undefined ? pool.pool.detail : `${knowledge.detail}; ${pool.pool.detail}`;
      }
      knowledge.units.push(...knowledgeUnits(pool.pool.items));
      knowledgeNoMatches = knowledge.status === "no-matches";
      const ids = collectEvidence(
        state,
        pool.pool.items,
        KNOWLEDGE_PROVIDER_NAME,
        depth === 0 ? "extract" : "extract:expand",
        depth,
      );
      if (ids.length > 0) {
        state.lists.push({ source: `${KNOWLEDGE_PROVIDER_NAME}:${round.terms.join(" ")}`, ids });
      }
      return "ok";
    };

    /** One bounded text search for a name a retrieved document referenced. */
    const expandCode = async (term: string): Promise<"ok" | "cancelled"> => {
      const textual = textualProvider;
      if (textual === undefined) {
        return "ok";
      }
      const outcome = await safeCall(() =>
        textual.search(phaseContext(), {
          pattern: term,
          mode: "literal",
          ...(scopePrefix === undefined ? {} : { paths: [scopePrefix] }),
        }),
      );
      if (outcome.status === "failed") {
        state.limits.push(`textual-error:${outcome.error}`);
        return "ok";
      }
      const value = outcome.value;
      if (value.status === "cancelled") {
        return "cancelled";
      }
      const message = terminalMessage(value);
      if (message !== undefined) {
        state.limits.push(`textual-expansion:${message}`);
        return "ok";
      }
      if (value.status === "unsupported" || !("value" in value)) {
        return "ok";
      }
      for (const limit of value.value.limits) {
        state.limits.push(limit);
      }
      if (value.status === "stale") {
        for (const stale of value.stale) {
          state.stale.push(stale);
          state.limits.push(`stale:${stale.relativePath}:${stale.reason}`);
        }
      }
      const items = value.value.items.filter((item) =>
        item.refs.every((ref) => insideScope(ref.relativePath, scopePrefix)),
      );
      const ordered = orderTextMatches(items, budgets.initialCandidates, state.limits);
      const ids = collectEvidence(state, ordered, TEXTUAL_PROVIDER_NAME, "rg --json:expand", 1);
      if (ids.length > 0) {
        state.lists.push({ source: `${TEXTUAL_PROVIDER_NAME}:expand:${term}`, ids });
      }
      return "ok";
    };

    /**
     * The result states the decision the call ended with: its step, its reason and the signals it
     * rested on, beside the pool's own state and the novelty signal when one was recorded.
     */
    const publishKnowledge = (): void => {
      if (request.content === undefined) {
        return;
      }
      const parts = [decisionSummary(routing)];
      if (knowledge.detail !== undefined) {
        parts.push(knowledge.detail);
      }
      if (knowledge.novelty !== undefined) {
        parts.push(knowledge.novelty);
      }
      setProvider(state, {
        name: KNOWLEDGE_PROVIDER_NAME,
        role: "textual",
        status: knowledge.status ?? "skipped",
        detail: parts.join("; "),
      });
    };

    if (request.content !== undefined) {
      if (routing.knowledge) {
        if ((await collectKnowledge(routing, 0)) === "cancelled") {
          return finish("cancelled", "the call was cancelled during knowledge retrieval");
        }
      } else {
        const plan = planPreliminarySearch(routing, {
          leadingUsable: codeCandidates() > 0,
          knowledge: deps.knowledge !== undefined,
          remainingMs: remaining(),
        });
        if (plan.status === "run") {
          const round = roundRouting(routing, {
            kinds: plan.kinds,
            step: "evidence-based-selection",
            reason: plan.reason,
            signal: plan.signal,
          });
          if ((await collectKnowledge(round, 0)) === "cancelled") {
            return finish("cancelled", "the call was cancelled during the preliminary search");
          }
          routing = applyPreliminaryResult(round, knowledge.units.length);
        } else {
          if (plan.status === "skipped") {
            state.limits.push(plan.limit);
            routing = notedLimit(routing, plan.limit);
          }
          knowledge.status = combineStatus(knowledge.status, "skipped");
        }
      }
      publishKnowledge();
    }

    if (request.ctx.signal.aborted) {
      return finish("cancelled", "the call was cancelled before expansion");
    }

    // ---- observable-signal expansion --------------------------------------
    // Step four: one extra round, on one gap the evidence already shows, only for an automatic
    // decision (an explicit selector is the caller's decision and is never second-guessed). The
    // round shares the call's candidate and output budgets and its deadline; a gap that cannot be
    // acted on is stated as a limit instead of being dropped.
    if (request.content !== undefined && routing.selection === "auto") {
      const observe = (alreadyExpanded: boolean, acted?: ExpansionSignal): ExpansionObservation => ({
        codeCandidates: codeCandidates(),
        codeDefinesTerm: definesQueriedTerm([...state.candidates.values()], structuralLookupTerms(intent)),
        codeNames: new Set(primaryEvidenceNames([...state.candidates.values()]).keys()),
        terms: intent.terms,
        vocabulary: unitVocabulary(knowledge.units, intent.terms),
        asked: routing.kinds,
        noMatches: knowledgeNoMatches,
        remainingMs: remaining(),
        textual: textualProvider !== undefined,
        knowledge: deps.knowledge !== undefined,
        alreadyExpanded,
        ...(acted === undefined ? {} : { actedSignal: acted }),
      });

      let plan = planExpansion(routing, observe(false));
      if (plan.status === "expand") {
        const before = routing;
        routing = appliedExpansion(routing, plan);
        if (plan.target === "knowledge") {
          const round = roundRouting(before, {
            kinds: plan.kinds,
            terms: plan.terms,
            step: "adaptive-expansion",
            reason: plan.reason,
            signal: `expansion:${plan.signal}`,
          });
          if ((await collectKnowledge(round, 1)) === "cancelled") {
            return finish("cancelled", "the call was cancelled during expansion");
          }
        } else if ((await expandCode(plan.term)) === "cancelled") {
          return finish("cancelled", "the call was cancelled during expansion");
        }
        // A gap still showing after the one round is reported, never acted on a second time.
        plan = planExpansion(routing, observe(true, plan.signal));
      }
      if (plan.status === "skipped") {
        state.limits.push(plan.limit);
        routing = notedLimit(routing, plan.limit);
      }
      publishKnowledge();
    }

    // ---- bounded expansion ------------------------------------------------
    const expanded = await expand(
      { ...deps, structural: structuralProvider },
      ctx,
      phaseContext,
      state,
      intent,
      budgets,
      remaining,
      request.requestedEvidence,
      plannerPlan,
    );
    if (expanded === "cancelled") {
      return finish("cancelled", "the call was cancelled during expansion");
    }

    // A scoped query keeps the workspace read roots for provider indexing (see above), but
    // every emitted candidate — including relationship/expansion items fetched by providers —
    // must still stay inside the requested scope. Drop out-of-scope candidates and state the
    // exclusion in the coverage gaps/limits, the same way the scope-limited provider used to.
    if (scopePrefix !== undefined) {
      let filteredOut = 0;
      for (const [id, candidate] of [...state.candidates]) {
        if (!insideScope(candidate.relativePath, scopePrefix)) {
          state.candidates.delete(id);
          filteredOut += 1;
          state.unresolved.push(`${candidate.relativePath}: outside-scope`);
        }
      }
      if (filteredOut > 0) {
        state.limits.push(`scope-filtered:${scopePrefix}:${String(filteredOut)}`);
      }
    }

    // ---- evidence-based selection -----------------------------------------
    // Both backends have answered, so what they returned decides which evidence is authoritative;
    // the shape hint only breaks a tie. With no evidence at all the hint is published unchanged.
    const evidenceSelection = selectEvidence(intent, {
      structuralCandidates: structuralCandidatesFrom(state),
      textualCandidates: candidatesFrom(state, TEXTUAL_PROVIDER_NAME),
    });

    // ---- verification, ranking and shaping --------------------------------
    const fused = reciprocalRankFusion(state.lists);
    const ordered = fused.flatMap((entry) => {
      const candidate = state.candidates.get(entry.id);
      return candidate === undefined ? [] : [candidate];
    });
    // A literal, path or glob intent answers with its text hits first; structural context is
    // evidence around that answer, never something that displaces it. When only the graph
    // answered, its definitions lead instead of waiting behind an empty text group.
    const textLeading = evidenceSelection.textFirst;
    const displayOrder = textLeading
      ? [...ordered.filter((candidate) => candidate.kind === "text-match"), ...ordered.filter((candidate) => candidate.kind !== "text-match")]
      : ordered;
    const positioned = displayOrder.map((candidate, index) => ({ ...candidate, order: index }));
    const deduped = dedupeCandidates(positioned);
    const verified: Candidate[] = [];
    for (const candidate of deduped) {
      const read = await readSourceRange(ctx, {
        relativePath: candidate.relativePath,
        startLine: candidate.startLine,
        endLine: candidate.endLine,
        expectedContentHash: candidate.contentHash,
        ...(candidate.symbol === undefined ? {} : { symbol: candidate.symbol }),
      });
      if (read.status === "verified" || read.status === "partial") {
        verified.push(candidate);
        continue;
      }
      if (read.status === "stale") {
        state.stale.push(read.stale);
        state.limits.push(`stale:${read.stale.relativePath}:${read.stale.reason}`);
        continue;
      }
      if (read.status === "missing") {
        state.limits.push(`missing:${candidate.relativePath}`);
        continue;
      }
      state.unresolved.push(`${candidate.relativePath}: ${read.reason}`);
      state.limits.push(`denied:${candidate.relativePath}`);
    }

    if (request.ctx.signal.aborted) {
      return finish("cancelled", "the call was cancelled before shaping");
    }

    // ---- novelty ----------------------------------------------------------
    // A unit that restates a symbol the code evidence already answered adds no new evidence. It is
    // a novelty signal for the existing ranker: it keeps its place in its own kind's pool but ranks
    // after the units that do carry something new, so a restatement never takes a reserved slot
    // from the documented constraint the query was looking for. Without a content selector no unit
    // exists, so the shipped call never reaches this step.
    const restating =
      request.content === undefined
        ? new Map<string, string>()
        : restatingUnits(knowledge.units, primaryEvidenceNames([...state.candidates.values()]));
    const redundant = new Set(restating.keys());
    if (request.content !== undefined && restating.size > 0) {
      const symbols = [...new Set(restating.values())].sort((left, right) => left.localeCompare(right));
      knowledge.novelty = `novelty:${String(restating.size)} restates ${symbols.join(", ")}`;
      publishKnowledge();
    }

    const requestedGroups =
      request.requestedEvidence !== undefined
        ? evidenceGroupsForIntents(request.requestedEvidence)
        : undefined;
    const selection = selectGroups(verified, {
      terms: intent.terms,
      primarySlots: budgets.primarySlots,
      perGroupLimit: budgets.perGroupLimit,
      textFirst: textLeading,
      testsFirst: asksForTests(request.query),
      knowledgeFirst: routing.knowledgeFirst,
      ...(requestedGroups === undefined || requestedGroups.length === 0
        ? {}
        : { priorityGroups: requestedGroups }),
      ...(redundant.size === 0 ? {} : { redundant }),
    });
    // A per-kind reservation, so a pool of code matches can never consume the whole answer when the
    // call asked for documentation or configuration. Reserved items are never displaced, and a unit
    // that only restates primary evidence never takes one.
    const reserved = selection.groups.reduce(
      (count, group) =>
        group.knowledge === undefined
          ? count
          : count +
            Math.min(
              group.items.filter((item) => !redundant.has(item.id)).length,
              budgets.knowledgeSlots,
            ),
      0,
    );

    // A requested-evidence reservation, beside the knowledge one above: each requested group
    // present in the selection keeps its first slots (and their location tokens) from being
    // consumed by primary definitions or an earlier requested group, so no explicitly
    // requested evidence type starves behind unrequested context. Absent a multi-intent
    // request every reserve is zero and shaping is exactly as shipped.
    const REQUESTED_RESERVE_SLOTS = 2;
    const reserveByGroupIndex = new Map<number, number>();
    if (requestedGroups !== undefined) {
      selection.groups.forEach((group, index) => {
        if (group.knowledge === undefined && requestedGroups.includes(group.group)) {
          reserveByGroupIndex.set(index, Math.min(REQUESTED_RESERVE_SLOTS, group.items.length));
        }
      });
    }
    const laterRequestedReserve = (groupIndex: number): number => {
      let total = 0;
      for (const [index, slots] of reserveByGroupIndex) {
        if (index > groupIndex) total += slots;
      }
      return total;
    };

    let estimated = 0;
    let shown = 0;
    let snippets = 0;
    // Source lines already delivered by earlier items (path + gutter + text), so overlapping
    // excerpts are priced — and later rendered — once, never per item.
    const deliveredLines = new Set<string>();
    // Dual-purpose `context` (search): surrounding lines for non-primary items only. Absent/0
    // keeps the shipped shaping byte-for-byte; primary snippets below are untouched either way.
    const contextLines = Math.max(0, Math.min(5, Math.floor(request.context ?? 0) || 0));
    const groups: ExploreGroup[] = [];
    for (const [groupIndex, group] of selection.groups.entries()) {
      const items: ExploreItem[] = [];
      let testNoteCharged = false;
      const laterReserve = laterRequestedReserve(groupIndex);
      const isRequestedGroup = reserveByGroupIndex.has(groupIndex);
      const itemLimit =
        group.knowledge === undefined
          ? Math.max(shown, budgets.maxItems - reserved - laterReserve)
          : budgets.maxItems;
      for (const [itemIndex, candidate] of group.items.entries()) {
        const isReservedItem = isRequestedGroup && itemIndex < REQUESTED_RESERVE_SLOTS;
        if (shown >= itemLimit && !isReservedItem) {
          state.truncated = true;
          state.limits.push(`item-budget:${String(budgets.maxItems)}`);
          break;
        }
        let snippet: string | undefined;
        let snippetStartLine: number | undefined;
        let snippetTruncated: boolean | undefined;
        if (group.group === "primary" && snippets < budgets.snippetMaxItems) {
          const endLine = Math.min(candidate.endLine, candidate.startLine + budgets.snippetMaxLines - 1);
          const read = await readSourceRange(ctx, {
            relativePath: candidate.relativePath,
            startLine: candidate.startLine,
            endLine,
            expectedContentHash: candidate.contentHash,
            ...(candidate.symbol === undefined ? {} : { symbol: candidate.symbol }),
          });
          if (read.status === "verified" || read.status === "partial") {
            snippet = read.text;
            snippets += 1;
            if (read.status === "partial") {
              snippetTruncated = true;
              state.limits.push(read.limit);
            } else if (endLine < candidate.endLine) {
              snippetTruncated = true;
            }
          } else if (read.status === "stale") {
            state.stale.push(read.stale);
            state.limits.push(`stale:${read.stale.relativePath}:${read.stale.reason}`);
            continue;
          } else if (read.status === "missing" || read.status === "denied") {
            continue;
          }
        } else if (contextLines > 0 && group.group !== "primary" && group.knowledge === undefined) {
          // A bounded excerpt around this item's range: expanded by `contextLines` on both
          // sides, clamped at the file start here and at EOF on the retry below (the range
          // reader refuses an end past EOF), and capped at the per-item snippet line budget
          // so a multi-line item never dumps its whole range. The read goes through the same
          // scope-guarded, hash-checked reader as primary snippets; the token budget below
          // prices the excerpt like any snippet, so a cut excerpt is also a named limit.
          const excerptStart = Math.max(1, candidate.startLine - contextLines);
          const desiredEnd = candidate.endLine + contextLines;
          const cappedEnd = Math.min(desiredEnd, excerptStart + Math.max(1, budgets.snippetMaxLines) - 1);
          let excerptEnd = cappedEnd;
          const readExcerpt = (endLine: number) =>
            readSourceRange(ctx, {
              relativePath: candidate.relativePath,
              startLine: excerptStart,
              endLine,
              expectedContentHash: candidate.contentHash,
              ...(candidate.symbol === undefined ? {} : { symbol: candidate.symbol }),
            });
          let read = await readExcerpt(excerptEnd);
          if (
            read.status === "stale" &&
            read.stale.reason === "range-out-of-bounds" &&
            read.current.lineCount >= excerptStart
          ) {
            excerptEnd = Math.min(cappedEnd, read.current.lineCount);
            read = await readExcerpt(excerptEnd);
          }
          if (read.status === "verified" || read.status === "partial") {
            snippet = read.text;
            snippetStartLine = excerptStart === candidate.startLine ? undefined : excerptStart;
            if (cappedEnd < desiredEnd) {
              snippetTruncated = true;
              state.truncated = true;
              state.limits.push(`context-snippet-truncated:${candidate.relativePath}:${String(excerptStart)}`);
            }
            if (read.status === "partial") {
              snippetTruncated = true;
              state.limits.push(read.limit);
            }
          } else if (read.status === "stale") {
            state.stale.push(read.stale);
            state.limits.push(`stale:${read.stale.relativePath}:${read.stale.reason}`);
            continue;
          } else if (read.status === "missing" || read.status === "denied") {
            continue;
          }
        }
        const item: ExploreItem = {
          group: group.group,
          kind: candidate.kind,
          relativePath: candidate.relativePath,
          startLine: candidate.startLine,
          endLine: candidate.endLine,
          ...(candidate.symbol === undefined ? {} : { symbol: candidate.symbol }),
          ...(candidate.signature === undefined ? {} : { signature: candidate.signature }),
          ...(candidate.relatedSymbol === undefined ? {} : { relatedSymbol: candidate.relatedSymbol }),
          ...(snippet === undefined ? {} : { snippet }),
          ...(snippetStartLine === undefined ? {} : { snippetStartLine }),
          ...(snippetTruncated === undefined ? {} : { snippetTruncated }),
          provenance: { provider: candidate.provider, operation: candidate.operation },
          confidence: candidate.confidence,
          // The item is only shown when its own range verified, so its freshness is its own.
          freshness: candidate.freshness,
        };
        // Honest per-item pricing: the exact rendered lines of this item (label, location,
        // signature, guttered snippet lines not already delivered, truncation note), plus the
        // once-per-test-group caveat line when this is the group's first shown item. The final
        // recount below then prices headers/footers too, so nothing model-visible is unpriced.
        const renderedLines = renderItemLines({ group: group.group, label: group.label, items: [] }, item, deliveredLines);
        let itemBytes = renderedLines.reduce((total, line) => total + Buffer.byteLength(line, "utf8") + 1, 0);
        if (group.group === "test" && !testNoteCharged) {
          itemBytes += Buffer.byteLength(TEST_GROUP_NOTE, "utf8") + 1;
        }
        const cost = Math.ceil(itemBytes / 4);
        const tokenLimit = budgets.maxModelTokens - laterReserve * LOCATION_TOKEN_COST;
        if (estimated + cost > tokenLimit && shown > 0) {
          state.truncated = true;
          state.limits.push(`token-budget:${String(budgets.maxModelTokens)}`);
          if (!isReservedItem) {
            // Skip the rest of this group, not the whole answer: later requested groups
            // still hold reserved slots within the tokens that remain.
            break;
          }
          // A reserved slot is shown even past the token bound the earlier groups already
          // spent; the limit above keeps the overage reported instead of silent.
        }
        estimated += cost;
        shown += 1;
        if (group.group === "test") {
          testNoteCharged = true;
        }
        for (const key of snippetLineKeys(item)) {
          deliveredLines.add(key);
        }
        items.push(item);
      }
      if (items.length > 0) {
        groups.push({ group: group.group, label: group.label, items });
      }
    }

    // A transitive re-export caller demand is reported beside the exact direct evidence instead
    // of being claimed complete: the gap names the unproven portion and what to check, without
    // accusing the returned evidence of missing known data. Only a result that would otherwise
    // claim completeness gets the note, so an already-partial answer is not restated.
    if (
      intent.shape !== "literal" &&
      asksForTransitiveCallers(request.query) &&
      state.limits.length === 0 &&
      state.unresolved.length === 0 &&
      state.stale.length === 0 &&
      !state.truncated
    ) {
      const symbol =
        groups.find((group) => group.group === "primary")?.items[0]?.symbol ??
        structuralLookupTerms(intent)[0];
      state.limits.push(
        symbol === undefined
          ? "direct-callers-only; check re-exported bindings for transitive callers"
          : `direct-callers-only:${symbol}; check re-exported bindings for transitive callers`,
      );
    }

    // Per-intent coverage honesty: a requested group with no evidence in the shaped answer is
    // named unresolved (merged by group, so redundant caller intents state it once), which
    // keeps completeness partial instead of claiming the combined answer was complete. A
    // test-path relation stays in the test group, so it never satisfies caller coverage.
    // The requested set is the caller's explicit one when given, else the intents the query
    // itself explicitly asks for — so a single-intent tests ask (`which tests cover X?`)
    // answered only by a definition/caller is partial too, never a complete stop. A lone
    // non-tests intent keeps its shipped completeness (a direct-caller ask answered through
    // the flow-shaped expansion is pinned complete by the existing contract); several
    // detected intents keep the full per-group honesty above. With no evidence at all the
    // result stays the shipped honest empty, unnamed here.
    const detectedIntents = detectEvidenceIntents(request.query, intent);
    const honestyIntents =
      request.requestedEvidence ??
      (detectedIntents.length > 1
        ? detectedIntents
        : detectedIntents.filter((detected) => detected === "tests"));
    const honestyGroups = evidenceGroupsForIntents(honestyIntents);
    if (honestyIntents.length > 0 && groups.length > 0) {
      const present = new Set(groups.map((group) => group.group));
      for (const group of honestyGroups) {
        if (present.has(group)) {
          continue;
        }
        const needing = honestyIntents.filter((honestyIntent) =>
          evidenceGroupsForIntents([honestyIntent]).includes(group),
        );
        state.unresolved.push(
          `requested ${needing.join("+")} evidence unresolved: no ${group} evidence found within scope/coverage`,
        );
      }
    }

    // A combined query naming more than one distinct anchor cannot claim same-anchor
    // completeness: the evidence gathered is kept, but coverage stays partial and names
    // the anchors so the caller splits into one query per anchor.
    {
      const effectiveIntents = request.requestedEvidence ?? detectEvidenceIntents(request.query, intent);
      if (effectiveIntents.length > 1) {
        const anchors = distinctCodeAnchors(request.query, intent);
        if (anchors.length > 1) {
          state.unresolved.push(
            `multi-anchor query: requested evidence spans distinct anchors ${anchors.join(", ")}; split into one query per anchor before claiming complete same-anchor coverage`,
          );
        }
      }
    }

    // Final honest recount: `estimatedTokens` prices the exact rendered text (item labels,
    // gutters, headers, footers and the Stop line included), not a per-item shortcut. When the
    // rendered text exceeds the token bound — reserved slots are shown past it by design —
    // the overage is named numerically as a limit (which keeps coverage partial) instead of
    // being silently absorbed. The limit line itself is part of the rendered bytes, so the
    // recount iterates until the named overage and the priced text agree.
    // ADR-0020/0022 gate-on annotations ride the provider report detail only: they are
    // computed from the shown items, bounded, and cannot change evidence, selection,
    // completeness or limits. Gate off both deps are absent and nothing below runs.
    const intelligenceSuffixes = intelligenceDetailSuffix(request, deps, groups);
    if (intelligenceSuffixes.length > 0 && state.providers.length > 0) {
      const at = state.providers.findIndex((p) => p.role === "structural");
      const idx = at === -1 ? 0 : at;
      const report = state.providers[idx] as ExploreProviderReport;
      const suffix = intelligenceSuffixes.join("; ");
      state.providers[idx] = { ...report, detail: report.detail === undefined ? suffix : `${report.detail}; ${suffix}` };
    }
    const outcome: ExploreResult["outcome"] = groups.length > 0 ? "found" : "empty";
    const emptyMessage =
      groups.length > 0 ? undefined : "no matching evidence was found within the requested scope and coverage";
    let overLimit: string | undefined;
    let finalResult: ExploreResult | undefined;
    for (let attempt = 0; attempt < 6 && finalResult === undefined; attempt += 1) {
      const candidateResult: ExploreResult = {
        ...baseResult(request, evidenceSelection.intent, budgets, state, outcome, estimated, emptyMessage),
        groups,
      };
      const tokens = estimateRenderedTokens(formatExploreResult(candidateResult));
      const over = tokens - budgets.maxModelTokens;
      if (over <= 0) {
        if (overLimit !== undefined) {
          const at = state.limits.indexOf(overLimit);
          if (at >= 0) state.limits.splice(at, 1);
          overLimit = undefined;
          continue;
        }
        finalResult = { ...candidateResult, coverage: { ...candidateResult.coverage, estimatedTokens: tokens } };
        break;
      }
      const desired = `token-budget:${String(budgets.maxModelTokens)} exceeded-by:${String(over)}`;
      if (desired === overLimit) {
        finalResult = { ...candidateResult, coverage: { ...candidateResult.coverage, estimatedTokens: tokens } };
        break;
      }
      if (overLimit !== undefined) {
        const at = state.limits.indexOf(overLimit);
        if (at >= 0) state.limits.splice(at, 1);
      }
      state.limits.push(desired);
      overLimit = desired;
    }
    if (finalResult === undefined) {
      const last: ExploreResult = {
        ...baseResult(request, evidenceSelection.intent, budgets, state, outcome, estimated, emptyMessage),
        groups,
      };
      finalResult = {
        ...last,
        coverage: { ...last.coverage, estimatedTokens: estimateRenderedTokens(formatExploreResult(last)) },
      };
    }
    return finalResult;
  } catch (error) {
    state.limits.push(`internal-error:${error instanceof Error ? error.message : String(error)}`);
    return finish("error", "the retrieval pipeline failed; no evidence is claimed");
  }
}

/** Wraps a provider call so an exception becomes a reported limitation. */
async function safeCall<T>(call: () => Promise<T>): Promise<{ status: "ok"; value: T } | { status: "failed"; error: string }> {
  try {
    return { status: "ok", value: await call() };
  } catch (error) {
    return { status: "failed", error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Bounded expansion. Depth one follows the callers of the ranked primary definitions, and for a
 * flow question also their callees. Depth two happens only on an observable gap (a callee whose
 * definition is not in the answer, or an ambiguous edge).
 *
 * The plan is a deterministic count of calls, not a wall-clock window: elapsed time is a budget,
 * never a selection rule, so the same provider answers always yield the same set of edges. Only
 * the call deadline can stop the plan, and that cut is reported as `time-budget:exhausted` with
 * partial completeness instead of silently returning a smaller answer.
 */
async function expand(
  deps: ExploreRetrievalDeps,
  ctx: RequestContext,
  phaseContext: () => RequestContext,
  state: State,
  intent: ResolvedIntent,
  budgets: ExploreBudgets,
  remaining: () => number,
  requestedEvidence?: readonly EvidenceIntent[],
  plannerPlan?: ContextPlan,
): Promise<"ok" | "cancelled"> {
  const structural = deps.structural;
  if (structural === undefined || remaining() <= 0) {
    return "ok";
  }
  const structuralBaseName = structuralBaseLabel(deps);
  let structuralName = structuralBaseName;

  const initialIds = [...state.candidates.keys()];
  if (initialIds.length === 0) {
    return "ok";
  }
  // Expansion follows the same fused order the answer will use, never the provider insertion
  // order, so the two targets and their sequence are deterministic for identical evidence.
  const ranked = reciprocalRankFusion(state.lists).flatMap((entry, index) => {
    const candidate = state.candidates.get(entry.id);
    return candidate === undefined ? [] : [{ ...candidate, order: index }];
  });
  const selectedTargets =
    selectGroups(ranked, {
      terms: intent.terms,
      primarySlots: budgets.primarySlots,
      perGroupLimit: budgets.perGroupLimit,
    })
      .groups.find((group) => group.group === "primary")
      ?.items.slice(0, budgets.expansionTargets) ?? [];
  // Tier-aware expansion (slice 1, gate on only): AST-unit expansion follows only targets whose
  // evidence is `verified` AND whose file grammar tier is an AST tier. Tier is a property of
  // the grammar, never of the confidence label: CIE reports custom file-level grammars
  // (xml/properties/liquid/twig, the textual-partial tier) with verified confidence, and an
  // unknown extension is an unsupported tier — neither names an AST unit, so no relationship
  // round is spent on them. Native JS/TS and every non-textual-partial multilang grammar
  // (verified-syntax, wasm-ast and delegated-ast such as python/vue) expand as shipped. A
  // skipped target stays in the answer as labelled evidence behind a named limit, keeping
  // coverage honestly partial. Gate off: targets are exactly as shipped.
  let targets = selectedTargets;
  if (plannerPlan !== undefined) {
    const expandable = (target: (typeof selectedTargets)[number]): boolean => {
      if (target.confidence !== "verified") {
        return false;
      }
      const grammar = multilangGrammarForPath(target.relativePath);
      if (grammar !== null) {
        return multilangGrammarTier(grammar) !== "textual-partial";
      }
      const basename = target.relativePath.slice(target.relativePath.lastIndexOf("/") + 1);
      const dot = basename.lastIndexOf(".");
      const extension = dot > 0 ? basename.slice(dot).toLowerCase() : "";
      return JS_TS_EXTENSIONS.has(extension);
    };
    targets = selectedTargets.filter(expandable);
    for (const skipped of selectedTargets) {
      if (expandable(skipped)) continue;
      const name = bareSymbolName(skipped.symbol) ?? skipped.symbol ?? skipped.relativePath;
      state.limits.push(`expansion-skipped:textual-tier:${name}`);
    }
    if (targets.length === 0) {
      return "ok";
    }
  }
  if (targets.length === 0) {
    return "ok";
  }

  const reportDeadline = (): void => {
    state.limits.push("time-budget:exhausted");
  };
  if (ctx.signal.aborted) {
    return "cancelled";
  }
  if (remaining() <= 0) {
    reportDeadline();
    return "ok";
  }

  // With requested evidence the directions are the union the intents map to (flow callees
  // only when flow was requested); without it the shipped rule stands (flow task → callees
  // first, every other intent → callers only).
  const flow = requestedEvidence !== undefined ? requestedEvidence.includes("flow") : intent.task === "flow";
  let ambiguous: Candidate | undefined;
  const callees: Candidate[] = [];

  const collect = async (
    direction: "callers" | "callees",
    symbol: string,
    depth: number,
    operation: string,
  ): Promise<"ok" | "cancelled"> => {
    const outcome = await safeCall(() =>
      structural.relationships(phaseContext(), {
        direction,
        symbol,
        limit: budgets.expansionLimit,
      }),
    );
    if (outcome.status === "failed") {
      state.limits.push(`structural-error:${outcome.error}`);
      return "ok";
    }
    const value = outcome.value;
    if (value.status === "cancelled") {
      return "cancelled";
    }
    const message = terminalMessage(value);
    if (message !== undefined) {
      state.limits.push(`structural-relations:${message}`);
      return "ok";
    }
    if (value.status === "unsupported" || !("value" in value)) {
      return "ok";
    }
    for (const limit of value.value.limits) {
      state.limits.push(limit);
    }
    structuralName = upgradedStructuralName(state, structuralBaseName, structural, value.value.limits);
    if (value.status === "stale") {
      for (const stale of value.stale) {
        state.stale.push(stale);
        state.limits.push(`stale:${stale.relativePath}:${stale.reason}`);
      }
    }
    const items = value.value.items.filter((item) => item.kind === "relation");
    const ids = collectEvidence(state, items, structuralName, operation, depth, direction, true);
    if (ids.length > 0) {
      const suffix = depth > 1 ? ":depth2" : "";
      state.lists.push({ source: `${structuralName}:${direction}:${symbol}${suffix}`, ids });
    }
    for (const id of ids) {
      const candidate = state.candidates.get(id);
      if (candidate === undefined) {
        continue;
      }
      if (ambiguous === undefined && candidate.confidence === "ambiguous") {
        ambiguous = candidate;
      }
      if (direction === "callees" && candidate.kind === "relation") {
        callees.push(candidate);
      }
    }
    return "ok";
  };

  // A flow question asks how execution travels, so the forward path gets the bounded plan
  // first; callers fill in afterwards. Other intents only ever ask for callers.
  const requestedDirectionGroups =
    requestedEvidence === undefined ? undefined : evidenceGroupsForIntents(requestedEvidence);
  const directions: ReadonlyArray<"callers" | "callees"> =
    requestedDirectionGroups === undefined
      ? flow
        ? ["callees", "callers"]
        : ["callers"]
      : [
          ...(requestedDirectionGroups.includes("dependency") ? (["callees"] as const) : []),
          ...(requestedDirectionGroups.includes("caller") ? (["callers"] as const) : []),
        ];
  for (const direction of directions) {
    for (const target of targets) {
      if (ctx.signal.aborted) {
        return "cancelled";
      }
      if (remaining() <= 0) {
        reportDeadline();
        break;
      }
      const symbol = (target.symbol ?? "").split(/\.|::/).at(-1) ?? "";
      if (symbol.length === 0) {
        continue;
      }
      if ((await collect(direction, symbol, 1, `${direction} --json`)) === "cancelled") {
        return "cancelled";
      }
    }
  }

  let gapSymbol: string | undefined;
  if (flow) {
    const defined = new Set<string>();
    for (const candidate of state.candidates.values()) {
      if (candidate.kind !== "symbol" && candidate.kind !== "source") {
        continue;
      }
      const name = bareSymbolName(candidate.symbol);
      if (name !== undefined) {
        defined.add(name);
      }
    }
    for (const candidate of callees) {
      const name = bareSymbolName(candidate.symbol);
      if (name !== undefined && !defined.has(name)) {
        gapSymbol = name;
        break;
      }
    }
  }

  const depthTwo =
    gapSymbol ?? (ambiguous === undefined ? undefined : bareSymbolName(ambiguous.symbol));
  if (depthTwo === undefined) {
    return "ok";
  }
  // Gate on, the plan's depth/rounds stop depth two the same way `decideExpansion` would; the
  // gap is named instead of silently dropped, so completeness cannot overclaim.
  if (plannerPlan !== undefined && (plannerPlan.depth < 2 || plannerPlan.expansion.maxRounds === 0)) {
    state.limits.push(`expansion-skipped:planner-depth:${depthTwo}`);
    return "ok";
  }
  if (remaining() <= 0) {
    reportDeadline();
    return "ok";
  }
  const status = await collect(
    gapSymbol === undefined ? "callers" : "callees",
    depthTwo,
    2,
    gapSymbol === undefined ? "callers --json" : "callees --json",
  );
  state.limits.push("expansion-depth:2");
  return status === "cancelled" ? "cancelled" : "ok";
}
