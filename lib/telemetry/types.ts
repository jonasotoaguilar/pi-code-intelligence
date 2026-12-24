import Type, { type Static } from "typebox";

import {
  TELEMETRY_SCHEMA_VERSION,
  TelemetryEventSchema,
  TokenLedgerEntrySchema,
  TOKEN_LEDGER_MAX_ENTRIES,
  type TelemetryEvent,
  type TelemetryOperation,
  type TokenLedgerEntry,
} from "../../contracts/telemetry.ts";

/**
 * Provider-response telemetry layered on the base telemetry contract.
 *
 * The base contract (`contracts/telemetry.ts`, schema v1) stays untouched: tool/backend
 * operations keep validating against it exactly as before. Assistant responses the host already
 * streamed (`turn_start`, `message_start`, `message_update`, `message_end` in pinned Pi 1.10)
 * are recorded as one bounded `provider-response` event carrying only numbers the host exposed:
 * provider token usage and timing. No prompt, completion, tool argument or credential text is
 * ever read here; composition passes the message `usage` object and event timestamps only.
 *
 * Cost honesty follows the pinned Pi fields. `usage.cost.totalFromProvider === true` means the
 * provider reported the billed total (`provider-reported`); a `cost.total` without that flag is
 * Pi's catalog-derived estimate (`catalog-estimated`). With no usable total — including
 * component-only costs — the source is `unknown` and no total is recorded. The separate `bytes/4` tool token estimate keeps its base
 * contract label (`estimated`, `billing: "not-billing"`) and is never merged into these numbers.
 */

const strict = { additionalProperties: false } as const;
const int0 = Type.Integer({ minimum: 0 });
const nonNegative = Type.Number({ minimum: 0 });

/** The only cost labels a provider-response event may carry; `unknown` means unreported. */
export const PROVIDER_COST_SOURCES = ["provider-reported", "catalog-estimated", "unknown"] as const;
export type ProviderCostSource = (typeof PROVIDER_COST_SOURCES)[number];
export const ProviderCostSourceSchema = Type.Enum(PROVIDER_COST_SOURCES);

/** One cost component Pi exposes on `usage.cost`; every component is optional at runtime. */
export const ProviderUsageCostSchema = Type.Object(
  {
    input: Type.Optional(nonNegative),
    output: Type.Optional(nonNegative),
    cacheRead: Type.Optional(nonNegative),
    cacheWrite: Type.Optional(nonNegative),
    total: Type.Optional(nonNegative),
  },
  strict,
);
export type ProviderUsageCost = Static<typeof ProviderUsageCostSchema>;

/**
 * Provider-reported token usage for one assistant response, reduced to the fields Pi 1.10
 * actually exposes on `AssistantMessage.usage`. Absent fields stay absent: a provider that does
 * not report reasoning leaves `reasoning` undefined rather than a fabricated zero.
 */
export const ProviderUsageSchema = Type.Object(
  {
    input: Type.Optional(int0),
    output: Type.Optional(int0),
    cacheRead: Type.Optional(int0),
    cacheWrite: Type.Optional(int0),
    cacheWrite1h: Type.Optional(int0),
    reasoning: Type.Optional(int0),
    totalTokens: Type.Optional(int0),
    cost: Type.Optional(ProviderUsageCostSchema),
    costSource: ProviderCostSourceSchema,
  },
  strict,
);
export type ProviderUsage = Static<typeof ProviderUsageSchema>;

/** Response events join the base operations without renaming any of them. */
export const TELEMETRY_RESPONSE_OPERATION = "provider-response" as const;
export type TelemetryOperationWithResponse = TelemetryOperation | typeof TELEMETRY_RESPONSE_OPERATION;

/**
 * A base telemetry event plus the optional provider-response fields. Tool and backend events
 * simply never set them, so every pre-existing event still validates against the base schema.
 */
export interface TelemetryEventWithResponse extends Omit<TelemetryEvent, "operation"> {
  operation: TelemetryOperationWithResponse;
  /** Slice 5 additive ledger entries; absent on tool events that carry none. */
  tokenLedger?: TokenLedgerEntry[];
  /** Real provider usage for an assistant response; absent when the host reported none. */
  providerUsage?: ProviderUsage;
  /** Request/turn start to the first observable content update, when one was streamed. */
  ttftMs?: number;
  /** Turn start to response end, only when a turn start was observed. */
  turnDurationMs?: number;
}

const baseProperties = TelemetryEventSchema.properties;

/** Runtime validation for the extended shape; the base schema above stays authoritative for v1. */
export const TelemetryEventWithResponseSchema = Type.Object(
  {
    ...baseProperties,
    schemaVersion: Type.Literal(TELEMETRY_SCHEMA_VERSION),
    operation: Type.Union([TelemetryEventSchema.properties.operation, Type.Literal(TELEMETRY_RESPONSE_OPERATION)]),
    providerUsage: Type.Optional(ProviderUsageSchema),
    tokenLedger: Type.Optional(Type.Array(TokenLedgerEntrySchema, { maxItems: TOKEN_LEDGER_MAX_ENTRIES })),
    ttftMs: Type.Optional(int0),
    turnDurationMs: Type.Optional(int0),
  },
  strict,
);

/** Per-field counts beside totals, so a never-reported field reads as unreported, not zero. */
export interface ProviderTokenReports {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWrite1h: number;
  reasoning: number;
  totalTokens: number;
}

/** Cost accumulated per source; `totalUsd` sums only totals the host actually reported. */
export interface ProviderCostTotals {
  /** Responses attributed to this source (unreported responses count under `unknown`). */
  responses: number;
  /** Responses whose host-reported `cost.total` was summed. */
  totalsReported: number;
  totalUsd: number;
}

/** A bounded timing sample set: count beside sum/max, never an average over unobserved values. */
export interface TimingSamples {
  count: number;
  totalMs: number;
  maxMs: number;
}

/** Everything `doctor` may claim about provider responses in one session, aggregated locally. */
export interface ProviderTelemetryTotals {
  responses: number;
  reported: number;
  unreported: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  cacheWrite1hTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  tokenReports: ProviderTokenReports;
  cost: Record<ProviderCostSource, ProviderCostTotals>;
  ttft: TimingSamples;
  turnDuration: TimingSamples;
}
