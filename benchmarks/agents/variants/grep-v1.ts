// Literal contract and variant catalogue for the structural-grep
// experiments (docs/research/PI_GREP_EXPERIMENTS_V1.md sections 3-6).
// Dependency-free and pure: no filesystem, no runner imports, no host
// factory calls. Every user-visible string below is copied verbatim from
// the spec (UTF-8 without BOM, LF, no trailing spaces, no trailing
// newline inside each string). GR2's surface is the native one; it is
// filled from createGrepToolDefinition at arm time, never rewritten here.

import { createHash } from "node:crypto";

/** JSON value accepted by {@link canonicalJson}. */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

/* ------------------------------------------------------------------ */
/* Relation kinds (spec section 4: "kinds")                            */
/* ------------------------------------------------------------------ */

export const GREP_RELATION_KINDS = ["definition", "callers", "tests", "impact"] as const;

export type GrepRelation = (typeof GREP_RELATION_KINDS)[number];

/** The single extra field a structural variant adds to native grep. */
export type StructuralField = "mode" | "relations";

/** Canonical order of the kinds, as listed in the spec ("kinds"). */
export const RELATION_ORDER: Readonly<Record<GrepRelation, number>> = {
  definition: 0,
  callers: 1,
  tests: 2,
  impact: 3,
};

/** Index of a relation in the canonical kinds order. */
export function relationOrderIndex(relation: GrepRelation): number {
  return RELATION_ORDER[relation];
}

/**
 * Position of `relation` in the requested order, or -1 when it was not
 * requested. Renderer order follows the requested order (spec section 6:
 * "Orden por relación pedida, ruta y línea").
 */
export function requestedRelationOrder(
  requested: readonly GrepRelation[],
  relation: GrepRelation,
): number {
  return requested.indexOf(relation);
}

/** Relations present in `available`, permuted into the requested order. */
export function orderByRequestedOrder(
  requested: readonly GrepRelation[],
  available: readonly GrepRelation[],
): GrepRelation[] {
  const present = new Set(available);
  return requested.filter((relation) => present.has(relation));
}

/* ------------------------------------------------------------------ */
/* Surfaces and guides (spec section 4)                                */
/* ------------------------------------------------------------------ */

/**
 * Marker for the GR2 surface: native, filled from createGrepToolDefinition
 * at arm time. The native texts are never restated in this module.
 */
export const NATIVE_SURFACE_MARKER = "native" as const;

export type NativeSurfaceMarker = typeof NATIVE_SURFACE_MARKER;

export interface GrepSurfaceText {
  readonly promptSnippet: string;
  readonly description: string;
  readonly promptGuidelines: readonly string[];
}

export const GR3_SURFACE: GrepSurfaceText = {
  promptSnippet: "Search file contents or trace a code identifier",
  description:
    "Search files by regex or literal text. For an exact code identifier, set mode to definition, callers, tests or impact. Tests are candidates.",
  promptGuidelines: [],
};

export const GR4_SURFACE: GrepSurfaceText = {
  promptSnippet: "Search file contents or trace a code identifier",
  description:
    "Search files by regex or literal text. For an exact code identifier, request one or more relations together. Tests are candidates.",
  promptGuidelines: [],
};

export const GREP_SURFACES = {
  GR2: NATIVE_SURFACE_MARKER,
  GR3: GR3_SURFACE,
  GR4: GR4_SURFACE,
} as const;

/** Field description of the GR3 `mode` enum (spec section 4). */
export const MODE_FIELD_DESCRIPTION: string =
  "Default text. For code, use the exact identifier as pattern.";

/** Field description of the GR4 `relations` array (spec section 4). */
export const RELATIONS_FIELD_DESCRIPTION: string =
  "Code facts for one exact identifier. Omit for text matches.";

/** Common description of GR3F/GR4F, isolating the field (spec section 5). */
export const COMMON_F_DESCRIPTION: string =
  "Search files by regex or literal text, or request code facts for an exact identifier. Tests are candidates.";

/** Common extra-field description of GR3F/GR4F (spec section 5). */
export const COMMON_F_FIELD_DESCRIPTION: string = "Omit for text matches.";

export const GR3F_SURFACE: GrepSurfaceText = {
  promptSnippet: GR3_SURFACE.promptSnippet,
  description: COMMON_F_DESCRIPTION,
  promptGuidelines: [],
};

export const GR4F_SURFACE: GrepSurfaceText = {
  promptSnippet: GR3_SURFACE.promptSnippet,
  description: COMMON_F_DESCRIPTION,
  promptGuidelines: [],
};

export const modeGuide: string =
  "Use grep for unknown locations. To find direct callers, use grep({\"pattern\":\"parseConfig\",\"mode\":\"callers\"}). Read only missing source ranges.";

export const relationsGuide: string =
  "Use grep for unknown locations. Request related facts together, for example grep({\"pattern\":\"parseConfig\",\"relations\":[\"definition\",\"callers\"]}). Read only missing source ranges.";

export const neutralGuide: string =
  "When the location is unknown, use grep. If the relevant lines are already visible, use them directly.";

/* ------------------------------------------------------------------ */
/* GR2 definition line (spec section 6)                                */
/* ------------------------------------------------------------------ */

/** The exact example line of the GR2 enrichment (spec section 6). */
export const DEFINITION_LINE_FORMAT: string = "Definition: src/config.ts:18-31";

/** Build a GR2 definition line from a verified location. */
export function formatDefinitionLine(
  path: string,
  startLine: number,
  endLine: number,
): string {
  return `Definition: ${path}:${startLine}-${endLine}`;
}

/* ------------------------------------------------------------------ */
/* Frozen headers and error messages (spec section 6)                  */
/* ------------------------------------------------------------------ */

/** Renderer header templates; replace only the `{placeholders}`. */
export const HEADER_TEMPLATES = {
  complete: "{relation} | complete within indexed scope | {n}",
  partialLimitReached: "{relation} | partial | {shown} shown | limit reached",
  partialByteBudgetReached: "{relation} | partial | {shown} shown | byte budget reached",
  unknownIndexUnavailable: "{relation} | unknown | index unavailable",
  unknownScopeLimited: "{relation} | unknown | scope_limited",
  ambiguous: "{relation} | ambiguous | narrow path to one definition",
  testsCandidates: "tests | candidates | {n}",
} as const;

function fillTemplate(template: string, values: Readonly<Record<string, string | number>>): string {
  return template.replace(/\{(\w+)\}/g, (_match, key: string) => {
    const value = values[key];
    if (value === undefined) {
      throw new Error(`missing placeholder ${key} in header template`);
    }
    return String(value);
  });
}

export function formatCompleteHeader(relation: GrepRelation, n: number): string {
  return fillTemplate(HEADER_TEMPLATES.complete, { relation, n });
}

export function formatPartialLimitHeader(relation: GrepRelation, shown: number): string {
  return fillTemplate(HEADER_TEMPLATES.partialLimitReached, { relation, shown });
}

export function formatPartialByteBudgetHeader(relation: GrepRelation, shown: number): string {
  return fillTemplate(HEADER_TEMPLATES.partialByteBudgetReached, { relation, shown });
}

export function formatUnknownHeader(
  relation: GrepRelation,
  reason: "index unavailable" | "scope_limited",
): string {
  return fillTemplate(
    reason === "index unavailable"
      ? HEADER_TEMPLATES.unknownIndexUnavailable
      : HEADER_TEMPLATES.unknownScopeLimited,
    { relation },
  );
}

export function formatAmbiguousHeader(relation: GrepRelation): string {
  return fillTemplate(HEADER_TEMPLATES.ambiguous, { relation });
}

export function formatTestsCandidatesHeader(n: number): string {
  return fillTemplate(HEADER_TEMPLATES.testsCandidates, { n });
}

/** Keys of the frozen `grep: ...` error messages (spec section 6). */
export type GrepStructuralErrorKey =
  | "requires_identifier"
  | "requires_case_sensitive"
  | "unsupported_filter"
  | "invalid_context"
  | "invalid_limit"
  | "invalid_mode"
  | "invalid_relations"
  | "unknown_field";

/**
 * The frozen error texts. `unsupported_filter` has two wordings: the mode
 * form ("use text mode") and the GR4 form ("omit relations", replacing
 * "use text mode"). `invalid_mode`, `invalid_relations` and
 * `unknown_field` are validator keys with no frozen message in the spec;
 * they are deliberately absent from this map.
 */
export const GREP_ERROR_MESSAGES: Readonly<Partial<Record<GrepStructuralErrorKey, string>>> = {
  requires_identifier: "grep: structural queries require one exact identifier in pattern.",
  requires_case_sensitive:
    "grep: structural queries require case-sensitive matching. Omit ignoreCase and literal.",
  unsupported_filter: "grep: unsupported_filter. Narrow path or use text mode.",
  invalid_context: "grep: structural context must be an integer from 0 to 5.",
  invalid_limit: "grep: structural limit must be an integer from 1 to 100.",
};

/** GR4 wording of `unsupported_filter`: "omit relations" replaces "use text mode". */
export const GREP_ERROR_MESSAGE_UNSUPPORTED_FILTER_RELATIONS: string =
  "grep: unsupported_filter. Narrow path or omit relations.";

/** The frozen message for a key; the relations wording when field is "relations". */
export function grepErrorMessage(
  key: GrepStructuralErrorKey,
  field?: StructuralField,
): string | undefined {
  if (key === "unsupported_filter" && field === "relations") {
    return GREP_ERROR_MESSAGE_UNSUPPORTED_FILTER_RELATIONS;
  }
  return GREP_ERROR_MESSAGES[key];
}

/** The `unsupported_filter` message for the given structural field. */
export function unsupportedFilterMessage(field: StructuralField): string {
  return field === "relations"
    ? GREP_ERROR_MESSAGE_UNSUPPORTED_FILTER_RELATIONS
    : (GREP_ERROR_MESSAGES.unsupported_filter as string);
}

/* ------------------------------------------------------------------ */
/* Isolated GR0-GR5 config layer (spec section 3)                      */
/* ------------------------------------------------------------------ */

/** Global isolated layer applied before tool registration for GR0-GR5. */
export const GR_ISOLATED_LAYER = {
  integration: { mode: "replacement", replaceTools: ["grep"], hideTools: [] },
  providers: { structural: "cie", textual: "ripgrep" },
  features: {
    search: false,
    rewrite: false,
    explore: false,
    augmentation: false,
    recall: false,
    outputShaping: false,
    contextReuse: false,
    searchOperations: false,
    structuredToolOutputs: false,
  },
} as const;

export type GrIsolatedLayer = typeof GR_ISOLATED_LAYER;

/** Ordered A catalogue in which grep has exactly one owner (spec section 3). */
export const A_CATALOG_ORDER = [
  "read",
  "write",
  "edit",
  "bash",
  "find",
  "grep",
  "ls",
  "codemode",
] as const;

/* ------------------------------------------------------------------ */
/* Validators (spec section 4 field table, section 6 messages)         */
/* ------------------------------------------------------------------ */

/**
 * One exact identifier and nothing else: no regex metacharacters, no
 * prefix inference. Mirrors the backend's identifier shape.
 */
const EXACT_IDENTIFIER_PATTERN = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** Whether `pattern` is exactly one identifier (never a regex). */
export function isExactIdentifierPattern(pattern: unknown): pattern is string {
  return typeof pattern === "string" && EXACT_IDENTIFIER_PATTERN.test(pattern);
}

const NATIVE_GREP_FIELDS = [
  "pattern",
  "path",
  "glob",
  "ignoreCase",
  "literal",
  "context",
  "limit",
] as const;

export interface StructuralRequest {
  /** True when a structural mode/relations value was actually requested. */
  readonly structural: boolean;
  /** Requested relations in requested order; empty for a text request. */
  readonly relations: readonly GrepRelation[];
  /** The single extra field of the variant ("mode" or "relations"). */
  readonly field: StructuralField;
}

export type StructuralValidation =
  | { readonly ok: true; readonly request: StructuralRequest }
  | { readonly ok: false; readonly errorKey: GrepStructuralErrorKey };

export interface ValidateStructuralOptionsOptions {
  /**
   * Set by the caller when a path/glob filter cannot be honoured inside
   * the indexed scope (spec section 4, `glob` row): validation then
   * rejects with `unsupported_filter` instead of exposing locations.
   */
  readonly unsupportedFilter?: boolean;
}

function isGrepRelation(value: unknown): value is GrepRelation {
  return (
    typeof value === "string" &&
    (GREP_RELATION_KINDS as readonly string[]).includes(value)
  );
}

/**
 * Validate the structural options of a GR3/GR4 (and GR3F/GR4F) request
 * against the frozen field table. Pure: shape rules only, no I/O.
 *
 * Rules, in checked order: unknown fields rejected; pattern must be one
 * exact identifier; `ignoreCase: true` and explicit `literal: false`
 * rejected; `context` an integer in 0..5; `limit` an integer in 1..100;
 * `mode` absent/"text" or one relation; `relations` 1..4 unique kinds,
 * requested order preserved. A `unsupportedFilter` flag rejects before
 * any result is exposed.
 */
export function validateStructuralOptions(
  input: Readonly<Record<string, unknown>>,
  field: StructuralField,
  options: ValidateStructuralOptionsOptions = {},
): StructuralValidation {
  const allowed = new Set<string>([...NATIVE_GREP_FIELDS, field]);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) {
      return { ok: false, errorKey: "unknown_field" };
    }
  }

  if (!isExactIdentifierPattern(input.pattern)) {
    return { ok: false, errorKey: "requires_identifier" };
  }

  if (input.ignoreCase !== undefined && input.ignoreCase !== false) {
    return { ok: false, errorKey: "requires_case_sensitive" };
  }
  if (input.literal !== undefined && input.literal !== true) {
    return { ok: false, errorKey: "requires_case_sensitive" };
  }

  if (input.context !== undefined) {
    const context = input.context;
    if (typeof context !== "number" || !Number.isInteger(context) || context < 0 || context > 5) {
      return { ok: false, errorKey: "invalid_context" };
    }
  }

  if (input.limit !== undefined) {
    const limit = input.limit;
    if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 100) {
      return { ok: false, errorKey: "invalid_limit" };
    }
  }

  let relations: readonly GrepRelation[] = [];
  if (field === "mode") {
    const mode = input.mode;
    if (mode === undefined || mode === "text") {
      relations = [];
    } else if (isGrepRelation(mode)) {
      relations = [mode];
    } else {
      return { ok: false, errorKey: "invalid_mode" };
    }
  } else {
    const requested = input.relations;
    if (requested === undefined) {
      relations = [];
    } else {
      if (
        !Array.isArray(requested) ||
        requested.length < 1 ||
        requested.length > 4 ||
        !requested.every(isGrepRelation) ||
        new Set(requested).size !== requested.length
      ) {
        return { ok: false, errorKey: "invalid_relations" };
      }
      relations = [...requested];
    }
  }

  if (options.unsupportedFilter === true && relations.length > 0) {
    return { ok: false, errorKey: "unsupported_filter" };
  }

  return { ok: true, request: { structural: relations.length > 0, relations, field } };
}

/* ------------------------------------------------------------------ */
/* Canonical JSON and snapshots                                        */
/* ------------------------------------------------------------------ */

/** Deterministic JSON: object keys sorted recursively, arrays in order. */
export function canonicalJson(value: unknown): string {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map((item) => canonicalJson(item)).join(",") + "]";
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return (
      "{" +
      keys.map((key) => JSON.stringify(key) + ":" + canonicalJson(record[key])).join(",") +
      "}"
    );
  }
  throw new TypeError(`canonicalJson: unsupported value of type ${typeof value}`);
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/* ------------------------------------------------------------------ */
/* Variant catalogue (spec section 5)                                  */
/* ------------------------------------------------------------------ */

export type GrepVariantId =
  | "A"
  | "S"
  | "GR0"
  | "GR1"
  | "GR2"
  | "GR3"
  | "GR3N"
  | "GR3E"
  | "GR4"
  | "GR4N"
  | "GR4E"
  | "GR5"
  | "GR3F"
  | "GR4F"
  | "GN_G"
  | "GN_S";

export interface GrepVariantDescriptor {
  readonly id: GrepVariantId;
  /** What the arm changes relative to its base. */
  readonly description: string;
  /** Base arm id, or null for the A and S controls. */
  readonly base: string | null;
  /** The literal texts the arm puts in front of the model. */
  readonly literals: { readonly [key: string]: JsonValue };
  /** Non-textual arm settings (fields, budgets, ownership). */
  readonly settings: { readonly [key: string]: JsonValue };
  /** True only for the optional GN_G/GN_S name diagnostic pair. */
  readonly optional?: boolean;
}

export interface GrepVariant extends GrepVariantDescriptor {
  readonly snapshotHash: string;
}

/** The main-matrix ids of spec section 5, in table order. */
export const GREP_VARIANT_IDS_MAIN: readonly GrepVariantId[] = [
  "A",
  "S",
  "GR0",
  "GR1",
  "GR2",
  "GR3",
  "GR3N",
  "GR3E",
  "GR4",
  "GR4N",
  "GR4E",
  "GR5",
  "GR3F",
  "GR4F",
];

/** The optional name-diagnostic pair, outside the main matrix. */
export const GREP_VARIANT_IDS_OPTIONAL: readonly GrepVariantId[] = ["GN_G", "GN_S"];

const GR3_LITERAL_SURFACE: { readonly [key: string]: JsonValue } = {
  promptSnippet: GR3_SURFACE.promptSnippet,
  description: GR3_SURFACE.description,
  promptGuidelines: [],
};

const GR4_LITERAL_SURFACE: { readonly [key: string]: JsonValue } = {
  promptSnippet: GR4_SURFACE.promptSnippet,
  description: GR4_SURFACE.description,
  promptGuidelines: [],
};

const COMMON_F_LITERAL_SURFACE: { readonly [key: string]: JsonValue } = {
  promptSnippet: GR3F_SURFACE.promptSnippet,
  description: GR3F_SURFACE.description,
  promptGuidelines: [],
};

const RAW_DESCRIPTORS: readonly GrepVariantDescriptor[] = [
  {
    id: "A",
    base: null,
    description: "Current native Pi; contemporary control.",
    literals: {},
    settings: { catalog: A_CATALOG_ORDER },
  },
  {
    id: "S",
    base: null,
    description: "Historical plugin intact, including search; separate product reference.",
    literals: {},
    settings: { historicalPlugin: true, includesSearch: true },
  },
  {
    id: "GR0",
    base: "A",
    description:
      "Wrapper of grep with exactly the native schema, metadata, result and errors; one delegation.",
    literals: {},
    settings: { grepOwner: "grep", delegation: "native-exact", isolatedLayer: true },
  },
  {
    id: "GR1",
    base: "GR0",
    description:
      "Only the current enriched grep, current guides and skippedNote included; historical control.",
    literals: {},
    settings: { enriched: true, includesSkippedNote: true, isolatedLayer: true },
  },
  {
    id: "GR2",
    base: "GR0",
    description:
      "GR0 plus one optional definition location on a hot index; native surface filled at arm time.",
    literals: { surface: NATIVE_SURFACE_MARKER, definitionLineFormat: DEFINITION_LINE_FORMAT },
    settings: {
      isolatedLayer: true,
      enrichmentBudgetMs: 20,
      maxAdditionalUtf8Bytes: 180,
      triggersIndexing: false,
    },
  },
  {
    id: "GR3",
    base: "GR0",
    description: "Native text without GR2, plus the mode field; zero guidelines.",
    literals: { surface: GR3_LITERAL_SURFACE, modeFieldDescription: MODE_FIELD_DESCRIPTION },
    settings: { isolatedLayer: true, extraField: "mode", promptGuidelines: [] },
  },
  {
    id: "GR3N",
    base: "GR3",
    description: "GR3 with the neutral guide as the only guideline.",
    literals: { surface: GR3_LITERAL_SURFACE, promptGuidelines: [neutralGuide] },
    settings: { isolatedLayer: true, extraField: "mode" },
  },
  {
    id: "GR3E",
    base: "GR3",
    description: "GR3 with the mode example guide as the only guideline.",
    literals: { surface: GR3_LITERAL_SURFACE, promptGuidelines: [modeGuide] },
    settings: { isolatedLayer: true, extraField: "mode" },
  },
  {
    id: "GR4",
    base: "GR0",
    description: "Native text without GR2, plus the relations field; zero guidelines.",
    literals: {
      surface: GR4_LITERAL_SURFACE,
      relationsFieldDescription: RELATIONS_FIELD_DESCRIPTION,
    },
    settings: { isolatedLayer: true, extraField: "relations", promptGuidelines: [] },
  },
  {
    id: "GR4N",
    base: "GR4",
    description: "GR4 with the neutral guide as the only guideline.",
    literals: { surface: GR4_LITERAL_SURFACE, promptGuidelines: [neutralGuide] },
    settings: { isolatedLayer: true, extraField: "relations" },
  },
  {
    id: "GR4E",
    base: "GR4",
    description: "GR4 with the relations example guide as the only guideline.",
    literals: { surface: GR4_LITERAL_SURFACE, promptGuidelines: [relationsGuide] },
    settings: { isolatedLayer: true, extraField: "relations" },
  },
  {
    id: "GR5",
    base: "GR3E",
    description: "GR3E with GR2 enrichment only on textual calls; interaction of mode and enrichment.",
    literals: {
      surface: GR3_LITERAL_SURFACE,
      promptGuidelines: [modeGuide],
      definitionLineFormat: DEFINITION_LINE_FORMAT,
    },
    settings: {
      isolatedLayer: true,
      extraField: "mode",
      gr2OnTextualCallsOnly: true,
      enrichmentBudgetMs: 20,
      maxAdditionalUtf8Bytes: 180,
    },
  },
  {
    id: "GR3F",
    base: "GR3",
    description:
      "GR3 field-isolation form: GR3 snippet, common description and common field text; only name, type and allowed values differ from GR4F.",
    literals: {
      surface: COMMON_F_LITERAL_SURFACE,
      fieldDescription: COMMON_F_FIELD_DESCRIPTION,
    },
    settings: { isolatedLayer: true, extraField: "mode", isolateField: true },
  },
  {
    id: "GR4F",
    base: "GR4",
    description:
      "GR4 field-isolation form: GR3 snippet, common description and common field text; only name, type and allowed values differ from GR3F.",
    literals: {
      surface: COMMON_F_LITERAL_SURFACE,
      fieldDescription: COMMON_F_FIELD_DESCRIPTION,
    },
    settings: { isolatedLayer: true, extraField: "relations", isolateField: true },
  },
  {
    id: "GN_G",
    base: "GR3F",
    description:
      "Optional name diagnostic: the GR3F contract exposed as grep in the same slot.",
    literals: {
      surface: COMMON_F_LITERAL_SURFACE,
      fieldDescription: COMMON_F_FIELD_DESCRIPTION,
    },
    settings: { isolatedLayer: true, extraField: "mode", toolName: "grep", nameDiagnostic: true },
    optional: true,
  },
  {
    id: "GN_S",
    base: "GR3F",
    description:
      "Optional name diagnostic: the GR3F contract exposed as search in the same slot, without grep and without activating product search.",
    literals: {
      surface: COMMON_F_LITERAL_SURFACE,
      fieldDescription: COMMON_F_FIELD_DESCRIPTION,
    },
    settings: {
      isolatedLayer: true,
      extraField: "mode",
      toolName: "search",
      grepPresent: false,
      productSearch: false,
      nameDiagnostic: true,
    },
    optional: true,
  },
];

function buildVariant(descriptor: GrepVariantDescriptor): GrepVariant {
  return { ...descriptor, snapshotHash: sha256Hex(canonicalJson(descriptor)) };
}

export const GREP_VARIANTS: readonly GrepVariant[] = RAW_DESCRIPTORS.map(buildVariant);

export const GREP_VARIANT_IDS: readonly GrepVariantId[] = GREP_VARIANTS.map(
  (variant) => variant.id,
);

const BY_ID: ReadonlyMap<string, GrepVariant> = new Map(
  GREP_VARIANTS.map((variant) => [variant.id, variant]),
);

/** Look up a variant descriptor by id; throws on an unknown id. */
export function getGrepVariant(id: GrepVariantId): GrepVariant {
  const variant = BY_ID.get(id);
  if (variant === undefined) {
    throw new Error(`unknown grep variant: ${id}`);
  }
  return variant;
}

/** Canonical JSON string of the variant's effective descriptor. */
export function grepVariantSnapshot(id: GrepVariantId): string {
  const { snapshotHash: _snapshotHash, ...descriptor } = getGrepVariant(id);
  return canonicalJson(descriptor);
}

/** SHA-256 (hex) over {@link grepVariantSnapshot}. */
export function grepVariantSnapshotHash(id: GrepVariantId): string {
  return getGrepVariant(id).snapshotHash;
}
