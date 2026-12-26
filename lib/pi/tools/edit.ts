/**
 * The `edit` same-name replacement (S12): one file per call, required `path` plus a required
 * non-empty `edits[]` of typed items, all resolved against the ORIGINAL file snapshot and applied
 * in one atomic write per file. ADR-0012 permits one extension registering a built-in's name to
 * supersede it silently; this tool therefore *is* the contract.
 *
 * Each `edits[]` item is exactly one of:
 * - text `{oldText, newText, replace_all?}` (`replace_all` per text item only);
 * - lines `{range:{startLine,endLine}, content}` (1-based inclusive; `content` replaces the
 *   complete selected lines, `\n` separates content lines, one optional trailing `\n` is the
 *   final line terminator and does not create an extra blank line, an extra trailing newline
 *   means an extra blank line, `content:""` deletes the lines);
 * - symbol `{symbol, part:"definition"|"before"|"after", content}` (`part` required;
 *   `definition` replaces signature+body, `before`/`after` insert anchored content).
 *
 * Legacy single-call shapes (`{path,oldText,newText}`, top-level `range`+`newText`,
 * `symbol`+`newText`, top-level `replace_all`) are normalized in `prepareArguments` (and, when a
 * direct caller bypasses it, by the handler) into the unified items; the exposed schema carries
 * only `path` and `edits`. There is no multi-file `files` form in `edit`: multi-file work is the
 * `rewrite` tool's role.
 *
 * Overlap rule: any overlap between replacement spans (literal matches, line ranges, symbol
 * definitions, symbol insertion boundaries) refuses the whole call with nothing changed.
 * Adjacent replacement spans are allowed. Conservatively, an insertion point that coincides with
 * a replacement span's start or end, lies strictly inside a replacement span, or coincides with
 * another insertion point also counts as an overlap, because the order at a shared boundary is
 * ambiguous; refuse and split the call instead.
 *
 * Delegation: when ALL items are pure text without `replace_all:true`, the call is delegated
 * verbatim to the host's own edit definition (exact/fuzzy parity, host diff/details/errors, and
 * the host's per-file mutation queue). Mixed calls and `replace_all:true` use the owned engine
 * below (exact literal matching there; LF-normalized matching with original EOL preservation),
 * running inside the same host per-file queue, with stale-snapshot, strict UTF-8, BOM, pre-write
 * byte recheck and snapshot refresh.
 */

import { isUtf8 } from "node:buffer";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  access as fsAccess,
  chmod as fsChmod,
  open as fsOpen,
  readFile as fsReadFile,
  realpath as fsRealpath,
  rename as fsRename,
  stat as fsStat,
  unlink as fsUnlink,
  writeFile as fsWriteFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";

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
  findLiteralOccurrences,
  normalizeToLF,
  normalizedToOriginalOffsets,
} from "./literal-replacements.ts";
import type { WorkspaceResolution } from "../../workspace/identity.ts";
import type { ExplorePlan } from "./explore.ts";
import { cwdOf } from "./session-context.ts";
import {
  EditStructuredResultSchema,
  type EditStructuredOperation,
  type EditStructuredResult,
} from "../../../contracts/tools.ts";
import { SYMBOL_RESOLUTION_NEXT_STEP, resolveSymbolRange } from "./read.ts";

export const EDIT_REPLACEMENT_TOOL_NAME = "edit";

const nativeEdit = createEditToolDefinition(process.cwd());
type NativeEditDefinition = ReturnType<typeof createEditToolDefinition>;

const OPERATION_ABORTED = "Operation aborted";

export const EDIT_PROMPT_SNIPPET = "Edit with edit: `edits` applies typed items to one file";

export const EDIT_PROMPT_GUIDELINES: readonly string[] = [
  "Use `write` for a new whole file or full replacement; use `edit` for targeted changes in one " +
    "file: `edit({path,edits:[{oldText,newText}]})`, lines `{range:{startLine,endLine},content}`, " +
    "symbol `{symbol,part,content}`; combine items in one call (all resolve against the original " +
    "file, overlaps refused). Literal repeats: per-text-item `replace_all:true` inside `edits[]`. " +
    "Several/unknown files: use `rewrite`. Stale refusal (changed since read): use `read` to re-read " +
    "the file and retry fresh.",
];

/* Messages (existing style: `edit: ...; nothing was changed.`) */

export const EDIT_PATH_REQUIRED_MESSAGE = 'edit: "path" must be a non-empty string; nothing was changed.';
export const EDIT_EDITS_REQUIRED_MESSAGE = 'edit: "edits" must be a non-empty array; nothing was changed.';
export const EDIT_FILES_REMOVED_MESSAGE =
  'edit: "files" is not supported by "edit"; use "rewrite" for multi-file changes or one "edit" call per file; nothing was changed.';
export const EDIT_MALFORMED_MESSAGE_EDIT =
  'edit: "content" contains an unpaired surrogate and is not well-formed UTF-16; pass valid text instead.';

export function editUnknownFieldMessage(field: string): string {
  return `edit: unknown field "${field}"; pass only "path" and "edits"; nothing was changed.`;
}
export function editItemNotObjectMessage(index: number): string {
  return `edit: edits[${String(index)}] must be an object; nothing was changed.`;
}
export function editItemUnknownFieldMessage(index: number, field: string): string {
  return `edit: edits[${String(index)}] has unknown field "${field}"; nothing was changed.`;
}
export function editItemMixedMessage(index: number): string {
  return (
    `edit: edits[${String(index)}] mixes fields of different edit kinds; pass exactly one of a text ` +
    `{oldText,newText}, lines {range,content} or symbol {symbol,part,content} edit; nothing was changed.`
  );
}
export function editTextShapeMessage(index: number): string {
  return `edit: edits[${String(index)}] text edit requires string "oldText" and "newText" (and optional boolean "replace_all"); nothing was changed.`;
}
export function editLinesShapeMessage(index: number): string {
  return `edit: edits[${String(index)}] lines edit requires "range" with integer "startLine" and "endLine" and a string "content"; nothing was changed.`;
}
export function editLinesBoundsMessage(index: number): string {
  return `edit: edits[${String(index)}] "range" startLine and endLine must be integers >= 1 with startLine <= endLine; nothing was changed.`;
}
export function editRangeUnknownFieldMessage(index: number, field: string): string {
  return `edit: edits[${String(index)}] "range" has unknown field "${field}"; pass only "startLine" and "endLine"; nothing was changed.`;
}
export function editSymbolShapeMessage(index: number): string {
  return (
    `edit: edits[${String(index)}] symbol edit requires a non-empty string "symbol", a required "part" of ` +
    `"definition", "before" or "after", and a string "content"; nothing was changed.`
  );
}
export function editContentAmbiguousMessage(index: number): string {
  return (
    `edit: edits[${String(index)}] "content" needs either "range" (lines) or "symbol" with "part" (symbol); ` +
    `nothing was changed.`
  );
}
export function editOverlapMessage(path: string, index: number): string {
  return `edit: edits[${String(index)}] overlaps another edit in ${path}; nothing was changed.`;
}
export function editTextEmptyMessage(path: string, index: number): string {
  return `edit: edits[${String(index)}].oldText must not be empty in ${path}; nothing was changed.`;
}
export function editTextIdenticalMessage(path: string, index: number): string {
  return `edit: edits[${String(index)}] in ${path} has identical oldText and newText; nothing was changed.`;
}
export function editTextNotFoundMessage(path: string, index: number): string {
  return `edit: edits[${String(index)}] matched 0 times in ${path}; nothing was changed.`;
}
export function editTextAmbiguousMessage(path: string, index: number, count: number): string {
  return (
    `edit: edits[${String(index)}] matched ${String(count)} times in ${path}; expected exactly one match ` +
    `(set "replace_all":true on the item to replace every occurrence); nothing was changed.`
  );
}
export function editLinesOutOfRangeMessage(
  path: string,
  index: number,
  startLine: number,
  endLine: number,
  totalLines: number,
): string {
  const retry =
    totalLines > 0
      ? `use \`read\` to re-read the file and retry within 1..${String(totalLines)}`
      : "use `read` to re-read the file (it has no lines to retry)";
  return (
    `edit: edits[${String(index)}] range ${String(startLine)}-${String(endLine)} is out of range for ${path} ` +
    `(${String(totalLines)} line(s)); ${retry}; nothing was changed.`
  );
}
export function editNoChangeMessage(path: string, index: number): string {
  return `edit: edits[${String(index)}] produced no change in ${path}; nothing was changed.`;
}
export function editInvalidUtf8Message(path: string): string {
  return `edit: file is not valid UTF-8 in ${path}; nothing was changed.`;
}
export function editChangedMessage(path: string): string {
  return `edit: file changed after it was read in ${path}; use \`read\` to re-read the file and retry fresh; nothing was changed.`;
}
/** The duplicate-definition refusal: edit never silently takes the first primary definition. */
export function editSymbolAmbiguousMessage(symbol: string, relativePath: string, ranges: readonly string[]): string {
  return (
    `edit: symbol "${symbol}" is ambiguous in ${relativePath}: ${String(ranges.length)} primary definitions ` +
    `(lines ${ranges.join(", ")}); pass a lines {range,content} edit with explicit lines instead; nothing was changed.`
  );
}
export function editSymbolBeforeAfterEmptyMessage(index: number, symbol: string, part: string): string {
  return `edit: edits[${String(index)}] symbol "${symbol}" part "${part}" requires non-empty "content" to insert; nothing was changed.`;
}

/* Input types */

export interface EditLineRange {
  readonly startLine: number;
  readonly endLine: number;
}

export type EditTextItem = { readonly oldText: string; readonly newText: string; readonly replace_all?: boolean };
export type EditLinesItem = { readonly range: EditLineRange; readonly content: string };
export type EditSymbolPart = "definition" | "before" | "after";
export type EditSymbolItem = { readonly symbol: string; readonly part: EditSymbolPart; readonly content: string };
export type EditItem = EditTextItem | EditLinesItem | EditSymbolItem;

/** The host's own replacement-pair shape (text items). */
export type EditReplacementEdits = readonly { readonly oldText: string; readonly newText: string }[];

/**
 * What a direct caller may hand the handler, including legacy single-call fields. The exposed
 * schema declares only `path`/`edits`; legacy fields are normalized away before validation of
 * kinds (see `normalizeLegacy`) and never appear in the schema.
 */
export interface EditReplacementInput {
  readonly path?: string;
  readonly edits?: readonly EditItem[] | unknown;
  readonly oldText?: unknown;
  readonly newText?: unknown;
  readonly replace_all?: unknown;
  readonly range?: unknown;
  readonly symbol?: unknown;
  readonly part?: unknown;
  readonly content?: unknown;
  readonly files?: unknown;
  readonly [field: string]: unknown;
}

/* Schema: flat item object, runtime kind validation. No provider root unions. */

const editItemSchema = Type.Object(
  {
    oldText: Type.Optional(Type.String({ description: "Text item: exact text to replace." })),
    newText: Type.Optional(Type.String({ description: "Text item: replacement text." })),
    replace_all: Type.Optional(
      Type.Boolean({
        description: "Text item only: replace every occurrence of oldText in the original file.",
      }),
    ),
    range: Type.Optional(
      Type.Object(
        {
          startLine: Type.Integer({ minimum: 1, description: "1-based first line." }),
          endLine: Type.Integer({ minimum: 1, description: "1-based last line (inclusive)." }),
        },
        { description: "Lines item: 1-based inclusive lines to replace with content." },
      ),
    ),
    content: Type.Optional(
      Type.String({
        description:
          'Lines/symbol item: replacement or inserted text. "" deletes the selected lines/definition.',
      }),
    ),
    symbol: Type.Optional(Type.String({ minLength: 1, description: "Symbol item: symbol name." })),
    part: Type.Optional(
      Type.String({
        description: 'Symbol item (required with symbol): "definition", "before" or "after".',
      }),
    ),
  },
  { description: "Exactly one of: text {oldText,newText,replace_all?}, lines {range,content}, symbol {symbol,part,content}." },
);

const editObject = Type.Object({
  path: Type.String({
    minLength: 1,
    description: "The one file this call edits, resolved as the host resolves paths.",
  }),
  edits: Type.Array(editItemSchema, {
    minItems: 1,
    description:
      "Non-empty typed items (text/lines/symbol), all resolved against the original file before one write; overlaps are refused.",
  }),
});

export const EditReplacementInputSchema = Type.Unsafe<EditReplacementInput>({
  ...editObject,
  required: ["edits", "path"],
});

/* Details */

export interface EditTextItemDetails {
  readonly kind: "text";
  readonly occurrences: number;
}
export interface EditLinesItemDetails {
  readonly kind: "lines";
  readonly range: EditLineRange;
  readonly replacedLines: number;
}
export interface EditSymbolItemDetails {
  readonly kind: "symbol";
  readonly symbol: string;
  readonly part: EditSymbolPart;
  readonly relativePath?: string;
  readonly range: EditLineRange;
  readonly replacedLines: number;
}
export type EditItemDetails = EditTextItemDetails | EditLinesItemDetails | EditSymbolItemDetails;

/** Details of an owned (mixed / replace_all / lines / symbol) edit. */
export interface EditOwnedDetails {
  readonly path: string;
  readonly changed: true;
  readonly edits: readonly EditItemDetails[];
  readonly range?: EditLineRange;
  readonly replacedLines?: number;
  readonly symbol?: string;
  readonly relativePath?: string;
  readonly replaceAll?: boolean;
  readonly replacements?: readonly number[];
  readonly occurrences?: number;
}

/** Back-compat aliases for the former per-form details shapes. */
export type EditRangeDetails = EditOwnedDetails;
export type EditSymbolDetails = EditOwnedDetails;
export type EditReplaceAllDetails = EditOwnedDetails;

export type EditReplacementDetails = EditToolDetails | EditOwnedDetails | undefined;

export interface EditAutoTestRequest {
  readonly changedFiles: readonly string[];
  readonly cwd?: string;
  readonly toolCallId: string;
  readonly trigger: "edit";
  readonly signal?: AbortSignal;
}

export interface EditReplaceAllFileIo {
  readFile?(absolutePath: string): Promise<Buffer>;
  writeFile?(absolutePath: string, content: string, encoding: "utf-8"): Promise<void>;
}
export type EditRangeFileIo = EditReplaceAllFileIo;
export type EditFileIo = EditReplaceAllFileIo;

export interface EditReplacementDeps {
  replaceAllFileIo?: EditReplaceAllFileIo;
  /** Same seam under the unified name. */
  fileIo?: EditReplaceAllFileIo;
  snapshots?: ReadSnapshots;
  resolveWorkspace?(cwd: string): Promise<WorkspaceResolution>;
  authorization?(): ExplorePlan;
  editDefinition?(cwd: string): NativeEditDefinition;
  autoTest?(request: EditAutoTestRequest): Promise<string | undefined>;
  /**
   * Canonical structured output (T6c): `true` (or a live accessor reading it) makes the
   * tool declare `EditStructuredResultSchema` and emit matching `structuredContent`;
   * absent/false keeps the host's own result shape byte for byte.
   */
  structuredToolOutputs?: boolean | (() => boolean);
}

/* Legacy normalization (prepareArguments + handler safety net) */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Maps legacy single-call shapes into unified items, in place on a shallow copy:
 * `{path,oldText,newText}` -> one text item; top-level `range`+`newText` -> one lines item with
 * `content:newText`; top-level `symbol`+`newText` -> one symbol item `part:"definition"`;
 * top-level `replace_all` -> applied to text items lacking their own flag. `files` is left for
 * the handler's explicit removal refusal. A JSON-string `edits` is parsed when possible (the
 * host's own prepareArguments did this).
 */
function normalizeEditsValue(value: unknown): unknown {
  let parsed = value;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return value;
    }
  }
  return isRecord(parsed) ? [parsed] : parsed;
}

function isPureTextItem(item: unknown): item is Record<string, unknown> {
  return (
    isRecord(item) &&
    typeof item["oldText"] === "string" &&
    typeof item["newText"] === "string" &&
    !("range" in item) &&
    !("symbol" in item) &&
    !("part" in item) &&
    !("content" in item)
  );
}

/** Whether every item is text and already agrees with (or omits) the legacy top-level flag. */
function canConsumeTopReplaceAll(edits: readonly unknown[], top: unknown): boolean {
  if (typeof top !== "boolean") return false;
  return edits.every((item) => {
    if (!isPureTextItem(item)) return false;
    const own = item["replace_all"];
    return own === undefined || own === top;
  });
}

function normalizeLegacy(input: unknown): unknown {
  if (!isRecord(input)) return input;
  const out: Record<string, unknown> = { ...input };
  const hadEdits = "edits" in out && out["edits"] !== undefined;
  if (hadEdits) out["edits"] = normalizeEditsValue(out["edits"]);
  const topReplaceAll = out["replace_all"];
  const hasTopReplaceAll = "replace_all" in out && topReplaceAll !== undefined;

  if (hadEdits) {
    if (Array.isArray(out["edits"]) && hasTopReplaceAll) {
      if (canConsumeTopReplaceAll(out["edits"], topReplaceAll)) {
        out["edits"] = (out["edits"] as unknown[]).map((item) =>
          isRecord(item) && !("replace_all" in item)
            ? { ...item, replace_all: topReplaceAll }
            : item,
        );
        delete out["replace_all"];
      }
      // Otherwise keep the top-level flag so validation refuses by name instead of dropping it.
    }
    // Legacy fields beside a caller-supplied edits stay in place for validation to refuse.
    return out;
  }

  const selectors = ["oldText", "range", "symbol"].filter((f) => f in out).length;
  if (selectors > 1) return out;
  const hasOldText = "oldText" in out;
  const hasNewTextOnly = "newText" in out && out["range"] === undefined && out["symbol"] === undefined;
  if (hasOldText || hasNewTextOnly) {
    out["edits"] = [
      {
        oldText: out["oldText"],
        newText: out["newText"],
        ...(typeof topReplaceAll === "boolean" ? { replace_all: topReplaceAll } : {}),
      },
    ];
    for (const field of ["oldText", "newText", "range", "symbol", "part", "content"]) {
      delete out[field];
    }
    if (typeof topReplaceAll === "boolean") delete out["replace_all"];
    else if (hasTopReplaceAll) {
      // Non-boolean legacy top-level flag must still reach validation, not disappear.
      out["replace_all"] = topReplaceAll;
    }
    return out;
  }
  if (out["range"] !== undefined) {
    if (!hasTopReplaceAll) {
      out["edits"] = [{ range: out["range"], content: out["newText"] }];
      for (const field of ["oldText", "newText", "range", "symbol", "part", "content"]) delete out[field];
    }
    // Any top-level replace_all beside range is left in place for an explicit refusal.
    return out;
  }
  if (out["symbol"] !== undefined) {
    if (!hasTopReplaceAll) {
      out["edits"] = [
        {
          symbol: out["symbol"],
          part: typeof out["part"] === "string" ? out["part"] : "definition",
          content: out["newText"] ?? out["content"],
        },
      ];
      for (const field of ["oldText", "newText", "range", "symbol", "part", "content"]) delete out[field];
    }
    return out;
  }
  return out;
}

function prepareEditReplacementArguments(input: unknown): unknown {
  return normalizeLegacy(input);
}

/* Validation */

type ValidatedItem =
  | { kind: "text"; index: number; oldText: string; newText: string; replaceAll: boolean }
  | { kind: "lines"; index: number; range: EditLineRange; content: string }
  | {
      kind: "symbol";
      index: number;
      symbol: string;
      part: EditSymbolPart;
      content: string;
    };

const ITEM_FIELDS = new Set(["oldText", "newText", "replace_all", "range", "content", "symbol", "part"]);
const SYMBOL_PARTS = new Set(["definition", "before", "after"]);

function validateItem(raw: unknown, index: number): ValidatedItem {
  if (!isRecord(raw)) throw new Error(editItemNotObjectMessage(index));
  for (const field of Object.keys(raw)) {
    if (!ITEM_FIELDS.has(field)) throw new Error(editItemUnknownFieldMessage(index, field));
  }
  const has = (f: string) => f in raw;
  const textFields = has("oldText") || has("newText") || has("replace_all");
  const linesFields = has("range");
  const symbolFields = has("symbol") || has("part");

  const kinds =
    (textFields ? 1 : 0) + (linesFields ? 1 : 0) + (symbolFields ? 1 : 0) + (has("content") && !linesFields && !symbolFields ? 1 : 0);
  if (kinds > 1) throw new Error(editItemMixedMessage(index));
  if (has("content") && !linesFields && !symbolFields) throw new Error(editContentAmbiguousMessage(index));

  if (symbolFields) {
    if (textFields || linesFields) throw new Error(editItemMixedMessage(index));
    const { symbol, part, content } = raw;
    if (
      typeof symbol !== "string" ||
      symbol.length === 0 ||
      typeof part !== "string" ||
      !SYMBOL_PARTS.has(part) ||
      typeof content !== "string"
    ) {
      throw new Error(editSymbolShapeMessage(index));
    }
    if (!content.isWellFormed()) throw new Error(EDIT_MALFORMED_MESSAGE_EDIT);
    const symbolPart = part as EditSymbolPart;
    return { kind: "symbol", index, symbol, part: symbolPart, content };
  }
  if (linesFields) {
    if (textFields || symbolFields) throw new Error(editItemMixedMessage(index));
    const range: unknown = raw["range"];
    const content: unknown = raw["content"];
    if (!isRecord(range) || typeof content !== "string") throw new Error(editLinesShapeMessage(index));
    for (const field of Object.keys(range)) {
      if (field !== "startLine" && field !== "endLine") throw new Error(editRangeUnknownFieldMessage(index, field));
    }
    const { startLine, endLine } = range;
    if (typeof startLine !== "number" || typeof endLine !== "number") throw new Error(editLinesShapeMessage(index));
    if (!Number.isInteger(startLine) || !Number.isInteger(endLine) || startLine < 1 || endLine < 1 || startLine > endLine) {
      throw new Error(editLinesBoundsMessage(index));
    }
    if (!content.isWellFormed()) throw new Error(EDIT_MALFORMED_MESSAGE_EDIT);
    return { kind: "lines", index, range: { startLine, endLine }, content };
  }
  // text
  const { oldText, newText, replace_all } = raw;
  if (typeof oldText !== "string" || typeof newText !== "string") throw new Error(editTextShapeMessage(index));
  if (replace_all !== undefined && typeof replace_all !== "boolean") throw new Error(editTextShapeMessage(index));
  return { kind: "text", index, oldText, newText, replaceAll: replace_all === true };
}

export const EDIT_TOP_LEVEL_REPLACE_ALL_MESSAGE =
  'edit: top-level "replace_all" is only supported when every item is a text edit and agrees with it; put "replace_all" on each text item and never beside range/symbol items; nothing was changed.';

function validateInput(input: unknown): { path: string; items: ValidatedItem[] } {
  const normalized = normalizeLegacy(input);
  if (!isRecord(normalized)) throw new Error(EDIT_PATH_REQUIRED_MESSAGE);
  if ("files" in normalized && normalized["files"] !== undefined) throw new Error(EDIT_FILES_REMOVED_MESSAGE);
  if ("replace_all" in normalized && normalized["replace_all"] !== undefined) {
    throw new Error(EDIT_TOP_LEVEL_REPLACE_ALL_MESSAGE);
  }
  for (const field of Object.keys(normalized)) {
    if (field === "path" || field === "edits") continue;
    // Legacy fields reach here only when they were NOT safely normalized (e.g. mixed legacy
    // selectors, or a legacy field beside a unified `edits`): refuse by name, never drop them.
    throw new Error(editUnknownFieldMessage(field));
  }
  const path: unknown = normalized["path"];
  if (typeof path !== "string" || path.length === 0) throw new Error(EDIT_PATH_REQUIRED_MESSAGE);
  const edits: unknown = normalized["edits"];
  if (!Array.isArray(edits) || edits.length === 0) throw new Error(EDIT_EDITS_REQUIRED_MESSAGE);
  const items = edits.map((item, index) => validateItem(item, index));
  return { path, items };
}

/* Snapshot helpers (shared with host-delegated path) */

function resolveEditPath(filePath: string, cwd: string): string {
  return resolveSnapshotPath(filePath, cwd);
}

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

async function assertSnapshotFresh(snapshots: ReadSnapshots | undefined, displayPath: string, cwd: string): Promise<void> {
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
  if (snapshots.isStale(absolutePath, current)) throw new Error(readSnapshotStaleMessage(displayPath));
}

async function refreshSnapshot(
  snapshots: ReadSnapshots | undefined,
  displayPath: string,
  cwd: string,
  finalBytes?: Uint8Array,
  generation?: number,
): Promise<void> {
  if (snapshots === undefined) return;
  const absolutePath = resolveEditPath(displayPath, cwd);
  try {
    if (finalBytes !== undefined) {
      snapshots.record(absolutePath, finalBytes, undefined, generation);
      return;
    }
    const current = await readBytesBounded(absolutePath, READ_SNAPSHOT_MAX_BYTES);
    if (current === undefined) {
      snapshots.forget(absolutePath);
      return;
    }
    snapshots.record(absolutePath, current, undefined, generation);
  } catch {
    try {
      snapshots.forget(absolutePath);
    } catch {
      // Best-effort bookkeeping only.
    }
  }
}

/* Line spans on the BOM-stripped string */

interface LineSpan {
  readonly start: number;
  readonly end: number;
  readonly terminator: string;
}

function lineSpans(content: string): LineSpan[] {
  const spans: LineSpan[] = [];
  let start = 0;
  for (let at = 0; at < content.length; at += 1) {
    if (content[at] === "\n") {
      spans.push({ start, end: at + 1, terminator: at > start && content[at - 1] === "\r" ? "\r\n" : "\n" });
      start = at + 1;
    }
  }
  if (start < content.length) spans.push({ start, end: content.length, terminator: "" });
  return spans;
}

/** Content lines: `\n` separates; one optional trailing `\n` is the final terminator, not a blank line. */
function contentLines(content: string): string[] {
  const normalized = normalizeToLF(content);
  const stripped = normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized;
  return stripped.split("\n");
}

/** Replacement text for complete selected lines ending with `lastTerminator` ("" at unterminated EOF). */
function linesReplacement(content: string, lastTerminator: string): string {
  if (content === "") return "";
  const ending = lastTerminator === "\r\n" ? "\r\n" : "\n";
  return `${contentLines(content).join(ending)}${lastTerminator}`;
}

function lineEndingAtOffset(content: string, offset: number): string {
  let lineFeed = content.indexOf("\n", offset);
  if (lineFeed === -1) lineFeed = content.lastIndexOf("\n", offset);
  if (lineFeed === -1) return content.includes("\r") ? "\r" : "\n";
  return content[lineFeed - 1] === "\r" ? "\r\n" : "\n";
}

/* Owned engine */

interface Span {
  readonly start: number;
  readonly end: number;
  readonly insertion: boolean;
  readonly editIndex: number;
  readonly replacement: string;
}
interface ItemOutcome {
  readonly details: EditItemDetails;
  readonly spans: Span[];
}

type SymbolResolver = (symbol: string) => Promise<{ range: EditLineRange; relativePath: string }>;

function assertNoOverlap(spans: readonly Span[], path: string): void {
  for (let i = 0; i < spans.length; i += 1) {
    for (let j = i + 1; j < spans.length; j += 1) {
      const a = spans[i] as Span;
      const b = spans[j] as Span;
      if (a.editIndex === b.editIndex) {
        // Occurrences of one text item never overlap each other; keep the check for safety only
        // across distinct items below, but same-item spans are disjoint by construction.
        continue;
      }
      let overlaps: boolean;
      if (a.insertion && b.insertion) {
        overlaps = a.start === b.start;
      } else if (a.insertion || b.insertion) {
        const ins = a.insertion ? a : b;
        const rep = a.insertion ? b : a;
        // Conservative boundary rule: touching a replacement boundary is an overlap.
        overlaps = ins.start >= rep.start && ins.start <= rep.end;
      } else {
        overlaps = a.start < b.end && b.start < a.end;
      }
      if (overlaps) throw new Error(editOverlapMessage(path, Math.max(a.editIndex, b.editIndex)));
    }
  }
}

async function computeItem(
  item: ValidatedItem,
  original: string,
  spans: readonly LineSpan[],
  path: string,
  resolveSymbol: SymbolResolver,
): Promise<ItemOutcome> {
  if (item.kind === "text") {
    const normalizedOriginal = normalizeToLF(original);
    const oldText = normalizeToLF(item.oldText);
    const newText = normalizeToLF(item.newText);
    if (oldText.length === 0) throw new Error(editTextEmptyMessage(path, item.index));
    if (oldText === newText) throw new Error(editTextIdenticalMessage(path, item.index));
    if (!item.oldText.isWellFormed() || !item.newText.isWellFormed()) throw new Error(EDIT_MALFORMED_MESSAGE_EDIT);
    const occurrences = findLiteralOccurrences(normalizedOriginal, oldText);
    if (occurrences.length === 0) throw new Error(editTextNotFoundMessage(path, item.index));
    if (occurrences.length > 1 && !item.replaceAll) {
      throw new Error(editTextAmbiguousMessage(path, item.index, occurrences.length));
    }
    const offsets = normalizedToOriginalOffsets(original);
    const itemSpans: Span[] = occurrences.map((at) => {
      const start = offsets[at] ?? original.length;
      const end = offsets[at + oldText.length] ?? original.length;
      const ending = lineEndingAtOffset(original, start);
      const replacement = ending === "\n" ? newText : newText.replaceAll("\n", ending);
      if (replacement === original.slice(start, end)) throw new Error(editNoChangeMessage(path, item.index));
      return { start, end, insertion: false, editIndex: item.index, replacement };
    });
    return { spans: itemSpans, details: { kind: "text", occurrences: occurrences.length } };
  }

  if (item.kind === "lines") {
    const { startLine, endLine } = item.range;
    if (endLine > spans.length) {
      throw new Error(editLinesOutOfRangeMessage(path, item.index, startLine, endLine, spans.length));
    }
    const first = spans[startLine - 1] as LineSpan;
    const last = spans[endLine - 1] as LineSpan;
    const replacement = linesReplacement(item.content, last.terminator);
    if (replacement === original.slice(first.start, last.end)) {
      throw new Error(editNoChangeMessage(path, item.index));
    }
    return {
      spans: [{ start: first.start, end: last.end, insertion: false, editIndex: item.index, replacement }],
      details: { kind: "lines", range: item.range, replacedLines: endLine - startLine + 1 },
    };
  }

  // symbol
  const resolved = await resolveSymbol(item.symbol);
  const first = spans[resolved.range.startLine - 1] as LineSpan | undefined;
  const last = spans[resolved.range.endLine - 1] as LineSpan | undefined;
  if (first === undefined || last === undefined) {
    throw new Error(
      editLinesOutOfRangeMessage(path, item.index, resolved.range.startLine, resolved.range.endLine, spans.length),
    );
  }
  const details: EditSymbolItemDetails = {
    kind: "symbol",
    symbol: item.symbol,
    part: item.part,
    relativePath: resolved.relativePath,
    range: resolved.range,
    replacedLines: resolved.range.endLine - resolved.range.startLine + 1,
  };
  if (item.part === "definition") {
    const replacement = linesReplacement(item.content, last.terminator);
    if (replacement === original.slice(first.start, last.end)) {
      throw new Error(editNoChangeMessage(path, item.index));
    }
    return {
      spans: [{ start: first.start, end: last.end, insertion: false, editIndex: item.index, replacement }],
      details,
    };
  }
  if (item.content === "") throw new Error(editSymbolBeforeAfterEmptyMessage(item.index, item.symbol, item.part));
  if (item.part === "before") {
    const ending = first.terminator === "\r\n" ? "\r\n" : "\n";
    const terminator = first.terminator === "" ? "\n" : first.terminator;
    const replacement = `${contentLines(item.content).join(ending)}${terminator}`;
    return {
      spans: [{ start: first.start, end: first.start, insertion: true, editIndex: item.index, replacement }],
      details,
    };
  }
  // after
  const ending = last.terminator === "\r\n" ? "\r\n" : "\n";
  const prefix = last.terminator === "" ? "\n" : "";
  const suffix = last.terminator === "" ? "" : ending;
  const replacement = `${prefix}${contentLines(item.content).join(ending)}${suffix}`;
  return {
    spans: [{ start: last.end, end: last.end, insertion: true, editIndex: item.index, replacement }],
    details,
  };
}

function applySpans(original: string, spans: readonly Span[]): string {
  const sorted = [...spans].sort((a, b) => b.start - a.start || b.end - a.end);
  let result = original;
  for (const span of sorted) {
    result = result.slice(0, span.start) + span.replacement + result.slice(span.end);
  }
  return result;
}

let sigxfszDepth = 0;
const ignoreSigxfsz = (): void => undefined;

/**
 * Keep a file-size-limit signal (`SIGXFSZ`) from killing the process during the temp write so the
 * write returns EFBIG, the temp file is cleaned up, and the original remains intact. Restores the
 * process's prior disposition by removing only our temporary listener.
 */
function enterSigxfszGuard(): boolean {
  try {
    if (sigxfszDepth === 0) process.on("SIGXFSZ", ignoreSigxfsz);
    sigxfszDepth += 1;
    return true;
  } catch {
    return false;
  }
}

function leaveSigxfszGuard(installed: boolean): void {
  if (!installed) return;
  sigxfszDepth = Math.max(0, sigxfszDepth - 1);
  if (sigxfszDepth === 0) {
    try {
      process.off("SIGXFSZ", ignoreSigxfsz);
    } catch {
      // Platform without SIGXFSZ support: nothing to remove.
    }
  }
}

async function writeFileAtomically(target: string, content: string): Promise<void> {
  let resolved = target;
  try {
    // Follow symlinks so the referent is replaced and the symlink itself stays in place.
    resolved = await fsRealpath(target);
  } catch {
    resolved = target;
  }
  let mode: number | undefined;
  try {
    mode = (await fsStat(resolved)).mode & 0o7777;
  } catch {
    mode = undefined;
  }
  const temporary = join(
    dirname(resolved),
    `.${basename(resolved)}.edit-${String(process.pid)}-${randomUUID()}.tmp`,
  );
  const guarded = enterSigxfszGuard();
  try {
    await fsWriteFile(temporary, content, {
      encoding: "utf-8",
      flag: "wx",
      ...(mode === undefined ? {} : { mode }),
    });
    if (mode !== undefined) await fsChmod(temporary, mode);
    await fsRename(temporary, resolved);
  } catch (error) {
    await fsUnlink(temporary).catch(() => undefined);
    throw error;
  } finally {
    leaveSigxfszGuard(guarded);
  }
}

async function executeOwned(
  path: string,
  items: readonly ValidatedItem[],
  cwd: string,
  signal: AbortSignal | undefined,
  io: EditReplaceAllFileIo | undefined,
  snapshots: ReadSnapshots | undefined,
  makeSymbolResolver: (toolCallId: string, signal: AbortSignal | undefined, ctx: unknown) => SymbolResolver,
  toolCallId: string,
  ctx: unknown,
): Promise<{ text: string; detailsList: readonly EditItemDetails[] }> {
  const absolutePath = resolveEditPath(path, cwd);
  // F15: capture the snapshot generation this edit started in, before any await;
  // a clear meanwhile advances it and the post-write snapshot record drops.
  const snapshotGeneration = typeof snapshots?.generation === "function" ? snapshots.generation() : undefined;
  const readFile = io?.readFile ?? ((file: string) => fsReadFile(file));
  const writeFile =
    io?.writeFile ?? ((file: string, content: string, _encoding: "utf-8") => writeFileAtomically(file, content));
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
        error instanceof Error && "code" in error
          ? `Error code: ${String((error as { readonly code?: unknown }).code)}`
          : String(error);
      throw new Error(`Could not edit file: ${path}. ${errorMessage}.`);
    }
    throwIfAborted();
    const rawBytes = await readFile(absolutePath);
    throwIfAborted();
    // File identity (dev/ino/size/mtime) of the bytes just read, re-verified
    // immediately before the write below (F13 TOCTOU): the in-memory mutation
    // queue coordinates only this process's edits, never an external writer
    // landing between validation and the atomic write.
    const fileIdentityOf = async (): Promise<string | undefined> => {
      try {
        const info = await fsStat(absolutePath);
        return `${String(info.dev)}:${String(info.ino)}:${String(info.size)}:${String(info.mtimeMs)}`;
      } catch {
        return undefined;
      }
    };
    const identityAtRead = await fileIdentityOf();
    if (snapshots !== undefined && snapshots.isStale(absolutePath, rawBytes)) {
      throw new Error(readSnapshotStaleMessage(path));
    }
    if (!isUtf8(rawBytes)) throw new Error(editInvalidUtf8Message(path));
    const raw = rawBytes.toString("utf-8");
    const bom = raw.startsWith("\uFEFF") ? "\uFEFF" : "";
    const original = bom === "" ? raw : raw.slice(1);
    const spans = lineSpans(original);
    const resolveSymbol = makeSymbolResolver(toolCallId, signal, ctx);
    const allSpans: Span[] = [];
    const detailsList: EditItemDetails[] = [];
    for (const item of items) {
      throwIfAborted();
      const outcome = await computeItem(item, original, spans, path, resolveSymbol);
      allSpans.push(...outcome.spans);
      detailsList.push(outcome.details);
    }
    assertNoOverlap(allSpans, path);
    const finalText = applySpans(original, allSpans);
    if (bom + finalText === raw) throw new Error(editNoChangeMessage(path, items[0]?.index ?? 0));
    throwIfAborted();
    const freshBytes = await readFile(absolutePath);
    if (!freshBytes.equals(rawBytes)) throw new Error(editChangedMessage(path));
    throwIfAborted();
    const identityNow = await fileIdentityOf();
    if (identityAtRead !== undefined && identityNow !== undefined && identityNow !== identityAtRead) {
      throw new Error(editChangedMessage(path));
    }
    throwIfAborted();
    const finalContent = bom + finalText;
    await writeFile(absolutePath, finalContent, "utf-8");
    await refreshSnapshot(snapshots, path, cwd, Buffer.from(finalContent, "utf-8"), snapshotGeneration);
    return { text: finalContent, detailsList };
  });
}

/* Success text */

function describeItem(details: EditItemDetails): string {
  if (details.kind === "text") return `replaced ${String(details.occurrences)} occurrence(s)`;
  if (details.kind === "lines") return `replaced lines ${String(details.range.startLine)}-${String(details.range.endLine)}`;
  if (details.part === "definition") {
    return `replaced symbol "${details.symbol}" lines ${String(details.range.startLine)}-${String(details.range.endLine)}`;
  }
  return `inserted ${details.part} symbol "${details.symbol}"`;
}

export function editOwnedSuccessText(path: string, items: readonly ValidatedItem[], detailsList: readonly EditItemDetails[]): string {
  if (items.length === 1) {
    const item = items[0] as ValidatedItem;
    const details = detailsList[0] as EditItemDetails;
    if (item.kind === "text") return `Successfully replaced ${String((details as EditTextItemDetails).occurrences)} occurrence(s) in ${path}.`;
    if (item.kind === "lines") return `Successfully edited lines ${String(item.range.startLine)}-${String(item.range.endLine)} in ${path}.`;
    if (item.part === "definition") {
      const d = details as EditSymbolItemDetails;
      return `Successfully edited symbol "${item.symbol}" lines ${String(d.range.startLine)}-${String(d.range.endLine)} in ${path}.`;
    }
    return `Successfully inserted ${item.part} symbol "${item.symbol}" in ${path}.`;
  }
  const parts = items.map((_item, index) => {
    const details = detailsList[index] as EditItemDetails;
    return `edits[${String(index)}] ${describeItem(details)}`;
  });
  return `Successfully edited ${path} with ${String(items.length)} edits (${parts.join("; ")}).`;
}

/** Kept names for callers/tests of the former single forms, now unified. */
export function editRangeSuccessText(path: string, startLine: number, endLine: number): string {
  return `Successfully edited lines ${String(startLine)}-${String(endLine)} in ${path}.`;
}
export function editSymbolSuccessText(path: string, symbol: string, startLine: number, endLine: number): string {
  return `Successfully edited symbol "${symbol}" lines ${String(startLine)}-${String(endLine)} in ${path}.`;
}
export function editReplaceAllSuccessText(path: string, counts: readonly number[]): string {
  const total = counts.reduce((sum, count) => sum + count, 0);
  if (counts.length === 1) return `Successfully replaced ${String(total)} occurrence(s) in ${path}.`;
  const perEdit = counts.map((count, index) => `edits[${String(index)}]: ${String(count)}`).join(", ");
  return `Successfully replaced ${String(total)} occurrence(s) in ${path} (${perEdit}).`;
}

/* changedFiles for auto-test */

function changedFilesFromSingleEdit(
  items: readonly ValidatedItem[],
  path: string,
  result: Record<string, unknown>,
): string[] {
  if (result["isError"] === true) return [];
  if (
    items.length > 0 &&
    items.every((item) => item.kind === "text" && item.oldText === item.newText)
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
  return [path];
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
    return undefined;
  }
}

type EditExecute = NonNullable<ToolDefinition<typeof EditReplacementInputSchema, EditReplacementDetails>["execute"]>;
type EditExecuteResult = Awaited<ReturnType<EditExecute>>;

function definitionFor(deps: EditReplacementDeps, ctx: unknown): NativeEditDefinition {
  const cwd = cwdOf(ctx) ?? process.cwd();
  return deps.editDefinition === undefined ? createEditToolDefinition(cwd) : deps.editDefinition(cwd);
}

function editStructuredOn(deps: EditReplacementDeps): boolean {
  try {
    const value = deps.structuredToolOutputs;
    return typeof value === "function" ? value() === true : value === true;
  } catch {
    return false;
  }
}

/** Canonical facts for an owned success, from the engine's own per-item details. */
function ownedStructuredResult(path: string, detailsList: readonly EditItemDetails[]): EditStructuredResult {
  return {
    schemaVersion: "edit-structured.v1",
    path,
    changed: true,
    source: "owned",
    edits: detailsList.map((details, i): EditStructuredOperation => {
      const base = { index: i + 1, status: "applied" as const };
      if (details.kind === "text") return { ...base, kind: "text", occurrences: details.occurrences };
      if (details.kind === "lines") return { ...base, kind: "lines", range: details.range, replacedLines: details.replacedLines };
      return {
        ...base,
        kind: "symbol",
        range: details.range,
        replacedLines: details.replacedLines,
        symbol: details.symbol,
        part: details.part,
        ...(details.relativePath === undefined ? {} : { relativePath: details.relativePath }),
      };
    }),
  };
}

/** Canonical facts for a host-delegated result; counts the host did not report stay absent. */
function delegatedStructuredResult(path: string, items: readonly ValidatedItem[], result: Record<string, unknown>): EditStructuredResult {
  const failed = result["isError"] === true;
  const details = (typeof result["details"] === "object" && result["details"] !== null ? result["details"] : {}) as Record<string, unknown>;
  return {
    schemaVersion: "edit-structured.v1",
    path,
    changed: !failed,
    source: "delegated",
    edits: failed
      ? []
      : items.map((_item, i): EditStructuredOperation => ({ index: i + 1, kind: "text", status: "applied" })),
    ...(typeof details["diff"] === "string" ? { diff: details["diff"] } : {}),
    ...(typeof details["patch"] === "string" ? { patch: details["patch"] } : {}),
    ...(typeof details["firstChangedLine"] === "number" ? { firstChangedLine: details["firstChangedLine"] } : {}),
  };
}

export function createEditReplacementTool(
  deps: EditReplacementDeps = {},
): ToolDefinition<typeof EditReplacementInputSchema, EditReplacementDetails> {
  const execute: EditExecute = async (toolCallId, params, signal, onUpdate, ctx) => {
    // F15: capture the snapshot generation this edit started in, before any await;
    // the delegated branch's post-host snapshot refresh drops if a clear intervenes.
    const snapshotGeneration = typeof deps.snapshots?.generation === "function" ? deps.snapshots.generation() : undefined;
    const cwd = cwdOf(ctx) ?? process.cwd();
    const { path, items } = validateInput(params);
    const allText = items.every((item) => item.kind === "text");
    const anyReplaceAll = items.some((item) => item.kind === "text" && item.replaceAll);
    const io = deps.fileIo ?? deps.replaceAllFileIo;

    if (allText && !anyReplaceAll) {
      await assertSnapshotFresh(deps.snapshots, path, cwd);
      const definition = definitionFor(deps, ctx);
      const hostEdits = (items as Extract<ValidatedItem, { kind: "text" }>[]).map((item) => ({
        oldText: item.oldText,
        newText: item.newText,
      }));
      const result = (await definition.execute(
        toolCallId,
        { path, edits: hostEdits } as unknown as EditToolInput,
        signal,
        onUpdate,
        ctx,
      )) as EditExecuteResult;
      if (result === undefined || result === null || typeof result !== "object") return result;
      if ((result as { isError?: unknown }).isError !== true) {
        await refreshSnapshot(deps.snapshots, path, cwd, undefined, snapshotGeneration);
      }
      const summary = await autoTestSummaryFor(
        deps,
        changedFilesFromSingleEdit(items, path, result as unknown as Record<string, unknown>),
        cwdOf(ctx),
        toolCallId,
        signal,
      );
      const finalResult =
        summary === undefined
          ? result
          : appendSummaryToResult(result as unknown as Record<string, unknown>, summary);
      if (!editStructuredOn(deps)) return finalResult as unknown as EditExecuteResult;
      return {
        ...(finalResult as unknown as Record<string, unknown>),
        structuredContent: delegatedStructuredResult(path, items, result as unknown as Record<string, unknown>),
      } as unknown as EditExecuteResult;
    }

    const symbolResolverFor = (_toolCallId: string, sig: AbortSignal | undefined, context: unknown): SymbolResolver =>
      async (symbol: string) => {
        const resolved = await resolveSymbolRange(
          { resolveWorkspace: deps.resolveWorkspace, authorization: deps.authorization },
          { toolCallId, path, symbol, signal: sig, ctx: context, toolName: "edit" },
        );
        if (resolved.status === "cancelled") throw new Error(OPERATION_ABORTED);
        if (resolved.status === "rejected") throw new Error(resolved.message);
        const matching = resolved.definitions.filter((item) => item.symbol === undefined || item.symbol === symbol);
        const distinct = [
          ...new Map(matching.map((item) => [`${String(item.startLine)}-${String(item.endLine)}`, item] as const)).values(),
        ];
        const first = distinct[0];
        if (first === undefined) {
          throw new Error(`edit: symbol "${symbol}" was not found in ${resolved.relativePath}; ${SYMBOL_RESOLUTION_NEXT_STEP}`);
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
        return { range: { startLine: first.startLine, endLine: first.endLine }, relativePath: resolved.relativePath };
      };
    const { detailsList } = await executeOwned(path, items, cwd, signal, io, deps.snapshots, symbolResolverFor, toolCallId, ctx);
    const ownedDetails = { path, changed: true, edits: detailsList } as { -readonly [K in keyof EditOwnedDetails]: EditOwnedDetails[K] };
    const counts = items.map((item, index) =>
      item.kind === "text" ? (detailsList[index] as EditTextItemDetails).occurrences : 0,
    );
    if (items.some((item) => item.kind === "text" && item.replaceAll)) {
      ownedDetails.replaceAll = true;
      ownedDetails.replacements = counts;
      ownedDetails.occurrences = counts.reduce((a, b) => a + b, 0);
    }
    if (items.length === 1) {
      const item = items[0] as ValidatedItem;
      const details = detailsList[0] as EditItemDetails;
      if (item.kind === "lines") {
        ownedDetails.range = item.range;
        ownedDetails.replacedLines = details.kind === "lines" ? details.replacedLines : 0;
      }
      if (item.kind === "symbol") {
        ownedDetails.symbol = item.symbol;
        if (details.kind === "symbol") {
          ownedDetails.range = details.range;
          ownedDetails.replacedLines = details.replacedLines;
          ownedDetails.relativePath = details.relativePath;
        }
      }
    }
    const result: Record<string, unknown> = {
      content: [{ type: "text" as const, text: editOwnedSuccessText(path, items, detailsList) }],
      details: ownedDetails,
    };
    const summary = await autoTestSummaryFor(deps, [path], cwdOf(ctx), toolCallId, signal);
    const finalOwned = (summary === undefined ? result : appendSummaryToResult(result, summary)) as Record<string, unknown>;
    if (!editStructuredOn(deps)) return finalOwned as unknown as EditExecuteResult;
    return { ...finalOwned, structuredContent: ownedStructuredResult(path, detailsList) } as unknown as EditExecuteResult;
  };

  const definition = {
    ...nativeEdit,
    description: `${nativeEdit.description} One file per call (path + edits[]); use rewrite for multi-file changes.`,
    promptSnippet: EDIT_PROMPT_SNIPPET,
    promptGuidelines: [...EDIT_PROMPT_GUIDELINES],
    prepareArguments: prepareEditReplacementArguments,
    parameters: EditReplacementInputSchema,
    execute,
  };
  // Gate-on only: declare the canonical output schema; gate-off adds no key the host lacks.
  if (typeof deps.structuredToolOutputs === "function") {
    const readDep = deps.structuredToolOutputs;
    const nativeOutputSchema = (nativeEdit as unknown as Record<string, unknown>)["outputSchema"];
    Object.defineProperty(definition, "outputSchema", {
      enumerable: true,
      configurable: true,
      get: () => (readDep() === true ? EditStructuredResultSchema : nativeOutputSchema),
    });
  } else if (deps.structuredToolOutputs === true) {
    (definition as unknown as Record<string, unknown>)["outputSchema"] = EditStructuredResultSchema;
  }
  return definition as unknown as ToolDefinition<typeof EditReplacementInputSchema, EditReplacementDetails>;
}

export function registerEditReplacementTool(
  pi: Pick<ExtensionAPI, "registerTool">,
  deps: EditReplacementDeps = {},
): { registered: boolean } {
  pi.registerTool(createEditReplacementTool(deps));
  return { registered: true };
}
