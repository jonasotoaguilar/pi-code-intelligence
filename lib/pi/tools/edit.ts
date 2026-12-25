/**
 * The `edit` same-name replacement (T9, S2, S10): the host's own edit contract, plus one call that
 * changes several files.
 *
 * ADR-0012 is the permission: one extension registering a built-in's name supersedes it silently.
 * This tool therefore *is* the contract, and it does not reproduce the host's edit: `path` and
 * `edits` are the host's own schema objects with one form sentence each, `prepareArguments` (the
 * host's own, wrapped below so a `range` call bypasses its legacy `oldText` rewrite), the
 * renderers and the description are spread from the host's definition, and a call
 * that names `path` is handed to the host's own definition's `execute`. Matching, fuzzy
 * normalization, BOM and CRLF splicing, the diff, `details` and every error string are therefore
 * the host's, byte for byte.
 *
 * The additions are `files` (one array of `{ path, edits }`, each file applied independently)
 * and the single-file `range` + `newText` form (1-based inclusive lines, strict lexical raw-byte
 * surgery inside the host's per-file queue; see the range section below). The
 * batch is *not* atomic — a file that fails leaves the files that succeeded changed — and the
 * prompt metadata says so, because a caller that assumes a rollback stops looking.
 *
 * Concurrency: every file mutation is performed by the host's own `edit` execution, so each one
 * enters the host's `withFileMutationQueue` (declared in `dist/core/tools/file-mutation-queue.d.ts`
 * and re-exported from the package root; the host's own `edit.js` and `write.js` call it), keyed on
 * the resolved absolute path. A batch therefore shares one per-file queue with a concurrent native
 * `edit` or `write`, and two calls that name the same file serialise instead of both reading the
 * original bytes. This tool must not wrap the host's `execute` in a second `withFileMutationQueue`
 * for the same path: that queue is a per-path chain, so the inner registration would wait for the
 * outer one to finish and the call would never settle.
 *
 * Registered only by the composition, only in `integration.mode: "replacement"`, and only after the
 * pre-registration environment gate allowed it (`lib/pi/compat/replacement-gate.ts`).
 */

import { isUtf8 } from "node:buffer";
import { constants } from "node:fs";
import { access as fsAccess, open as fsOpen, readFile as fsReadFile, writeFile as fsWriteFile } from "node:fs/promises";

import {
  createEditToolDefinition,
  withFileMutationQueue,
  type EditToolDetails,
  type EditToolInput,
  type ExtensionAPI,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import Type from "typebox";

import {
  READ_SNAPSHOT_MAX_BYTES,
  readSnapshotStaleMessage,
  resolveSnapshotPath,
  type ReadSnapshots,
} from "../../context/read-snapshots.ts";
import { appendSummaryToResult } from "../hooks/auto-test.ts";
import {
  applyNormalizedReplacements,
  findLiteralOccurrences,
  normalizeToLF,
} from "./literal-replacements.ts";
import type { WorkspaceResolution } from "../../workspace/identity.ts";
import type { ExplorePlan } from "./explore.ts";
import { cwdOf } from "./session-context.ts";
import { SYMBOL_RESOLUTION_NEXT_STEP, resolveSymbolRange } from "./read.ts";

export const EDIT_REPLACEMENT_TOOL_NAME = "edit";

/** The host's own definition, read once for the parts that must not diverge. */
const nativeEdit = createEditToolDefinition(process.cwd());

/** The host's own definition for one call's cwd, so path resolution is the host's. */
type NativeEditDefinition = ReturnType<typeof createEditToolDefinition>;

/** Files one call may change; more is a split call, stated instead of silently cut. */
export const EDIT_BATCH_MAX_FILES = 8;

/** Bytes of `oldText` plus `newText` one call may carry: the payload is what this bounds. */
export const EDIT_BATCH_MAX_BYTES = 65_536;

/** The host's own cancellation message, so an aborted batch reads exactly as an aborted edit. */
const OPERATION_ABORTED = "Operation aborted";

export const EDIT_MULTIFILE_PARAMETER_DESCRIPTION =
  "Several files in one call: each item is a `path`, its `edits`, and optional `replace_all` beside `edits`.";

/**
 * S11: the `<tools>` section is built from `promptSnippet` alone and a replacement inherits nothing
 * from the built-in it superseded, so both fields are declared here, not inherited.
 */
export const EDIT_PROMPT_SNIPPET = "Edit with edit: `files` edits several files in one call";

/**
 * One short bullet naming the tool (S7); the host's rules and the batch form are kept, with the
 * concrete single and `files` call forms and the stale-read retry (T2): a refusal because the file
 * changed since it was read is answered by reading again, never by retrying the stale `oldText`.
 */
export const EDIT_PROMPT_GUIDELINES: readonly string[] = [
  "Use `write` for a new whole file or full replacement; use `edit` for targeted changes. " +
    "Call edit directly with known oldText (unique match); several files: edit `files` (not atomic). " +
    "For literal repeats use edit (not python/sed) with `replace_all:true` for every occurrence; " +
    "put the flag beside `edits` (top level, or each `files[]` item), never inside `edits[]`: " +
    "`edit({path,edits:[{oldText,newText}],replace_all:true})`, `edit({files:[{path,edits:[…],replace_all:true}]})`. " +
    "Stale refusal (changed since read): use `read` to re-read the file and retry fresh.",
];

export const EDIT_BATCH_REQUIRED_MESSAGE =
  'edit: pass "path" and "edits", or a non-empty "files" list; one of them names what to edit.';

export const EDIT_BATCH_AND_PATH_MESSAGE =
  'edit: "path" and "files" are mutually exclusive; pass "files" alone for a batch.';

export const EDIT_BATCH_AND_EDITS_MESSAGE =
  'edit: top-level "edits" and "files" are mutually exclusive; each file of a batch carries its own edits.';

export const EDIT_BATCH_EMPTY_MESSAGE = 'edit: "files" is empty; name at least one file to edit.';

export function editBatchTooManyMessage(): string {
  return `edit: "files" accepts at most ${String(EDIT_BATCH_MAX_FILES)} files; split the call.`;
}

/** The one rejection a request over the byte budget gets: what it carried, and the next call. */
export function editBatchBudgetMessage(bytes: number): string {
  return (
    `edit: the call carries ${String(bytes)} bytes of oldText/newText, over the ` +
    `${String(EDIT_BATCH_MAX_BYTES)}-byte budget; split the call.`
  );
}

/** One file's own outcome line, so a batch cannot be read as one file's result. */
export function editBatchFileLine(index: number, total: number, path: string, replaced: number): string {
  return `[edit ${String(index)}/${String(total)}: ${path} — edited ${String(replaced)} block(s)]`;
}

export const EDIT_REPLACE_ALL_AND_FILES_MESSAGE =
  'edit: top-level "replace_all" and "files" are mutually exclusive; set "replace_all" beside "edits" on each file item instead.';

export function editNestedReplaceAllTypeMessage(editIndex: number): string {
  return `edit: edits[${String(editIndex)}] "replace_all" must be a boolean.`;
}

export function editBatchNestedReplaceAllTypeMessage(index: number, editIndex: number): string {
  return `edit: "files" item ${String(index)} edit ${String(editIndex)} "replace_all" must be a boolean.`;
}

export const EDIT_REPLACE_ALL_MIXED_MESSAGE =
  'edit: edits mix "replace_all" true and false entries; set one value beside "edits" instead.';

export function editBatchReplaceAllMixedMessage(index: number): string {
  return `edit: "files" item ${String(index)} edits mix "replace_all" true and false; set one value beside "edits" instead.`;
}

export const EDIT_REPLACE_ALL_CONFLICT_MESSAGE =
  'edit: "replace_all" conflicts between top level and edits; set it in one place beside "edits".';

export function editBatchReplaceAllConflictMessage(index: number): string {
  return `edit: "files" item ${String(index)} conflicts "replace_all" between the item and its edits; set it once beside "edits".`;
}

export const EDIT_REPLACE_ALL_EDITS_MESSAGE = 'edit: "replace_all" requires a non-empty "edits" array.';

export const EDIT_REPLACE_ALL_TYPE_MESSAGE = 'edit: "replace_all" must be a boolean.';

export function editBatchItemReplaceAllMessage(index: number): string {
  return `edit: "files" item ${String(index)} "replace_all" must be a boolean.`;
}

export function editReplaceAllEntryMessage(editIndex: number): string {
  return (
    `edit: replace_all edits[${String(editIndex)}] must be an object with string "oldText" and "newText".`
  );
}

export function editReplaceAllEmptyMessage(path: string, editIndex: number): string {
  return `edit: replace_all edits[${String(editIndex)}].oldText must not be empty in ${path}; nothing was changed.`;
}

export function editReplaceAllIdenticalMessage(path: string, editIndex: number): string {
  return `edit: replace_all edits[${String(editIndex)}] in ${path} has identical oldText and newText; nothing was changed.`;
}

export function editReplaceAllNotFoundMessage(path: string, editIndex: number): string {
  return `edit: replace_all found 0 occurrences of edits[${String(editIndex)}] in ${path}; nothing was changed.`;
}

export function editReplaceAllOverlapMessage(path: string, editIndex: number): string {
  return `edit: replace_all edits[${String(editIndex)}] overlaps another replacement range in ${path}; nothing was changed.`;
}

export function editReplaceAllChangedMessage(path: string): string {
  return `edit: replace_all file changed after it was read in ${path}; nothing was changed.`;
}

export function editReplaceAllInvalidUtf8Message(path: string): string {
  return `edit: replace_all file is not valid UTF-8 in ${path}; nothing was changed.`;
}

export function editReplaceAllNoChangeMessage(path: string): string {
  return `edit: replace_all produced no change in ${path}; nothing was changed.`;
}

/** The success text of one replace_all file: the total, and the count of each edit. */
export function editReplaceAllSuccessText(path: string, counts: readonly number[]): string {
  const total = counts.reduce((sum, count) => sum + count, 0);
  if (counts.length === 1) {
    return `Successfully replaced ${String(total)} occurrence(s) in ${path}.`;
  }
  const perEdit = counts.map((count, index) => `edits[${String(index)}]: ${String(count)}`).join(", ");
  return `Successfully replaced ${String(total)} occurrence(s) in ${path} (${perEdit}).`;
}

export const EDIT_RANGE_AND_EDITS_MESSAGE =
  'edit: "range" and "edits" are mutually exclusive; pass "range", "path" and "newText" alone for a range edit.';

export const EDIT_RANGE_AND_FILES_MESSAGE =
  'edit: "range" and "files" are mutually exclusive; pass "range", "path" and "newText" alone for a range edit.';

export const EDIT_RANGE_AND_REPLACE_ALL_MESSAGE =
  'edit: "range" and "replace_all" are mutually exclusive; pass "range", "path" and "newText" alone for a range edit.';

export const EDIT_RANGE_REQUIRES_NEWTEXT_MESSAGE =
  'edit: "range" requires a string "newText" (use "" to delete the selected lines).';

export const EDIT_RANGE_NEWTEXT_MALFORMED_MESSAGE =
  'edit: "newText" contains an unpaired surrogate and is not well-formed UTF-16; pass valid text instead.';

export const EDIT_RANGE_REQUIRES_PATH_MESSAGE = 'edit: "range" requires a non-empty "path".';

export const EDIT_NEWTEXT_REQUIRES_RANGE_MESSAGE =
  'edit: "newText" requires a "range" with "startLine" and "endLine".';

export const EDIT_RANGE_SHAPE_MESSAGE = 'edit: "range" must be an object with integer "startLine" and "endLine".';

export const EDIT_RANGE_BOUNDS_MESSAGE =
  'edit: "range" startLine and endLine must be integers >= 1 with startLine <= endLine.';

export function editRangeUnknownFieldMessage(field: string): string {
  return `edit: "range" has unknown field "${field}"; pass only "startLine" and "endLine".`;
}

export function editRangeFormUnknownFieldMessage(field: string): string {
  return `edit: unknown field "${field}" beside "range"; pass only "path", "range" and "newText".`;
}

export function editRangeOutOfRangeMessage(path: string, startLine: number, endLine: number, totalLines: number): string {
  const retry =
    totalLines > 0
      ? `use \`read\` to re-read the file and retry within 1..${String(totalLines)}`
      : "use `read` to re-read the file (it has no lines to retry)";
  return (
    `edit: range ${String(startLine)}-${String(endLine)} is out of range for ${path} ` +
    `(${String(totalLines)} line(s)); ${retry}; nothing was changed.`
  );
}

export function editRangeInvalidUtf8Message(path: string): string {
  return `edit: range file is not valid UTF-8 in ${path}; nothing was changed.`;
}

export function editRangeChangedMessage(path: string): string {
  return `edit: range file changed after it was read in ${path}; use \`read\` to re-read the file and retry fresh; nothing was changed.`;
}

export function editRangeNoChangeMessage(path: string): string {
  return `edit: range produced no change in ${path}; check that newText differs from the selected lines; nothing was changed.`;
}

/** The success text of one range edit: the lines it replaced, by number. */
export function editRangeSuccessText(path: string, startLine: number, endLine: number): string {
  return `Successfully edited lines ${String(startLine)}-${String(endLine)} in ${path}.`;
}

export const EDIT_SYMBOL_AND_RANGE_MESSAGE =
  'edit: "symbol" and "range" are mutually exclusive; pass "symbol", "path" and "newText" alone for a symbol edit.';

export const EDIT_SYMBOL_AND_EDITS_MESSAGE =
  'edit: "symbol" and "edits" are mutually exclusive; pass "symbol", "path" and "newText" alone for a symbol edit.';

export const EDIT_SYMBOL_AND_FILES_MESSAGE =
  'edit: "symbol" and "files" are mutually exclusive; pass "symbol", "path" and "newText" alone for a symbol edit.';

export const EDIT_SYMBOL_AND_REPLACE_ALL_MESSAGE =
  'edit: "symbol" and "replace_all" are mutually exclusive; pass "symbol", "path" and "newText" alone for a symbol edit.';

export const EDIT_SYMBOL_REQUIRES_NEWTEXT_MESSAGE =
  'edit: "symbol" requires a string "newText" (use "" to delete the symbol\'s lines).';

export const EDIT_SYMBOL_REQUIRES_PATH_MESSAGE = 'edit: "symbol" requires a non-empty "path".';

export const EDIT_SYMBOL_SHAPE_MESSAGE = 'edit: "symbol" requires a non-empty string "symbol".';

export function editSymbolFormUnknownFieldMessage(field: string): string {
  return `edit: unknown field "${field}" beside "symbol"; pass only "path", "symbol" and "newText".`;
}

/** The duplicate-definition refusal: edit never silently takes the first primary definition. */
export function editSymbolAmbiguousMessage(
  symbol: string,
  relativePath: string,
  ranges: readonly string[],
): string {
  return (
    `edit: symbol "${symbol}" is ambiguous in ${relativePath}: ${String(ranges.length)} primary definitions ` +
    `(lines ${ranges.join(", ")}); pass "range" with explicit lines instead; nothing was changed.`
  );
}

/** The success text of one symbol edit: the symbol and the exact lines it replaced. */
export function editSymbolSuccessText(path: string, symbol: string, startLine: number, endLine: number): string {
  return `Successfully edited symbol "${symbol}" lines ${String(startLine)}-${String(endLine)} in ${path}.`;
}

/** One batch file's replace_all line: its occurrences, per edit, so the count cannot be misread. */
export function editBatchReplaceAllFileLine(
  index: number,
  total: number,
  path: string,
  counts: readonly number[],
): string {
  const occurrences = counts.reduce((sum, count) => sum + count, 0);
  const perEdit = counts.map((count, at) => `edits[${String(at)}]=${String(count)}`).join(", ");
  return `[edit ${String(index)}/${String(total)}: ${path} — edited ${String(occurrences)} occurrence(s): ${perEdit}]`;
}

/**
 * One file that was not reported edited. The wording is deliberately cautious: the host's own edit
 * throws for a refusal before its write *and* for a failure during it, and neither the message shape
 * nor the result tells the two apart, so this line claims only what is known — the file was not
 * reported edited (T38).
 */
export function editBatchFileError(index: number, total: number, path: string, message: string): string {
  return `[edit ${String(index)}/${String(total)}: ${path} — refused or failed: ${message}]`;
}

/**
 * The line that makes a partial batch impossible to misread. It counts what is known — the files
 * that reported an edit and the ones that did not — and says that the latter may still have changed
 * bytes, because a failure during the host's in-place write leaves them behind an error status
 * (T38). It never says a file reported as failed was left unchanged.
 */
export function editBatchPartialNotice(edited: number, failed: number): string {
  return (
    `[edit: ${String(edited)} of ${String(edited + failed)} files reported edited and ` +
    `${String(failed)} refused or failed; a file reported as refused or failed may still have ` +
    "changed bytes if its failure happened during the host's write.]"
  );
}

/**
 * The description a host schema object carries today. The parameter types are declared without it,
 * so it is read structurally rather than by widening the host's own type.
 */
function hostDescriptionOf(property: unknown): string {
  const description = (property as { readonly description?: unknown }).description;
  return typeof description === "string" ? description : "";
}

/**
 * The host's own `path` and `edits` properties, plus the sentences the flattened root no longer
 * states: no form guard is composed at the root, so each property says which form requires it.
 * Derived from the host's objects, so their type and every other keyword stay the host's.
 *
 * `Type.Unsafe` is what keeps each copy a *schema object* for TypeBox 1.x: its optional marker is
 * then defined non-enumerable, as it is on the host's own properties, instead of being written into
 * the serialised schema as `"~optional": true` (T34/L57).
 */
const editPathProperty = Type.Unsafe({
  ...nativeEdit.parameters.properties.path,
  description:
    `${hostDescriptionOf(nativeEdit.parameters.properties.path)} Required for the single-file form; ` +
    "omit it and name each file inside `files` instead.",
});

const editEditsProperty = Type.Unsafe({
  ...nativeEdit.parameters.properties.edits,
  description:
    `${hostDescriptionOf(nativeEdit.parameters.properties.edits)} Required with \`path\`; each file ` +
    "inside `files` carries its own edits.",
});

/** The replacement blocks one file takes: the host's own array item shape. */
export type EditReplacementEdits = readonly { readonly oldText: string; readonly newText: string }[];

/** One file of a batch, validated by the handler because the declared item stays compact. */
export interface EditBatchFile {
  readonly path: string;
  readonly edits: EditReplacementEdits;
  readonly replace_all?: boolean;
}

/**
 * One file of a batch declared compactly: serialising the host's item schema inside `files` again
 * is paid on every request whether the batch form is used or not, so the handler validates each
 * item instead.
 */
export const EditBatchFileSchema = Type.Any();

const editRangeProperty = Type.Object(
  {
    startLine: Type.Integer({ minimum: 1 }),
    endLine: Type.Integer({ minimum: 1 }),
  },
  {
    description: "1-based inclusive lines to replace with `newText` (empty deletes them)."
  },
);

const editParameters = {
  path: Type.Optional(editPathProperty),
  edits: Type.Optional(editEditsProperty),
  replace_all: Type.Optional(
    Type.Boolean({
      description:
        "Replace every literal occurrence of each edits[].oldText in the named file instead of requiring a unique match. " +
        "In a batch, set it on each files[] item. Default false keeps the unique-match rule.",
    }),
  ),
  files: Type.Optional(
    Type.Array(EditBatchFileSchema, { minItems: 1, description: EDIT_MULTIFILE_PARAMETER_DESCRIPTION }),
  ),
  range: Type.Optional(editRangeProperty),
  symbol: Type.Optional(
    Type.String({ minLength: 1, description: "Symbol whose definition lines to replace with `newText`." }),
  ),
  newText: Type.Optional(
    Type.String({ description: "Replacement for `range` lines; separators take the range's ending style." }),
  ),
} as const;

/**
 * The two forms of one call, as one plain object schema.
 *
 * Nothing is composed at the root (T34, L46): Anthropic rejects a top-level `oneOf`/`allOf`/`anyOf`,
 * the OpenAI Responses API also rejects a top-level `enum`/`not`, and Gemini rejects `oneOf`, so the
 * form rule cannot be a root union — one rejected schema fails every request that carries it, the
 * whole session rather than one call. Every property is optional in the schema and the handler
 * enforces exactly one form: the native `path` + `edits` pair, or `files`, never both. That keeps
 * the check that fixed the silent loss of top-level `edits` in a batch call.
 */
const editObject = Type.Object(editParameters);

export const EditReplacementInputSchema = Type.Unsafe<EditReplacementInput>({
  ...editObject,
  required: [],
});

/** The 1-based inclusive line range of the range form. */
export interface EditLineRange {
  readonly startLine: number;
  readonly endLine: number;
}

/** The input as the handler sees it: every field optional in the schema, and the form rule decides. */
export interface EditReplacementInput {
  readonly path?: string;
  readonly edits?: EditReplacementEdits;
  readonly replace_all?: boolean;
  readonly files?: readonly EditBatchFile[];
  readonly range?: EditLineRange;
  readonly symbol?: string;
  readonly newText?: string;
}

/** One file of a batch: what it asked for and what happened to it. */
export interface EditBatchFileDetails {
  readonly path: string;
  readonly status: "edited" | "error";
  /** Blocks edited; for a replace_all file, the total number of occurrences replaced. */
  readonly replaced?: number;
  /** Per-edit occurrence counts, present only for a replace_all file. */
  readonly replacements?: readonly number[];
  readonly occurrences?: number;
  readonly error?: string;
}

/** Details of a single-file replace_all: the per-edit counts the host's diff details have no slot for. */
export interface EditReplaceAllDetails {
  readonly replaceAll: true;
  readonly replacements: readonly number[];
  readonly occurrences: number;
  readonly diff?: string;
  readonly patch?: string;
  readonly firstChangedLine?: number;
}

/** The batch result: one entry per requested file, and how the call as a whole came out. */
export interface EditBatchDetails {
  readonly files: readonly EditBatchFileDetails[];
  readonly edited: number;
  readonly failed: number;
}

/** Details of a single-file range edit: the range replaced and how many lines it held. No digest. */
export interface EditRangeDetails {
  readonly range: EditLineRange;
  readonly replacedLines: number;
  readonly diff?: string;
  readonly patch?: string;
  readonly firstChangedLine?: number;
}

/** Details of a single-file symbol edit: the symbol, its file and the exact lines replaced. No digest. */
export interface EditSymbolDetails {
  readonly symbol: string;
  readonly relativePath: string;
  readonly range: EditLineRange;
  readonly replacedLines: number;
  readonly diff?: string;
  readonly patch?: string;
  readonly firstChangedLine?: number;
}

export type EditReplacementDetails =
  | EditToolDetails
  | EditReplaceAllDetails
  | EditRangeDetails
  | EditSymbolDetails
  | EditBatchDetails
  | undefined;

/** What the owned edit reports to the auto-test hook after a successful change. */
export interface EditAutoTestRequest {
  readonly changedFiles: readonly string[];
  readonly cwd?: string;
  readonly toolCallId: string;
  readonly trigger: "edit";
  readonly signal?: AbortSignal;
}

export interface EditReplaceAllFileIo {
  /** Test seam; absent means the real `fs/promises` read and write. Serves `replace_all` and `range`. */
  readFile?(absolutePath: string): Promise<Buffer>;
  writeFile?(absolutePath: string, content: string, encoding: "utf-8"): Promise<void>;
}

/** The same owned-file IO seam under the range form's name. */
export type EditRangeFileIo = EditReplaceAllFileIo;

export interface EditReplacementDeps {
  /** Test seam for the checks inside the owned (replace_all/range) mutation queue; absent means real FS IO. */
  replaceAllFileIo?: EditReplaceAllFileIo;
  /**
   * The session read-snapshot registry (T1). When wired, an edit of a file whose on-disk bytes
   * no longer hash to the snapshot taken at read time is refused before writing; successful
   * mutations refresh the snapshot. Absent, behaviour is exactly the host's.
   */
  snapshots?: ReadSnapshots;
  /**
   * Canonical workspace of the call cwd, exactly as `read` resolves it. Only a `symbol` edit
   * reaches it; absent, that form refuses by name instead of guessing a range.
   */
  resolveWorkspace?(cwd: string): Promise<WorkspaceResolution>;
  /**
   * The composed plan for one call, exactly as `read` takes it (`lazyIndex: false`): only a
   * `symbol` edit reaches it, and a denial or a plan without a structural provider is a named
   * refusal, never a guessed range or a text-search fallback.
   */
  authorization?(): ExplorePlan;
  /**
   * The host's own edit definition for one call cwd. Absent means the host's factory, which is what
   * ships; the seam exists so a test can observe the operations the host's own execution performs,
   * and therefore that its per-file mutation queue serialises them.
   */
  editDefinition?(cwd: string): NativeEditDefinition;
  /**
   * Auto-test hook (T4). Absent or disabled, every result is the host's own byte for byte; when it
   * completes with a summary, one deterministic line is appended after the host's content while
   * `details`, `structuredContent` and `isError` stay untouched.
   */
  autoTest?(request: EditAutoTestRequest): Promise<string | undefined>;
}

function changedFilesFromSingleEdit(params: EditReplacementInput, result: Record<string, unknown>): string[] {
  if (typeof params.path !== "string" || params.path.length === 0) return [];
  if (result["isError"] === true) return [];
  if (
    Array.isArray(params.edits) &&
    params.edits.length > 0 &&
    params.edits.every((edit) => edit.oldText === edit.newText)
  ) {
    return [];
  }
  const details = result["details"];
  if (typeof details === "object" && details !== null) {
    const record = details as Record<string, unknown>;
    if (record["changed"] === false) return [];
    if (typeof record["patch"] === "string" && record["patch"].trim() === "") return [];
    if (typeof record["diff"] === "string" && record["diff"].trim() === "") return [];
  }
  return [params.path];
}

async function autoTestSummaryFor(
  deps: EditReplacementDeps,
  changedFiles: readonly string[],
  cwd: string | undefined,
  toolCallId: string,
  signal: AbortSignal | undefined,
): Promise<string | undefined> {
  if (deps.autoTest === undefined || changedFiles.length === 0 || signal?.aborted === true) return undefined;
  try {
    const summary = await deps.autoTest({
      changedFiles,
      ...(cwd === undefined ? {} : { cwd }),
      toolCallId,
      trigger: "edit",
      ...(signal === undefined ? {} : { signal }),
    });
    return typeof summary === "string" && summary.length > 0 ? summary : undefined;
  } catch {
    // Auto-test is fail-open: an error never costs the host result.
    return undefined;
  }
}

type EditExecute = NonNullable<
  ToolDefinition<typeof EditReplacementInputSchema, EditReplacementDetails>["execute"]
>;
type EditExecuteResult = Awaited<ReturnType<EditExecute>>;

/**
 * The host's own `prepareArguments`, with one bypass: when the raw call carries `range` or
 * `symbol`, the legacy rewrite must not run, because it folds a top-level `oldText`/`newText`
 * pair into `edits` and would turn the exact unknown-field refusal for `oldText` beside either
 * form into a misleading mutual-exclusion error. Every call without either — including the legacy
 * `{path, oldText, newText}` form and `edits` sent as a JSON string — is prepared by the host's
 * own function, byte-identically.
 */
function prepareEditReplacementArguments(input: unknown): unknown {
  if (
    input !== null &&
    typeof input === "object" &&
    !Array.isArray(input) &&
    (input as { readonly range?: unknown }).range !== undefined ||
    (input as { readonly symbol?: unknown }).symbol !== undefined
  ) {
    return input;
  }
  return nativeEdit.prepareArguments === undefined ? input : nativeEdit.prepareArguments(input);
}

/** The host's definition for this call, so `ctx.cwd` resolves paths exactly as the host does. */
function definitionFor(deps: EditReplacementDeps, ctx: unknown): NativeEditDefinition {
  const cwd = cwdOf(ctx) ?? process.cwd();
  return deps.editDefinition === undefined ? createEditToolDefinition(cwd) : deps.editDefinition(cwd);
}

/** One file's replacement list as the host's own input type; a malformed list is the host's error. */
function nativeInput(path: string, edits: unknown): EditToolInput {
  return { path, edits } as EditToolInput;
}

/** A replacement list only as far as this tool reads it: the host validates its contents. */
function editsOf(file: EditBatchFile): readonly { readonly oldText?: unknown; readonly newText?: unknown }[] {
  const edits = (file as { readonly edits?: unknown }).edits;
  return Array.isArray(edits) ? (edits as readonly { readonly oldText?: unknown; readonly newText?: unknown }[]) : [];
}

/** A file item with no place to edit: the schema no longer rejects it, so the handler does. */
function editBatchItemShapeMessage(index: number): string {
  return `edit: "files" item ${String(index)} must be an object with a string "path".`;
}

function editBatchItemEditsMessage(index: number): string {
  return `edit: "files" item ${String(index)} must carry a non-empty "edits" array.`;
}

function editBatchItemEntryMessage(index: number, editIndex: number): string {
  return (
    `edit: "files" item ${String(index)} edit ${String(editIndex)} must be an object with ` +
    'string "oldText" and "newText".'
  );
}

/**
 * Validates every file of a batch before any file is touched, mirroring what the removed nested
 * schema enforced: an object with a string `path` and a non-empty `edits` array whose entries each
 * carry string `oldText` and `newText`.
 */
function nestedReplaceAllOf(entry: Record<string, unknown>, error: () => string): boolean | undefined {
  if (!("replace_all" in entry)) return undefined;
  if (typeof entry["replace_all"] !== "boolean") throw new Error(error());
  return entry["replace_all"];
}

function normalizeSingleEditPlacement(params: EditReplacementInput): {
  readonly edits: unknown;
  readonly replaceAll: boolean | undefined;
} {
  const explicit = params.replace_all;
  if (!Array.isArray(params.edits)) return { edits: params.edits, replaceAll: explicit };
  let nested: boolean | undefined;
  let found = false;
  const edits: Array<Record<string, unknown>> = [];
  for (const [index, edit] of params.edits.entries()) {
    if (typeof edit !== "object" || edit === null || Array.isArray(edit)) {
      edits.push(edit as Record<string, unknown>);
      continue;
    }
    const entry = edit as Record<string, unknown>;
    const value = nestedReplaceAllOf(entry, () => editNestedReplaceAllTypeMessage(index));
    if (value === undefined) {
      edits.push(entry);
      continue;
    }
    found = true;
    if (nested !== undefined && nested !== value) throw new Error(EDIT_REPLACE_ALL_MIXED_MESSAGE);
    nested = value;
    const { replace_all: _drop, ...rest } = entry;
    edits.push(rest);
  }
  if (!found) return { edits: params.edits, replaceAll: explicit };
  if (explicit !== undefined && nested !== undefined && explicit !== nested) {
    throw new Error(EDIT_REPLACE_ALL_CONFLICT_MESSAGE);
  }
  return { edits, replaceAll: explicit ?? nested };
}

/**
 * Validates every file of a batch before any file is touched and normalizes a consistent
 * `replace_all` mistakenly placed inside `edits[]` up to the file item, stripping it before the
 * host delegate sees the edit entries. Mixed or conflicting values are refused by name.
 */
function normalizeBatchFiles(files: readonly unknown[]): EditBatchFile[] {
  const normalized: EditBatchFile[] = [];
  for (const [position, file] of files.entries()) {
    const index = position + 1;
    if (typeof file !== "object" || file === null || Array.isArray(file)) {
      throw new Error(editBatchItemShapeMessage(index));
    }
    const record = file as Record<string, unknown>;
    if (typeof record["path"] !== "string") {
      throw new Error(editBatchItemShapeMessage(index));
    }
    const rawEdits = record["edits"];
    if (!Array.isArray(rawEdits) || rawEdits.length === 0) {
      throw new Error(editBatchItemEditsMessage(index));
    }
    let nested: boolean | undefined;
    const edits: Array<{ readonly oldText: string; readonly newText: string }> = [];
    for (const [editPosition, edit] of rawEdits.entries()) {
      if (typeof edit !== "object" || edit === null || Array.isArray(edit)) {
        throw new Error(editBatchItemEntryMessage(index, editPosition + 1));
      }
      const entry = edit as Record<string, unknown>;
      if (typeof entry["oldText"] !== "string" || typeof entry["newText"] !== "string") {
        throw new Error(editBatchItemEntryMessage(index, editPosition + 1));
      }
      const value = nestedReplaceAllOf(entry, () => editBatchNestedReplaceAllTypeMessage(index, editPosition + 1));
      if (value !== undefined) {
        if (nested !== undefined && nested !== value) throw new Error(editBatchReplaceAllMixedMessage(index));
        nested = value;
      }
      edits.push({ oldText: entry["oldText"] as string, newText: entry["newText"] as string });
    }
    if ("replace_all" in record && typeof record["replace_all"] !== "boolean") {
      throw new Error(editBatchItemReplaceAllMessage(index));
    }
    const explicit = record["replace_all"] as boolean | undefined;
    if (explicit !== undefined && nested !== undefined && explicit !== nested) {
      throw new Error(editBatchReplaceAllConflictMessage(index));
    }
    const replaceAll = explicit ?? nested;
    normalized.push({
      path: record["path"] as string,
      edits,
      ...(replaceAll === undefined ? {} : { replace_all: replaceAll }),
    });
  }
  return normalized;
}

/* -------------------------------------------------------------------------- */
/* replace_all: literal replacement inside the host's per-file queue          */
/* -------------------------------------------------------------------------- */

/**
 * The host's `resolveToCwd`, replicated for the queue key: unicode spaces, `@` prefix, `~`.
 * Delegates to the snapshot registry's resolver so read, edit and observer keys always agree.
 */
function resolveEditPath(filePath: string, cwd: string): string {
  return resolveSnapshotPath(filePath, cwd);
}

/**
 * The file's current raw bytes when they fit the snapshot cap, read without ever holding more
 * than the cap: `undefined` past the cap, and an IO failure propagates to the caller that
 * decides what it means (guard: fail open to the host's own error; refresh: forget).
 */
async function readBytesBounded(absolutePath: string, maxBytes: number): Promise<Buffer | undefined> {
  const handle = await fsOpen(absolutePath, "r");
  try {
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of handle.createReadStream()) {
      total += chunk.byteLength;
      if (total > maxBytes) return undefined;
      chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  } finally {
    await handle.close();
  }
}

/**
 * The stale guard for a native (host-executed) edit: when a snapshot exists and the file's
 * current raw bytes hash differently, refuse before the host runs. No snapshot, an over-cap
 * file (forgotten), or an unreadable file (the host's own error stands) all fail open.
 */
async function assertSnapshotFresh(
  snapshots: ReadSnapshots | undefined,
  displayPath: string,
  cwd: string,
): Promise<void> {
  if (snapshots === undefined) return;
  const absolutePath = resolveEditPath(displayPath, cwd);
  let recorded: string | undefined;
  try {
    recorded = snapshots.lookup(absolutePath);
  } catch {
    return;
  }
  if (recorded === undefined) return;
  let current: Buffer | undefined;
  try {
    current = await readBytesBounded(absolutePath, READ_SNAPSHOT_MAX_BYTES);
  } catch {
    return;
  }
  if (current === undefined) {
    snapshots.forget(absolutePath);
    return;
  }
  if (snapshots.isStale(absolutePath, current)) {
    throw new Error(readSnapshotStaleMessage(displayPath));
  }
}

/**
 * Refreshes a snapshot after a successful mutation, from the final bytes when they are known
 * or a bounded read of disk otherwise. Any failure forgets the snapshot and never surfaces:
 * a refresh must not change a result the mutation already earned. Over-cap forgets.
 */
async function refreshSnapshot(
  snapshots: ReadSnapshots | undefined,
  displayPath: string,
  cwd: string,
  finalBytes?: Uint8Array,
): Promise<void> {
  if (snapshots === undefined) return;
  const absolutePath = resolveEditPath(displayPath, cwd);
  try {
    if (finalBytes !== undefined) {
      snapshots.record(absolutePath, finalBytes);
      return;
    }
    const current = await readBytesBounded(absolutePath, READ_SNAPSHOT_MAX_BYTES);
    if (current === undefined) {
      snapshots.forget(absolutePath);
      return;
    }
    snapshots.record(absolutePath, current);
  } catch {
    try {
      snapshots.forget(absolutePath);
    } catch {
      // Forgetting is best-effort too; the mutation result stands regardless.
    }
  }
}

/**
 * The whole replace_all computation against one original snapshot, before any byte is written. Every
 * edit matches the original text, so a later edit cannot consume text created by an earlier one;
 * overlapping ranges across edits refuse. A refusal throws before the write, leaving the file as is.
 */
function computeReplaceAll(
  original: string,
  edits: EditReplacementEdits,
  path: string,
): { readonly text: string; readonly counts: readonly number[] } {
  const normalizedOriginal = normalizeToLF(original);
  const replacements: Array<{ matchIndex: number; matchLength: number; newText: string; editIndex: number }> = [];
  const counts: number[] = [];
  for (const [index, edit] of edits.entries()) {
    const oldText = normalizeToLF(edit.oldText);
    const newText = normalizeToLF(edit.newText);
    if (oldText.length === 0) throw new Error(editReplaceAllEmptyMessage(path, index));
    if (oldText === newText) throw new Error(editReplaceAllIdenticalMessage(path, index));
    const occurrences = findLiteralOccurrences(normalizedOriginal, oldText);
    if (occurrences.length === 0) throw new Error(editReplaceAllNotFoundMessage(path, index));
    counts.push(occurrences.length);
    for (const matchIndex of occurrences) {
      replacements.push({ matchIndex, matchLength: oldText.length, newText, editIndex: index });
    }
  }
  replacements.sort((left, right) => left.matchIndex - right.matchIndex || left.editIndex - right.editIndex);
  for (let index = 1; index < replacements.length; index += 1) {
    const previous = replacements[index - 1] as (typeof replacements)[number];
    const current = replacements[index] as (typeof replacements)[number];
    if (current.matchIndex < previous.matchIndex + previous.matchLength) {
      throw new Error(editReplaceAllOverlapMessage(path, current.editIndex));
    }
  }
  return { text: applyNormalizedReplacements(original, replacements), counts };
}

/** A single-file replace_all list, validated before the queue is entered. */
function validateReplaceAllEdits(edits: unknown): EditReplacementEdits {
  if (!Array.isArray(edits) || edits.length === 0) {
    throw new Error(EDIT_REPLACE_ALL_EDITS_MESSAGE);
  }
  for (const [index, edit] of edits.entries()) {
    if (
      typeof edit !== "object" ||
      edit === null ||
      Array.isArray(edit) ||
      typeof (edit as { readonly oldText?: unknown }).oldText !== "string" ||
      typeof (edit as { readonly newText?: unknown }).newText !== "string"
    ) {
      throw new Error(editReplaceAllEntryMessage(index));
    }
  }
  return edits as EditReplacementEdits;
}

/**
 * One file under replace_all: read fresh inside the host's queue (the same queue the host's own
 * edit/write use for this path, so the two serialise), compute the whole new text, then write
 * once. This path never delegates to the host `execute`, so it never takes a second queue.
 */
async function executeReplaceAllFile(
  path: string,
  edits: EditReplacementEdits,
  cwd: string,
  signal: AbortSignal | undefined,
  io?: EditReplaceAllFileIo,
  snapshots?: ReadSnapshots,
): Promise<{ readonly counts: readonly number[]; readonly occurrences: number }> {
  const absolutePath = resolveEditPath(path, cwd);
  const readFile = io?.readFile ?? ((file: string) => fsReadFile(file));
  const writeFile = io?.writeFile ?? ((file: string, content: string, encoding: "utf-8") => fsWriteFile(file, content, encoding));
  return withFileMutationQueue(absolutePath, async () => {
    const throwIfAborted = (): void => {
      if (signal?.aborted === true) throw new Error(OPERATION_ABORTED);
    };
    throwIfAborted();
    try {
      await fsAccess(absolutePath, constants.R_OK | constants.W_OK);
    } catch (error) {
      throwIfAborted();
      const errorMessage =
        error instanceof Error && "code" in error ? `Error code: ${String((error as { readonly code?: unknown }).code)}` : String(error);
      throw new Error(`Could not edit file: ${path}. ${errorMessage}.`);
    }
    throwIfAborted();
    const rawBytes = await readFile(absolutePath);
    throwIfAborted();
    // T1 stale guard, inside the queue on the bytes just read (no extra IO): a snapshot that
    // no longer matches refuses before anything is computed or written.
    if (snapshots !== undefined && snapshots.isStale(absolutePath, rawBytes)) {
      throw new Error(readSnapshotStaleMessage(path));
    }
    // A lossy decode could rewrite invalid bytes outside every match.
    if (!isUtf8(rawBytes)) {
      throw new Error(editReplaceAllInvalidUtf8Message(path));
    }
    const raw = rawBytes.toString("utf-8");
    const bom = raw.startsWith("\uFEFF") ? "\uFEFF" : "";
    const content = bom === "" ? raw : raw.slice(1);
    const { text, counts } = computeReplaceAll(content, edits, path);
    const finalContent = bom + text;
    if (finalContent === raw) throw new Error(editReplaceAllNoChangeMessage(path));
    throwIfAborted();
    // Narrow an external writer's window: the queue serialises host tool calls, but bytes can
    // still change between our read and write. Compare what is on disk right before writing.
    const freshBytes = await readFile(absolutePath);
    if (!freshBytes.equals(rawBytes)) throw new Error(editReplaceAllChangedMessage(path));
    throwIfAborted();
    await writeFile(absolutePath, finalContent, "utf-8");
    // Refresh from the exact final bytes; an over-cap result forgets. Never alters the outcome.
    await refreshSnapshot(snapshots, path, cwd, Buffer.from(finalContent, "utf-8"));
    // A write already committed must report success; a late abort cannot un-write the bytes.
    return { counts, occurrences: counts.reduce((sum, count) => sum + count, 0) };
  });
}

/* -------------------------------------------------------------------------- */
/* range: single-file lexical line surgery inside the host's queue           */
/* -------------------------------------------------------------------------- */

const RANGE_FORM_FIELDS: ReadonlySet<string> = new Set(["path", "edits", "replace_all", "files", "range", "symbol", "newText"]);

/**
 * Validates the range form before any IO. `range` or `newText` at the top level selects this
 * form; from there the fields are exact: one non-empty `path`, an integer 1-based inclusive
 * range, and a string `newText` (empty deletes the selected lines). Mixed forms and unknown
 * fields refuse by name, because silently dropping one would edit different bytes than asked.
 */
function validateRangeForm(params: EditReplacementInput): {
  readonly path: string;
  readonly range: EditLineRange;
  readonly newText: string;
} {
  for (const field of Object.keys(params)) {
    if (!RANGE_FORM_FIELDS.has(field)) throw new Error(editRangeFormUnknownFieldMessage(field));
  }
  if (params.files !== undefined) throw new Error(EDIT_RANGE_AND_FILES_MESSAGE);
  if (params.edits !== undefined) throw new Error(EDIT_RANGE_AND_EDITS_MESSAGE);
  if (params.replace_all !== undefined) throw new Error(EDIT_RANGE_AND_REPLACE_ALL_MESSAGE);
  if (params.range === undefined) throw new Error(EDIT_NEWTEXT_REQUIRES_RANGE_MESSAGE);
  if (typeof params.newText !== "string") throw new Error(EDIT_RANGE_REQUIRES_NEWTEXT_MESSAGE);
  // Encoding to UTF-8 would silently replace an unpaired surrogate with U+FFFD, changing the
  // bytes the caller asked for; refuse malformed UTF-16 before any IO instead.
  if (!params.newText.isWellFormed()) throw new Error(EDIT_RANGE_NEWTEXT_MALFORMED_MESSAGE);
  if (typeof params.path !== "string" || params.path.length === 0) throw new Error(EDIT_RANGE_REQUIRES_PATH_MESSAGE);
  const range: unknown = params.range;
  if (typeof range !== "object" || range === null || Array.isArray(range)) {
    throw new Error(EDIT_RANGE_SHAPE_MESSAGE);
  }
  const record = range as Record<string, unknown>;
  for (const field of Object.keys(record)) {
    if (field !== "startLine" && field !== "endLine") throw new Error(editRangeUnknownFieldMessage(field));
  }
  const { startLine, endLine } = record;
  if (typeof startLine !== "number" || typeof endLine !== "number") {
    throw new Error(EDIT_RANGE_SHAPE_MESSAGE);
  }
  if (!Number.isInteger(startLine) || !Number.isInteger(endLine) || startLine < 1 || endLine < 1 || startLine > endLine) {
    throw new Error(EDIT_RANGE_BOUNDS_MESSAGE);
  }
  return { path: params.path, range: { startLine, endLine }, newText: params.newText };
}

/**
 * Validates the symbol form before any IO. `symbol` at the top level selects this form; from
 * there the fields are exact — one non-empty `path`, a non-empty string `symbol`, and a string
 * `newText` (empty deletes the definition's lines). Mixed forms and unknown fields refuse by
 * name, exactly as the range form does.
 */
function validateSymbolForm(params: EditReplacementInput): {
  readonly path: string;
  readonly symbol: string;
  readonly newText: string;
} {
  for (const field of Object.keys(params)) {
    if (!RANGE_FORM_FIELDS.has(field)) throw new Error(editSymbolFormUnknownFieldMessage(field));
  }
  if (params.range !== undefined) throw new Error(EDIT_SYMBOL_AND_RANGE_MESSAGE);
  if (params.files !== undefined) throw new Error(EDIT_SYMBOL_AND_FILES_MESSAGE);
  if (params.edits !== undefined) throw new Error(EDIT_SYMBOL_AND_EDITS_MESSAGE);
  if (params.replace_all !== undefined) throw new Error(EDIT_SYMBOL_AND_REPLACE_ALL_MESSAGE);
  if (typeof params.newText !== "string") throw new Error(EDIT_SYMBOL_REQUIRES_NEWTEXT_MESSAGE);
  if (!params.newText.isWellFormed()) throw new Error(EDIT_RANGE_NEWTEXT_MALFORMED_MESSAGE);
  if (typeof params.path !== "string" || params.path.length === 0) throw new Error(EDIT_SYMBOL_REQUIRES_PATH_MESSAGE);
  if (typeof params.symbol !== "string" || params.symbol.length === 0) throw new Error(EDIT_SYMBOL_SHAPE_MESSAGE);
  return { path: params.path, symbol: params.symbol, newText: params.newText };
}

/** Resolves a symbol's exact definition lines; run inside the per-file mutation queue. */
type SymbolRangeResolver = () => Promise<{ readonly range: EditLineRange; readonly relativePath: string }>;

/** One line of a file's bytes: its span in the post-BOM content and the terminator it ends with. */
interface LineSpan {
  readonly start: number;
  readonly end: number;
  readonly terminator: string;
}

/**
 * Splits content bytes into lines at LF bytes (a preceding CR makes the terminator CRLF). A
 * trailing LF ends the last line instead of starting an empty one; a final span with no LF is
 * the unterminated last line. Byte offsets only: UTF-8 continuation bytes are never LF.
 */
function lineSpans(content: Uint8Array): LineSpan[] {
  const spans: LineSpan[] = [];
  let start = 0;
  for (let at = 0; at < content.length; at += 1) {
    if (content[at] === 0x0a) {
      spans.push({ start, end: at + 1, terminator: at > start && content[at - 1] === 0x0d ? "\r\n" : "\n" });
      start = at + 1;
    }
  }
  if (start < content.length) spans.push({ start, end: content.length, terminator: "" });
  return spans;
}

/**
 * The replacement bytes for the selected lines. Empty `newText` deletes them (their terminators
 * go with them). Otherwise separators normalize to the range's ending style — CRLF when the
 * last selected line's terminator is CRLF, LF otherwise (including an unterminated last line) —
 * exactly one trailing separator is dropped as the line ending itself, and the range's own
 * final terminator is re-added when the last selected line had one.
 */
function rangeReplacementBytes(newText: string, lastTerminator: string): Buffer {
  if (newText === "") return Buffer.alloc(0);
  let normalized = newText.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (normalized.endsWith("\n")) normalized = normalized.slice(0, -1);
  const ending = lastTerminator === "\r\n" ? "\r\n" : "\n";
  return Buffer.from(`${normalized.split("\n").join(ending)}${lastTerminator}`, "utf-8");
}

/**
 * One file under the range form: read fresh inside the host's queue, strict-UTF-8 checked,
 * spliced as raw bytes with the BOM and every byte outside the range preserved, rechecked
 * immediately before the single write, and the snapshot refreshed from the final bytes.
 */
async function executeRangeFile(
  path: string,
  range: EditLineRange | null,
  newText: string,
  cwd: string,
  signal: AbortSignal | undefined,
  io?: EditReplaceAllFileIo,
  snapshots?: ReadSnapshots,
  resolveRange?: SymbolRangeResolver,
): Promise<{ readonly range: EditLineRange; readonly relativePath?: string }> {
  const absolutePath = resolveEditPath(path, cwd);
  const readFile = io?.readFile ?? ((file: string) => fsReadFile(file));
  const writeFile = io?.writeFile ?? ((file: string, content: string, encoding: "utf-8") => fsWriteFile(file, content, encoding));
  return withFileMutationQueue(absolutePath, async () => {
    const throwIfAborted = (): void => {
      if (signal?.aborted === true) throw new Error(OPERATION_ABORTED);
    };
    throwIfAborted();
    // A symbol resolves here, inside the queue: a queued edit ahead of this one may have
    // shifted the definition's lines, and resolving before queue entry would splice the
    // stale range. The resolver refuses by name (its own edit-prefixed message) or aborts.
    let effectiveRange = range;
    let relativePath: string | undefined;
    if (resolveRange !== undefined) {
      const resolved = await resolveRange();
      effectiveRange = resolved.range;
      relativePath = resolved.relativePath;
    }
    const resolvedRange = effectiveRange as EditLineRange;
    throwIfAborted();
    try {
      await fsAccess(absolutePath, constants.R_OK | constants.W_OK);
    } catch (error) {
      throwIfAborted();
      const errorMessage =
        error instanceof Error && "code" in error ? `Error code: ${String((error as { readonly code?: unknown }).code)}` : String(error);
      throw new Error(`Could not edit file: ${path}. ${errorMessage}.`);
    }
    throwIfAborted();
    const rawBytes = await readFile(absolutePath);
    throwIfAborted();
    if (snapshots !== undefined && snapshots.isStale(absolutePath, rawBytes)) {
      throw new Error(readSnapshotStaleMessage(path));
    }
    if (!isUtf8(rawBytes)) {
      throw new Error(editRangeInvalidUtf8Message(path));
    }
    const hasBom = rawBytes.length >= 3 && rawBytes[0] === 0xef && rawBytes[1] === 0xbb && rawBytes[2] === 0xbf;
    const bom = hasBom ? rawBytes.subarray(0, 3) : Buffer.alloc(0);
    const content = hasBom ? rawBytes.subarray(3) : rawBytes;
    const spans = lineSpans(content);
    if (resolvedRange.endLine > spans.length) {
      throw new Error(editRangeOutOfRangeMessage(path, resolvedRange.startLine, resolvedRange.endLine, spans.length));
    }
    const first = spans[resolvedRange.startLine - 1] as LineSpan;
    const last = spans[resolvedRange.endLine - 1] as LineSpan;
    const replacement = rangeReplacementBytes(newText, last.terminator);
    const finalBytes = Buffer.concat([
      Buffer.from(bom),
      Buffer.from(content.subarray(0, first.start)),
      replacement,
      Buffer.from(content.subarray(last.end)),
    ]);
    if (finalBytes.equals(rawBytes)) throw new Error(editRangeNoChangeMessage(path));
    throwIfAborted();
    const freshBytes = await readFile(absolutePath);
    if (!freshBytes.equals(rawBytes)) throw new Error(editRangeChangedMessage(path));
    throwIfAborted();
    await writeFile(absolutePath, finalBytes.toString("utf-8"), "utf-8");
    await refreshSnapshot(snapshots, path, cwd, finalBytes);
    return { range: resolvedRange, ...(relativePath === undefined ? {} : { relativePath }) };
  });
}

/** Bytes of the payload the call carries, which is what the budget bounds. */
function textBytes(value: unknown): number {
  return typeof value === "string" ? Buffer.byteLength(value, "utf8") : 0;
}

export function editBatchBytes(files: readonly EditBatchFile[]): number {
  let total = 0;
  for (const file of files) {
    for (const edit of editsOf(file)) {
      total += textBytes(edit.oldText) + textBytes(edit.newText);
    }
  }
  return total;
}

/** One file, applied by the host, framed by this tool; a failure is this file's own named line. */
async function editOneFile(
  definition: NativeEditDefinition,
  toolCallId: string,
  file: EditBatchFile,
  position: { readonly index: number; readonly total: number },
  signal: AbortSignal | undefined,
  onUpdate: Parameters<EditExecute>[3],
  ctx: Parameters<EditExecute>[4],
  cwd: string,
  replaceAllIo?: EditReplaceAllFileIo,
  snapshots?: ReadSnapshots,
): Promise<{ readonly block: string; readonly details: EditBatchFileDetails }> {
  const { index, total } = position;
  try {
    if (file.replace_all === true) {
      const { counts, occurrences } = await executeReplaceAllFile(file.path, file.edits, cwd, signal, replaceAllIo, snapshots);
      return {
        block: editBatchReplaceAllFileLine(index, total, file.path, counts),
        details: { path: file.path, status: "edited", replaced: occurrences, replacements: counts, occurrences },
      };
    }
    // T1 stale guard at the top of this file's turn: a stale file refuses here while the
    // rest of the batch still applies (partial semantics unchanged).
    await assertSnapshotFresh(snapshots, file.path, cwd);
    // The host's own execution, which is also what carries the per-file mutation queue.
    await definition.execute(toolCallId, nativeInput(file.path, file.edits), signal, onUpdate, ctx);
    await refreshSnapshot(snapshots, file.path, cwd);
    const replaced = editsOf(file).length;
    return {
      block: editBatchFileLine(index, total, file.path, replaced),
      details: { path: file.path, status: "edited", replaced },
    };
  } catch (error) {
    // A cancelled call is the host's own cancellation, not this file's failure.
    if (signal?.aborted === true) {
      throw error;
    }
    const message = error instanceof Error ? error.message : String(error);
    return {
      block: editBatchFileError(index, total, file.path, message),
      details: { path: file.path, status: "error", error: message },
    };
  }
}

/**
 * The replacement. Everything the host defines is inherited from its own definition; only the
 * parameter set (`files`) and the batch execution differ, and the host's own execution is what
 * answers every file, because it is what carries the per-file mutation queue.
 */
export function createEditReplacementTool(
  deps: EditReplacementDeps = {},
): ToolDefinition<typeof EditReplacementInputSchema, EditReplacementDetails> {
  const execute: EditExecute = async (toolCallId, params, signal, onUpdate, ctx) => {
    const batch = params.files;
    const path = params.path;
    if (params.replace_all !== undefined && typeof params.replace_all !== "boolean") {
      throw new Error(EDIT_REPLACE_ALL_TYPE_MESSAGE);
    }
    if (params.symbol !== undefined) {
      const { path: filePath, symbol, newText } = validateSymbolForm(params);
      const outcome = await executeRangeFile(
        filePath,
        null,
        newText,
        cwdOf(ctx) ?? process.cwd(),
        signal,
        deps.replaceAllFileIo,
        deps.snapshots,
        async (): Promise<{ range: EditLineRange; relativePath: string }> => {
          const resolved = await resolveSymbolRange(
            { resolveWorkspace: deps.resolveWorkspace, authorization: deps.authorization },
            { toolCallId, path: filePath, symbol, signal, ctx, toolName: "edit" },
          );
          if (resolved.status === "cancelled") throw new Error(OPERATION_ABORTED);
          if (resolved.status === "rejected") throw new Error(resolved.message);
          const matching = resolved.definitions.filter(
            (item) => item.symbol === undefined || item.symbol === symbol,
          );
          const distinct = [
            ...new Map(
              matching.map((item) => [`${String(item.startLine)}-${String(item.endLine)}`, item] as const),
            ).values(),
          ];
          const first = distinct[0];
          if (first === undefined) {
            throw new Error(
              `edit: symbol "${symbol}" was not found in ${resolved.relativePath}; ${SYMBOL_RESOLUTION_NEXT_STEP}`,
            );
          }
          if (distinct.length > 1) {
            throw new Error(
              editSymbolAmbiguousMessage(
                symbol,
                resolved.relativePath,
                distinct.map((item) => `${String(item.startLine)}-${String(item.endLine)}`),
              ),
            );
          }
          return {
            range: { startLine: first.startLine, endLine: first.endLine },
            relativePath: resolved.relativePath,
          };
        },
      );
      const result: Record<string, unknown> = {
        content: [
          {
            type: "text" as const,
            text: editSymbolSuccessText(filePath, symbol, outcome.range.startLine, outcome.range.endLine),
          },
        ],
        details: {
          symbol,
          relativePath: outcome.relativePath ?? filePath,
          range: { startLine: outcome.range.startLine, endLine: outcome.range.endLine },
          replacedLines: outcome.range.endLine - outcome.range.startLine + 1,
        },
      };
      const summary = await autoTestSummaryFor(deps, [filePath], cwdOf(ctx), toolCallId, signal);
      return (summary === undefined ? result : appendSummaryToResult(result, summary)) as unknown as EditExecuteResult;
    }
    if (params.range !== undefined || params.newText !== undefined) {
      const { path: filePath, range, newText } = validateRangeForm(params);
      await executeRangeFile(filePath, range, newText, cwdOf(ctx) ?? process.cwd(), signal, deps.replaceAllFileIo, deps.snapshots);
      const result: Record<string, unknown> = {
        content: [{ type: "text" as const, text: editRangeSuccessText(filePath, range.startLine, range.endLine) }],
        details: { range: { startLine: range.startLine, endLine: range.endLine }, replacedLines: range.endLine - range.startLine + 1 },
      };
      const summary = await autoTestSummaryFor(deps, [filePath], cwdOf(ctx), toolCallId, signal);
      return (summary === undefined ? result : appendSummaryToResult(result, summary)) as unknown as EditExecuteResult;
    }
    if (batch === undefined && path === undefined) {
      throw new Error(EDIT_BATCH_REQUIRED_MESSAGE);
    }
    if (batch !== undefined && path !== undefined) {
      throw new Error(EDIT_BATCH_AND_PATH_MESSAGE);
    }
    if (batch !== undefined && params.replace_all !== undefined) {
      throw new Error(EDIT_REPLACE_ALL_AND_FILES_MESSAGE);
    }
    if (batch !== undefined && params.edits !== undefined) {
      throw new Error(EDIT_BATCH_AND_EDITS_MESSAGE);
    }
    const definition = definitionFor(deps, ctx);
    if (batch === undefined) {
      const single = normalizeSingleEditPlacement(params);
      if (single.replaceAll === true) {
        const edits = validateReplaceAllEdits(single.edits);
        const filePath = path ?? "";
        const { counts, occurrences } = await executeReplaceAllFile(
          filePath,
          edits,
          cwdOf(ctx) ?? process.cwd(),
          signal,
          deps.replaceAllFileIo,
          deps.snapshots,
        );
        const result: Record<string, unknown> = {
          content: [{ type: "text" as const, text: editReplaceAllSuccessText(filePath, counts) }],
          details: { replaceAll: true, replacements: counts, occurrences },
        };
        const summary = await autoTestSummaryFor(deps, [filePath], cwdOf(ctx), toolCallId, signal);
        return (summary === undefined ? result : appendSummaryToResult(result, summary)) as unknown as EditExecuteResult;
      }
      // T1 stale guard before the host runs; no snapshot fails open to native behaviour.
      await assertSnapshotFresh(deps.snapshots, path ?? "", cwdOf(ctx) ?? process.cwd());
      // The host's own call: its validation, its queue, its errors and its result object.
      const result = (await definition.execute(
        toolCallId,
        nativeInput(path ?? "", single.edits as EditReplacementEdits | undefined),
        signal,
        onUpdate,
        ctx,
      )) as EditExecuteResult;
      if (result === undefined || result === null || typeof result !== "object") return result;
      if ((result as { isError?: unknown }).isError !== true) {
        await refreshSnapshot(deps.snapshots, path ?? "", cwdOf(ctx) ?? process.cwd());
      }
      const summary = await autoTestSummaryFor(
        deps,
        changedFilesFromSingleEdit(params, result as unknown as Record<string, unknown>),
        cwdOf(ctx),
        toolCallId,
        signal,
      );
      if (summary === undefined) return result;
      return appendSummaryToResult(result as unknown as Record<string, unknown>, summary) as unknown as EditExecuteResult;
    }
    if (batch.length === 0) {
      throw new Error(EDIT_BATCH_EMPTY_MESSAGE);
    }
    if (batch.length > EDIT_BATCH_MAX_FILES) {
      throw new Error(editBatchTooManyMessage());
    }
    const normalizedBatch = normalizeBatchFiles(batch);
    const bytes = editBatchBytes(normalizedBatch);
    if (bytes > EDIT_BATCH_MAX_BYTES) {
      throw new Error(editBatchBudgetMessage(bytes));
    }

    const blocks: string[] = [];
    const files: EditBatchFileDetails[] = [];
    for (const [position, file] of normalizedBatch.entries()) {
      if (signal?.aborted === true) {
        throw new Error(OPERATION_ABORTED);
      }
      const outcome = await editOneFile(
        definition,
        toolCallId,
        file,
        { index: position + 1, total: normalizedBatch.length },
        signal,
        onUpdate,
        ctx,
        cwdOf(ctx) ?? process.cwd(),
        deps.replaceAllFileIo,
        deps.snapshots,
      );
      blocks.push(outcome.block);
      files.push(outcome.details);
    }
    const edited = files.filter((file) => file.status === "edited").length;
    const failed = files.length - edited;
    if (failed > 0) {
      blocks.push(editBatchPartialNotice(edited, failed));
    }
    const text = blocks.join("\n");
    const result: Record<string, unknown> = {
      content: [{ type: "text" as const, text }],
      details: { files, edited, failed },
      // A partial batch is a failure of the call, reported without losing what it did change.
      ...(failed > 0 ? { isError: true } : {}),
    };
    const summary = await autoTestSummaryFor(
      deps,
      files.filter((file) => file.status === "edited").map((file) => file.path),
      cwdOf(ctx),
      toolCallId,
      signal,
    );
    return (summary === undefined ? result : appendSummaryToResult(result, summary)) as unknown as EditExecuteResult;
  };

  const definition = {
    ...nativeEdit,
    description:
      `${nativeEdit.description} Set "replace_all": true to replace every literal occurrence of each ` +
      "edits[].oldText in the named file instead of requiring a unique match; put replace_all beside edits " +
      "(top level, or on each files[] item), never inside edits[]. Set \"range\" with \"newText\" to replace 1-based inclusive lines. " +
      'Set "symbol" with "newText" to replace a symbol\'s definition lines.',
    promptSnippet: EDIT_PROMPT_SNIPPET,
    promptGuidelines: [...EDIT_PROMPT_GUIDELINES],
    prepareArguments: prepareEditReplacementArguments,
    parameters: EditReplacementInputSchema,
    execute,
  };
  /**
   * One cast, at the seam: the host's own renderers are typed for its `EditToolDetails` and read
   * only `details.diff`, which a batch result does not carry, so a native call draws exactly as it
   * did and a batch draws its own text. Everything else is the host's definition unchanged.
   */
  return definition as unknown as ToolDefinition<typeof EditReplacementInputSchema, EditReplacementDetails>;
}

/** Registers the tool; the composition decides whether the mode and the gate allow it. */
export function registerEditReplacementTool(
  pi: Pick<ExtensionAPI, "registerTool">,
  deps: EditReplacementDeps = {},
): { registered: boolean } {
  pi.registerTool(createEditReplacementTool(deps));
  return { registered: true };
}
