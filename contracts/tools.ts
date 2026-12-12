import Type, { type Static, type TSchema } from "typebox";

import { CompletenessSchema as EvidenceCompletenessSchema, ConfidenceSchema, FreshnessSchema } from "./evidence.ts";
import { CaptureLevelSchema, CompletenessSchema, ExecutionOutcomeSchema } from "./results.ts";

/**
 * Agent-facing tool schemas this package owns, derived from contracts/TOOL_CONTRACTS.md §2.
 * `explore` and `recall` are defined here; the native-compatible replacements belong to later
 * slices, and the native `bash` schema is never redefined.
 */

const strict = { additionalProperties: false } as const;
const nonEmpty = Type.String({ minLength: 1 });

/* -------------------------------------------------------------------------- */
/* explore                                                                    */
/* -------------------------------------------------------------------------- */

export const EXPLORE_TOOL_NAME = "explore";

/** TOOL_CONTRACTS.md §2 wording: discovery in one call, not an index admin tool. */
export const EXPLORE_TOOL_DESCRIPTION =
  "Find code implementations, callers, dependencies, execution flows, and affected files. Returns relevant source code and precise locations. Use to understand how code works or where to implement a change. Prefer it over grep and read for who calls something, what a change breaks, or how a request flows across files: one structural query replaces several text searches.";

/**
 * The properties of the published `explore` input: one query and an optional scope. The gated
 * variant below reuses them, so the two schemas cannot drift. Depth, time, candidate and token
 * budgets stay internal, and no index-admin knob is exposed.
 */
const exploreInputProperties = {
  query: Type.String({ minLength: 1, maxLength: 500 }),
  /** Workspace-relative path or directory; retrieval is restricted to it, never widened. */
  scope: Type.Optional(Type.String({ minLength: 1, maxLength: 500 })),
} as const;

export const ExploreInputSchema = Type.Object(exploreInputProperties, strict);
export type ExploreInput = Static<typeof ExploreInputSchema>;
/** Group order is the reading order of the result, from primary evidence to references. */
export const EXPLORE_GROUPS = ["primary", "contract", "caller", "dependency", "test", "reference"] as const;
export const ExploreGroupNameSchema = Type.Enum(EXPLORE_GROUPS);
export type ExploreGroupName = Static<typeof ExploreGroupNameSchema>;

export const EXPLORE_ITEM_KINDS = ["symbol", "relation", "text-match", "source"] as const;
export const ExploreItemKindSchema = Type.Enum(EXPLORE_ITEM_KINDS);
export type ExploreItemKind = Static<typeof ExploreItemKindSchema>;

/** Where an item came from; a graph item without provenance is not evidence. */
export const ExploreProvenanceSchema = Type.Object(
  { provider: nonEmpty, operation: nonEmpty },
  strict,
);
export type ExploreProvenance = Static<typeof ExploreProvenanceSchema>;

/** One verified location: the range exists in the current bytes the item was checked against. */
export const ExploreItemSchema = Type.Object(
  {
    group: ExploreGroupNameSchema,
    kind: ExploreItemKindSchema,
    relativePath: nonEmpty,
    startLine: Type.Integer({ minimum: 1 }),
    endLine: Type.Integer({ minimum: 1 }),
    symbol: Type.Optional(nonEmpty),
    signature: Type.Optional(Type.String()),
    /** The other end of a relation, for a caller or a dependency. */
    relatedSymbol: Type.Optional(nonEmpty),
    /** Exact current source lines, present only for bounded primary items. */
    snippet: Type.Optional(Type.String()),
    snippetTruncated: Type.Optional(Type.Boolean()),
    provenance: ExploreProvenanceSchema,
    confidence: ConfidenceSchema,
    freshness: FreshnessSchema,
  },
  strict,
);
export type ExploreItem = Static<typeof ExploreItemSchema>;

export const ExploreGroupSchema = Type.Object(
  { group: ExploreGroupNameSchema, label: nonEmpty, items: Type.Array(ExploreItemSchema) },
  strict,
);
export type ExploreGroup = Static<typeof ExploreGroupSchema>;

/** How one provider answered: distinct from an empty result, and distinct from not being asked. */
export const EXPLORE_PROVIDER_STATUSES = [
  "answered",
  "no-matches",
  "not-initialized",
  "unavailable",
  "unsupported",
  "denied",
  "timeout",
  "cancelled",
  "failed",
  "skipped",
] as const;
export const ExploreProviderStatusSchema = Type.Enum(EXPLORE_PROVIDER_STATUSES);
export type ExploreProviderStatus = Static<typeof ExploreProviderStatusSchema>;

export const ExploreProviderSchema = Type.Object(
  {
    name: nonEmpty,
    role: Type.Union([Type.Literal("structural"), Type.Literal("textual")]),
    status: ExploreProviderStatusSchema,
    detail: Type.Optional(Type.String()),
  },
  strict,
);
export type ExploreProviderReport = Static<typeof ExploreProviderSchema>;

export const EXPLORE_SEARCH_MODES = ["structural", "textual", "hybrid"] as const;
export const ExploreIntentSchema = Type.Object(
  {
    shape: nonEmpty,
    mode: Type.Enum(EXPLORE_SEARCH_MODES),
    /** Recorded when the query was ambiguous, so a hybrid result is explained. */
    ambiguous: Type.Optional(Type.Boolean()),
  },
  strict,
);
export type ExploreIntentReport = Static<typeof ExploreIntentSchema>;

/** What the call actually covered; an empty result is never presented as proof of absence. */
export const ExploreCoverageSchema = Type.Object(
  {
    completeness: EvidenceCompletenessSchema,
    unresolved: Type.Array(Type.String()),
    limits: Type.Array(Type.String()),
    providers: Type.Array(ExploreProviderSchema),
    /** Model-visible tokens estimated as bytes/4; labeled an estimate wherever it is shown. */
    estimatedTokens: Type.Integer({ minimum: 0 }),
    truncated: Type.Boolean(),
    deadlineMs: Type.Integer({ minimum: 1 }),
  },
  strict,
);
export type ExploreCoverage = Static<typeof ExploreCoverageSchema>;

export const EXPLORE_OUTCOMES = ["found", "empty", "denied", "cancelled", "timeout", "error"] as const;
export const ExploreOutcomeSchema = Type.Enum(EXPLORE_OUTCOMES);
export type ExploreOutcome = Static<typeof ExploreOutcomeSchema>;

export const ExploreResultSchema = Type.Object(
  {
    outcome: ExploreOutcomeSchema,
    query: nonEmpty,
    /** Present only when the call was restricted to a scope. */
    scope: Type.Optional(nonEmpty),
    intent: ExploreIntentSchema,
    groups: Type.Array(ExploreGroupSchema),
    coverage: ExploreCoverageSchema,
    /** Set when the call could not produce evidence, never used as a reason to invent any. */
    message: Type.Optional(nonEmpty),
  },
  strict,
);
export type ExploreResult = Static<typeof ExploreResultSchema>;

/** Shown whenever nothing matched: absence of evidence within coverage is not absence of code. */
export const EXPLORE_EMPTY_STATEMENT =
  "Empty means no matching evidence within scope/coverage, not proof of absence.";

/* -------------------------------------------------------------------------- */
/* explore: content selector, published only while knowledge retrieval is on  */
/* -------------------------------------------------------------------------- */

/**
 * The selector that reaches documentation and configuration through the tool that already
 * exists. An unknown value is rejected by validation, never coerced; an omitted value behaves as
 * `code` until the `auto` routing is measured.
 */
export const EXPLORE_CONTENT_VALUES = ["auto", "code", "docs", "config", "all"] as const;
export const ExploreContentSchema = Type.Enum(EXPLORE_CONTENT_VALUES);
export type ExploreContent = Static<typeof ExploreContentSchema>;

/** The shipped input plus the selector; never registered while the feature flag is off. */
export const ExploreInputWithContentSchema = Type.Object(
  { ...exploreInputProperties, content: Type.Optional(ExploreContentSchema) },
  strict,
);
export type ExploreInputWithContent = Static<typeof ExploreInputWithContentSchema>;

/** The one short sentence added to the shipped description while the selector is enabled. */
export const EXPLORE_CONTENT_DESCRIPTION_SUFFIX =
  " Documentation and configuration are searched when specified or when they carry relevant constraints; use `content` to restrict the search.";

export const EXPLORE_TOOL_DESCRIPTION_WITH_CONTENT = `${EXPLORE_TOOL_DESCRIPTION}${EXPLORE_CONTENT_DESCRIPTION_SUFFIX}`;

/** The model-visible surface of `explore` for one feature state. */
export interface ExploreToolSurface {
  readonly description: string;
  readonly parameters: TSchema;
}

/**
 * `false` returns the shipped surface byte-for-byte: tool metadata is part of the model-visible
 * prompt prefix, so a disabled capability must not appear in the schema, the description or the
 * guidance that refers to it.
 */
export function exploreToolSurface(knowledgeRetrieval: boolean): ExploreToolSurface {
  return knowledgeRetrieval
    ? { description: EXPLORE_TOOL_DESCRIPTION_WITH_CONTENT, parameters: ExploreInputWithContentSchema }
    : { description: EXPLORE_TOOL_DESCRIPTION, parameters: ExploreInputSchema };
}

/* -------------------------------------------------------------------------- */
/* recall                                                                     */
/* -------------------------------------------------------------------------- */

export const RECALL_TOOL_NAME = "recall";

/** TOOL_CONTRACTS.md §2 wording: a stored read, never a rerun. */
export const RECALL_TOOL_DESCRIPTION =
  "Retrieve previous tool output by result ID without rerunning the command. Use to inspect omitted details or recover a full captured result.";

/**
 * A recall id is short, opaque and scoped: a per-session random token plus a sequence number.
 * A bare `R001` is deliberately not a recall id, so ids cannot be guessed across sessions.
 */
export const RECALL_ID_PATTERN = "^R[a-z0-9]{6}-[0-9]{3,9}$";

/**
 * `offset` and `limit` page through stored lines, or through the literal match list when
 * `query` is present; both are 1-based and bounded.
 */
export const RecallInputSchema = Type.Object(
  {
    id: Type.String({ minLength: 1, maxLength: 64 }),
    query: Type.Optional(Type.String({ minLength: 1, maxLength: 500 })),
    offset: Type.Optional(Type.Integer({ minimum: 1, maximum: 1_000_000 })),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 2_000 })),
  },
  strict,
);
export type RecallInput = Static<typeof RecallInputSchema>;

export const RECALL_STATUSES = ["found", "partial", "not-found", "expired", "denied", "unavailable"] as const;

export const RecallStatusSchema = Type.Union([
  Type.Literal("found"),
  Type.Literal("partial"),
  Type.Literal("not-found"),
  Type.Literal("expired"),
  Type.Literal("denied"),
  Type.Literal("unavailable"),
]);
export type RecallStatus = Static<typeof RecallStatusSchema>;

/** One stored line, 1-based, exactly as captured. */
export const RecallLineSchema = Type.Object(
  { number: Type.Integer({ minimum: 1 }), text: Type.String() },
  strict,
);
export type RecallLine = Static<typeof RecallLineSchema>;

export const RecallRangeSchema = Type.Object(
  { from: Type.Integer({ minimum: 1 }), to: Type.Integer({ minimum: 1 }) },
  strict,
);
export type RecallRange = Static<typeof RecallRangeSchema>;

/** A literal query match with its surrounding lines; the match line is `number`/`text`. */
export const RecallMatchSchema = Type.Object(
  {
    number: Type.Integer({ minimum: 1 }),
    text: Type.String(),
    before: Type.Array(RecallLineSchema),
    after: Type.Array(RecallLineSchema),
  },
  strict,
);
export type RecallMatch = Static<typeof RecallMatchSchema>;

/** Record metadata an agent needs to judge the recalled bytes without trusting them. */
export const RecallRecordSchema = Type.Object(
  {
    id: Type.String({ minLength: 1 }),
    receivedAt: Type.String({ minLength: 1 }),
    /** The original command or tool label, byte-exact. */
    command: Type.String(),
    execution: ExecutionOutcomeSchema,
    captureLevel: CaptureLevelSchema,
    completeness: CompletenessSchema,
  },
  strict,
);
export type RecallRecord = Static<typeof RecallRecordSchema>;

/** How much of the stored text this page returned, and what it left out. */
export const RecallPageSchema = Type.Object(
  {
    mode: Type.Union([Type.Literal("lines"), Type.Literal("matches")]),
    offset: Type.Integer({ minimum: 1 }),
    limit: Type.Integer({ minimum: 1 }),
    returned: Type.Integer({ minimum: 0 }),
    totalLines: Type.Integer({ minimum: 0 }),
    totalBytes: Type.Integer({ minimum: 0 }),
    /** Literal matches found in the stored text; present only in matches mode. */
    totalMatches: Type.Optional(Type.Integer({ minimum: 0 })),
    omittedBefore: Type.Optional(RecallRangeSchema),
    omittedAfter: Type.Optional(RecallRangeSchema),
    omittedLines: Type.Integer({ minimum: 0 }),
    omittedBytes: Type.Integer({ minimum: 0 }),
    /** Set when the response byte cap, not the line budget, ended this page. */
    limitedByBytes: Type.Optional(Type.Boolean()),
  },
  strict,
);
export type RecallPage = Static<typeof RecallPageSchema>;

/** One captured page: record metadata, paging state, and either lines or literal matches. */
const recalledFields = {
  record: RecallRecordSchema,
  page: RecallPageSchema,
  lines: Type.Optional(Type.Array(RecallLineSchema)),
  matches: Type.Optional(Type.Array(RecallMatchSchema)),
  /** The literal query this page answered; absent for a plain line page. */
  query: Type.Optional(nonEmpty),
  note: nonEmpty,
} as const;

/** A state with no captured bytes to return. */
const failureFields = { id: Type.String(), message: nonEmpty, note: nonEmpty } as const;

/**
 * Structured result of one recall call: captured data with its paging state, or an explicit
 * state (`not-found`, `expired`, `denied`, `unavailable`) that carries no bytes. One literal
 * per member, so `status` stays a usable discriminant in TypeScript.
 */
export const RecallResultSchema = Type.Union([
  Type.Object({ status: Type.Literal("found"), ...recalledFields }, strict),
  Type.Object({ status: Type.Literal("partial"), ...recalledFields }, strict),
  Type.Object({ status: Type.Literal("not-found"), ...failureFields }, strict),
  Type.Object({ status: Type.Literal("expired"), ...failureFields }, strict),
  Type.Object({ status: Type.Literal("denied"), ...failureFields }, strict),
  Type.Object({ status: Type.Literal("unavailable"), ...failureFields }, strict),
]);
export type RecallResult = Static<typeof RecallResultSchema>;

/**
 * Stated with every result: a stored read proves what was captured, never the current state of
 * the workspace, and nothing is executed to answer it.
 */
export const RECALL_NOTE =
  "A recall read is not evidence that the current filesystem, files or test results are unchanged; nothing was re-executed.";
