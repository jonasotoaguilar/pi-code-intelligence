/**
 * Benchmark-only GXP v1 grep arms GR0/GR1 (T32, S73/S75/S76 first slice).
 *
 * Selection happens BEFORE registration: the arm's `cellEnv` names the variant
 * (`PI_GREP_V1_VARIANT`) and this extension reads it once when the host loads the
 * extension, then registers the one `grep` tool for that variant. The selected
 * variant and its delegation counter live on the created instance (the handle
 * returned by {@link createGrepV1ToolHandle}), never in a module singleton, so two
 * hosts loaded in one process cannot share experimental state.
 *
 * Single owner: the GR0/GR1 arms load ONLY this extension (no package extension),
 * and their isolated layer (`GR_ISOLATED_LAYER` via `featureLayerForArm`) declares
 * `replaceTools: ["grep"]` with search/rewrite off. The product therefore never
 * registers its own grep in these cells (the package extension is not loaded, and
 * the layer would have it register no other replacement), search/rewrite stay
 * unregistered, and this extension's single `grep` registration is the only grep
 * owner. `GR1` composes the product's own `createGrepReplacementTool` factory so
 * its guides and skippedNote stay intact; the documented confound is the bench
 * provider composition (`defaultSearchProviders`/`defaultResolveWorkspace`, the
 * SI/L1S seam), not the product keeper composition.
 *
 * GR0 delegates exactly once per call to `createGrepToolDefinition(cwd)` built
 * with the call's cwd and returns that promise unwrapped: schema, metadata,
 * events, errors, abort and details are the host's own.
 *
 * GR2 (and GR5's textual path) enriches a successful native result with one
 * definition location read from an ALREADY-AVAILABLE snapshot (section 6):
 * the accessor is injected through `GrepV1Deps.hotSnapshot` (the warm
 * condition: a snapshot prepared outside the call, e.g. backed by a CIE
 * manager's `heldWorkspaceSnapshot`) and read under a 20 ms budget with real
 * cancellation. With no accessor configured (the cold/natural condition) the
 * enrichment records `no_snapshot` and performs no lookup, scan, refresh or
 * DB open at all. GR2B (lazy initialisation after the first eligible request)
 * is deliberately NOT implemented in this slice.
 *
 * Pending variants (GR2B and the GN name diagnostic) are deliberately NOT
 * implemented: selecting one fails loudly rather than approximating it.
 */

import { isAbsolute, relative, resolve as resolvePath } from "node:path";

import { createGrepToolDefinition, type ExtensionAPI, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import Type, { type TSchema } from "typebox";

import type { RequestContext } from "../../../contracts/workspace.ts";
import type { ExploreRetrievalDeps } from "../../../lib/intelligence/retrieval/retrieve.ts";
import {
  retrieveSymbolFacts,
  type SymbolFacts,
  type SymbolLocation,
  type SymbolRelation,
  type SymbolRelationFacts,
  type SymbolServiceInput,
} from "../../../lib/intelligence/retrieval/symbol-service.ts";
import { createGrepReplacementTool, type GrepReplacementDeps } from "../../../lib/pi/tools/grep.ts";
import { cwdOf } from "../../../lib/pi/tools/session-context.ts";
import type { WorkspaceResolution } from "../../../lib/workspace/identity.ts";
import {
  A_CATALOG_ORDER,
  COMMON_F_FIELD_DESCRIPTION,
  GREP_RELATION_KINDS,
  GREP_ERROR_MESSAGES,
  GR3_SURFACE,
  GR4_SURFACE,
  GR3F_SURFACE,
  GR4F_SURFACE,
  MODE_FIELD_DESCRIPTION,
  RELATIONS_FIELD_DESCRIPTION,
  formatAmbiguousHeader,
  formatCompleteHeader,
  formatPartialByteBudgetHeader,
  formatPartialLimitHeader,
  formatTestsCandidatesHeader,
  formatDefinitionLine,
  formatUnknownHeader,
  grepErrorMessage,
  isExactIdentifierPattern,
  modeGuide,
  neutralGuide,
  relationsGuide,
  unsupportedFilterMessage,
  validateStructuralOptions,
  type GrepRelation,
  type GrepStructuralErrorKey,
  type GrepSurfaceText,
  type StructuralField,
} from "../variants/grep-v1.ts";
import {
  STRUCTURAL_RETRIEVAL_DEADLINE_MS,
  defaultResolveWorkspace,
  defaultSearchProviders,
  openRequestContext,
  retrievalDeps,
} from "./search-pipeline.ts";

/** Cell-env key that selects the GXP grep variant this extension registers. */
export const GREP_V1_ENV = "PI_GREP_V1_VARIANT";

/** Variants this slice implements. */
export const GREP_V1_IMPLEMENTED_ARMS = ["GR0", "GR1", "GR2", "GR3", "GR3N", "GR3E", "GR4", "GR4N", "GR4E", "GR5", "GR3F", "GR4F"] as const;
export type GrepV1ArmId = (typeof GREP_V1_IMPLEMENTED_ARMS)[number];

/** Unimplemented GXP variants: listed so tests pin them unregistered, with reasons. */
export const GXP_GREP_PENDING_ARMS: readonly { readonly id: string; readonly reason: string }[] = [
  { id: "GR2B", reason: "lazy initialisation once per workspace/revision after the first eligible request is evaluated only after GR2 warm/natural separation (spec section 6); not in this slice" },
  { id: "GN_G", reason: "optional name diagnostic deferred: needs a host-request diff proving Pi changes no other instruction for the tool name (spec section 5)" },
  { id: "GN_S", reason: "optional name diagnostic deferred: exposing the contract as `search` breaks the GR catalog invariant (exactly one grep, no search); needs its own catalog/host-request treatment (spec section 5)" },
];

/** The native grep fields, in the installed host's declaration order. */
const NATIVE_GREP_FIELDS = ["pattern", "path", "glob", "ignoreCase", "literal", "context", "limit"] as const;

/** Shape of the native grep definition this extension relies on. */
interface NativeGrepShape {
  readonly name?: unknown;
  readonly description?: unknown;
  readonly promptSnippet?: unknown;
  readonly promptGuidelines?: unknown;
  readonly parameters?: { readonly properties?: Record<string, unknown> };
  readonly execute?: unknown;
}

/**
 * Fail loudly when the installed host's grep definition does not have the shape
 * the GXP contract freezes (name, the seven native fields in order, text
 * description/snippet/guidelines, an execute function). A shape change means the
 * Pi version moved and the snapshot must be reviewed before any cell runs.
 */
export function assertNativeGrepShape(definition: unknown): asserts definition is NativeGrepShape & { execute: Function } {
  const shape = definition as NativeGrepShape | undefined;
  const problems: string[] = [];
  if (shape?.name !== "grep") problems.push(`name is ${JSON.stringify(shape?.name)}`);
  const fields = Object.keys(shape?.parameters?.properties ?? {});
  if (fields.length !== NATIVE_GREP_FIELDS.length || !NATIVE_GREP_FIELDS.every((field, index) => fields[index] === field)) {
    problems.push(`parameter fields are [${fields.join(", ")}], expected [${NATIVE_GREP_FIELDS.join(", ")}]`);
  }
  if (typeof shape?.description !== "string" || shape.description.length === 0) problems.push("description is not a non-empty string");
  if (shape?.promptSnippet !== undefined && typeof shape.promptSnippet !== "string") problems.push("promptSnippet is not a string");
  if (shape?.promptGuidelines !== undefined && !Array.isArray(shape.promptGuidelines)) problems.push("promptGuidelines is not an array");
  if (typeof shape?.execute !== "function") problems.push("execute is not a function");
  if (problems.length > 0) {
    throw new Error(
      `grep-v1: unexpected native grep tool shape (${problems.join("; ")}); ` +
        "the installed Pi grep definition changed — review the GXP snapshot before running",
    );
  }
}

/**
 * Verify an effective catalog: exactly `A_CATALOG_ORDER`, one grep, find and ls
 * present, no search/rewrite. Throws naming the first violation.
 */
export function assertGrepV1CatalogOrder(names: readonly string[]): void {
  const seen = new Set<string>();
  for (const name of names) {
    if (name === "search" || name === "rewrite") {
      throw new Error(`grep-v1 catalog: absent tool ${name} must not be registered in the GR layer`);
    }
    if (seen.has(name)) {
      throw new Error(`grep-v1 catalog: tool ${name} is registered more than once`);
    }
    seen.add(name);
  }
  const expected = [...A_CATALOG_ORDER];
  if (names.length !== expected.length || !expected.every((name, index) => names[index] === name)) {
    throw new Error(
      `grep-v1 catalog: expected [${expected.join(", ")}], got [${names.join(", ")}]`,
    );
  }
}

/**
 * The A-subsequence of a host registry listing must be exactly `A_CATALOG_ORDER`
 * when every A name is present, with exactly one grep and no search/rewrite entry
 * owned by this layer. Used at `before_agent_start`, where the host may also list
 * tools this layer does not own.
 */
function verifyHostCatalog(names: readonly string[]): void {
  const aNames = names.filter((name) => (A_CATALOG_ORDER as readonly string[]).includes(name));
  if (aNames.filter((name) => name === "grep").length !== 1) {
    throw new Error("grep-v1 catalog: expected exactly one grep owner in the host registry");
  }
  if (names.includes("search") || names.includes("rewrite")) {
    throw new Error("grep-v1 catalog: search/rewrite must not be registered in the GR layer");
  }
  if (aNames.length === A_CATALOG_ORDER.length) {
    assertGrepV1CatalogOrder(aNames);
  } else if (!aNames.includes("find") || !aNames.includes("ls")) {
    throw new Error("grep-v1 catalog: find and ls must stay registered during the GR test");
  }
}

/** Read and validate the variant selection; missing/pending selections fail loudly. */
export function selectGrepV1Variant(selected: string | undefined): GrepV1ArmId {
  if (selected === undefined || selected.length === 0) {
    throw new Error(
      `grep-v1: no variant selected; set ${GREP_V1_ENV} to one of ${GREP_V1_IMPLEMENTED_ARMS.join(", ")} before registration ` +
        "(the extension is loaded only through the GXP grep arms)",
    );
  }
  if ((GREP_V1_IMPLEMENTED_ARMS as readonly string[]).includes(selected)) {
    return selected as GrepV1ArmId;
  }
  const pending = GXP_GREP_PENDING_ARMS.find((candidate) => candidate.id === selected);
  throw new Error(
    pending !== undefined
      ? `grep-v1: variant ${selected} is pending (${pending.reason}); it is not registered in this slice`
      : `grep-v1: unknown variant ${selected}; implemented variants are ${GREP_V1_IMPLEMENTED_ARMS.join(", ")}`,
  );
}

/* ------------------------------------------------------------------ */
/* Structural variants GR3/GR4 (+F): schema, validation, execution,   */
/* the single renderer (GXP sections 4, 6 and 7; T32-T34, S74-S78).    */
/* ------------------------------------------------------------------ */

export const STRUCTURAL_MAX_VISIBLE_BYTES = 3200;
export const STRUCTURAL_MAX_LOCATION_BYTES = 240;
export const STRUCTURAL_DEFAULT_LIMIT = 12;

type StructuralArmId = Extract<GrepV1ArmId, "GR3" | "GR3N" | "GR3E" | "GR4" | "GR4N" | "GR4E" | "GR5" | "GR3F" | "GR4F">;

interface StructuralProfile {
  readonly field: StructuralField;
  readonly surface: GrepSurfaceText;
  readonly guidelines: readonly string[];
  readonly fieldDescription: string;
}

const STRUCTURAL_PROFILES: Readonly<Record<StructuralArmId, StructuralProfile>> = {
  GR3: { field: "mode", surface: GR3_SURFACE, guidelines: [], fieldDescription: MODE_FIELD_DESCRIPTION },
  GR3N: { field: "mode", surface: GR3_SURFACE, guidelines: [neutralGuide], fieldDescription: MODE_FIELD_DESCRIPTION },
  GR3E: { field: "mode", surface: GR3_SURFACE, guidelines: [modeGuide], fieldDescription: MODE_FIELD_DESCRIPTION },
  GR4: { field: "relations", surface: GR4_SURFACE, guidelines: [], fieldDescription: RELATIONS_FIELD_DESCRIPTION },
  GR4N: { field: "relations", surface: GR4_SURFACE, guidelines: [neutralGuide], fieldDescription: RELATIONS_FIELD_DESCRIPTION },
  GR4E: { field: "relations", surface: GR4_SURFACE, guidelines: [relationsGuide], fieldDescription: RELATIONS_FIELD_DESCRIPTION },
  // GR5 = GR3E's schema and guide; its textual path additionally gets GR2 enrichment.
  GR5: { field: "mode", surface: GR3_SURFACE, guidelines: [modeGuide], fieldDescription: MODE_FIELD_DESCRIPTION },
  GR3F: { field: "mode", surface: GR3F_SURFACE, guidelines: [], fieldDescription: COMMON_F_FIELD_DESCRIPTION },
  GR4F: { field: "relations", surface: GR4F_SURFACE, guidelines: [], fieldDescription: COMMON_F_FIELD_DESCRIPTION },
};

function isStructuralArm(variant: GrepV1ArmId): variant is StructuralArmId {
  return variant in STRUCTURAL_PROFILES;
}

/** Clone the native property schemas (no absent optional is materialised) into the extended schema. */
function structuralParameters(nativeParameters: unknown, profile: StructuralProfile): unknown {
  const base = (nativeParameters as { properties?: Record<string, unknown> } | undefined)?.properties ?? {};
  const clonedRaw = JSON.parse(JSON.stringify(base)) as Record<string, TSchema>;
  // Type.Object would mark every spread property required; the native contract requires only
  // `pattern`, so every other native field keeps its native optional standing.
  const cloned: Record<string, TSchema> = {};
  for (const [name, schema] of Object.entries(clonedRaw)) {
    cloned[name] = name === "pattern" ? schema : Type.Optional(schema);
  }
  const schema = profile.field === "mode"
    ? Type.Object({
        ...cloned,
        mode: Type.Optional(
          Type.Enum(["text", ...GREP_RELATION_KINDS] as const, { description: profile.fieldDescription }),
        ),
      })
    : Type.Object({
        ...cloned,
        relations: Type.Optional(
          Type.Array(Type.Enum(GREP_RELATION_KINDS), {
            minItems: 1,
            maxItems: 4,
            uniqueItems: true,
            description: profile.fieldDescription,
          }),
        ),
      });
  // TypeBox's ~optional marker did its job (required stays ["pattern"]); strip it from the
  // serialized property schemas so the provider receives exactly the native field schemas.
  for (const property of Object.values(schema.properties)) {
    for (const key of Object.keys(property)) {
      if (key.startsWith("~")) delete (property as Record<string, unknown>)[key];
    }
  }
  return schema;
}

/** Message for a validator key: frozen text where the spec froze one, a bench-only line otherwise. */
function structuralErrorText(key: GrepStructuralErrorKey, field: StructuralField, input: Record<string, unknown>): string {
  const frozen = grepErrorMessage(key, field);
  if (frozen !== undefined) return frozen;
  if (key === "unknown_field") {
    const allowed = new Set<string>([...NATIVE_GREP_FIELDS, field]);
    const bad = Object.keys(input).find((name) => !allowed.has(name)) ?? "";
    return `grep: unknown field "${bad}".`;
  }
  if (key === "invalid_mode") return "grep: invalid mode. Use text, definition, callers, tests or impact.";
  return "grep: invalid relations. Use 1 to 4 unique values from definition, callers, tests or impact.";
}

function isGrepRelationName(value: unknown): value is GrepRelation {
  return typeof value === "string" && (GREP_RELATION_KINDS as readonly string[]).includes(value);
}

/** Requested relations read from the raw extra field; an invalid value is rejected by name. */
function requestedRelations(input: Record<string, unknown>, field: StructuralField): GrepRelation[] {
  if (field === "mode") {
    const mode = input.mode;
    if (mode === undefined || mode === "text") return [];
    if (isGrepRelationName(mode)) return [mode];
    throw new Error(structuralErrorText("invalid_mode", field, input));
  }
  const relations = input.relations;
  if (relations === undefined) return [];
  if (
    !Array.isArray(relations) || relations.length < 1 || relations.length > 4 ||
    !relations.every(isGrepRelationName) || new Set(relations).size !== relations.length
  ) {
    throw new Error(structuralErrorText("invalid_relations", field, input));
  }
  return [...relations];
}

function utf8Bytes(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

/** Cut to at most `maxBytes` UTF-8 bytes without splitting a character. */
export function truncateUtf8(text: string, maxBytes: number): string {
  if (utf8Bytes(text) <= maxBytes) return text;
  let bytes = 0;
  let end = 0;
  for (const char of text) {
    const size = utf8Bytes(char);
    if (bytes + size > maxBytes) break;
    bytes += size;
    end += char.length;
  }
  return text.slice(0, end);
}

/** One visible location line: relative path, 1-based inclusive range (single line when start=end). */
export function structuralLocationLine(location: SymbolLocation): string {
  const range = location.startLine === location.endLine
    ? `:${String(location.startLine)}`
    : `:${String(location.startLine)}-${String(location.endLine)}`;
  return truncateUtf8(`${location.relativePath}${range}`, STRUCTURAL_MAX_LOCATION_BYTES);
}

export interface StructuralRenderSection {
  readonly relation: GrepRelation;
  readonly status: SymbolRelationFacts["status"];
  readonly reason?: string;
  readonly locations: readonly SymbolLocation[];
}

export interface StructuralRenderInput {
  readonly requested: readonly GrepRelation[];
  readonly sections: readonly StructuralRenderSection[];
  /** Engine coverage completeness, verbatim ("complete-within-scope" proves completeness). */
  readonly completeness: string;
  readonly limit: number;
  readonly backendUnavailable?: boolean;
  readonly outcome?: string;
}

function locationDedupeKey(relation: string, location: SymbolLocation): string {
  return [
    relation,
    location.relativePath,
    String(location.startLine),
    String(location.endLine),
    location.symbol ?? "",
    location.relatedSymbol ?? "",
    location.provenance?.provider ?? "",
    location.provenance?.operation ?? "",
  ].join("\u0000");
}

/**
 * The single structural renderer (GR3-GR5). Sections follow the requested relation order, then
 * path, then line. The location budget is shared across relations in rounds (one location per
 * relation per round, in requested order) before the visual grouping. Headers are reserved
 * first and recomputed as locations are cut, so the visible text never exceeds 3200 UTF-8 bytes;
 * any cut (count limit, byte budget, or a truncated location line) marks its section partial.
 */
export function renderStructuralGrep(input: StructuralRenderInput): string {
  const byRelation = new Map<string, StructuralRenderSection>();
  for (const section of input.sections) byRelation.set(section.relation, section);
  const requested = [...input.requested];
  const coverageProven = input.completeness === "complete-within-scope" && input.backendUnavailable !== true;

  // Ambiguity short-circuits: incompatible relations are never combined.
  const ambiguousSection = requested
    .map((relation) => byRelation.get(relation))
    .find((section) => section?.status === "ambiguous");
  if (ambiguousSection !== undefined) {
    const relation = ambiguousSection.relation;
    const sorted = dedupeSorted(relation, ambiguousSection.locations).slice(0, 4);
    const lines = [formatAmbiguousHeader(relation), ...sorted.map(structuralLocationLine)];
    return truncateToVisibleBudget(lines);
  }

  type Working = {
    relation: GrepRelation;
    section: StructuralRenderSection;
    locations: SymbolLocation[];
    truncatedLine: boolean;
    trimmedByBytes: boolean;
  };
  const working: Working[] = requested.map((relation) => {
    const section = byRelation.get(relation) ?? { relation, status: "empty" as const, locations: [] };
    const locations = dedupeSorted(relation, section.locations);
    return {
      relation,
      section,
      locations,
      truncatedLine: locations.some((loc) => utf8Bytes(locationText(loc)) > STRUCTURAL_MAX_LOCATION_BYTES),
      trimmedByBytes: false,
    };
  });

  // Round-robin allocation of the shared count limit.
  const shownCount = new Map<GrepRelation, number>(requested.map((relation) => [relation, 0]));
  let totalShown = 0;
  let round = 0;
  let progressed = true;
  while (progressed && totalShown < input.limit) {
    progressed = false;
    for (const entry of working) {
      if (totalShown >= input.limit) break;
      const index = shownCount.get(entry.relation) ?? 0;
      if (index < entry.locations.length) {
        shownCount.set(entry.relation, index + 1);
        totalShown += 1;
        progressed = true;
      }
    }
    round += 1;
    void round;
  }
  const trimmedByLimit = new Map<GrepRelation, boolean>();
  for (const entry of working) {
    trimmedByLimit.set(entry.relation, (shownCount.get(entry.relation) ?? 0) < entry.locations.length);
  }

  const headerFor = (entry: Working): string => {
    const shown = shownCount.get(entry.relation) ?? 0;
    const status = effectiveStatus(input, entry.section);
    if (status === "ambiguous") return formatAmbiguousHeader(entry.relation);
    if (status === "unknown") {
      return formatUnknownHeader(entry.relation, unknownReason(entry.section, input) === "scope_limited" ? "scope_limited" : "index unavailable");
    }
    if (status === "scope_limited") return formatUnknownHeader(entry.relation, "scope_limited");
    const cut = (trimmedByLimit.get(entry.relation) ?? false) || entry.trimmedByBytes || entry.truncatedLine;
    if (entry.relation === "tests" && !cut) return formatTestsCandidatesHeader(shown);
    if (cut || !coverageProven) {
      return entry.trimmedByBytes || entry.truncatedLine
        ? formatPartialByteBudgetHeader(entry.relation, shown)
        : formatPartialLimitHeader(entry.relation, shown);
    }
    return formatCompleteHeader(entry.relation, shown);
  };

  const render = (): string => {
    const lines: string[] = [];
    for (const entry of working) {
      lines.push(headerFor(entry));
      const status = effectiveStatus(input, entry.section);
      if (status === "ambiguous" || status === "unknown" || status === "scope_limited") {
        if (entry.section.locations.length > 0 && status === "ambiguous") {
          lines.push(...dedupeSorted(entry.relation, entry.section.locations).slice(0, 4).map(structuralLocationLine));
        }
        continue;
      }
      const shown = shownCount.get(entry.relation) ?? 0;
      lines.push(...entry.locations.slice(0, shown).map(structuralLocationLine));
    }
    return lines.join("\n");
  };

  // Byte budget: cut the last location in round-robin allocation order until headers+lines fit.
  let text = render();
  while (utf8Bytes(text) > STRUCTURAL_MAX_VISIBLE_BYTES) {
    let cutDone = false;
    for (let i = working.length - 1; i >= 0 && !cutDone; i -= 1) {
      const entry = working[i];
      if (entry === undefined) continue;
      const shown = shownCount.get(entry.relation) ?? 0;
      if (shown > 0) {
        shownCount.set(entry.relation, shown - 1);
        entry.trimmedByBytes = true;
        cutDone = true;
      }
    }
    if (!cutDone) break;
    text = render();
  }
  return truncateUtf8(text, STRUCTURAL_MAX_VISIBLE_BYTES);
}

function locationText(location: SymbolLocation): string {
  const range = location.startLine === location.endLine
    ? `:${String(location.startLine)}`
    : `:${String(location.startLine)}-${String(location.endLine)}`;
  return `${location.relativePath}${range}`;
}

function dedupeSorted(relation: string, locations: readonly SymbolLocation[]): SymbolLocation[] {
  const seen = new Set<string>();
  const out: SymbolLocation[] = [];
  for (const location of locations) {
    const key = locationDedupeKey(relation, location);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(location);
  }
  out.sort((a, b) => a.relativePath === b.relativePath
    ? a.startLine - b.startLine || a.endLine - b.endLine
    : a.relativePath < b.relativePath ? -1 : 1);
  return out;
}

function truncateToVisibleBudget(lines: readonly string[]): string {
  return truncateUtf8(lines.join("\n"), STRUCTURAL_MAX_VISIBLE_BYTES);
}

function effectiveStatus(input: StructuralRenderInput, section: StructuralRenderSection): SymbolRelationFacts["status"] {
  if (section.status === "ambiguous") return "ambiguous";
  if (section.status === "scope_limited") return "scope_limited";
  if (input.outcome === "denied" || input.outcome === "cancelled" || input.outcome === "timeout" || input.outcome === "error") {
    return "unknown";
  }
  if (input.backendUnavailable === true && section.locations.length === 0) return "unknown";
  return section.status;
}

function unknownReason(section: StructuralRenderSection, input: StructuralRenderInput): "scope_limited" | "index unavailable" {
  if (section.status === "scope_limited" || section.reason?.includes("scope") === true) return "scope_limited";
  if (input.outcome === "denied") return "scope_limited";
  return "index unavailable";
}

/** Sections of one facts value in the requested order (definition is reused only on ambiguity). */
export function sectionsFromFacts(
  facts: SymbolFacts,
  requested: readonly GrepRelation[],
): StructuralRenderSection[] {
  const factsByRelation: Readonly<Record<string, SymbolRelationFacts | undefined>> = {
    definition: facts.definition,
    callers: facts.callers,
    tests: facts.tests,
    impact: facts.impact,
  };
  if (facts.ambiguous !== undefined && facts.ambiguous.length > 0) {
    const relation = requested.includes("definition") ? "definition" : (requested[0] ?? "definition");
    return [{ relation: relation as GrepRelation, status: "ambiguous", reason: "ambiguous", locations: facts.ambiguous }];
  }
  return requested.map((relation) => {
    const found = factsByRelation[relation];
    if (found !== undefined) {
      return {
        relation,
        status: found.status,
        locations: found.locations,
        ...(found.reason === undefined ? {} : { reason: found.reason }),
      };
    }
    return { relation, status: facts.backendUnavailable ? "unknown" as const : "empty" as const, reason: "index unavailable", locations: [] };
  });
}

/* ------------------------------------------------------------------ */
/* GR2 hot-index definition enrichment (spec section 6; T32, S76).    */
/* ------------------------------------------------------------------ */

/** Extra time budget for reading an already-available snapshot (spec section 6). */
export const GR2_ENRICHMENT_BUDGET_MS = 20;
/** Maximum additional visible bytes, newline included (spec section 6). */
export const GR2_MAX_ADDITIONAL_BYTES = 180;

export type Gr2SkipReason =
  | "no_hit"
  | "unobservable"
  | "not_identifier"
  | "ignorecase"
  | "no_snapshot"
  | "stale"
  | "ambiguous"
  | "already_present"
  | "timeout"
  | "error"
  | "budget_bytes";

export interface Gr2Counters {
  readonly attempts: number;
  readonly activations: number;
  /** Snapshot accessor invocations; stays 0 with no accessor (no scan/refresh/DB open). */
  readonly snapshotLookups: number;
  readonly skips: Readonly<Record<Gr2SkipReason, number>>;
}

/**
 * How a GR2 snapshot is obtained, separated per spec section 6:
 * `warm` — prepared outside the call and read through the injected accessor;
 * `cold`/`natural` — nothing prepared, no accessor, so enrichment skips with
 * `no_snapshot` and does no work. (GR2B lazy initialisation stays pending.)
 */
export type HotSnapshotRequest = {
  readonly cwd: string;
  readonly identifier: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly signal: AbortSignal;
  readonly ctx: unknown;
};

export type HotSnapshotResult =
  | { readonly status: "available"; readonly definitions: readonly SymbolLocation[]; readonly freshness?: string }
  | { readonly status: "none" }
  | { readonly status: "stale" };

/** Read-only accessor over an already-available snapshot; must honour `signal`. */
export type HotSnapshotAccessor = (request: HotSnapshotRequest) => Promise<HotSnapshotResult> | HotSnapshotResult;

export interface MemoryHotSnapshot extends HotSnapshotAccessor {
  /** Number of times the accessor was invoked (test seam counter). */
  readonly calls: number;
}

/** In-memory warm snapshot for tests: definitions prepared outside the call. */
export function createMemoryHotSnapshot(
  definitions: readonly SymbolLocation[],
  options: { readonly freshness?: string } = {},
): MemoryHotSnapshot & ((request: HotSnapshotRequest) => Promise<HotSnapshotResult>) {
  let calls = 0;
  const accessor = (async (): Promise<HotSnapshotResult> => {
    calls += 1;
    return {
      status: "available",
      definitions,
      ...(options.freshness === undefined ? {} : { freshness: options.freshness }),
    };
  }) as unknown as MemoryHotSnapshot & ((request: HotSnapshotRequest) => Promise<HotSnapshotResult>);
  Object.defineProperty(accessor, "calls", { get: () => calls });
  return accessor;
}

function emptyGr2Skips(): Record<Gr2SkipReason, number> {
  return {
    no_hit: 0, unobservable: 0, not_identifier: 0, ignorecase: 0, no_snapshot: 0,
    stale: 0, ambiguous: 0, already_present: 0, timeout: 0, error: 0, budget_bytes: 0,
  };
}

interface ParsedNativeHits {
  readonly path: string;
  readonly line: number;
}

/**
 * Prove a non-truncated verifiable hit from the native result without parsing
 * ambiguous text: the pinned host emits `path:line: content` lines at
 * context=0 and signals truncation only via `details.matchLimitReached`.
 * Anything else (grouped context output, multiple text blocks, unparseable
 * lines, a truncation signal) is `unobservable` — a counter, never text.
 */
function parseNativeHits(result: unknown):
  | { readonly kind: "hits"; readonly text: string; readonly hits: readonly ParsedNativeHits[] }
  | { readonly kind: "no_hit" }
  | { readonly kind: "unobservable" } {
  const content = (result as { content?: unknown })?.content;
  if (!Array.isArray(content)) return { kind: "unobservable" };
  const texts = content.filter((b) => (b as { type?: unknown })?.type === "text");
  if (texts.length !== 1 || typeof (texts[0] as { text?: unknown }).text !== "string") return { kind: "unobservable" };
  const text = (texts[0] as { text: string }).text;
  const details = (result as { details?: Record<string, unknown> | null })?.details;
  if (details !== null && typeof details === "object" && details["matchLimitReached"] !== undefined) {
    return { kind: "unobservable" };
  }
  if (text === "No matches found") return { kind: "no_hit" };
  if (text.length === 0) return { kind: "unobservable" };
  const hits: ParsedNativeHits[] = [];
  for (const line of text.split("\n")) {
    if (line.length === 0) continue;
    const match = /^(.+?):(\d+):/.exec(line);
    if (match === null) return { kind: "unobservable" };
    hits.push({ path: match[1] as string, line: Number(match[2]) });
  }
  if (hits.length === 0) return { kind: "unobservable" };
  return { kind: "hits", text, hits };
}

function globMatches(pattern: string, relativePath: string): boolean {
  const toRegExp = (p: string): RegExp => {
    let source = "^";
    for (let i = 0; i < p.length; i += 1) {
      const ch = p[i] as string;
      if (ch === "*") {
        if (p[i + 1] === "*") {
          if (p[i + 2] === "/") { source += "(?:.*/)?"; i += 2; } else { source += ".*"; i += 1; }
        } else source += "[^/]*";
      } else if (ch === "?") source += "[^/]";
      else source += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
    return new RegExp(`${source}$`);
  };
  if (toRegExp(pattern).test(relativePath)) return true;
  // A slash-free glob matches the basename at any depth (ripgrep semantics).
  if (!pattern.includes("/")) return toRegExp(pattern).test(relativePath.slice(relativePath.lastIndexOf("/") + 1));
  return false;
}

/** Apply the call's original path/glob filters to one definition location. */
function passesOriginalFilters(location: SymbolLocation, params: Record<string, unknown>, cwd: string): boolean {
  if (typeof params.path === "string" && params.path.length > 0) {
    const root = isAbsolute(params.path) ? resolvePath(params.path) : resolvePath(cwd, params.path);
    const asRelative = relative(root, resolvePath(cwd, location.relativePath));
    if (asRelative.startsWith("..") || isAbsolute(asRelative)) return false;
  }
  if (typeof params.glob === "string" && params.glob.length > 0) {
    if (!globMatches(params.glob, location.relativePath)) return false;
  }
  return true;
}

export interface GrepV1ToolHandle {
  readonly variant: GrepV1ArmId;
  readonly tool: ToolDefinition;
  /** Native delegations performed by this instance (GR0: exactly one per call). */
  delegations(): number;
  /** Structural resolutions performed by this instance (GR3/GR4: zero native delegations on that path). */
  structuralResolutions(): number;
  /** GR2 enrichment counters (test-visible; GR0/GR1/GR3/GR4 report zeros). */
  gr2Counters(): Gr2Counters;
}

export interface GrepV1Deps {
  /** GR1 composition seam; defaults to the bench provider composition. */
  readonly grepReplacement?: GrepReplacementDeps;
  /** GR0 seam for tests: build the native definition for a cwd. */
  readonly createNativeGrep?: (cwd: string) => ToolDefinition;
  /** Structural seam for tests: workspace resolution for the call cwd. */
  readonly resolveWorkspace?: (cwd: string) => Promise<WorkspaceResolution>;
  /** Retrieval deps for the shared symbol service (scripted provider in tests). */
  readonly retrieveDeps?: ExploreRetrievalDeps | (() => ExploreRetrievalDeps);
  /** Symbol-service seam for renderer tests; defaults to the real shared service. */
  readonly retrieveFacts?: (input: SymbolServiceInput, deps: ExploreRetrievalDeps) => Promise<SymbolFacts>;
  /**
   * GR2 warm-snapshot accessor: reads a snapshot prepared outside the call
   * (e.g. backed by a CIE manager's `heldWorkspaceSnapshot`). Absent means
   * the cold/natural condition: GR2 skips with `no_snapshot` and does no work.
   */
  readonly hotSnapshot?: HotSnapshotAccessor;
}

/** Bench composition for GR1's product factory (documented SI/L1S-style confound). */
function defaultGrepReplacementDeps(): GrepReplacementDeps {
  return {
    resolveWorkspace: defaultResolveWorkspace,
    providers: () => defaultSearchProviders(),
    allowedTools: () => [...A_CATALOG_ORDER],
  };
}

/**
 * Build the single-instance grep tool for one variant. State (variant, role of
 * the tool, delegation counter) lives in the returned handle's closure.
 */
export function createGrepV1ToolHandle(variant: GrepV1ArmId, deps: GrepV1Deps = {}): GrepV1ToolHandle {
  const createNative = deps.createNativeGrep ?? ((cwd: string) => createGrepToolDefinition(cwd) as unknown as ToolDefinition);
  // Shape gate at construction: a moved host definition fails before registration.
  assertNativeGrepShape(createNative(process.cwd()));

  let delegations = 0;
  let structuralResolutions = 0;
  const gr2 = { attempts: 0, activations: 0, snapshotLookups: 0, skips: emptyGr2Skips() };
  const gr2Snapshot = (): Gr2Counters => ({
    attempts: gr2.attempts,
    activations: gr2.activations,
    snapshotLookups: gr2.snapshotLookups,
    skips: { ...gr2.skips },
  });
  const skipGr2 = (reason: Gr2SkipReason): void => { gr2.skips[reason] += 1; };

  /**
   * GR2 enrichment (spec section 6): after a successful native result, read
   * an already-available snapshot under the 20 ms budget and append at most
   * one `Definition:` line. Every non-activation is exactly one skip reason
   * and returns the original result unchanged (no visible skippedNote).
   */
  const enrichWithGr2 = async (
    result: unknown,
    params: Record<string, unknown>,
    signal: AbortSignal | undefined,
    ctx: unknown,
  ): Promise<unknown> => {
    gr2.attempts += 1;
    const pattern = params.pattern;
    if (params.ignoreCase === true) { skipGr2("ignorecase"); return result; }
    if (!(params.literal === true || isExactIdentifierPattern(pattern))) { skipGr2("not_identifier"); return result; }
    const contextLines = typeof params.context === "number" ? params.context : 0;
    if (contextLines !== 0) { skipGr2("unobservable"); return result; }
    const parsed = parseNativeHits(result);
    if (parsed.kind === "no_hit") { skipGr2("no_hit"); return result; }
    if (parsed.kind === "unobservable") { skipGr2("unobservable"); return result; }
    const accessor = deps.hotSnapshot;
    if (accessor === undefined) { skipGr2("no_snapshot"); return result; }
    const cwd = cwdOf(ctx) ?? process.cwd();
    const controller = new AbortController();
    const onCallerAbort = (): void => controller.abort();
    if (signal?.aborted === true) controller.abort();
    else signal?.addEventListener("abort", onCallerAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), GR2_ENRICHMENT_BUDGET_MS);
    let snapshot: HotSnapshotResult;
    try {
      gr2.snapshotLookups += 1;
      snapshot = await Promise.race([
        Promise.resolve().then(() => accessor({ cwd, identifier: pattern as string, params, signal: controller.signal, ctx })),
        new Promise<never>((_resolvePromise, rejectPromise) => {
          controller.signal.addEventListener("abort", () => rejectPromise(new Error("gr2 snapshot budget aborted")), { once: true });
        }),
      ]);
    } catch {
      skipGr2(controller.signal.aborted ? "timeout" : "error");
      return result;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onCallerAbort);
    }
    if (snapshot.status === "none") { skipGr2("no_snapshot"); return result; }
    if (snapshot.status === "stale" || snapshot.freshness === "stale") { skipGr2("stale"); return result; }
    const seen = new Set<string>();
    const definitions: SymbolLocation[] = [];
    for (const location of snapshot.definitions) {
      const key = `${location.relativePath}:${String(location.startLine)}-${String(location.endLine)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      definitions.push(location);
    }
    if (definitions.some((location) => location.freshness !== "current")) { skipGr2("stale"); return result; }
    const eligible = definitions.filter(
      (location) => location.confidence === "verified" && passesOriginalFilters(location, params, cwd),
    );
    if (eligible.length !== 1) { skipGr2("ambiguous"); return result; }
    const definition = eligible[0] as SymbolLocation;
    const alreadyPresent =
      parsed.hits.some((hit) => hit.path === definition.relativePath && hit.line === definition.startLine) ||
      parsed.text.includes(`${definition.relativePath}:${String(definition.startLine)}:`) ||
      parsed.text.includes(`${definition.relativePath}:${String(definition.startLine)}-`);
    if (alreadyPresent) { skipGr2("already_present"); return result; }
    const line = `\n${formatDefinitionLine(definition.relativePath, definition.startLine, definition.endLine)}`;
    if (utf8Bytes(line) > GR2_MAX_ADDITIONAL_BYTES) { skipGr2("budget_bytes"); return result; }
    gr2.activations += 1;
    const content = (result as { content: Array<{ type: string; text: string }> }).content;
    const textBlock = content.find((block) => block.type === "text") as { type: string; text: string };
    return {
      ...(result as Record<string, unknown>),
      content: content.map((block) => (block === textBlock ? { ...block, text: `${block.text}${line}` } : block)),
    };
  };

  if (isStructuralArm(variant)) {
    const profile = STRUCTURAL_PROFILES[variant];
    const resolveWorkspace = deps.resolveWorkspace ?? defaultResolveWorkspace;
    const retrieveFacts = deps.retrieveFacts ?? retrieveSymbolFacts;
    const tool: ToolDefinition = {
      ...createNative(process.cwd()),
      parameters: structuralParameters(createNative(process.cwd()).parameters, profile) as never,
      description: profile.surface.description,
      promptSnippet: profile.surface.promptSnippet,
      promptGuidelines: [...profile.guidelines],
      execute: async (toolCallId, params, signal, onUpdate, ctx) => {
        const input = params as unknown as Record<string, unknown>;
        // Unknown fields are rejected before executing anything (schema is the host's gate;
        // a direct execute call bypasses it, so the bench tool checks first).
        const allowed = new Set<string>([...NATIVE_GREP_FIELDS, profile.field]);
        const unknownField = Object.keys(input).find((name) => !allowed.has(name));
        if (unknownField !== undefined) {
          throw new Error(structuralErrorText("unknown_field", profile.field, input));
        }
        const requested = requestedRelations(input, profile.field);
        if (requested.length === 0) {
          // Text path: strip the new field and delegate exactly once, unwrapped, as GR0.
          delegations += 1;
          const native = createNative(cwdOf(ctx) ?? process.cwd());
          assertNativeGrepShape(native);
          const { [profile.field]: _stripped, ...nativeParams } = input;
          const nativeResult = await native.execute(toolCallId, nativeParams as never, signal, onUpdate, ctx);
          // GR5 only: textual calls additionally get GR2 enrichment; structural calls never do.
          if (variant === "GR5") return enrichWithGr2(nativeResult, nativeParams, signal, ctx);
          return nativeResult;
        }
        const validation = validateStructuralOptions(input, profile.field, {
          unsupportedFilter: typeof input.glob === "string" && input.glob.length > 0,
        });
        if (!validation.ok) {
          throw new Error(
            validation.errorKey === "unsupported_filter"
              ? unsupportedFilterMessage(profile.field)
              : structuralErrorText(validation.errorKey, profile.field, input),
          );
        }
        void GREP_ERROR_MESSAGES;
        structuralResolutions += 1;
        const identifier = input.pattern as string;
        const limit = typeof input.limit === "number" ? input.limit : STRUCTURAL_DEFAULT_LIMIT;
        const contextLines = typeof input.context === "number" ? input.context : 0;
        const cwd = cwdOf(ctx) ?? process.cwd();
        const resolution = await resolveWorkspace(cwd);
        const scopeLimitedSection = (relation: GrepRelation): StructuralRenderSection => ({
          relation,
          status: "scope_limited",
          reason: "scope_limited",
          locations: [],
        });
        if (resolution.status !== "resolved") {
          const text = renderStructuralGrep({
            requested,
            sections: requested.map((relation) => ({ relation, status: "unknown" as const, reason: "index unavailable", locations: [] })),
            completeness: "unknown",
            limit,
            backendUnavailable: true,
          });
          return structuralResult(text, identifier, requested, [], "unknown", "unknown");
        }
        const workspace = resolution.workspace;
        // path restricts only: resolve it against the call cwd and refuse anything outside
        // the workspace as scope_limited; it is never used as an anchor to widen results.
        let searchPath: string | undefined;
        if (typeof input.path === "string" && input.path.length > 0) {
          const absolute = isAbsolute(input.path) ? resolvePath(input.path) : resolvePath(cwd, input.path);
          const asRelative = relative(workspace.root, absolute);
          if (asRelative.startsWith("..") || isAbsolute(asRelative)) {
            const text = renderStructuralGrep({
              requested,
              sections: requested.map(scopeLimitedSection),
              completeness: "unknown",
              limit,
            });
            return structuralResult(text, identifier, requested, requested.map(scopeLimitedSection), "scope_limited", "unknown");
          }
          searchPath = asRelative === "" ? undefined : asRelative.replace(/\\/g, "/");
        }
        const opened = openRequestContext({
          workspace,
          ctx,
          toolCallId,
          toolName: "grep",
          policyVersion: `grep-v1:${variant}`,
          deadlineMs: STRUCTURAL_RETRIEVAL_DEADLINE_MS,
          signal,
        });
        try {
          const requestContext: RequestContext = opened.request;
          // definition maps to a symbol lookup without relations; callers/tests/impact map to the
          // engine relations, passed as one union. When definition rides along with engine
          // relations the service keeps it (disambiguation + shown only because requested).
          const serviceRelations: SymbolRelation[] =
            requested.length === 1 && requested[0] === "definition" ? [] : requested;
          const facts = await retrieveFacts(
            {
              identifier,
              ...(serviceRelations.length > 0 ? { relations: serviceRelations } : {}),
              ...(searchPath === undefined ? {} : { scope: searchPath }),
              ...(contextLines === 0 ? {} : { contextLines }),
              ctx: requestContext,
            },
            typeof deps.retrieveDeps === "function" ? deps.retrieveDeps() : (deps.retrieveDeps ?? retrievalDeps(defaultSearchProviders())),
          );
          const sections = sectionsFromFacts(facts, requested);
          const text = renderStructuralGrep({
            requested,
            sections,
            completeness: facts.coverage.completeness,
            limit,
            backendUnavailable: facts.backendUnavailable,
            outcome: facts.outcome,
          });
          return structuralResult(text, identifier, requested, sections, facts.outcome, facts.coverage.completeness);
        } finally {
          opened.close();
        }
      },
    } as ToolDefinition;
    return { variant, tool, delegations: () => delegations, structuralResolutions: () => structuralResolutions, gr2Counters: gr2Snapshot };
  }

  if (variant === "GR1") {
    const tool = createGrepReplacementTool(deps.grepReplacement ?? defaultGrepReplacementDeps()) as unknown as ToolDefinition;
    assertNativeGrepShape(tool);
    return {
      variant,
      tool: {
        ...tool,
        execute: async (...args: Parameters<ToolDefinition["execute"]>) => {
          delegations += 1;
          return tool.execute(...args);
        },
      } as ToolDefinition,
      delegations: () => delegations,
      structuralResolutions: () => structuralResolutions,
      gr2Counters: gr2Snapshot,
    };
  }

  if (variant === "GR2") {
    // GR2: native grep (GR0 surface, byte-identical) plus optional hot-index
    // definition enrichment after a successful native result. Exactly one
    // native delegation per call; the snapshot is only ever read through
    // the injected accessor (warm), never started/scanned/opened here.
    const base = createNative(process.cwd());
    const tool: ToolDefinition = {
      ...base,
      execute: async (toolCallId, params, signal, onUpdate, ctx) => {
        delegations += 1;
        const native = createNative(cwdOf(ctx) ?? process.cwd());
        assertNativeGrepShape(native);
        const result = await native.execute(toolCallId, params, signal, onUpdate, ctx);
        return enrichWithGr2(result, params as unknown as Record<string, unknown>, signal, ctx) as never;
      },
    } as ToolDefinition;
    return { variant, tool, delegations: () => delegations, structuralResolutions: () => structuralResolutions, gr2Counters: gr2Snapshot };
  }

  // GR0: exact wrapper. Metadata/schema are the native definition's own (spread
  // copies the references); execute delegates once with the call's cwd and
  // returns the native promise unwrapped (result, events, errors, abort).
  const base = createNative(process.cwd());
  const tool: ToolDefinition = {
    ...base,
    execute: (toolCallId, params, signal, onUpdate, ctx) => {
      delegations += 1;
      const native = createNative(cwdOf(ctx) ?? process.cwd());
      assertNativeGrepShape(native);
      return native.execute(toolCallId, params, signal, onUpdate, ctx);
    },
  } as ToolDefinition;
  return { variant, tool, delegations: () => delegations, structuralResolutions: () => structuralResolutions, gr2Counters: gr2Snapshot };
}

/** Structural result: visible text plus separate structured details (counts/status, no location payload). */
function structuralResult(
  text: string,
  identifier: string,
  requested: readonly GrepRelation[],
  sections: readonly StructuralRenderSection[],
  outcome: string,
  completeness: string,
): { content: { type: "text"; text: string }[]; details: Record<string, unknown> } {
  return {
    content: [{ type: "text", text }],
    details: {
      structural: true,
      identifier,
      relations: [...requested],
      outcome,
      completeness,
      sections: sections.map((section) => ({
        relation: section.relation,
        status: section.status,
        shown: section.locations.length,
        ...(section.reason === undefined ? {} : { reason: section.reason }),
      })),
    },
  };
}

/** The tool for one variant, without the handle (extension/test convenience). */
export function createGrepV1Tool(variant: GrepV1ArmId, deps: GrepV1Deps = {}): ToolDefinition {
  return createGrepV1ToolHandle(variant, deps).tool;
}

export function grepV1Extension(pi: ExtensionAPI): void {
  // Selection reads the cell env once, at load, before any registration.
  const variant = selectGrepV1Variant(process.env[GREP_V1_ENV]);
  const handle = createGrepV1ToolHandle(variant);
  pi.registerTool(handle.tool);
  pi.on("before_agent_start", () => {
    const getAllTools = (pi as { getAllTools?: () => readonly { readonly name: string }[] }).getAllTools;
    if (typeof getAllTools === "function") {
      verifyHostCatalog(getAllTools.call(pi).map((tool) => tool.name));
    }
    return undefined;
  });
}

export default grepV1Extension;
