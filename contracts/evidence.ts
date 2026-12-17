import Type, { type Static, type TSchema } from "typebox";
import Value from "typebox/value";

/**
 * Evidence contract, source verification outcomes and provider capabilities.
 *
 * Normal states are reported, never thrown: `no-matches`, `unsupported`,
 * `stale`, `denied`, `timeout`, `partial`, `cancelled` and `backend-failure` are
 * all ordinary outcomes of a retrieval call and a caller must be able to show
 * them without inventing an empty result.
 */

const strict = { additionalProperties: false } as const;

/* -------------------------------------------------------------------------- */
/* Knowledge resources: classification, units and extraction                  */
/* -------------------------------------------------------------------------- */

/**
 * Classification is by content, never by extension alone. `unknown` and `mixed` are valid
 * outcomes and are never coerced into `docs` or `config` to make a query succeed.
 */
export const CONTENT_KINDS = ["code", "docs", "config", "unknown", "mixed"] as const;
export const ContentKindSchema = Type.Enum(CONTENT_KINDS);
export type ContentKind = Static<typeof ContentKindSchema>;

export const EXTRACTED_UNIT_KINDS = ["section", "property", "text"] as const;
export const ExtractedUnitKindSchema = Type.Enum(EXTRACTED_UNIT_KINDS);
export type ExtractedUnitKind = Static<typeof ExtractedUnitKindSchema>;

/** `structured` came from a verified parser range; a cut or a failed parse says so. */
export const EXTRACTION_STATES = ["structured", "line-fallback", "unsupported"] as const;
export const ExtractionStateSchema = Type.Enum(EXTRACTION_STATES);
export type ExtractionState = Static<typeof ExtractionStateSchema>;

/** One addressable unit inside a resource, with the exact bytes its range covers. */
export const ExtractedUnitSchema = Type.Object(
  {
    kind: ExtractedUnitKindSchema,
    /** Markdown heading ancestry, outermost first; it disambiguates duplicate headings. */
    headingAncestry: Type.Optional(Type.Array(Type.String({ minLength: 1 }))),
    /** Documented key path: an RFC 6901 JSON Pointer for JSON, an equivalent path for YAML/TOML. */
    propertyPath: Type.Optional(Type.String()),
    extraction: ExtractionStateSchema,
    /** Parser identity and version that produced the range, so a span is attributable. */
    parser: Type.String({ minLength: 1 }),
    /** True when a size or line bound cut the unit rather than the unit ending naturally. */
    truncated: Type.Boolean(),
  },
  strict,
);
export type ExtractedUnit = Static<typeof ExtractedUnitSchema>;

/** Formats with a verified-range parser; every other eligible text degrades to exact lines. */
export const STRUCTURED_FORMATS = ["markdown", "json", "yaml", "toml"] as const;
export const StructuredFormatSchema = Type.Enum(STRUCTURED_FORMATS);
export type StructuredFormat = Static<typeof StructuredFormatSchema>;

/* -------------------------------------------------------------------------- */
/* Source references                                                          */
/* -------------------------------------------------------------------------- */

/**
 * An exact anchored location in a workspace file. `contentHash` is the SHA-256
 * of the whole file as verified at read time; a location without a matching
 * current hash is a hint, not source.
 *
 * `contentKind` and `unit` are the non-code extension: absent `contentKind` means `code`, so
 * every existing ref stays valid, and the unit carries the heading ancestry or key path that
 * makes a non-code span addressable. A span is a quote only once its bytes verify.
 */
export const SourceRefSchema = Type.Object(
  {
    workspaceId: Type.String({ minLength: 1 }),
    relativePath: Type.String({ minLength: 1 }),
    contentHash: Type.String({ minLength: 1 }),
    startLine: Type.Integer({ minimum: 1 }),
    endLine: Type.Integer({ minimum: 1 }),
    symbol: Type.Optional(Type.String({ minLength: 1 })),
    indexGeneration: Type.Optional(Type.String({ minLength: 1 })),
    contentKind: Type.Optional(ContentKindSchema),
    unit: Type.Optional(ExtractedUnitSchema),
  },
  strict,
);
export type SourceRef = Static<typeof SourceRefSchema>;

export function isSourceRef(value: unknown): value is SourceRef {
  return Value.Check(SourceRefSchema, value);
}

/* -------------------------------------------------------------------------- */
/* Denials, failures and staleness                                            */
/* -------------------------------------------------------------------------- */

export const DENIAL_REASONS = [
  "unknown-scope",
  "outside-scope",
  "path-escape",
  "symlink-escape",
  "unresolvable",
  "not-a-regular-file",
] as const;
export type DenialReason = (typeof DENIAL_REASONS)[number];

export const FAILURE_REASONS = [
  "missing-backend",
  "missing-index",
  "invalid-response",
  "exit-failure",
  "spawn-failure",
  /** Another owner holds the workspace lease, so this call did not mutate the index. */
  "lease-held",
  "internal",
] as const;
export type FailureReason = (typeof FAILURE_REASONS)[number];

export const STALE_REASONS = [
  "content-changed",
  "range-out-of-bounds",
  "range-text-mismatch",
  "path-missing",
  "index-dirty",
  "rebuild-in-progress",
] as const;
export type StaleReason = (typeof STALE_REASONS)[number];

export const StaleLocationSchema = Type.Object(
  {
    relativePath: Type.String({ minLength: 1 }),
    startLine: Type.Integer({ minimum: 0 }),
    endLine: Type.Integer({ minimum: 0 }),
    reason: Type.Enum(STALE_REASONS),
    detail: Type.String(),
  },
  strict,
);
export type StaleLocation = Static<typeof StaleLocationSchema>;

/* -------------------------------------------------------------------------- */
/* Outcomes                                                                   */
/* -------------------------------------------------------------------------- */

export const OUTCOME_STATUSES = [
  "ok",
  "no-matches",
  "partial",
  "stale",
  "unsupported",
  "denied",
  "timeout",
  "cancelled",
  "backend-failure",
] as const;
export type OutcomeStatus = (typeof OUTCOME_STATUSES)[number];

/**
 * The single discriminated result shape of every provider operation.
 *
 * Only `ok`, `no-matches`, `partial` and `stale` carry a value; the rest explain
 * why no trustworthy value exists. `stale` still carries value so a caller can
 * use verified parts while reporting what could not be verified.
 */
export type Outcome<T> =
  | { readonly status: "ok"; readonly value: T }
  | { readonly status: "no-matches"; readonly value: T }
  | { readonly status: "partial"; readonly value: T; readonly limits: readonly string[] }
  | { readonly status: "stale"; readonly value: T; readonly stale: readonly StaleLocation[] }
  | { readonly status: "unsupported"; readonly capability: string; readonly detail: string }
  | { readonly status: "denied"; readonly reason: DenialReason; readonly detail: string }
  | { readonly status: "timeout"; readonly deadlineMs: number }
  | { readonly status: "cancelled" }
  | { readonly status: "backend-failure"; readonly reason: FailureReason; readonly detail: string };

/** An outcome that carries a value, as opposed to one that only explains a gap. */
export type ValuedOutcome<T> = Extract<Outcome<T>, { value: T }>;

/** The shape an operation reports when the transport cannot provide it at all. */
export type UnsupportedOutcome = {
  readonly status: "unsupported";
  readonly capability: string;
  readonly detail: string;
};

/* -------------------------------------------------------------------------- */
/* Evidence                                                                   */
/* -------------------------------------------------------------------------- */

export const COMPLETENESS_VALUES = ["complete-within-scope", "partial", "unknown"] as const;
export const CompletenessSchema = Type.Enum(COMPLETENESS_VALUES);
export type Completeness = Static<typeof CompletenessSchema>;

export const CONFIDENCE_VALUES = ["verified", "inferred", "ambiguous"] as const;
export const ConfidenceSchema = Type.Enum(CONFIDENCE_VALUES);
export type Confidence = Static<typeof ConfidenceSchema>;

export const FRESHNESS_VALUES = ["current", "stale", "unknown"] as const;
export const FreshnessSchema = Type.Enum(FRESHNESS_VALUES);
export type Freshness = Static<typeof FreshnessSchema>;

export const ProvenanceSchema = Type.Object(
  {
    provider: Type.String({ minLength: 1 }),
    operation: Type.String({ minLength: 1 }),
    revision: Type.String(),
    /** How a non-code span was produced, for example `markdown-headings/1`. */
    extraction: Type.Optional(Type.String()),
  },
  strict,
);
export type Provenance = Static<typeof ProvenanceSchema>;

const evidenceBase = {
  id: Type.String({ minLength: 1 }),
  provenance: ProvenanceSchema,
  confidence: ConfidenceSchema,
  freshness: FreshnessSchema,
  refs: Type.Array(SourceRefSchema),
} as const;

/** Verified source text of the referenced range. */
export const SourceEvidenceSchema = Type.Object(
  { ...evidenceBase, kind: Type.Literal("source"), text: Type.String() },
  strict,
);

/** A definition or other symbol-level record; `refs` carry the verified range. */
export const SymbolEvidenceSchema = Type.Object(
  {
    ...evidenceBase,
    kind: Type.Literal("symbol"),
    name: Type.String({ minLength: 1 }),
    symbolKind: Type.String({ minLength: 1 }),
    signature: Type.Optional(Type.String()),
  },
  strict,
);

/** One graph edge between two named symbols, anchored at the call site. */
export const RelationEvidenceSchema = Type.Object(
  {
    ...evidenceBase,
    kind: Type.Literal("relation"),
    relation: Type.Union([Type.Literal("calls"), Type.Literal("references")]),
    from: Type.String({ minLength: 1 }),
    to: Type.String({ minLength: 1 }),
  },
  strict,
);

/** One text match, with the line verified against current bytes. */
export const TextMatchEvidenceSchema = Type.Object(
  {
    ...evidenceBase,
    kind: Type.Literal("text-match"),
    mode: Type.Union([Type.Literal("literal"), Type.Literal("regex")]),
    line: Type.Integer({ minimum: 1 }),
    preview: Type.String(),
  },
  strict,
);

/** A Markdown section: its ancestry and range travel in `refs[].unit`; `text` is the slice. */
export const DocumentSectionEvidenceSchema = Type.Object(
  { ...evidenceBase, kind: Type.Literal("document-section"), text: Type.String() },
  strict,
);
export type DocumentSectionEvidence = Static<typeof DocumentSectionEvidenceSchema>;

/** A configuration property block: its key path and range travel in `refs[].unit`. */
export const ConfigurationEvidenceSchema = Type.Object(
  { ...evidenceBase, kind: Type.Literal("configuration"), text: Type.String() },
  strict,
);
export type ConfigurationEvidence = Static<typeof ConfigurationEvidenceSchema>;

export const EvidenceSchema = Type.Union([
  SourceEvidenceSchema,
  SymbolEvidenceSchema,
  RelationEvidenceSchema,
  TextMatchEvidenceSchema,
  DocumentSectionEvidenceSchema,
  ConfigurationEvidenceSchema,
]);
export type Evidence = Static<typeof EvidenceSchema>;

export function isEvidence(value: unknown): value is Evidence {
  return Value.Check(EvidenceSchema, value);
}

/** Evidence plus the honest accounting of what is missing from it. */
export const EvidenceResultSchema = <Item extends TSchema>(item: Item) =>
  Type.Object(
    {
      items: Type.Array(item),
      completeness: CompletenessSchema,
      unresolved: Type.Array(Type.String()),
      limits: Type.Array(Type.String()),
    },
    strict,
  );

export interface EvidenceResult<T> {
  readonly items: readonly T[];
  readonly completeness: Completeness;
  readonly unresolved: readonly string[];
  readonly limits: readonly string[];
}

export type EvidenceOutcome = Outcome<EvidenceResult<Evidence>>;

/* -------------------------------------------------------------------------- */
/* Source verification                                                        */
/* -------------------------------------------------------------------------- */

/** A request to read and verify one range of one file. */
export interface SourceRequest {
  relativePath: string;
  startLine?: number;
  /** Inclusive; absent means "to the end of the file". */
  endLine?: number;
  /** Expected SHA-256 of the whole file; absent means "record the current one". */
  expectedContentHash?: string;
  /** Expected exact text of the range; a mismatch is reported as stale. */
  expectedText?: string;
  symbol?: string;
  indexGeneration?: string;
}

export type SourceReadOutcome =
  | {
      readonly status: "verified";
      readonly ref: SourceRef;
      readonly text: string;
      readonly lineCount: number;
      readonly truncated: false;
    }
  | {
      readonly status: "partial";
      readonly ref: SourceRef;
      readonly text: string;
      readonly lineCount: number;
      readonly truncated: true;
      readonly limit: string;
    }
  | {
      readonly status: "stale";
      readonly stale: StaleLocation;
      readonly current: { readonly contentHash: string; readonly lineCount: number };
    }
  | { readonly status: "missing"; readonly relativePath: string; readonly detail: string }
  | { readonly status: "denied"; readonly reason: DenialReason; readonly detail: string };

/* -------------------------------------------------------------------------- */
/* Provider contracts                                                         */
/* -------------------------------------------------------------------------- */

export const ProviderCapabilitiesSchema = Type.Object(
  {
    search: Type.Boolean(),
    inspect: Type.Boolean(),
    relationships: Type.Boolean(),
    impact: Type.Boolean(),
    sync: Type.Boolean(),
    consistentSnapshot: Type.Boolean(),
    cancellation: Type.Boolean(),
    languages: Type.Array(Type.String()),
  },
  strict,
);
export type ProviderCapabilities = Static<typeof ProviderCapabilitiesSchema>;

export const TextCapabilitiesSchema = Type.Object(
  {
    literal: Type.Boolean(),
    regex: Type.Boolean(),
    cancellation: Type.Boolean(),
  },
  strict,
);
export type TextCapabilities = Static<typeof TextCapabilitiesSchema>;

/** What the non-code provider can actually do here; a `false` capability is reported. */
export const KnowledgeCapabilitiesSchema = Type.Object(
  {
    /** Content kinds this provider can classify and retrieve in this workspace. */
    kinds: Type.Array(ContentKindSchema),
    /** Formats with a verified-range parser; everything else degrades to exact lines. */
    structuredFormats: Type.Array(StructuredFormatSchema),
    lineFallback: Type.Boolean(),
    cancellation: Type.Boolean(),
    /** True only when a persistent index exists and passed its own probe. */
    index: Type.Boolean(),
  },
  strict,
);
export type KnowledgeCapabilities = Static<typeof KnowledgeCapabilitiesSchema>;

/** How discovery found a candidate resource; a candidate is a location, never a body. */
export const RESOURCE_DISCOVERY_SOURCES = ["ripgrep", "filesystem", "explicit-path"] as const;
export const ResourceDiscoverySourceSchema = Type.Enum(RESOURCE_DISCOVERY_SOURCES);
export type ResourceDiscoverySource = Static<typeof ResourceDiscoverySourceSchema>;

export const ResourceCandidateSchema = Type.Object(
  {
    relativePath: Type.String({ minLength: 1 }),
    contentKind: ContentKindSchema,
    sizeBytes: Type.Integer({ minimum: 0 }),
    discoveredBy: ResourceDiscoverySourceSchema,
  },
  strict,
);
export type ResourceCandidate = Static<typeof ResourceCandidateSchema>;

/** Terms, paths or property names only: language-neutral shapes, like the other queries. */
export const ResourceQuerySchema = Type.Object(
  {
    terms: Type.Array(Type.String({ minLength: 1 })),
    kinds: Type.Array(ContentKindSchema),
    /** Paths relative to the workspace root; absent means the authorized read roots. */
    paths: Type.Optional(Type.Array(Type.String({ minLength: 1 }))),
    /** Bound on candidate locations; the pipeline owns the value, not the contract. */
    maxCandidates: Type.Optional(Type.Integer({ minimum: 1 })),
  },
  strict,
);
export type ResourceQuery = Static<typeof ResourceQuerySchema>;

/** One unit one way: a heading, a key path, or an explicit line range. */
export const ExtractSelectorSchema = Type.Object(
  {
    /** Markdown heading text, qualified by its heading ancestry when the title repeats. */
    section: Type.Optional(Type.String({ minLength: 1 })),
    /** An RFC 6901 JSON Pointer, `""` for the root, or the documented YAML/TOML key path. */
    propertyPath: Type.Optional(Type.String()),
    lines: Type.Optional(
      Type.Object(
        { from: Type.Integer({ minimum: 1 }), to: Type.Integer({ minimum: 1 }) },
        strict,
      ),
    ),
  },
  strict,
);
export type ExtractSelector = Static<typeof ExtractSelectorSchema>;

export const ExtractRequestSchema = Type.Object(
  {
    relativePath: Type.String({ minLength: 1 }),
    /** Expected SHA-256 of the whole file; a mismatch is reported as stale. */
    expectedContentHash: Type.Optional(Type.String({ minLength: 1 })),
    selector: Type.Optional(ExtractSelectorSchema),
    /** Bound on the returned unit; a cut is reported, never hidden. */
    maxLines: Type.Optional(Type.Integer({ minimum: 1 })),
    maxBytes: Type.Optional(Type.Integer({ minimum: 1 })),
  },
  strict,
);
export type ExtractRequest = Static<typeof ExtractRequestSchema>;

/** Narrow typed queries: no all-purpose query language. */
export const SymbolQuerySchema = Type.Object(
  {
    term: Type.String({ minLength: 1 }),
    kind: Type.Optional(Type.String({ minLength: 1 })),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
  },
  strict,
);
export type SymbolQuery = Static<typeof SymbolQuerySchema>;

export const RelationQuerySchema = Type.Object(
  {
    direction: Type.Union([Type.Literal("callers"), Type.Literal("callees")]),
    symbol: Type.String({ minLength: 1 }),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
  },
  strict,
);
export type RelationQuery = Static<typeof RelationQuerySchema>;

export const ImpactQuerySchema = Type.Object(
  {
    symbol: Type.String({ minLength: 1 }),
    depth: Type.Integer({ minimum: 1, maximum: 10 }),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
  },
  strict,
);
export type ImpactQuery = Static<typeof ImpactQuerySchema>;

export const TextSearchQuerySchema = Type.Object(
  {
    pattern: Type.String({ minLength: 1 }),
    mode: Type.Union([Type.Literal("literal"), Type.Literal("regex")]),
    caseSensitive: Type.Optional(Type.Boolean()),
    /** Total match bound across all files; a cut list is reported as partial. */
    maxMatches: Type.Optional(Type.Integer({ minimum: 1, maximum: 10_000 })),
    /** Forwarded to ripgrep as `--max-count`, preserving its per-file semantics. */
    maxMatchesPerFile: Type.Optional(Type.Integer({ minimum: 1, maximum: 10_000 })),
    /** Paths relative to the workspace root; absent means the authorized read roots. */
    paths: Type.Optional(Type.Array(Type.String({ minLength: 1 }))),
  },
  strict,
);
export type TextSearchQuery = Static<typeof TextSearchQuerySchema>;

export const INDEX_STATES = [
  "missing",
  "preparing",
  "syncing",
  "ready",
  "dirty",
  "degraded",
  "failed",
  "closed",
] as const;
export type IndexState = (typeof INDEX_STATES)[number];

export interface PendingChanges {
  readonly added: number;
  readonly modified: number;
  readonly removed: number;
}

/** Normalized index status: what the provider actually observed, not what it hopes. */
export interface IndexStatus {
  readonly initialized: boolean;
  readonly state: IndexState;
  readonly pendingChanges: PendingChanges;
  readonly rebuildInProgress: boolean;
  readonly reindexRecommended: boolean;
  readonly parseErrors: number;
  readonly languages: readonly string[];
  readonly lastIndexed?: string;
  /** Running CLI version from `status --json` `version`, not the index's builder version. */
  readonly cliVersion?: string;
  /** Index builder version: `status --json` `index.builtWithVersion`.
   * Observed for diagnostics; it never decides CLI compatibility. */
  readonly indexVersion?: string;
  readonly counts?: { readonly files: number; readonly nodes: number; readonly edges: number };
  readonly root: string;
}

export interface SyncResult {
  readonly pendingBefore: PendingChanges;
  readonly pendingAfter: PendingChanges;
}

/** Additive running-CLI, compatibility and index diagnostics reported by an open probe. */
export interface ProviderRuntimeVersions {
  /** Running CLI version when it could be determined. */
  readonly cliVersion?: string;
  readonly minimumVersion?: string;
  readonly testedVersion?: string;
  /** Index builder version observed even when the running CLI was refused. */
  readonly indexVersion?: string;
  /** Index reindex recommendation observed even when the running CLI was refused. */
  readonly reindexRecommended?: boolean;
}

/**
 * Provider-level summary after opening a workspace. `missing` means the index is
 * absent (still a supported workspace), `unavailable` means the backend binary
 * is absent or its running CLI version is incompatible.
 */
export type ProviderOpenResult = (
  | { readonly status: "ready"; readonly index: IndexStatus }
  | { readonly status: "dirty"; readonly index: IndexStatus }
  | { readonly status: "degraded"; readonly index: IndexStatus; readonly detail: string }
  | { readonly status: "missing"; readonly detail: string }
  | { readonly status: "unavailable"; readonly detail: string }
  | { readonly status: "failed"; readonly detail: string }
) &
  ProviderRuntimeVersions;

/* -------------------------------------------------------------------------- */
/* Knowledge routing, conflicts and counters                                  */
/* -------------------------------------------------------------------------- */

/**
 * The four ordered routing steps; each one can end the decision, and a recorded ambiguity is
 * never resolved into a speculative single mode.
 */
export const KNOWLEDGE_ROUTING_STEPS = [
  "explicit-selection",
  "deterministic-analysis",
  "evidence-based-selection",
  "adaptive-expansion",
] as const;
export type KnowledgeRoutingStep = (typeof KNOWLEDGE_ROUTING_STEPS)[number];

/** Why the pipeline searched the kinds it searched: a recorded reason, not a conclusion. */
export interface KnowledgeRoutingDecision {
  /** Evidence kinds the decision selected; `unknown` and `mixed` stay as observed. */
  readonly kinds: readonly ContentKind[];
  /** The ordered step that ended the decision. */
  readonly step: KnowledgeRoutingStep;
  /** Shown with the answer; it never claims semantic understanding of the query. */
  readonly reason: string;
  /** Set when the query stayed ambiguous, so the answer is explained rather than guessed. */
  readonly ambiguous: boolean;
  /** Observable signals the decision rested on, for example a path or a property name. */
  readonly signals: readonly string[];
}

/** One side of a disagreement: a verified range and the exact bytes it covers. */
export interface KnowledgeConflictSide {
  readonly ref: SourceRef;
  readonly text: string;
}

/**
 * A documented statement that contradicts the retrieved code: both verified sides and no field
 * that names a winner, because this package has no authority to decide which source is current.
 */
export interface KnowledgeConflict {
  /** Content kind of the non-code side; `unknown` and `mixed` are never coerced to `docs`. */
  readonly documentedKind: "docs" | "config";
  readonly documented: KnowledgeConflictSide;
  readonly code: KnowledgeConflictSide;
  readonly detail: string;
}

/** Counts only, no text: what one knowledge retrieval actually did, including what it skipped. */
export interface KnowledgeCounters {
  /** Eligible resources discovery returned, before any extraction. */
  readonly candidateResources: number;
  /** Units whose span came from a verified parser range. */
  readonly structuredUnits: number;
  /** Units that degraded to exact matched lines. */
  readonly lineFallbackUnits: number;
  /** Selectors or formats with no structured representation. */
  readonly unsupportedUnits: number;
  /** Documented-versus-code disagreements reported; none was resolved. */
  readonly conflicts: number;
  /** Expansions skipped because no observable signal existed. */
  readonly skippedExpansions: number;
}
