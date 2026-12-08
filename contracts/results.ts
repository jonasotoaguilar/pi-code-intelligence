import Type, { type Static } from "typebox";

/**
 * Host-independent execution, capture and normalized-result vocabulary.
 * [DATA_CONTRACTS.md](./DATA_CONTRACTS.md) is the authoritative prose; this file makes the
 * execution and completeness terms concrete so shell, output and storage share one spelling.
 */

const strict = { additionalProperties: false } as const;
const count = Type.Integer({ minimum: 0 });

export const EXECUTION_STATUSES = ["success", "failure", "cancelled", "timeout", "unknown"] as const;

export const ExecutionStatusSchema = Type.Union([
  Type.Literal("success"),
  Type.Literal("failure"),
  Type.Literal("cancelled"),
  Type.Literal("timeout"),
  Type.Literal("unknown"),
]);
export type ExecutionStatus = Static<typeof ExecutionStatusSchema>;

/**
 * `exitCode` is absent exactly when the host did not report one (timeout, abort); it is never
 * inferred from `status` or from output text.
 */
export const ExecutionOutcomeSchema = Type.Object(
  {
    executed: Type.Boolean(),
    status: ExecutionStatusSchema,
    exitCode: Type.Optional(Type.Integer()),
    signal: Type.Optional(Type.String({ minLength: 1 })),
    durationMs: Type.Optional(Type.Number({ minimum: 0 })),
  },
  strict,
);
export type ExecutionOutcome = Static<typeof ExecutionOutcomeSchema>;

export const CAPTURE_LEVELS = ["raw", "host-received", "partial", "none"] as const;
export const CaptureLevelSchema = Type.Union([
  Type.Literal("raw"),
  Type.Literal("host-received"),
  Type.Literal("partial"),
  Type.Literal("none"),
]);
export type CaptureLevel = Static<typeof CaptureLevelSchema>;

export const COMPLETENESS_LEVELS = ["complete", "partial", "unknown"] as const;
export const CompletenessSchema = Type.Union([
  Type.Literal("complete"),
  Type.Literal("partial"),
  Type.Literal("unknown"),
]);
export type Completeness = Static<typeof CompletenessSchema>;

/** Presentation baseline state. This is not an execution outcome. */
export const ContentStateSchema = Type.Union([
  Type.Literal("full"),
  Type.Literal("unchanged"),
  Type.Literal("changed"),
  Type.Literal("reused"),
]);
export type ContentState = Static<typeof ContentStateSchema>;

/**
 * How an output block is attributed. `host-verified` needs a trusted per-process observation,
 * which Pi 1.8.0 does not provide (ADR-0004), so rendering in this slice can only claim
 * `format-recognized` or `ambiguous`.
 */
export const ATTRIBUTIONS = ["host-verified", "format-recognized", "ambiguous"] as const;
export const AttributionSchema = Type.Union([
  Type.Literal("host-verified"),
  Type.Literal("format-recognized"),
  Type.Literal("ambiguous"),
]);
export type Attribution = Static<typeof AttributionSchema>;

export const CountsSchema = Type.Object(
  { total: count, passed: count, failed: count, skipped: count, todo: count },
  strict,
);
export type Counts = Static<typeof CountsSchema>;

/** One git commit record: `git log --oneline` identity plus its subject. */
export const GitLogCommitSchema = Type.Object(
  { id: Type.String({ pattern: "^[0-9a-f]{7,40}$" }), subject: Type.String() },
  strict,
);
export type GitLogCommit = Static<typeof GitLogCommitSchema>;

export const NormalizedGitLogSchema = Type.Object(
  {
    kind: Type.Literal("git-log"),
    commits: Type.Array(GitLogCommitSchema),
    /** Requested limit from the command (`-8`, `--max-count=8`) when the command states one. */
    windowSize: Type.Optional(count),
  },
  strict,
);
export type NormalizedGitLog = Static<typeof NormalizedGitLogSchema>;

const statusChar = Type.String({ pattern: "^[ MADRCU?!]$" });

/** One `git status --short` entry. `index` and `worktree` are the two status columns verbatim. */
export const GitStatusEntrySchema = Type.Object(
  {
    index: statusChar,
    worktree: statusChar,
    path: Type.String({ minLength: 1 }),
    /** Pre-rename path, present only for `R`/`C` entries. */
    previousPath: Type.Optional(Type.String({ minLength: 1 })),
  },
  strict,
);
export type GitStatusEntry = Static<typeof GitStatusEntrySchema>;

export const NormalizedGitStatusSchema = Type.Object(
  {
    kind: Type.Literal("git-status"),
    /** Branch line of `git status -sb`/`-b`, without the leading `## `. */
    branch: Type.Optional(Type.String()),
    entries: Type.Array(GitStatusEntrySchema),
  },
  strict,
);
export type NormalizedGitStatus = Static<typeof NormalizedGitStatusSchema>;

export const TestFailureSchema = Type.Object(
  {
    file: Type.String({ minLength: 1 }),
    /** Full test name joined with ` > `, so duplicate names in different files stay distinct. */
    name: Type.String({ minLength: 1 }),
    /** Diagnostic text exactly as captured, without trailing blank lines. */
    diagnostic: Type.String({ minLength: 1 }),
  },
  strict,
);
export type TestFailure = Static<typeof TestFailureSchema>;

/** A test file that failed to load, transform or resolve; it has no test results. */
export const TestSuiteFailureSchema = Type.Object(
  { file: Type.String({ minLength: 1 }), diagnostic: Type.String({ minLength: 1 }) },
  strict,
);
export type TestSuiteFailure = Static<typeof TestSuiteFailureSchema>;

export const NormalizedTestReportSchema = Type.Object(
  {
    kind: Type.Literal("vitest"),
    version: Type.Optional(Type.String({ minLength: 1 })),
    /** Absent when the capture ends before the summary, so no exhaustive totals are known. */
    files: Type.Optional(CountsSchema),
    tests: Type.Optional(CountsSchema),
    failures: Type.Array(TestFailureSchema),
    suiteFailures: Type.Array(TestSuiteFailureSchema),
    reportedStatus: Type.Union([Type.Literal("pass"), Type.Literal("fail")]),
  },
  strict,
);
export type NormalizedTestReport = Static<typeof NormalizedTestReportSchema>;

export const NormalizedRecordSchema = Type.Union([
  NormalizedGitLogSchema,
  NormalizedGitStatusSchema,
  NormalizedTestReportSchema,
]);
export type NormalizedRecord = Static<typeof NormalizedRecordSchema>;

export const RecallReferenceSchema = Type.Object({ id: Type.String({ minLength: 1 }) }, strict);
export type RecallReference = Static<typeof RecallReferenceSchema>;

/**
 * A rendered result keeps the typed state next to the model-visible text, so a caller can check
 * that the text and the state agree before using the text.
 */
export const RenderedResultSchema = Type.Object(
  {
    text: Type.String({ minLength: 1 }),
    execution: ExecutionOutcomeSchema,
    contentState: ContentStateSchema,
    completeness: CompletenessSchema,
    attribution: AttributionSchema,
    /** Explicit honesty limits of this rendering, for example a non-exhaustive capture. */
    limitations: Type.Array(Type.String({ minLength: 1 })),
    recall: Type.Optional(RecallReferenceSchema),
  },
  strict,
);
export type RenderedResult = Static<typeof RenderedResultSchema>;
