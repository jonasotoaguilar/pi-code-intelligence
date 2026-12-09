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
/* Source references                                                          */
/* -------------------------------------------------------------------------- */

/**
 * An exact anchored location in a workspace file. `contentHash` is the SHA-256
 * of the whole file as verified at read time; a location without a matching
 * current hash is a hint, not source.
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

export const EvidenceSchema = Type.Union([
  SourceEvidenceSchema,
  SymbolEvidenceSchema,
  RelationEvidenceSchema,
  TextMatchEvidenceSchema,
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
  readonly indexVersion?: string;
  readonly counts?: { readonly files: number; readonly nodes: number; readonly edges: number };
  readonly root: string;
}

export interface SyncResult {
  readonly pendingBefore: PendingChanges;
  readonly pendingAfter: PendingChanges;
}

/**
 * Provider-level summary after opening a workspace. `missing` means the index is
 * absent (still a supported workspace), `unavailable` means the backend binary
 * is absent.
 */
export type ProviderOpenResult =
  | { readonly status: "ready"; readonly index: IndexStatus }
  | { readonly status: "dirty"; readonly index: IndexStatus }
  | { readonly status: "degraded"; readonly index: IndexStatus; readonly detail: string }
  | { readonly status: "missing"; readonly detail: string }
  | { readonly status: "unavailable"; readonly detail: string }
  | { readonly status: "failed"; readonly detail: string };
