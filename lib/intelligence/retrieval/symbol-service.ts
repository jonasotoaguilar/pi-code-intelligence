/**
 * Shared symbol service (GXP v1 §3/§6, T32): the "symbol with optional relations" operation
 * extracted from `lib/pi/tools/search.ts` so any active tool (e.g. the grep adapter) can reuse
 * the internal retrieval implementation with its own derived authorization — never by calling
 * the public handler of a possibly-disabled `search` tool, and never by pretending `search`
 * is active. This module reads no search-specific state: authorization (workspace, read roots,
 * policy, session/worktree identity, signal/deadline) arrives entirely in the caller's
 * `RequestContext`.
 *
 * Relation mapping (GXP §6): `definition` maps to a symbol lookup without relations;
 * `callers`, `tests` and `impact` map to the existing engine relations. `references` and
 * `flow` are deliberately excluded — `references` is never translated to `callers`, because
 * imports/uses without a call are not call sites (the pipeline already demotes them).
 * `related` remains an internal engine relation for the shipped `search` surface only.
 */

import type { ExploreContent, ExploreItem, ExploreResult } from "../../../contracts/tools.ts";
import type { RequestContext } from "../../../contracts/workspace.ts";
import { resolveIntent } from "../intent/resolve.ts";
import { EVIDENCE_INTENTS, type EvidenceIntent } from "../intent/requested.ts";
import { retrieveExploration, type ExploreRetrievalDeps } from "./retrieve.ts";

/** Public GXP relation names for one exact identifier. */
export const GXP_SYMBOL_RELATIONS = ["definition", "callers", "tests", "impact"] as const;
export type GxpSymbolRelation = (typeof GXP_SYMBOL_RELATIONS)[number];

/** Engine relations the shipped search surface may also request (`related` is search-only). */
export const SYMBOL_ENGINE_RELATIONS = ["callers", "impact", "tests", "related"] as const;
export type SymbolEngineRelation = (typeof SYMBOL_ENGINE_RELATIONS)[number];

/** Every relation name this service accepts: the GXP four plus the engine-only `related`. */
export type SymbolRelation = GxpSymbolRelation | SymbolEngineRelation;

export const SYMBOL_SERVICE_MAX_AMBIGUOUS_LOCATIONS = 4;

const STRUCTURAL_UNAVAILABLE_STATUSES = new Set(["skipped", "unavailable", "not-initialized", "unsupported", "failed"]);

/** Normalizes requested relations: dedupes, validates, and refuses `references`/`flow` by name. */
export function normalizeSymbolRelations(
  relations: readonly string[] | undefined,
): { readonly includeDefinition: boolean; readonly engineRelations: readonly SymbolEngineRelation[]; readonly intents: readonly EvidenceIntent[] } {
  const requested = relations ?? [];
  const seen = new Set<string>();
  for (const relation of requested) {
    if (relation === "references" || relation === "flow") {
      throw new TypeError(
        `unsupported symbol relation "${relation}": references/flow have no verifiable operation and references is never translated to callers`,
      );
    }
    if (!(GXP_SYMBOL_RELATIONS as readonly string[]).includes(relation) && !(SYMBOL_ENGINE_RELATIONS as readonly string[]).includes(relation)) {
      throw new TypeError(`unsupported symbol relation ${JSON.stringify(relation)}; supported relations are definition, callers, tests, impact`);
    }
    seen.add(relation);
  }
  const engineRelations = SYMBOL_ENGINE_RELATIONS.filter((r) => seen.has(r));
  return {
    includeDefinition: seen.has("definition") || engineRelations.length === 0,
    engineRelations,
    intents: EVIDENCE_INTENTS.filter((candidate) => engineRelations.includes(candidate as SymbolEngineRelation)),
  };
}

/** The route translation the shipped `search` symbol lane performed, now owned here once. */
export interface SymbolQueryPlan {
  /** Precedence-winning internal mode word (`tests` > `callers` > `impact` > `related` > `symbol`). */
  readonly mode: "symbol" | "callers" | "impact" | "related" | "tests";
  /** Query phrasing the engine sees (tests asks in words; others name the relation). */
  readonly query: string;
  readonly intents: readonly EvidenceIntent[];
  readonly includeDefinition: boolean;
  readonly engineRelations: readonly SymbolEngineRelation[];
}

export function planSymbolQuery(identifier: string, relations: readonly SymbolRelation[] | undefined): SymbolQueryPlan {
  const normalized = normalizeSymbolRelations(relations);
  const engine = normalized.engineRelations;
  const mode: SymbolQueryPlan["mode"] = engine.includes("tests")
    ? "tests"
    : engine.includes("callers")
      ? "callers"
      : engine.includes("impact")
        ? "impact"
        : engine.includes("related")
          ? "related"
          : "symbol";
  const query =
    mode === "tests"
      ? `which tests cover ${identifier}?`
      : mode === "callers"
        ? `who calls ${identifier}`
        : mode === "impact"
          ? `what breaks if I change ${identifier}`
          : mode === "related"
            ? isIdentifierShaped(identifier)
              ? `who calls ${identifier}`
              : identifier
            : identifier;
  return { mode, query, intents: normalized.intents, includeDefinition: normalized.includeDefinition, engineRelations: engine };
}

function isIdentifierShaped(value: string): boolean {
  const shape = resolveIntent(value).shape;
  return shape === "identifier" || shape === "qualified-identifier";
}

export interface SymbolServiceInput {
  /** The exact identifier (no regex, no prefix inference). */
  readonly identifier: string;
  /** Requested relations; omit / `["definition"]` for the definition only. */
  readonly relations?: readonly SymbolRelation[];
  /** Caller-validated workspace-relative scope; restricts delivery, never widens it. */
  readonly scope?: string;
  /** Caller authorization: workspace, read roots/policy, session/worktree, signal, deadline. */
  readonly ctx: RequestContext;
  readonly content?: ExploreContent;
  readonly contextLines?: number;
}

export interface SymbolLocation {
  readonly relativePath: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly symbol?: string;
  readonly relatedSymbol?: string;
  readonly provenance?: { readonly provider: string; readonly operation: string };
  readonly confidence: ExploreItem["confidence"];
  readonly freshness: ExploreItem["freshness"];
  /** Engine group this location came from (`primary`, `caller`, `test`, `dependency`, …). */
  readonly group: ExploreItem["group"];
  readonly kind: ExploreItem["kind"];
}

export type SymbolRelationStatus = "found" | "empty" | "ambiguous" | "unknown" | "scope_limited" | "candidates";

export interface SymbolRelationFacts {
  readonly status: SymbolRelationStatus;
  readonly locations: readonly SymbolLocation[];
  /** Brief reason for `unknown`/`scope_limited`; never names excluded paths. */
  readonly reason?: string;
}

export interface SymbolFacts {
  readonly identifier: string;
  readonly relations: readonly SymbolRelation[];
  readonly definition?: SymbolRelationFacts;
  readonly callers?: SymbolRelationFacts;
  readonly tests?: SymbolRelationFacts & { readonly coverage: "unknown" };
  readonly impact?: SymbolRelationFacts;
  readonly related?: SymbolRelationFacts;
  /** Present when more than one authorised definition exists (capped at four locations). */
  readonly ambiguous?: readonly SymbolLocation[];
  /** Engine completeness/coverage, verbatim from the retrieval result. */
  readonly coverage: ExploreResult["coverage"];
  readonly outcome: ExploreResult["outcome"];
  /** The underlying engine result, so existing callers render/price/deliver it unchanged. */
  readonly engineResult: ExploreResult;
  /** True when the structural backend could not answer (missing/unavailable/failed index). */
  readonly backendUnavailable: boolean;
}

function toLocation(item: ExploreItem): SymbolLocation {
  return {
    relativePath: item.relativePath,
    startLine: item.startLine,
    endLine: item.endLine,
    ...(item.symbol === undefined ? {} : { symbol: item.symbol }),
    ...(item.relatedSymbol === undefined ? {} : { relatedSymbol: item.relatedSymbol }),
    provenance: { provider: item.provenance.provider, operation: item.provenance.operation },
    confidence: item.confidence,
    freshness: item.freshness,
    group: item.group,
    kind: item.kind,
  };
}

function locationKey(loc: SymbolLocation): string {
  return `${loc.relativePath}:${String(loc.startLine)}-${String(loc.endLine)}`;
}

function dedupeLocations(items: readonly ExploreItem[]): SymbolLocation[] {
  const seen = new Map<string, SymbolLocation>();
  for (const item of items) {
    const loc = toLocation(item);
    if (!seen.has(locationKey(loc))) seen.set(locationKey(loc), loc);
  }
  return [...seen.values()];
}

/** True when the structural provider was not composed or could not answer this call. */
export function symbolBackendUnavailable(result: ExploreResult): boolean {
  const report = result.coverage.providers.find((provider) => provider.role === "structural");
  if (report === undefined) return true;
  return STRUCTURAL_UNAVAILABLE_STATUSES.has(report.status);
}

/**
 * One bounded symbol lookup: resolves the binding/snapshot once inside the retrieval pipeline,
 * passes the union of requested relations as one internal operation (no fan-out), and returns
 * the structured facts with engine provenance labels. Denial/cancellation are terminal engine
 * outcomes, never converted into an alternative search here.
 */
export async function retrieveSymbolFacts(
  input: SymbolServiceInput,
  deps: ExploreRetrievalDeps = {},
): Promise<SymbolFacts> {
  const plan = planSymbolQuery(input.identifier, input.relations);
  const result = await retrieveExploration(
    {
      query: plan.query,
      ...(input.scope === undefined ? {} : { scope: input.scope }),
      ...(input.content === undefined ? {} : { content: input.content }),
      ...(plan.intents.length > 1 ? { requestedEvidence: plan.intents } : {}),
      ...(input.contextLines === undefined || input.contextLines === 0 ? {} : { context: input.contextLines }),
      ctx: input.ctx,
    },
    deps,
  );

  const items = result.groups.flatMap((group) => group.items);
  const bareName = input.identifier.slice(input.identifier.lastIndexOf(".") + 1).replace(/.*::/, "");
  const definitionItems = items.filter(
    (item) => item.kind === "symbol" && (item.group === "primary" || item.group === "contract") &&
      (item.symbol === input.identifier || item.symbol === bareName),
  );
  const definitions = dedupeLocations(definitionItems);
  const callerItems = items.filter((item) => item.group === "caller" && item.kind === "relation");
  const testItems = items.filter((item) => item.group === "test");
  const impactItems = items.filter((item) => item.group === "dependency" || item.group === "caller");
  const relatedItems = items.filter((item) => item.group === "caller" || item.group === "dependency" || item.group === "reference");

  const unavailable = symbolBackendUnavailable(result);
  const scopeLimitedByFilter = input.scope !== undefined && definitions.length === 0 &&
    [...result.coverage.limits, ...result.coverage.unresolved].some((note) => note.includes("scope-filtered") || note.includes("outside-scope"));

  const definitionFacts = (): SymbolRelationFacts => {
    if (scopeLimitedByFilter) return { status: "scope_limited", locations: [], reason: "scope_limited" };
    if (result.outcome === "denied") return { status: "unknown", locations: [], reason: result.message ?? "denied" };
    if (definitions.length > 1) {
      return { status: "ambiguous", locations: definitions.slice(0, SYMBOL_SERVICE_MAX_AMBIGUOUS_LOCATIONS), reason: "ambiguous" };
    }
    if (definitions.length === 1) return { status: "found", locations: definitions };
    if (unavailable) return { status: "unknown", locations: [], reason: "index unavailable" };
    if (result.outcome === "error" || result.outcome === "timeout" || result.outcome === "cancelled") {
      return { status: "unknown", locations: [], reason: result.message ?? result.outcome };
    }
    return { status: "empty", locations: [] };
  };

  const relationFacts = (relationItems: readonly ExploreItem[], isTests = false): SymbolRelationFacts => {
    if (scopeLimitedByFilter && definitions.length === 0) return { status: "scope_limited", locations: [], reason: "scope_limited" };
    if (unavailable && relationItems.length === 0) return { status: "unknown", locations: [], reason: "index unavailable" };
    const locations = dedupeLocations(relationItems);
    if (locations.length > 0) return { status: isTests ? "candidates" : "found", locations };
    return { status: isTests ? "candidates" : "empty", locations: [] };
  };

  const engine = plan.engineRelations;
  const facts: SymbolFacts = {
    identifier: input.identifier,
    relations: relationsOf(input, plan),
    coverage: result.coverage,
    outcome: result.outcome,
    engineResult: result,
    backendUnavailable: unavailable,
    ...(plan.includeDefinition ? { definition: definitionFacts() } : {}),
    ...(engine.includes("callers") ? { callers: relationFacts(callerItems) } : {}),
    ...(engine.includes("tests") ? { tests: { ...relationFacts(testItems, true), coverage: "unknown" as const } } : {}),
    ...(engine.includes("impact") ? { impact: relationFacts(impactItems) } : {}),
    ...(engine.includes("related") ? { related: relationFacts(relatedItems) } : {}),
    ...(definitions.length > 1 ? { ambiguous: definitions.slice(0, SYMBOL_SERVICE_MAX_AMBIGUOUS_LOCATIONS) } : {}),
  };
  return facts;
}

function relationsOf(input: SymbolServiceInput, plan: SymbolQueryPlan): readonly SymbolRelation[] {
  const requested = input.relations ?? [];
  if (requested.length > 0) return [...requested];
  void plan;
  return ["definition"];
}
