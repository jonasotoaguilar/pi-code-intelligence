// Literals and variant catalogue for the discovery experiments (proposal
// docs/research/DISCOVERY_EXPERIMENTS_V1.md section 4 and section 7).
// Dependency-free and pure: no filesystem, no runner imports. Every
// user-visible string below is copied verbatim from the spec (UTF-8 without
// BOM, LF, no trailing spaces, no trailing newline inside each string).

import { createHash } from "node:crypto";

/** JSON value accepted by {@link canonicalJson}. */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

export type VariantId =
  | "SP" | "L0S" | "L1S" | "LD" | "LG" | "LP" | "LE" | "LN" | "LR" | "LPR"
  | "E0" | "G0" | "G1" | "G2" | "I" | "IL" | "CM" | "LP2" | "RE" | "D" | "DR"
  | "DE" | "SEDG" | "SBSG";

export interface VariantDescriptor {
  readonly id: VariantId;
  readonly description: string;
  readonly base: string | null;
  readonly literals: { readonly [key: string]: JsonValue };
  readonly settings: { readonly [key: string]: JsonValue };
}

export interface Variant extends VariantDescriptor {
  readonly snapshotHash: string;
}

/** P: the single exact guideline under "### P". */
export const P_GUIDELINE: string = "If the location is unknown, search for the most specific name or text from the task. If the file and range are known, read them directly. Once the evidence answers the question, act on it. Check a missing fact with one focused follow-up before widening scope.";

export const SEARCH_V1 = {
  name: "search",
  promptSnippet: "Locate code, files and callers across the workspace",
  description: "Find an identifier, exact text or file glob. For direct callers, use a query like \"who calls parseConfig?\". Results include source locations.",
  promptGuidelines: [],
  parameters: {
    type: "object", additionalProperties: false, required: ["query"],
    properties: {
      query: {type:"string", minLength:1, maxLength:500, description:"Name, text, glob or caller question."},
      scope: {type:"string", minLength:1, maxLength:500, description:"Directory inside the workspace."},
      limit: {type:"integer", minimum:1, maximum:40, description:"Maximum results."},
      offset: {type:"integer", minimum:0, maximum:10000, description:"Skip results already seen."}
    }
  }
} as const;

export const SEARCH_V1_NAME: string = SEARCH_V1.name;

/** LE: the single alternative guideline under "### L". */
export const LE_GUIDELINE: string = "Unknown location → search({\"query\":\"parseConfig\"}). Known location → read the relevant lines. Use bash for commands, tests and Git. Reuse matching evidence already in view.";

export const INSPECT_V1 = {
  name: "inspect_files",
  promptSnippet: "Compare imports, exports or definitions across files",
  description: "List source facts for matching files, one row per file. Use this to compare modules without opening each file.",
  promptGuidelines: [],
  parameters: {
    type:"object", additionalProperties:false, required:["glob","fields"],
    properties:{
      glob:{type:"string", minLength:1, maxLength:200, description:"Workspace-relative file glob."},
      fields:{type:"array", minItems:1, maxItems:3, uniqueItems:true, items:{type:"string",enum:["imports","exports","definitions"]}},
      offset:{type:"integer",minimum:0,maximum:10000}
    }
  }
} as const;
export const INSPECT_V1_NAME: string = INSPECT_V1.name;

/** CM: the exact codemode_guidance text under "### C". */
export const CM_GUIDELINE: string = "For a set of files, collect the relevant locations first. Read independent ranges together and return only the rows needed for the decision. Preserve paths, line numbers and unresolved cases. Stop when the requested set is accounted for.";

/** LP2: replacement first sentence under "### C". */
export const LP2_FIRST_SENTENCE: string = "Use search first when you need to locate code across files.";

/**
 * LP2 guideline: LP2_FIRST_SENTENCE plus the remainder of P after its first
 * sentence, preserving the ASCII space (spec section 4, "### C").
 */
export const LP2_GUIDELINE: string =
  LP2_FIRST_SENTENCE + P_GUIDELINE.slice(P_GUIDELINE.indexOf(".") + 1);

/** D group: read guide (first replacement guide under "### D"). */
export const D_READ_GUIDELINE: string = "Read a known file directly. For several parts of one file use reads, for example {\"path\":\"src/app.ts\",\"reads\":[{\"offset\":10,\"limit\":15},{\"offset\":80,\"limit\":10}]}. Use outline only when the relevant section is unknown.";

/** D group: edit guide (second replacement guide under "### D"). */
export const D_EDIT_GUIDELINE: string = "Use edit for targeted changes in one file. Combine independent replacements against the original text in {\"path\":\"src/app.ts\",\"edits\":[{\"oldText\":\"before\",\"newText\":\"after\"}]}. If the file changed, read the affected range again.";

/** SBSG guide (third replacement guide under "### D"). */
export const SBSG_GUIDELINE: string = "Run commands, tests and Git in bash. Each call starts a fresh shell. Use workdir to run a command in another directory.";

/** Section 7 drift warning literal. */
export const DRIFT_WARNING: string = "The last two lookups added no new locations. Use the evidence already returned, or narrow the next lookup to a specific missing fact.";

/** Deterministic JSON: object keys sorted recursively, arrays in order. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map((item) => canonicalJson(item)).join(",") + "]";
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return "{" + keys.map((key) => JSON.stringify(key) + ":" + canonicalJson(record[key])).join(",") + "}";
  }
  throw new TypeError(`canonicalJson: unsupported value of type ${typeof value}`);
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

const RENDERER: { readonly [key: string]: JsonValue } = {
  maxInitialLocationsWithoutLimit: 8,
  maxLocationsWithLimit: 40,
  maxVisibleUtf8Bytes: 3200,
  maxBytesPerSnippet: 240,
  contextLinesPerSide: 1,
  preserveEngineOrder: true,
  mergeOverlappingSameFileRanges: true,
  completenessStates: ["complete", "partial", "unknown"],
};

const RAW_DESCRIPTORS: readonly VariantDescriptor[] = [
  { id: "SP", base: "S", description: "S with SEARCH_PROMPT_GUIDELINES replaced by the single P guideline; the rest of S unchanged.", literals: { searchPromptGuidelines: [P_GUIDELINE] }, settings: {} },
  { id: "L0S", base: "A", description: "Native A catalogue and handlers plus the current S search; no rewrite and no replacements.", literals: {}, settings: { search: "current S search", promptGuidelines: "current S search guidelines (unchanged)", rewrite: false, replaceTools: [] } },
  { id: "LD", base: "L0S", description: "L0S changing only the search description and snippet to SEARCH_V1.", literals: { searchDescription: SEARCH_V1.description, searchPromptSnippet: SEARCH_V1.promptSnippet }, settings: { promptGuidelines: "current S search guidelines (unchanged)" } },
  { id: "LG", base: "LD", description: "LD without search prompt guidelines.", literals: { searchPromptGuidelines: [] }, settings: {} },
  { id: "L1S", base: "LG", description: "LG with the SEARCH_V1 schema and public limit maximum 40 (handler default quantity preserved unless limit is absent, where 40 also applies).", literals: { search: SEARCH_V1 }, settings: { maxLimit: 40 } },
  { id: "LP", base: "L1S", description: "L1S plus P as the only guideline.", literals: { search: SEARCH_V1, promptGuidelines: [P_GUIDELINE] }, settings: {} },
  { id: "LE", base: "L1S", description: "L1S plus the LE alternative guideline as the only guideline.", literals: { search: SEARCH_V1, promptGuidelines: [LE_GUIDELINE] }, settings: {} },
  { id: "LN", base: "L1S", description: "L1S with the search tool renamed code_search in every registry and the nested catalogue, no guideline and no simultaneous alias; description and snippet text preserved.", literals: { search: { ...SEARCH_V1, name: "code_search" } }, settings: { toolName: "code_search", simultaneousAlias: false } },
  { id: "LR", base: "L1S", description: "L1S with the compact budget renderer; retrieval and ranking unchanged.", literals: {}, settings: { renderer: RENDERER } },
  { id: "LPR", base: "LP", description: "LP with the same compact budget renderer as LR; retrieval and ranking unchanged.", literals: { promptGuidelines: [P_GUIDELINE] }, settings: { renderer: RENDERER } },
  { id: "E0", base: "A", description: "Isolation arm: same services as A with zero extra tools, to isolate the cost of loading the benchmark extension; payload must equal A/E0.", literals: {}, settings: { extraTools: [] } },
  { id: "G0", base: "A", description: "A with passive observation of native grep; same schema, text, semantics, order and output.", literals: {}, settings: { observation: "passive native grep" } },
  { id: "G1", base: "G0", description: "G0 plus optional one-line CIE definition enrichment on successful literal unique-identifier grep over a warm authorized current index; 20 ms budget with cancellation and original fallback.", literals: { definitionLineFormat: "Definition: src/config.ts:18-31" }, settings: { maxAdditionalBytes: 180, enrichmentBudgetMs: 20, triggersIndexing: false } },
  { id: "G2", base: "G1", description: "G1 with explicit index warm-up at the first eligible grep, without blocking that result, once per worktree/revision, cancelable.", literals: { definitionLineFormat: "Definition: src/config.ts:18-31" }, settings: { maxAdditionalBytes: 180, enrichmentBudgetMs: 20, warmUpOncePerWorktreeRevision: true } },
  { id: "I", base: "A", description: "A plus the single inspect_files tool (INSPECT_V1) for symbol-free inventories; facts from CIE, no bodies.", literals: { inspectFiles: INSPECT_V1 }, settings: { maxFilesPerPage: 40, maxVisibleUtf8Bytes: 4800 } },
  { id: "IL", base: "L1S", description: "L1S plus inspect_files (INSPECT_V1), only if I and L1S each pass their controls separately.", literals: { search: SEARCH_V1, inspectFiles: INSPECT_V1 }, settings: { maxFilesPerPage: 40, maxVisibleUtf8Bytes: 4800 } },
  { id: "CM", base: "CO", description: "CO with a new codemode_guidance section replacing the COG extension.", literals: { codemodeGuidance: CM_GUIDELINE }, settings: {} },
  { id: "LP2", base: "LP", description: "LP with only the first sentence of P replaced by LP2_FIRST_SENTENCE; no new triggers.", literals: { promptGuidelines: [LP2_GUIDELINE] }, settings: {} },
  { id: "RE", base: "SMIN", description: "SMIN with replaceTools read and edit and native Bash.", literals: {}, settings: { replaceTools: ["read", "edit"], bash: "native" } },
  { id: "DR", base: "RE", description: "RE applying only the D read guide.", literals: { readGuidelines: [D_READ_GUIDELINE] }, settings: { replaceTools: ["read", "edit"] } },
  { id: "DE", base: "RE", description: "RE applying only the D edit guide.", literals: { editGuidelines: [D_EDIT_GUIDELINE] }, settings: { replaceTools: ["read", "edit"] } },
  { id: "D", base: "RE", description: "RE with the two D guides substituted, one string per array; RE schemas, descriptions and snippets kept.", literals: { readGuidelines: [D_READ_GUIDELINE], editGuidelines: [D_EDIT_GUIDELINE] }, settings: { replaceTools: ["read", "edit"] } },
  { id: "SEDG", base: "SED", description: "SED comparing on an identical edit-only base with the DE edit guide text.", literals: { editGuidelines: [D_EDIT_GUIDELINE] }, settings: {} },
  { id: "SBSG", base: "SBS", description: "SBS with the bash guidelines replaced by the single SBSG guide.", literals: { bashGuidelines: [SBSG_GUIDELINE] }, settings: {} },
];

function buildVariant(descriptor: VariantDescriptor): Variant {
  return { ...descriptor, snapshotHash: sha256Hex(canonicalJson(descriptor)) };
}

export const DISCOVERY_VARIANTS: readonly Variant[] = RAW_DESCRIPTORS.map(buildVariant);

export const DISCOVERY_VARIANT_IDS: readonly VariantId[] = DISCOVERY_VARIANTS.map((variant) => variant.id);

const BY_ID: ReadonlyMap<string, Variant> = new Map(DISCOVERY_VARIANTS.map((variant) => [variant.id, variant]));

/** Look up a variant descriptor by id; throws on an unknown id. */
export function getVariant(id: VariantId): Variant {
  const variant = BY_ID.get(id);
  if (variant === undefined) {
    throw new Error(`unknown discovery variant: ${id}`);
  }
  return variant;
}

/** Canonical JSON string of the variant's effective descriptor. */
export function variantSnapshot(id: VariantId): string {
  const { snapshotHash: _snapshotHash, ...descriptor } = getVariant(id);
  return canonicalJson(descriptor);
}

/** SHA-256 (hex) over {@link variantSnapshot}. */
export function variantSnapshotHash(id: VariantId): string {
  return getVariant(id).snapshotHash;
}
