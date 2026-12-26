import Type, { type Static, type TSchema } from "typebox";

import { CompletenessSchema as EvidenceCompletenessSchema, ConfidenceSchema, FreshnessSchema } from "./evidence.ts";
import { CaptureLevelSchema, CompletenessSchema, ExecutionOutcomeSchema } from "./results.ts";

/**
 * Agent-facing tool schemas this package owns, derived from contracts/TOOL_CONTRACTS.md §2.
 * `explore`, `recall` and the `grep` replacement's published bounds are defined here; the host's
 * `read` contract is inherited from its own definition, and the native `bash` schema is never
 * redefined.
 */

const strict = { additionalProperties: false } as const;
const nonEmpty = Type.String({ minLength: 1 });

/* -------------------------------------------------------------------------- */
/* explore                                                                    */
/* -------------------------------------------------------------------------- */

export const EXPLORE_TOOL_NAME = "explore";

/** TOOL_CONTRACTS.md §2 wording: discovery in one call, not an index admin tool. */
export const EXPLORE_TOOL_DESCRIPTION =
  "Find code implementations, callers, dependencies, execution flows, and affected files. " +
  "Returns verified source ranges (path:start-end), call paths, the blast radius of a change, and " +
  "complete sets of callers, implementations and tests; source snippets appear only when needed. " +
  "Prefer explore over grep or read when one pattern cannot express the question — who calls X, " +
  "what breaks if I change X, how a request reaches Y, list every X — or before grepping and " +
  "reading several files to rebuild the chain. It takes no pattern: pass the question, symbol name " +
  "or literal in query. Results state coverage and limits; an empty result is not proof of absence.\n\n" +
  'Example: explore({query:"who calls refreshSession"}) returns\n' +
  "Caller: src/middleware.ts:3-5 — requireSession → refreshSession";

/**
 * The properties of the published `explore` input: one query and an optional scope. The gated
 * variant below reuses them, so the two schemas cannot drift. Depth, time, candidate and token
 * budgets stay internal, and no index-admin knob is exposed.
 */
const exploreInputProperties = {
  query: Type.String({
    minLength: 1,
    maxLength: 500,
    description:
      'Question, symbol, path or literal to find; name the relation or job, e.g. "who calls refreshSession" or "what breaks if I change parseConfig".',
  }),
  /** Workspace-relative path or directory; retrieval is restricted to it, never widened. */
  scope: Type.Optional(
    Type.String({
      minLength: 1,
      maxLength: 500,
      description:
        'Workspace-relative file or directory that limits the search, e.g. "src" or "lib/auth"; omit for the whole workspace.',
    }),
  ),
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
    /**
     * First line of `snippet` when it starts before `startLine` (a context-expanded excerpt
     * around a non-primary item); absent means the snippet starts at `startLine`.
     */
    snippetStartLine: Type.Optional(Type.Integer({ minimum: 1 })),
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
/* search operations: canonical structured result (T6b, gate-on only)          */
/* -------------------------------------------------------------------------- */

/**
 * The versioned canonical result for gate-on typed `search` operations (T6a/T6b). One flat
 * strict object at the root (never a union): the declared `outputSchema` of the gate-on
 * surface, so every gate-on route — text, glob, directory, symbol, single or multi — emits
 * `structuredContent` matching this schema and a Code Mode script receives this object with
 * the lanes' full evidence, while the direct model-facing text stays the compact/hybrid
 * rendering. Gate-off/query-first keeps {@link ExploreResultSchema} unchanged.
 *
 * Evidence blocks never fabricate a range: `range` is present only for evidence a producer
 * located on a line (a text match or a structural item); path-only evidence (glob,
 * directory, files-with-matches, counts) carries no `range` key at all. `found` counts the
 * blocks a lane produced, `delivered` the subset present in the direct text; query ids
 * (`Q1`..) are local to one multi-operation call. Errors under the gate carry this object
 * with the lane's `outcome`/`message` (a fulfilled object in Code Mode, `isError` kept
 * direct) — except a pre-routing validation refusal, which answers text-only exactly as
 * gate-off validation does.
 */
export const SEARCH_OPERATIONS_RESULT_SCHEMA_VERSION = "search-operations.v1" as const;

export const SEARCH_OPERATIONS_RESULT_OUTCOMES = ["found", "empty", "partial", "denied", "error"] as const;
export const SearchOperationsResultOutcomeSchema = Type.Enum(SEARCH_OPERATIONS_RESULT_OUTCOMES);
export type SearchOperationsResultOutcome = Static<typeof SearchOperationsResultOutcomeSchema>;

export const SEARCH_OPERATION_QUERY_OUTCOMES = [
  "found", "empty", "partial", "denied", "error", "cancelled", "timeout",
] as const;
export const SearchOperationQueryOutcomeSchema = Type.Enum(SEARCH_OPERATION_QUERY_OUTCOMES);
export type SearchOperationQueryOutcome = Static<typeof SearchOperationQueryOutcomeSchema>;

export const SEARCH_OPERATION_MODES = [
  "text", "path", "symbol", "callers", "impact", "flow", "related", "tests", "question",
] as const;
export const SearchOperationModeSchema = Type.Enum(SEARCH_OPERATION_MODES);
export type SearchOperationMode = Static<typeof SearchOperationModeSchema>;

export const SearchOperationTypeSchema = Type.Enum(["text", "glob", "directory", "symbol"]);
export type SearchOperationTypeName = Static<typeof SearchOperationTypeSchema>;

export const SearchOperationsCoverageSchema = Type.Object(
  {
    completeness: EvidenceCompletenessSchema,
    unresolved: Type.Array(Type.String()),
    limits: Type.Array(Type.String()),
    truncated: Type.Boolean(),
    estimatedTokens: Type.Integer({ minimum: 0 }),
  },
  strict,
);
export type SearchOperationsCoverage = Static<typeof SearchOperationsCoverageSchema>;

export const SearchOperationQueryResultSchema = Type.Object(
  {
    queryId: nonEmpty,
    type: SearchOperationTypeSchema,
    mode: SearchOperationModeSchema,
    label: nonEmpty,
    outcome: SearchOperationQueryOutcomeSchema,
    /** Evidence blocks this lane produced (after consolidation), before any budget cliff. */
    found: Type.Integer({ minimum: 0 }),
    /** Of those, the blocks present in the direct model-facing text. */
    delivered: Type.Integer({ minimum: 0 }),
    isError: Type.Optional(Type.Boolean()),
    message: Type.Optional(nonEmpty),
    coverage: SearchOperationsCoverageSchema,
  },
  strict,
);
export type SearchOperationQueryResult = Static<typeof SearchOperationQueryResultSchema>;

export const SearchOperationBlockRangeSchema = Type.Object(
  {
    startLine: Type.Integer({ minimum: 1 }),
    endLine: Type.Integer({ minimum: 1 }),
  },
  strict,
);
export type SearchOperationBlockRange = Static<typeof SearchOperationBlockRangeSchema>;

export const SearchOperationsResultSchema = Type.Object(
  {
    schemaVersion: Type.Literal(SEARCH_OPERATIONS_RESULT_SCHEMA_VERSION),
    outcome: SearchOperationsResultOutcomeSchema,
    /** Present only when the call was restricted to a scope. */
    scope: Type.Optional(nonEmpty),
    queries: Type.Array(SearchOperationQueryResultSchema),
    /**
     * Consolidated evidence blocks, full (pre-cliff) for script consumers: a block is
     * `delivered` only when it reached the direct text. Path-only blocks have no `range`.
     */
    blocks: Type.Array(
      Type.Object(
        {
          path: nonEmpty,
          range: Type.Optional(SearchOperationBlockRangeSchema),
          lines: Type.Array(Type.String()),
          symbols: Type.Array(Type.String()),
          queryIds: Type.Array(nonEmpty),
          provenance: Type.Array(ExploreProvenanceSchema),
          delivered: Type.Boolean(),
        },
        strict,
      ),
    ),
    coverage: Type.Object(
      {
        completeness: EvidenceCompletenessSchema,
        unresolved: Type.Array(Type.String()),
        limits: Type.Array(Type.String()),
        truncated: Type.Boolean(),
        estimatedTokens: Type.Integer({ minimum: 0 }),
        deadlineMs: Type.Integer({ minimum: 1 }),
      },
      strict,
    ),
    message: Type.Optional(nonEmpty),
  },
  strict,
);
export type SearchOperationsResult = Static<typeof SearchOperationsResultSchema>;
export type SearchOperationBlock = SearchOperationsResult["blocks"][number];

/* -------------------------------------------------------------------------- */
/* read/edit: canonical structured outputs (T6c, gate-on only)                */
/* -------------------------------------------------------------------------- */

/**
 * Versioned canonical result of the owned `read` replacement while
 * `features.structuredToolOutputs` is on: the declared `outputSchema` and the matching
 * `structuredContent` a Code Mode script receives, while the direct model-facing text and
 * `details` stay exactly as shipped. One flat strict root (never a union). An operation's
 * `text` is the exact bytes that operation produced (for a plain read, the host's own
 * structured text, before any annotation/elision); `startLine`/`endLine` appear only when a
 * producer located them (a selector/symbol range, the requested offset+delivered line count,
 * or the host's truncation accounting) — never a fabricated range. An `outline` operation
 * carries `symbols` and no body `text` claim beyond its listing. Errors of a single read
 * keep the shipped throwing refusal (no structured object is fabricated for them); per-item
 * `reads[]` failures are operations with `status:"error"`.
 */
export const READ_STRUCTURED_RESULT_SCHEMA_VERSION = "read-structured.v1" as const;

export const READ_STRUCTURED_OPERATION_KINDS = ["file", "range", "outline", "symbol", "section", "key"] as const;
export const ReadStructuredOperationKindSchema = Type.Enum(READ_STRUCTURED_OPERATION_KINDS);
export type ReadStructuredOperationKind = Static<typeof ReadStructuredOperationKindSchema>;

export const ReadStructuredOutlineSymbolSchema = Type.Object(
  {
    kind: nonEmpty,
    name: nonEmpty,
    signature: Type.String(),
    startLine: Type.Integer({ minimum: 1 }),
    endLine: Type.Integer({ minimum: 1 }),
  },
  strict,
);
export type ReadStructuredOutlineSymbol = Static<typeof ReadStructuredOutlineSymbolSchema>;

export const ReadStructuredOperationSchema = Type.Object(
  {
    index: Type.Integer({ minimum: 1 }),
    kind: ReadStructuredOperationKindSchema,
    selector: Type.Optional(Type.Enum(["symbol", "section", "key"])),
    value: Type.Optional(Type.String()),
    status: Type.Enum(["read", "not-read", "error"]),
    text: Type.Optional(Type.String()),
    startLine: Type.Optional(Type.Integer({ minimum: 1 })),
    endLine: Type.Optional(Type.Integer({ minimum: 1 })),
    symbols: Type.Optional(Type.Array(ReadStructuredOutlineSymbolSchema)),
    error: Type.Optional(nonEmpty),
    truncated: Type.Optional(Type.Boolean()),
  },
  strict,
);
export type ReadStructuredOperation = Static<typeof ReadStructuredOperationSchema>;

export const ReadStructuredResultSchema = Type.Object(
  {
    schemaVersion: Type.Literal(READ_STRUCTURED_RESULT_SCHEMA_VERSION),
    path: nonEmpty,
    operations: Type.Array(ReadStructuredOperationSchema),
    omitted: Type.Integer({ minimum: 0 }),
  },
  strict,
);
export type ReadStructuredResult = Static<typeof ReadStructuredResultSchema>;

/**
 * Versioned canonical result of the owned `edit` replacement while
 * `features.structuredToolOutputs` is on: the declared `outputSchema` and matching
 * `structuredContent`, with the direct compact text and `details` unchanged. `source`
 * names who applied the change (`owned` engine or host-`delegated` pure-text path);
 * `changed:false` is emitted only for a delegated host result that itself reports
 * `isError`, never as a success claim. Per-edit `occurrences` appear only where the applier
 * counted them (owned text items); a delegated item carries no fabricated count. Refusals
 * keep the shipped throwing errors with nothing changed — no structured object claims
 * success for them.
 */
export const EDIT_STRUCTURED_RESULT_SCHEMA_VERSION = "edit-structured.v1" as const;

export const EditStructuredOperationSchema = Type.Object(
  {
    index: Type.Integer({ minimum: 1 }),
    kind: Type.Enum(["text", "lines", "symbol"]),
    status: Type.Literal("applied"),
    occurrences: Type.Optional(Type.Integer({ minimum: 0 })),
    range: Type.Optional(SearchOperationBlockRangeSchema),
    replacedLines: Type.Optional(Type.Integer({ minimum: 0 })),
    symbol: Type.Optional(nonEmpty),
    part: Type.Optional(Type.Enum(["definition", "before", "after"])),
    relativePath: Type.Optional(nonEmpty),
  },
  strict,
);
export type EditStructuredOperation = Static<typeof EditStructuredOperationSchema>;

export const EditStructuredResultSchema = Type.Object(
  {
    schemaVersion: Type.Literal(EDIT_STRUCTURED_RESULT_SCHEMA_VERSION),
    path: nonEmpty,
    changed: Type.Boolean(),
    source: Type.Enum(["owned", "delegated"]),
    edits: Type.Array(EditStructuredOperationSchema),
    diff: Type.Optional(Type.String()),
    patch: Type.Optional(Type.String()),
    firstChangedLine: Type.Optional(Type.Integer({ minimum: 1 })),
  },
  strict,
);
export type EditStructuredResult = Static<typeof EditStructuredResultSchema>;

/* -------------------------------------------------------------------------- */
/* explore: content selector, published only while knowledge retrieval is on  */
/* -------------------------------------------------------------------------- */

/**
 * The selector that reaches documentation and configuration through the tool that already
 * exists. An unknown value is rejected by validation, never coerced; an omitted value behaves as
 * `code` until the `auto` routing is measured.
 */
export const EXPLORE_CONTENT_VALUES = ["auto", "code", "docs", "config", "all"] as const;
export const ExploreContentSchema = Type.Enum(EXPLORE_CONTENT_VALUES, {
  description:
    "Restrict evidence: auto, code, docs, config or all; use docs for docs and config for manifests/settings, omit for code.",
});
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
/* grep: same-name replacement, additive structural context                   */
/* -------------------------------------------------------------------------- */

/** The host's own name: the model's habitual `grep` call is answered by this engine (S3). */
export const GREP_TOOL_NAME = "grep";

/** Matched lines above this bound reach no graph: the bound is what keeps the block rare. */
export const GREP_ENRICHMENT_MAX_HITS = 20;

/** Matched symbols enriched per call; matches beyond it keep the plain answer only. */
export const GREP_ENRICHMENT_MAX_SYMBOLS = 3;

/** Callers shown per symbol; a graph answer is never printed unbounded. */
export const GREP_ENRICHMENT_MAX_CALLERS = 2;

/** Test references shown per symbol. */
export const GREP_ENRICHMENT_MAX_TESTS = 1;

/**
 * The one sentence added to the host's own description: it states the rule the tool applies, so the
 * bound is visible before a call is made and never discovered by trial.
 */

/** Printed when a bound or a provider state keeps the answer at plain matches. */
export const GREP_ENRICHMENT_SKIPPED_NOTE = "use `explore` for the definition, callers and tests of one symbol";

/** The delimiters of the structural block, so it can never be read as part of the match list. */
export const GREP_ENRICHMENT_BLOCK_START =
  "[Structural context — delimited: definition, callers and tests per matched symbol]";
export const GREP_ENRICHMENT_BLOCK_END = "[End structural context]";

/** One identifier, and nothing else: only then is the pattern a symbol name a graph can resolve. */
const GREP_IDENTIFIER_PATTERN = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** Whether a pattern names one identifier, the shape the structural block is bounded by. */
export function isIdentifierShapedGrepPattern(pattern: string): boolean {
  return GREP_IDENTIFIER_PATTERN.test(pattern);
}

/* -------------------------------------------------------------------------- */
/* bash: the annotation of a literal search or read (T10)                      */
/* -------------------------------------------------------------------------- */

/**
 * The literal commands a `bash` capture may be annotated for, as the classifier's own command word:
 * a text search, a path search and a plain read. Every other command gets no block at all, and the
 * classifier's verdict is the only thing consulted — no second parse of the command exists.
 */
export const BASH_SEARCH_COMMANDS = ["grep", "rg"] as const;
export const BASH_PATH_SEARCH_COMMANDS = ["find", "fd"] as const;
export const BASH_READ_COMMAND = "cat";
/** Only in its `-n <range> <path>` form, which is a plain read of a range. */
export const BASH_RANGED_READ_COMMAND = "sed";

/** The whole annotation: this many lines and bytes, appended after the capture's own bytes. */
export const BASH_ANNOTATION_MAX_LINES = 3;
export const BASH_ANNOTATION_MAX_BYTES = 768;

/** The deadline of the one graph query a `bash` call may make; cheap or not made at all. */
export const BASH_ANNOTATION_DEADLINE_MS = 2_000;

/**
 * The tool that does each recognized job with structure (S10). Every line names a base tool
 * explicitly and says what it returns, so the addition is the instruction and never a second
 * result. No optional non-base tool (such as `explore`) is ever named: the single base-surface
 * design covers base tools only.
 */
export const BASH_SEARCH_ALTERNATIVE =
  "the `grep` tool answers the same pattern and, for one identifier, reports each matched symbol's " +
  "definition, callers and tests.";
export const BASH_PATH_SEARCH_ALTERNATIVE =
  "the native `find` and `ls` answer a path listing unchanged.";
export const BASH_READ_ALTERNATIVE =
  "the `read` tool returns the same bytes with `symbol`, `section` and `key` selectors and several " +
  "files in one call; the graph lists no per-file symbols, so no range is guessed here.";
export const BASH_RANGED_READ_ALTERNATIVE =
  "the `read` tool returns exactly that range with `offset`/`limit` and the host's own notices, and " +
  "resolves a whole definition with `symbol` when the name is known.";

/**
 * The one line a graph that cannot answer leaves behind: the provider's state and the explicit
 * statement that no range was invented for it. It names no optional tool. A missing, unready or
 * denied provider all land here.
 */
export function bashGraphSkippedLine(detail: string): string {
  return `the structural provider ${detail}; no range was guessed.`;
}

/** The verified range line, printed only for an item the graph marked current. */
export function bashDefinitionLine(input: {
  readonly relativePath: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly symbol?: string;
}): string {
  const name = input.symbol === undefined ? "" : ` (${input.symbol})`;
  return `Definition (structural graph): ${input.relativePath}:${String(input.startLine)}-${String(input.endLine)}${name}`;
}

/* -------------------------------------------------------------------------- */
/* the loadout seam: one line per tool that stays native (T4, S10, S12)        */
/* -------------------------------------------------------------------------- */

/**
 * What this seam may add, in bytes, over the four descriptions it rewrites. Arm P measured a
 * global prompt block as zero calls plus the only lost cell, so the addition is counted: the four
 * lines plus the space that joins each to the host's own words are {@link
 * LOADOUT_DESCRIPTION_MAX_ADDED_BYTES} at most, and a test enforces the number.
 */
export const LOADOUT_DESCRIPTION_MAX_ADDED_BYTES = 512;

/**
 * `bash` is the host's snippet subject, not its description: "Execute bash commands (ls, grep,
 * find, etc.)" teaches the anti-pattern. This line is the counterweight, one line, declarative.
 * It stays short (S17, token economy): it names the three file tools and the common shell commands
 * they replace, while the owned tool's guidelines carry the longer batch and `workdir` rules.
 *
 * It belongs to the loadout seam, not to the owned definition, because the arm is resolved per
 * session (`session_start`, reload) while the definition is built once at load: the seam is where the
 * arm is known and re-read, so the sentence appears exactly while the arm is on and the tool is
 * declared.
 */
export const BASH_DESCRIPTION_LINE = "Use read, search or edit for files, not cat, sed, rg.";

/** `find` keeps its semantics; the line says what it is for and what `grep` returns instead. */
export const FIND_DESCRIPTION_LINE =
  "Use it for files by name; use `grep` for content with file paths and line numbers.";

/** The same for `ls`: a directory listing is not a content answer. */
export const LS_DESCRIPTION_LINE =
  "Use it for directory entries; use `grep` for content with file paths and line numbers.";

/**
 * `write` stays native and host-executed; this line steers whole-file use and names `edit` for
 * targeted changes. Base tools are always declared in the single product design, so the line is
 * added whenever `write` itself is declared and the augmentation arm is on.
 */
export const WRITE_DESCRIPTION_LINE =
  "Use write to create a new file or replace the whole file; use edit for targeted changes.";

/** The four tools, and the one line each gains. No other tool is rewritten by this seam. */
export const LOADOUT_DESCRIPTION_LINES: Readonly<Record<string, string>> = Object.freeze({
  bash: BASH_DESCRIPTION_LINE,
  find: FIND_DESCRIPTION_LINE,
  ls: LS_DESCRIPTION_LINE,
  write: WRITE_DESCRIPTION_LINE,
});

/** One declaration as a `prepareLoadout` hook sees it: the name, and the host's own words. */
export interface LoadoutDeclaration {
  readonly name: string;
  readonly description: string;
}

/**
 * The `descriptions` change for one loadout: the host's own description with exactly one line
 * appended, for each declared tool whose description does not already carry that line. Under the
 * single base-surface design a line is added whenever its target tool is declared; it never waits
 * for any other tool. Everything else is absent from the map, so the host keeps its own words byte
 * for byte; an empty map means no change.
 *
 * The second condition is the replacement-mode case for `bash` (T18): the owned tool appends
 * {@link LOADOUT_DESCRIPTION_LINES}' own constant to the host's description, so the seam must not
 * append it again — one line, one constant, and the model reads it once.
 */
export function loadoutDescriptionChanges(
  declared: readonly LoadoutDeclaration[],
): Record<string, string> {
  const names = new Set(declared.map((tool) => tool.name));
  const changes: Record<string, string> = {};
  for (const [name, line] of Object.entries(LOADOUT_DESCRIPTION_LINES)) {
    if (!names.has(name)) {
      continue;
    }
    const tool = declared.find((candidate) => candidate.name === name);
    if (tool === undefined) {
      continue;
    }
    if (tool.description.includes(line)) {
      continue;
    }
    changes[name] = `${tool.description} ${line}`;
  }
  return changes;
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

/* -------------------------------------------------------------------------- */
/* test_evidence: stored auto-test run detail (T4, S3, A6)                    */
/* -------------------------------------------------------------------------- */

export const TEST_EVIDENCE_TOOL_NAME = "test_evidence";

/** TOOL_CONTRACTS §2 style: a stored read of run output, never a rerun. */
export const TEST_EVIDENCE_TOOL_DESCRIPTION =
  "Read the stored output of an auto-test run by its detail ref (for example AT-12) without rerunning any tests. Supports bounded line paging.";

/** Detail refs are derived from the durable run id, so the same run always has the same ref. */
export const TEST_EVIDENCE_REF_PREFIX = "AT-";
export const TEST_EVIDENCE_REF_PATTERN = "^AT-[1-9][0-9]{0,9}$";

export function testEvidenceRef(runId: number): string {
  if (!Number.isInteger(runId) || runId < 1) {
    throw new Error("a test evidence ref requires a positive integer run id");
  }
  return `${TEST_EVIDENCE_REF_PREFIX}${String(runId)}`;
}

export function parseTestEvidenceRef(ref: string): number | undefined {
  if (typeof ref !== "string" || !new RegExp(TEST_EVIDENCE_REF_PATTERN).test(ref)) {
    return undefined;
  }
  const runId = Number(ref.slice(TEST_EVIDENCE_REF_PREFIX.length));
  return Number.isSafeInteger(runId) && runId >= 1 ? runId : undefined;
}

export const TestEvidenceInputSchema = Type.Object(
  {
    ref: Type.String({
      minLength: 1,
      maxLength: 32,
      description: "Detail ref printed in an auto-test summary, for example AT-12.",
    }),
    offset: Type.Optional(Type.Integer({ minimum: 1, maximum: 1_000_000 })),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 2_000 })),
  },
  strict,
);
export type TestEvidenceInput = Static<typeof TestEvidenceInputSchema>;

export const TEST_EVIDENCE_STATUSES = ["found", "partial", "not-found", "unavailable"] as const;

export const TestEvidenceRecordSchema = Type.Object(
  {
    ref: nonEmpty,
    runId: Type.Integer({ minimum: 1 }),
    command: nonEmpty,
    runner: nonEmpty,
    adapterVersion: nonEmpty,
    complete: Type.Boolean(),
    filtered: Type.Boolean(),
    exitCode: Type.Optional(Type.Integer()),
    recordedAt: Type.Integer(),
    truncated: Type.Boolean(),
    reason: Type.Optional(nonEmpty),
  },
  strict,
);
export type TestEvidenceRecord = Static<typeof TestEvidenceRecordSchema>;

export const TestEvidencePageSchema = Type.Object(
  {
    offset: Type.Integer({ minimum: 1 }),
    limit: Type.Integer({ minimum: 1 }),
    returned: Type.Integer({ minimum: 0 }),
    totalLines: Type.Integer({ minimum: 0 }),
    totalBytes: Type.Integer({ minimum: 0 }),
    omittedBefore: Type.Optional(RecallRangeSchema),
    omittedAfter: Type.Optional(RecallRangeSchema),
    omittedLines: Type.Integer({ minimum: 0 }),
    omittedBytes: Type.Integer({ minimum: 0 }),
    limitedByBytes: Type.Optional(Type.Boolean()),
  },
  strict,
);
export type TestEvidencePage = Static<typeof TestEvidencePageSchema>;

const evidenceFoundFields = {
  ref: nonEmpty,
  runId: Type.Integer({ minimum: 1 }),
  record: TestEvidenceRecordSchema,
  page: TestEvidencePageSchema,
  lines: Type.Array(RecallLineSchema),
  note: nonEmpty,
} as const;

export const TestEvidenceResultSchema = Type.Union([
  Type.Object({ status: Type.Literal("found"), ...evidenceFoundFields }, strict),
  Type.Object({ status: Type.Literal("partial"), ...evidenceFoundFields }, strict),
  Type.Object({ status: Type.Literal("not-found"), ref: Type.String(), message: nonEmpty, note: nonEmpty }, strict),
  Type.Object({ status: Type.Literal("unavailable"), ref: Type.String(), message: nonEmpty, note: nonEmpty }, strict),
]);
export type TestEvidenceResult = Static<typeof TestEvidenceResultSchema>;

export const TEST_EVIDENCE_NOTE =
  "Test evidence is stored output from an earlier run; nothing was re-executed and it is not evidence about the current workspace.";
