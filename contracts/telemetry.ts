import Type, { type Static } from "typebox";

/**
 * Local telemetry contract: bounded, typed and versioned events plus the sink port that
 * receives them.
 *
 * Every event is a measurement of one operation the extension already performed. Nothing here
 * carries prompt, source or command text unless the local configuration explicitly opts in, and
 * a token number is always an estimate derived from bytes, never a provider billing figure.
 */

const strict = { additionalProperties: false } as const;
const nonEmpty = Type.String({ minLength: 1, maxLength: 128 });
const int0 = Type.Integer({ minimum: 0 });

/** Bumped only when a field's meaning changes; a reader may reject a newer event. */
export const TELEMETRY_SCHEMA_VERSION = 1 as const;

/** The only label a token number may carry: it is derived from bytes, not observed usage. */
export const TELEMETRY_ESTIMATE_LABEL = "estimated" as const;
export const TELEMETRY_ESTIMATE_BASIS = "bytes/4" as const;
export const TOKEN_ESTIMATE_BYTES_PER_TOKEN = 4;

/** Text fields are bounded at the edge, so one event has a fixed maximum size. */
export const TELEMETRY_MAX_TEXT_CHARS = 512;
export const TELEMETRY_MAX_CODES = 12;

export const TELEMETRY_OPERATIONS = [
  "explore",
  "recall",
  "bash-shaping",
  "cie",
  "ripgrep",
  "filesystem",
  /** The recorder's own drop marker; never a tool operation. */
  "telemetry",
] as const;
export type TelemetryOperation = (typeof TELEMETRY_OPERATIONS)[number];
export const TelemetryOperationSchema = Type.Enum(TELEMETRY_OPERATIONS);

/** Backend operations are the provider calls a tool operation makes. */
export const TELEMETRY_BACKEND_OPERATIONS = ["cie", "ripgrep", "filesystem"] as const;
export type TelemetryBackendOperation = (typeof TELEMETRY_BACKEND_OPERATIONS)[number];

/** Tool operations are what the host asked for; their event is the parent of every child. */
export const TELEMETRY_TOOL_OPERATIONS = ["explore", "recall", "bash-shaping"] as const;
export type TelemetryToolOperation = (typeof TELEMETRY_TOOL_OPERATIONS)[number];

export const TELEMETRY_OUTCOMES = ["ok", "partial", "error", "timeout", "denied"] as const;
export type TelemetryOutcome = (typeof TELEMETRY_OUTCOMES)[number];
export const TelemetryOutcomeSchema = Type.Enum(TELEMETRY_OUTCOMES);

export const TELEMETRY_SHAPING_OUTCOMES = ["shaped", "raw-fallback", "spilled"] as const;
export type TelemetryShapingOutcome = (typeof TELEMETRY_SHAPING_OUTCOMES)[number];
export const TelemetryShapingOutcomeSchema = Type.Enum(TELEMETRY_SHAPING_OUTCOMES);

export const TELEMETRY_RECALL_OUTCOMES = [
  "found",
  "partial",
  "not-found",
  "expired",
  "denied",
  "unavailable",
] as const;
export type TelemetryRecallOutcome = (typeof TELEMETRY_RECALL_OUTCOMES)[number];
export const TelemetryRecallOutcomeSchema = Type.Enum(TELEMETRY_RECALL_OUTCOMES);

/** Stable lowercase code: a limitation, a fallback or an owner name, never free text. */
const code = Type.String({ minLength: 1, maxLength: 48, pattern: "^[a-z][a-z0-9-]*$" });

/**
 * `bytes/4` is a usage proxy for comparing runs; it is not what a provider charged and must
 * never be presented as billing data.
 */
export const TokenEstimateSchema = Type.Object(
  {
    value: int0,
    label: Type.Literal(TELEMETRY_ESTIMATE_LABEL),
    basis: Type.Literal(TELEMETRY_ESTIMATE_BASIS),
    billing: Type.Literal("not-billing"),
  },
  strict,
);
export type TokenEstimate = Static<typeof TokenEstimateSchema>;

/**
 * Counters for non-code retrieval (documents and configuration), kept as optional fields on the
 * one event so no second metrics path is needed later. Nothing populates them yet; every field is
 * zero-able so an emitter can add its counts without a schema change.
 */
export const NonCodeExtractionSchema = Type.Object(
  { structured: int0, fallback: int0 },
  strict,
);
export type NonCodeExtraction = Static<typeof NonCodeExtractionSchema>;

export const NON_CODE_DECISIONS = ["annotate", "omit"] as const;
export type NonCodeDecision = (typeof NON_CODE_DECISIONS)[number];

/** One annotation or omission decision, with the reason code the caller reported. */
export const NonCodeDecisionSchema = Type.Object(
  {
    decision: Type.Enum(NON_CODE_DECISIONS),
    reason: code,
    count: int0,
  },
  strict,
);
export type NonCodeDecisionCount = Static<typeof NonCodeDecisionSchema>;

export const NonCodeProviderCountersSchema = Type.Object(
  {
    /** Data-contract code such as `knowledge`, never a display name. */
    provider: code,
    /** `document`, `configuration` or another bounded content kind. */
    contentKind: code,
    calls: int0,
    units: int0,
    extraction: NonCodeExtractionSchema,
    decisions: Type.Array(NonCodeDecisionSchema, { maxItems: 8 }),
    conflicts: int0,
    indexHits: int0,
    indexMisses: int0,
  },
  strict,
);
export type NonCodeProviderCounters = Static<typeof NonCodeProviderCountersSchema>;

export const NonCodeCountersSchema = Type.Object(
  { providers: Type.Array(NonCodeProviderCountersSchema, { maxItems: 8 }) },
  strict,
);
export type NonCodeCounters = Static<typeof NonCodeCountersSchema>;

/**
 * Slice 5 token ledger: additive per-section/provider/tool delivered-token entries on the one
 * event (telemetry-only; never a cutoff). `estimatedTokens` stays the labeled bytes/4 estimate;
 * cache fields are present only when a provider reported them, so unreported reads as absent.
 */
export const TOKEN_LEDGER_KINDS = ["section", "provider", "tool"] as const;
export type TokenLedgerKind = (typeof TOKEN_LEDGER_KINDS)[number];

export const TokenLedgerEntrySchema = Type.Object(
  {
    kind: Type.Enum(TOKEN_LEDGER_KINDS),
    name: code,
    deliveredBytes: int0,
    estimatedTokens: int0,
    cacheReadTokens: Type.Optional(int0),
    cacheWriteTokens: Type.Optional(int0),
  },
  strict,
);
export type TokenLedgerEntry = Static<typeof TokenLedgerEntrySchema>;

export const TOKEN_LEDGER_MAX_ENTRIES = 8;

/**
 * One local measurement.
 *
 * `nested` is true exactly when `parentCallId` is present, so a call tree can be counted without
 * attributing a child's measurement to its parent twice.
 */
export const TelemetryEventSchema = Type.Object(
  {
    schemaVersion: Type.Literal(TELEMETRY_SCHEMA_VERSION),
    runId: nonEmpty,
    sessionId: nonEmpty,
    callId: nonEmpty,
    parentCallId: Type.Optional(nonEmpty),
    nested: Type.Boolean(),
    operation: TelemetryOperationSchema,
    outcome: TelemetryOutcomeSchema,
    durationMs: int0,
    outputBytes: int0,
    tokenEstimate: TokenEstimateSchema,
    recordedAt: Type.String({ minLength: 1, maxLength: 40 }),
    /** Present only for a bash result the shaper observed. */
    shaping: Type.Optional(TelemetryShapingOutcomeSchema),
    /** Present only for a recall read, and exactly the state the tool reported. */
    recall: Type.Optional(TelemetryRecallOutcomeSchema),
    fallbacks: Type.Array(code, { maxItems: 8 }),
    limitations: Type.Array(code, { maxItems: TELEMETRY_MAX_CODES }),
    /** Workspace-relative path only; an absolute path outside the workspace is dropped. */
    scope: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
    commandWord: Type.Optional(Type.String({ minLength: 1, maxLength: 32 })),
    argumentCount: Type.Optional(int0),
    redactedArgumentCount: Type.Optional(int0),
    /** The user query, recorded only when `telemetry.includePrompts` is on. */
    prompt: Type.Optional(Type.String({ minLength: 1, maxLength: TELEMETRY_MAX_TEXT_CHARS })),
    /** Source text, recorded only when `telemetry.includeSource` is on. */
    source: Type.Optional(Type.String({ minLength: 1, maxLength: TELEMETRY_MAX_TEXT_CHARS })),
    /** Set on the recorder's own marker event: how many events a full queue discarded. */
    dropped: Type.Optional(int0),
    nonCode: Type.Optional(NonCodeCountersSchema),
    /** Slice 5 additive ledger entries for this event; absent on every pre-existing event. */
    tokenLedger: Type.Optional(Type.Array(TokenLedgerEntrySchema, { maxItems: TOKEN_LEDGER_MAX_ENTRIES })),
  },
  strict,
);
export type TelemetryEvent = Static<typeof TelemetryEventSchema>;

/** Correlation of one call: the run, the session, the call and, for a child, its parent call. */
export interface TelemetryCorrelation {
  runId: string;
  sessionId: string;
  callId: string;
  parentCallId?: string;
  nested: boolean;
}

/**
 * Where recorded events go. Writes are synchronous and may throw; the recorder isolates the
 * failure so a sink can never change a tool call.
 */
export interface TelemetrySink {
  write(event: TelemetryEvent): void;
}

/** Per-tool counters in a run summary; tokens are the `bytes/4` estimate, never billing. */
export interface TelemetryOperationCounters {
  calls: number;
  bytes: number;
  estimatedTokens: number;
  fallbacks: number;
  outcomes: Record<string, number>;
}

/**
 * Per-run summary the pilot runner and benchmarks report.
 *
 * `directCalls`, `nestedCalls` and `backendCalls` are disjoint: a backend child is counted as a
 * backend call, not also as a nested call. `bytes` and `estimatedTokens` cover tool events only;
 * backend measurements stay in `backendBytes`/`backendEstimatedTokens`.
 */
export interface TelemetryRunSummary {
  runIds: string[];
  sessions: string[];
  events: number;
  directCalls: number;
  nestedCalls: number;
  backendCalls: number;
  commands: number;
  tools: Record<string, TelemetryOperationCounters>;
  backends: Record<string, TelemetryOperationCounters>;
  bytes: number;
  backendBytes: number;
  estimatedTokens: number;
  backendEstimatedTokens: number;
  fallbacks: number;
  limitations: string[];
  outcomes: Record<string, number>;
  shaping: Record<string, number>;
  recall: Record<string, number>;
  dropped: number;
}
