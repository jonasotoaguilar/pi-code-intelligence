import Type, { type Static } from "typebox";

import { CaptureLevelSchema, CompletenessSchema, ExecutionOutcomeSchema } from "./results.ts";

/**
 * Agent-facing tool schemas this package owns, derived from contracts/TOOL_CONTRACTS.md §2.
 * Only `recall` is defined here: `explore` and the native-compatible replacements belong to
 * later slices, and the native `bash` schema is never redefined.
 */

const strict = { additionalProperties: false } as const;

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

const nonEmpty = Type.String({ minLength: 1 });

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
