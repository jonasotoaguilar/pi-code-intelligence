/**
 * The `read` same-name replacement (A02, T8): the host's own read contract, plus `section`, `key`,
 * `symbol` and a bounded batch form.
 *
 * ADR-0012 is the permission: one extension registering a built-in's name supersedes it silently
 * and keeps `structuredContent` and `details`, while the host compares neither against the native
 * tool. This tool therefore *is* the contract: `path`, `offset` and `limit` are delegated to the
 * host's own definition — schema objects, description, prompt text, renderers, output schema and
 * error messages included — so the native half cannot drift. A call that names only `path` returns
 * exactly what the native tool returns, byte for byte, except that `features.augmentation` may append
 * one delimited annotation block to the model-facing text and leaves `details` and
 * `structuredContent` the host's own.
 *
 * The additions are selectors, a batch form and an explicit whole-file `outline`: `section` and `key` resolve through the knowledge
 * provider's public surface, `symbol` resolves through the same structural pipeline `explore` uses
 * (never a second retrieval path), and `reads` reads several items under one hard byte budget with
 * per-item results. Nothing is guessed: a selector that cannot be resolved is a reported state.
 *
 * The host inherits neither `promptSnippet` nor `promptGuidelines` from a replaced built-in, and it
 * builds the `<tools>` prompt section from `promptSnippet` alone — a tool without one is dropped
 * from that list. Both are declared here explicitly, including the host's own guideline.
 *
 * Registered only by the composition, only in `integration.mode: "replacement"`, and only after the
 * pre-registration environment gate allowed it (`lib/pi/compat/replacement-gate.ts`).
 */

import { constants as fsConstants } from "node:fs";
import { access as fsAccess, open as fsOpen, readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve as resolvePath } from "node:path";

import {
  createReadToolDefinition,
  detectSupportedImageMimeTypeFromFile,
  type ExtensionAPI,
  type ReadToolDetails,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import Type from "typebox";

import type { Evidence, EvidenceOutcome, ExtractedUnit, ExtractionState } from "../../../contracts/evidence.ts";
import type { KnowledgeProvider, StructuralProvider } from "../../../contracts/ports.ts";
import {
  ReadStructuredResultSchema,
  type ExploreItem,
  type ExploreResult,
  type ReadStructuredOperation,
  type ReadStructuredResult,
} from "../../../contracts/tools.ts";
import type { RequestContext } from "../../../contracts/workspace.ts";
import {
  annotationBlock,
  appendAnnotation,
  pathTerms,
  readCandidate,
  relatedConstraintLine,
  spanUnitLine,
  type ReadCandidate,
} from "../../intelligence/augmentation/index.ts";
import {
  fingerprintDeliveredLines,
  splitDeliveredLines,
  type DeliveredBlock,
  type DeliveredFunctions,
} from "../../context/delivered-functions.ts";
import { READ_SNAPSHOT_MAX_BYTES, type ReadSnapshots } from "../../context/read-snapshots.ts";
import {
  classifySufficiency,
  type EvidenceRecord,
  type EvidenceRegistry,
} from "../../context/evidence/registry.ts";
import { retrieveExploration } from "../../intelligence/retrieval/retrieve.ts";
import { createKnowledgeProvider } from "../../providers/knowledge/index.ts";
import type { WorkspaceResolution } from "../../workspace/identity.ts";
import { validatedToolList } from "../host/capabilities.ts";
import type { ExplorePlan } from "./explore.ts";
import {
  buildExplicitReadOutline,
  buildReadOutlineFooter,
  formatExplicitReadOutline,
  capturedBytes,
  createReadCapture,
  langForReadPath,
  READ_OUTLINE_MAX_CAPTURE_BYTES,
  readLocalFileChunks,
  teeReadChunks,
  type ReadCapture,
  type ReadOutlineSymbol,
} from "./read-outline.ts";
import { cwdOf, sessionIdsOf, type ToolSessionContext } from "./session-context.ts";

export const READ_REPLACEMENT_TOOL_NAME = "read";

/**
 * The host's own definition, read once for the parts that must not diverge: the parameter objects,
 * the description, the prompt snippet and guidelines, the renderers and the output schema.
 */
const nativeRead = createReadToolDefinition(process.cwd());

export const READ_SECTION_PARAMETER_DESCRIPTION = "Markdown heading: title or `A > B` ancestry.";

export const READ_KEY_PARAMETER_DESCRIPTION = 'JSON Pointer (`""` = whole document) or YAML/TOML key path.';

export const READ_SYMBOL_PARAMETER_DESCRIPTION = "Symbol whose definition range to return.";

export const READ_READS_PARAMETER_DESCRIPTION =
  "Same-file `reads` items (omit for whole file): range, `outline:true`, `symbol`, `key` or `section` — one nonempty form per item; forms/examples in guidelines.";

export const READ_OUTLINE_PARAMETER_DESCRIPTION =
  "List this file's symbols without reading its contents; single-file only.";

/**
 * S11: the `<tools>` section is built from `promptSnippet` alone and a replacement inherits nothing
 * from the built-in it superseded, so both fields are declared here, not inherited.
 */
export const READ_PROMPT_SNIPPET = "Read with read: `reads` (range, `outline`, `symbol`, `key` or `section` per item)";

/**
 * One short bullet naming the tool (S7); the host's own rule is restated, not dropped. The second
 * bullet carries the concrete forms (T2): the explicit outline-first workflow, a direct range, the
 * `reads` batch (several symbols or ranges of one file in one call), one selector per item, and the
 * multi-file guidance (parallel separate calls or one Codemode script; never cross-file `reads[]`).
 * This text ships only with the owned replacement, so the selector
 * forms it names exist exactly where it is declared.
 */
export const READ_PROMPT_GUIDELINES: readonly string[] = [
  "Use read instead of cat or sed.",
  "Read only missing ranges; shown lines count as read. Whole file: `read({path})`; big/unknown file: `read({path:\"big.ts\",reads:[{outline:true}]})` first; " +
    "several parts of one file: `read({path,reads:[{offset:10,limit:20},{offset:40,limit:5}]})` (max 10 items / 51200 bytes); " +
    "one form per item: `section` (heading), `key` (JSON Pointer), `symbol` (definition, needs the structural graph); repeat items for several selectors. Different files: parallel separate `read({path,...})` calls (one per file) or one Codemode script; never cross-file `reads[]`.",
];

/** Items one batch may name; more is a split call, stated instead of silently cut. */
export const READ_BATCH_MAX_ITEMS = 10;

/**
 * Bytes one batch may return: the host's own per-read bound (`DEFAULT_MAX_BYTES`, 50 KiB), applied
 * to the whole call. A single item is always returned, because that case is the plain read.
 */
export const READ_BATCH_MAX_BYTES = 51_200;

export const READ_PATH_REQUIRED_MESSAGE =
  'read: pass "path" naming the one file to read; omit "reads" to read the whole file.';

export const READ_BATCH_EMPTY_MESSAGE = 'read: "reads" is empty; omit "reads" to read the whole file, or name at least one operation.';

export function readItemEmptyMessage(index: number): string {
  return (
    `read: "reads" item ${String(index)} is empty; name one operation (offset/limit range, outline:true, symbol, key or section) — ` +
    'omit "reads" entirely to read the whole file.'
  );
}

export function readItemPathMessage(index: number): string {
  return (
    `read: "reads" item ${String(index)}: "path" is not allowed inside "reads"; one call reads one file — ` +
    "make a separate read call (or Code Mode call) per file."
  );
}

/** One field an explicit outline cannot honour beside it, refused by name before anything is read. */
export function readOutlineConflictMessage(field: string): string {
  return (
    `read: "outline" cannot be combined with "${field}"; outline lists a whole file's symbols ` +
    "without reading its contents."
  );
}

/** The outline refusals: one named sentence per state, so an explicit request never fails silently. */
export function readOutlineUnsupportedMessage(path: string): string {
  return (
    `read: outline is not supported for ${path} (unsupported-language: no registered grammar for this ` +
    "extension); use a plain read with offset/limit or search for the identifier."
  );
}

export function readOutlineOverCapMessage(path: string): string {
  return (
    `read: outline for ${path} exceeds the ${String(READ_OUTLINE_MAX_CAPTURE_BYTES)}-byte capture cap ` +
    "and was refused; use a plain read with offset/limit instead."
  );
}

export function readOutlineInvalidUtf8Message(path: string): string {
  return `read: outline for ${path} was refused: the captured bytes are not valid UTF-8.`;
}

export function readOutlineGrammarUnavailableMessage(path: string): string {
  return (
    `read: outline for ${path} was refused: grammar unavailable (grammar-unavailable: the optional parser ` +
    "grammar/backend for this extension could not be loaded); use a plain read with offset/limit or search for the identifier."
  );
}

export function readOutlineParserFailureMessage(path: string): string {
  return (
    `read: outline for ${path} was refused: parser failure (the file does not parse under its ` +
    "registered grammar)."
  );
}

export function readOutlineIncompleteMessage(path: string): string {
  return `read: outline for ${path} was refused: the file could not be captured completely.`;
}

export function readOutlineReadFailureMessage(path: string, detail: string): string {
  return `read: outline for ${path} could not be read: ${detail}`;
}

/** The fields only the single-file form takes, so a call carrying one is that form. */
const SINGLE_FILE_FIELDS = ["offset", "limit", "section", "key", "symbol"] as const;

/** The fields an explicit outline cannot be combined with, in the order a conflict is named. */
const OUTLINE_CONFLICT_FIELDS = ["offset", "limit", "section", "key", "symbol"] as const;

/**
 * The host's own rejection for a `read` without `path`, byte for byte. Its validator prints
 * `Validation failed for tool "<name>":`, one `  - <path>: <message>` per error and the received
 * arguments; the single-file form is the host's, so its refusal stays the host's too (T34).
 */
export function readMissingPathMessage(params: ReadReplacementInput): string {
  return (
    'Validation failed for tool "read":\n  - path: missing\n\nReceived arguments:\n' +
    JSON.stringify(params, null, 2)
  );
}

export function readBatchTooManyMessage(): string {
  return `read: "reads" accepts at most ${String(READ_BATCH_MAX_ITEMS)} items; split the call.`;
}

/**
 * A top-level field only the single-file form takes, refused instead of ignored when `reads` is
 * present. A silently dropped argument is a caller believing something was applied — the defect the
 * top-level `edits` loss was, and the reason `path` was refused here from the start (T38).
 */
export function readBatchFieldMessage(field: (typeof SINGLE_FILE_FIELDS)[number]): string {
  return (
    `read: top-level "${field}" cannot be combined with "reads"; put "${field}" inside a "reads" item ` +
    '(legacy top-level forms are normalized only when "reads" is absent).'
  );
}

export function readLegacyMixedMessage(detail: string): string {
  return (
    `read: ${detail}; pass exactly one operation in "reads" (range, outline, symbol, key or section).`
  );
}

/**
 * The marked notice a truncated batch ends with. It says what is true of every omitted item — it was
 * not returned — and never that it was not read: the item that crossed the budget was read and then
 * discarded, and only the items after it were never opened (T38).
 */
export function readBatchBudgetNotice(readCount: number, total: number): string {
  return (
    `[read: the batch budget of ${String(READ_BATCH_MAX_BYTES)} bytes was reached after ` +
    `${String(readCount)} of ${String(total)} items; the rest was not returned. ` +
    "Call read again for the omitted operations.]"
  );
}

/** One item's header, so a batch result cannot be read as one file's bytes. */
export function readBatchItemHeader(index: number, total: number, label: string): string {
  return `[read ${String(index)}/${String(total)}: ${label}]`;
}

/** One item that could not be read: a named line, never a failed call and never partial bytes. */
export function readBatchItemError(index: number, total: number, label: string, message: string): string {
  return `[read ${String(index)}/${String(total)}: ${label} — not read: ${message}]`;
}

/**
 * The host's own `path` property, plus the one sentence the flattened root no longer states: the
 * schema has no form guard at the root, so the property says which form requires it. Derived from
 * the host's object, so its type and every other keyword stay the host's.
 *
 * `Type.Unsafe` is what keeps the copy a *schema object* for TypeBox 1.x: its optional marker is
 * then defined non-enumerable, as it is on the host's own properties, instead of being written into
 * the serialised schema as `"~optional": true` (T34/L57).
 */
const hostPath = nativeRead.parameters.properties.path as { readonly description?: unknown };
const readPathProperty = Type.Unsafe({
  ...nativeRead.parameters.properties.path,
  description:
    `${typeof hostPath.description === "string" ? hostPath.description : ""} The one file this call reads; use \`reads\` for several operations on it, or omit \`reads\` for the whole file.`,
});

/**
 * One operation on the file `path` names. The declared item is compact on purpose — every item
 * schema repeats bytes on every request of every turn whether `reads` is used or not — and the
 * handler validates each item before anything is read.
 */
export const ReadBatchItemSchema = Type.Any();

export interface ReadBatchItem {
  /** Retired cross-file batch field: typed only so legacy direct calls reach the handler's named refusal. */
  readonly path?: string;
  readonly offset?: number;
  readonly limit?: number;
  readonly outline?: boolean;
  readonly section?: string;
  readonly key?: string;
  readonly symbol?: string;
}

const readParameters = {
  /** Required in the exposed schema; the handler re-checks for direct (unvalidated) calls. */
  path: readPathProperty,
  reads: Type.Optional(
    Type.Array(ReadBatchItemSchema, {
      minItems: 1,
      maxItems: READ_BATCH_MAX_ITEMS,
      description: READ_READS_PARAMETER_DESCRIPTION,
    }),
  ),
} as const;

/**
 * The exposed schema: required `path`, optional non-empty `reads`. Nothing is composed at the
 * root (T34, L46): Anthropic rejects a top-level `oneOf`/`allOf`/`anyOf`, the OpenAI Responses
 * API also rejects a top-level `enum`/`not`, and Gemini rejects `oneOf`, so the one-form-per-item
 * rule lives in the handler and the property descriptions. Legacy top-level forms never reach
 * this schema on the host path: `prepareArguments` normalizes them into `reads:[item]` first.
 */
const readObject = Type.Object(readParameters);

export const ReadReplacementInputSchema = Type.Unsafe<ReadReplacementInput>(readObject);

/**
 * The input as the handler sees it. `path` is required by the exposed schema; the legacy
 * top-level fields stay typed here only so direct (unvalidated) calls carrying them get the
 * handler's normalization/refusal instead of a type lie.
 */
export interface ReadReplacementInput {
  readonly path?: string;
  readonly offset?: number;
  readonly limit?: number;
  readonly section?: string;
  readonly key?: string;
  readonly symbol?: string;
  readonly outline?: boolean;
  readonly reads?: readonly ReadBatchItem[];
}

/**
 * The verified span a selector returned. It is the provider's own reference, so a reader can check
 * the bytes against the same hash and range the provider verified.
 */
export interface ReadSelectorDetails {
  readonly selector: "section" | "key";
  readonly value: string;
  readonly relativePath: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly contentHash: string;
  readonly parser: string;
  readonly extraction: ExtractionState;
  /** Markdown only: the heading ancestry, outermost first, that this span was addressed by. */
  readonly headingAncestry?: readonly string[];
  /** YAML and TOML only: the documented key path this span was addressed by. */
  readonly propertyPath?: string;
}

/**
 * What an explicit outline returned: the capped listing's own metadata and nothing else — no file
 * contents and no digest, because no body bytes were ever shown to arm a later guard.
 */
export interface ReadOutlineDetails {
  readonly selector: "outline";
  readonly path: string;
  readonly symbols: readonly ReadOutlineSymbol[];
  readonly omitted: number;
}

export type ReadReplacementDetails =
  | ReadToolDetails
  | ReadSelectorDetails
  | ReadSymbolDetails
  | ReadBatchDetails
  | ReadOutlineDetails
  | undefined;

/**
 * The verified definition one `symbol` read returned: the graph's range, the same bytes the host's
 * own read produced for it, and no claim beyond that.
 */
export interface ReadSymbolDetails {
  readonly selector: "symbol";
  readonly symbol: string;
  readonly relativePath: string;
  readonly startLine: number;
  readonly endLine: number;
}

/** One item of a batch: what it asked for and what happened to it. */
export interface ReadBatchItemDetails {
  readonly path: string;
  readonly status: "read" | "not-read" | "error";
  readonly selector?: "symbol" | "section" | "key" | "outline";
  readonly value?: string;
  readonly startLine?: number;
  readonly endLine?: number;
  readonly bytes?: number;
  readonly error?: string;
}

/** The batch result: one entry per requested item, and how many the budget left unread. */
export interface ReadBatchDetails {
  readonly items: readonly ReadBatchItemDetails[];
  readonly omitted: number;
}

/**
 * The deadline a selector read declares. The knowledge provider enforces cancellation through the
 * request signal and its own size bounds; this value exists because `RequestContext` requires one.
 */
export const READ_SELECTOR_DEADLINE_MS = 30_000;

const DEFAULT_DEFAULTS = Object.freeze({ role: "default", modelProfile: "universal" } as const);

export interface ReadReplacementDeps {
  /** Canonical workspace of the call cwd; the composition reuses its own resolver cache. */
  resolveWorkspace(cwd: string): Promise<WorkspaceResolution>;
  /** The knowledge provider factory; the shipped one by default, so there is one parser only. */
  knowledge?(): KnowledgeProvider;
  /** Role and model profile recorded on the request; configuration owns the values. */
  defaults?(): { readonly role: string; readonly modelProfile: string };
  /**
   * The composed plan for one call, exactly as `explore` and `grep` take it: the active tool set, the
   * provider ports and the role/profile, captured together. Only a `symbol` read reaches it, and a
   * denial or a plan without a structural provider is a reported state, never a guessed range. The
   * read never creates an index: `lazyIndex` is false for this path.
   */
  authorization?(): ExplorePlan;
  /**
   * Whether `features.augmentation` is on for this session (E02). Absent means off, so a composition
   * that does not wire the arm keeps the native contract byte for byte.
   */
  augmentation?(): boolean;
  /**
   * The session registry of blocks `search` delivered in full (S9–S10). The composition injects
   * the same instance it gives `search` and calls `clearAll()` on compaction/session restart;
   * absent, every plain read returns the host's bytes exactly as before.
   */
  delivered?: DeliveredFunctions;
  /**
   * The session registry of internal raw-byte read snapshots (T1). When wired, a successful
   * direct top-level plain full-file read records the exact host-streamed bytes' hash — never
   * emitted anywhere. Absent, reads behave exactly as before.
   */
  snapshots?: ReadSnapshots;
  /**
   * Whether `features.contextReuse` is on for this session (ADR-0016). Absent means off:
   * the shipped search→read elision through `delivered` is unchanged either way, and only
   * the read→read/evidence arms below wake when it reads true. Read live per call.
   */
  contextReuse?(): boolean;
  /**
   * Canonical structured output (T6c): `true` (or a live accessor reading it) makes the
   * tool declare `ReadStructuredResultSchema` and emit matching `structuredContent`;
   * absent/false keeps the host's own output schema and string structured content.
   */
  structuredToolOutputs?: boolean | (() => boolean);
  /**
   * The session evidence registry (ADR-0016 B). Wired together with `contextReuse`: a
   * gate-on plain read records its delivered window here (bounded, session-scoped), and a
   * later read may elide a whole recorded block only when it is complete, byte-current,
   * transcript-observed and in a stable freshness class. Absent, no evidence is recorded
   * or consulted. The composition clears it on compaction/session start/tree navigation.
   */
  evidence?: EvidenceRegistry;
}

type Rejected = { readonly status: "rejected"; readonly message: string };

function reject(message: string): Rejected {
  return { status: "rejected", message };
}

type SelectorRequest =
  | { readonly status: "none" }
  | Rejected
  | { readonly status: "selector"; readonly kind: "section" | "key" | "symbol"; readonly value: string };

const PAGING_FIELDS = ["offset", "limit"] as const;

/** The selectors in the order their names appear in a conflict message. */
const SELECTOR_FIELDS = ["symbol", "section", "key"] as const;

/**
 * Which read a call asks for. A selector is a different request, not a filter on a paged read, so
 * every combination that would leave the answer ambiguous is rejected here, before any read.
 */
/** The fields a selector decision reads; a batch item and a top-level call both carry them. */
type SelectorFields = {
  readonly section?: string | undefined;
  readonly key?: string | undefined;
  readonly symbol?: string | undefined;
  readonly offset?: number | undefined;
  readonly limit?: number | undefined;
};

function selectorOf(input: SelectorFields): SelectorRequest {
  const present = SELECTOR_FIELDS.filter((field) => input[field] !== undefined);
  if (present.length > 1) {
    return reject(
      `read: "${present[0] ?? ""}" and "${present[1] ?? ""}" are mutually exclusive; ` +
        "pass exactly one of them.",
    );
  }
  const kind = present[0];
  if (kind === undefined) {
    return { status: "none" };
  }
  const value = input[kind] ?? "";
  const paging = PAGING_FIELDS.filter((field) => input[field] !== undefined);
  if (paging.length > 0) {
    const names = paging.map((field) => `"${field}"`).join(" and ");
    if (kind === "symbol") {
      return reject(
        `read: "symbol" cannot be combined with ${names}; a symbol returns its verified definition ` +
          "range, and offset/limit page a plain read only.",
      );
    }
    return reject(
      `read: "${kind}" cannot be combined with ${names}; a selector returns one whole current span, ` +
        "and offset/limit page a plain read only.",
    );
  }
  return { status: "selector", kind, value };
}

interface SelectorTarget {
  readonly kind: "section" | "key";
  readonly value: string;
  readonly relativePath: string;
}

type SelectorOutcome =
  | { readonly status: "resolved"; readonly text: string; readonly details: ReadSelectorDetails }
  | Rejected
  | { readonly status: "cancelled" };

function labelOf(kind: "section" | "key", value: string): string {
  return `${kind} "${value}"`;
}

function unresolvedNote(unresolved: readonly string[]): string {
  return unresolved.length === 0 ? "" : ` (${unresolved.join(", ")})`;
}

function staleDetail(stale: readonly { readonly reason: string; readonly detail: string }[]): string {
  return stale.map((location) => `${location.reason} (${location.detail})`).join("; ");
}

/**
 * Two headings with the same ancestry path stay two units in the provider, so a duplicate is a
 * reported ambiguity with the ancestry-qualified paths that address each one. An ambiguous answer is
 * never resolved by picking a unit.
 */
function ambiguousMessage(
  target: SelectorTarget,
  items: readonly Evidence[],
): string {
  if (target.kind === "section") {
    const candidates = items.map((item) => item.refs[0]?.unit?.headingAncestry?.join(" > ") ?? target.value);
    return (
      `read: section "${target.value}" is ambiguous in ${target.relativePath}: ${items.length} headings ` +
      `share that title; address one by ancestry: ${candidates.map((candidate) => `"${candidate}"`).join(", ")}`
    );
  }
  const lines = items
    .map((item) => item.refs[0]?.startLine)
    .filter((line): line is number => line !== undefined);
  return (
    `read: key "${target.value}" is ambiguous in ${target.relativePath}: ${items.length} units report ` +
    `that path (lines ${lines.join(", ")}); the provider does not choose between duplicates`
  );
}

function notFoundMessage(target: SelectorTarget, unresolved: readonly string[]): string {
  return (
    `read: ${labelOf(target.kind, target.value)} was not found in ${target.relativePath}` +
    unresolvedNote(unresolved)
  );
}

/** Maps one provider outcome onto the tool's answer, and never returns an unverified span. */
function translate(outcome: EvidenceOutcome, target: SelectorTarget): SelectorOutcome {
  const label = labelOf(target.kind, target.value);
  switch (outcome.status) {
    case "cancelled":
      return { status: "cancelled" };
    case "unsupported":
      return reject(`read: ${label} cannot be resolved from ${target.relativePath}: ${outcome.detail}`);
    case "denied":
      return reject(
        `read: ${label} cannot be resolved from ${target.relativePath}: the path is outside the ` +
          `authorized read roots (${outcome.reason}): ${outcome.detail}`,
      );
    case "timeout":
      return reject(
        `read: ${label} could not be resolved from ${target.relativePath}: the knowledge provider ` +
          `timed out after ${outcome.deadlineMs} ms`,
      );
    case "backend-failure":
      return reject(
        `read: ${label} could not be resolved from ${target.relativePath}: the knowledge provider ` +
          `failed (${outcome.reason}): ${outcome.detail}`,
      );
    case "stale":
      return reject(
        `read: ${label} does not verify against the current bytes of ${target.relativePath}: ` +
          staleDetail(outcome.stale),
      );
    case "no-matches":
      return reject(notFoundMessage(target, outcome.value.unresolved));
    case "ok":
    case "partial":
      break;
  }

  const items = outcome.value.items;
  // A `partial` outcome carries the same limits on the outcome and inside its value; one list is
  // enough, and a reported reason must not be repeated.
  const limits = [...new Set([...outcome.value.limits, ...(outcome.status === "partial" ? outcome.limits : [])])];
  if (items.length === 0) {
    return reject(notFoundMessage(target, outcome.value.unresolved));
  }
  if (items.length > 1 || items.some((item) => item.confidence === "ambiguous")) {
    return reject(ambiguousMessage(target, items));
  }
  const item = items[0];
  if (item === undefined) {
    return reject(notFoundMessage(target, outcome.value.unresolved));
  }
  const ref = item.refs[0];
  if (ref === undefined) {
    return reject(
      `read: ${label} in ${target.relativePath} carried no source reference, so its span cannot be verified`,
    );
  }
  // A span whose first line no longer matches the scanned one degraded to exact lines: the bytes are
  // real, but they are not proof that this is still the unit that was asked for.
  const mismatch = limits.filter(
    (limit) => limit.startsWith("span-mismatch:") || limit.startsWith("json-span-mismatch:"),
  );
  if (mismatch.length > 0) {
    return reject(
      `read: ${label} in ${target.relativePath} did not verify against the current bytes ` +
        `(${mismatch.join(", ")}); the span is reported as stale, not returned as current`,
    );
  }
  const unit: ExtractedUnit | undefined = ref.unit;
  if (unit?.truncated === true) {
    const cut = limits.find((limit) => limit.startsWith("max-lines:") || limit.startsWith("max-bytes:"));
    return reject(
      `read: the ${target.kind} "${target.value}" in ${target.relativePath} is larger than the ` +
        `knowledge provider bound (${cut ?? "unknown bound"}); it is not returned as exact current ` +
        "bytes, use a plain read with offset/limit",
    );
  }
  if (item.kind !== "source" && item.kind !== "document-section" && item.kind !== "configuration") {
    return reject(
      `read: ${label} in ${target.relativePath} resolved to ${item.kind} evidence, which carries no ` +
        "source text; the span is not returned as current bytes",
    );
  }
  return {
    status: "resolved",
    text: item.text,
    details: {
      selector: target.kind,
      value: target.value,
      relativePath: target.relativePath,
      startLine: ref.startLine,
      endLine: ref.endLine,
      contentHash: ref.contentHash,
      parser: unit?.parser ?? "unknown/0",
      extraction: unit?.extraction ?? "structured",
      ...(unit?.headingAncestry === undefined ? {} : { headingAncestry: [...unit.headingAncestry] }),
      ...(unit?.propertyPath === undefined ? {} : { propertyPath: unit.propertyPath }),
    },
  };
}

interface SelectorCall {
  readonly toolCallId: string;
  /** The path as the caller wrote it, resolved against the call cwd, exactly as the native read does. */
  readonly path: string;
  readonly kind: "section" | "key";
  readonly value: string;
  readonly signal: AbortSignal | undefined;
  readonly ctx: unknown;
}

/**
 * One provider lookup for one `read` call: the workspace-relative target, the request context the
 * providers authorize against, and the abort wiring. Both halves of this tool go through it, so the
 * scope, the deadline and the one provider instance are never constructed twice in one call.
 */
interface LookupScope {
  readonly request: RequestContext;
  readonly relativePath: string;
  readonly provider: KnowledgeProvider;
  /** Removes the abort listener; a lookup never outlives its call. */
  close(): void;
}

type LookupOpen =
  | { readonly status: "open"; readonly scope: LookupScope }
  | Rejected
  | { readonly status: "cancelled" };

/** `label` names the thing being resolved, so a refusal reads as one sentence about this call. */
async function openLookup(
  deps: ReadReplacementDeps,
  call: {
    readonly toolCallId: string;
    readonly signal: AbortSignal | undefined;
    readonly ctx: unknown;
    readonly path: string;
    readonly label: string;
    readonly policyVersion: string;
  },
): Promise<LookupOpen> {
  if (call.signal?.aborted === true) {
    return { status: "cancelled" };
  }
  const cwd = cwdOf(call.ctx);
  if (cwd === undefined) {
    return reject(`read: the host did not provide a working directory, so ${call.label} cannot be resolved`);
  }
  const resolution = await deps.resolveWorkspace(cwd);
  if (resolution.status !== "resolved") {
    return reject(
      `read: the workspace of ${cwd} cannot be resolved (${resolution.reason}): ${resolution.detail}`,
    );
  }
  const workspace = resolution.workspace;
  // The path is resolved the way the native tool resolves it — against the call cwd — and then
  // expressed from the workspace root. A path that leaves the root is refused by the provider's own
  // read authorization instead of being read around it.
  const absolute = isAbsolute(call.path) ? resolvePath(call.path) : resolvePath(cwd, call.path);
  const relativePath = relative(workspace.root, absolute) || ".";
  const defaults = deps.defaults?.() ?? DEFAULT_DEFAULTS;
  const { sessionId, branchId } = sessionIdsOf(call.ctx as ToolSessionContext | undefined);
  const controller = new AbortController();
  const abort = (): void => controller.abort();
  call.signal?.addEventListener("abort", abort, { once: true });
  const request: RequestContext = {
    workspace,
    sessionId,
    branchId,
    callId: call.toolCallId,
    role: defaults.role,
    modelProfile: defaults.modelProfile,
    authorizedScope: {
      readRoots: [workspace.root],
      allowedTools: [READ_REPLACEMENT_TOOL_NAME],
      policyVersion: call.policyVersion,
    },
    deadlineMs: READ_SELECTOR_DEADLINE_MS,
    signal: controller.signal,
  };
  const provider = (deps.knowledge ?? createKnowledgeProvider)();
  return {
    status: "open",
    scope: {
      request,
      relativePath,
      provider,
      close: () => call.signal?.removeEventListener("abort", abort),
    },
  };
}

async function resolveSelector(deps: ReadReplacementDeps, call: SelectorCall): Promise<SelectorOutcome> {
  const { kind, value } = call;
  const opened = await openLookup(deps, {
    toolCallId: call.toolCallId,
    signal: call.signal,
    ctx: call.ctx,
    path: call.path,
    label: labelOf(kind, value),
    policyVersion: "read:selector",
  });
  if (opened.status === "cancelled") {
    return { status: "cancelled" };
  }
  if (opened.status === "rejected") {
    return opened;
  }
  const { scope } = opened;
  const target: SelectorTarget = { kind, value, relativePath: scope.relativePath };
  try {
    const outcome = await scope.provider.extract(
      scope.request,
      kind === "section"
        ? { relativePath: target.relativePath, selector: { section: value } }
        : { relativePath: target.relativePath, selector: { propertyPath: value } },
    );
    return translate(outcome, target);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return reject(`read: ${labelOf(kind, value)} could not be resolved from ${target.relativePath}: ${detail}`);
  } finally {
    scope.close();
  }
}

/**
 * The annotation of one selector result (E02). The unit line is built from the provider's own verified
 * span — the same bytes the tool already returned — and a `key` read may add the one constraint a
 * document carries about that key path. No second lookup of this file's bytes happens here.
 */
async function selectorAnnotation(
  deps: ReadReplacementDeps,
  call: {
    readonly toolCallId: string;
    readonly signal: AbortSignal | undefined;
    readonly ctx: unknown;
    readonly path: string;
  },
  details: ReadSelectorDetails,
): Promise<string | undefined> {
  const lines: string[] = [];
  const unit = spanUnitLine({
    relativePath: details.relativePath,
    startLine: details.startLine,
    endLine: details.endLine,
    contentHash: details.contentHash,
    unit: {
      parser: details.parser,
      ...(details.headingAncestry === undefined ? {} : { headingAncestry: details.headingAncestry }),
      ...(details.propertyPath === undefined ? {} : { propertyPath: details.propertyPath }),
    },
  });
  if (unit !== undefined) {
    lines.push(unit);
  }
  if (details.selector === "key" && details.propertyPath !== undefined) {
    // A configuration value is the case the requirement names: a document may state a rule the
    // configuration does not carry. A document read is what was returned, so it adds none.
    const constraint = await lookupConstraint(deps, call, {
      relativePath: details.relativePath,
      returnedText: details.value,
      terms: pathTerms(details.relativePath, details.propertyPath),
    });
    if (constraint !== undefined) {
      lines.push(constraint);
    }
  }
  return annotationBlock(lines);
}

/** The one document a constraint lookup may read, and the one line it may quote from it. */
interface ConstraintLookup {
  readonly relativePath: string;
  readonly returnedText: string;
  readonly terms: readonly string[];
}

/** A plain read or an annotation may consult this many discovered documents, and reads only one. */
const CONSTRAINT_CANDIDATES = 4;

/**
 * Discovery asks for documentation that names the terms of this result, and at most one document is
 * extracted from current bytes; the first documented requirement that names a term and is not
 * already in the returned bytes becomes the annotation. Everything is bounded and nothing throws:
 * the arm is additive, so a lookup that cannot answer contributes nothing.
 */
async function constraintIn(scope: LookupScope, lookup: ConstraintLookup): Promise<string | undefined> {
  if (lookup.terms.length === 0) {
    return undefined;
  }
  const discovered = await scope.provider.discover(scope.request, {
    terms: [...lookup.terms],
    kinds: ["docs"],
    maxCandidates: CONSTRAINT_CANDIDATES,
  });
  if (discovered.status !== "ok" && discovered.status !== "partial") {
    return undefined;
  }
  const candidate = discovered.value.items.find((item) => item.relativePath !== lookup.relativePath);
  if (candidate === undefined) {
    return undefined;
  }
  const outcome = await scope.provider.extract(scope.request, { relativePath: candidate.relativePath });
  if (outcome.status !== "ok" && outcome.status !== "partial") {
    return undefined;
  }
  for (const item of outcome.value.items) {
    if (item.kind !== "source" && item.kind !== "document-section") {
      continue;
    }
    const ref = item.refs[0];
    if (ref === undefined) {
      continue;
    }
    const line = relatedConstraintLine({
      document: {
        relativePath: ref.relativePath,
        contentHash: ref.contentHash,
        text: item.text,
        startLine: ref.startLine,
      },
      terms: lookup.terms,
      returnedText: lookup.returnedText,
    });
    if (line !== undefined) {
      return line;
    }
  }
  return undefined;
}

/** One lookup with its own scope, for a caller that has no open one of its own. */
async function lookupConstraint(
  deps: ReadReplacementDeps,
  call: {
    readonly toolCallId: string;
    readonly signal: AbortSignal | undefined;
    readonly ctx: unknown;
    readonly path: string;
  },
  lookup: ConstraintLookup,
): Promise<string | undefined> {
  if (lookup.terms.length === 0) {
    return undefined;
  }
  const opened = await openLookup(deps, {
    toolCallId: call.toolCallId,
    signal: call.signal,
    ctx: call.ctx,
    path: call.path,
    label: `a related constraint for ${lookup.relativePath}`,
    policyVersion: "read:augmentation",
  });
  if (opened.status !== "open") {
    return undefined;
  }
  try {
    return await constraintIn(opened.scope, lookup);
  } catch {
    return undefined;
  } finally {
    opened.scope.close();
  }
}

/* -------------------------------------------------------------------------- */
/* symbol: one verified definition range, through the `explore` pipeline        */
/* -------------------------------------------------------------------------- */

type SymbolPlanRead =
  | {
      readonly status: "authorized";
      readonly tools: readonly string[];
      readonly structural: StructuralProvider;
      readonly defaults: { readonly role: string; readonly modelProfile: string };
    }
  | { readonly status: "refused"; readonly reason: string };

/**
 * The call's plan, read once. Only a `symbol` read reaches the graph, and a plan that is denied, that
 * names no structural provider, or that cannot be read has resolved nothing: each is a stated reason
 * instead of a fabricated range.
 */
function symbolPlanOf(deps: Pick<ReadReplacementDeps, "authorization">): SymbolPlanRead {
  const decide = deps.authorization;
  if (decide === undefined) {
    return { status: "refused", reason: "no structural provider is composed" };
  }
  try {
    const plan = decide();
    if (plan.status === "denied") {
      return { status: "refused", reason: plan.denial.reason };
    }
    const tools = validatedToolList(plan.tools);
    if (tools === undefined) {
      return { status: "refused", reason: "the host did not report a usable active tool set" };
    }
    const structural = plan.providers.structural;
    if (structural === undefined) {
      return { status: "refused", reason: "no structural provider is composed" };
    }
    return { status: "authorized", tools, structural, defaults: plan.defaults };
  } catch {
    return { status: "refused", reason: "the authorization could not be resolved" };
  }
}

/** The structural provider's own report for one call, as `explore` and `grep` read it. */
function structuralReport(result: ExploreResult): { readonly status: string; readonly detail?: string } {
  return result.coverage.providers.find((entry) => entry.role === "structural") ?? { status: "skipped" };
}

/**
 * The definitions the graph reported for this path: every `symbol` item of the primary group for
 * it. A text match is never a definition, so a call the graph could not answer for resolves to
 * nothing. `read` takes the first (its shipped behaviour); `edit` refuses when the same name has
 * more than one distinct primary range, because a write must not silently take the first.
 */
function definitionsIn(result: ExploreResult, relativePath: string): ExploreItem[] {
  const primary = result.groups.find((group) => group.group === "primary");
  return primary?.items.filter((item) => item.kind === "symbol" && item.relativePath === relativePath) ?? [];
}

/** Read through a call, so an earlier check cannot narrow the signal for the later one. */
function aborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/** How a resolved symbol names its target in a result header. */
export function symbolLabel(details: ReadSymbolDetails): string {
  return `${details.relativePath}:${String(details.startLine)}-${String(details.endLine)} (symbol "${details.symbol}")`;
}

type SymbolOutcome =
  | { readonly status: "resolved"; readonly text: string; readonly details: ReadSymbolDetails }
  | Rejected
  | { readonly status: "cancelled" };

interface SymbolCall {
  readonly toolCallId: string;
  readonly path: string;
  readonly symbol: string;
  readonly signal: AbortSignal | undefined;
  readonly ctx: unknown;
}

/** The deps the shared symbol resolver needs: the workspace resolver and the call authorization. */
export interface SymbolRangeDeps {
  readonly resolveWorkspace?: ((cwd: string) => Promise<WorkspaceResolution>) | undefined;
  readonly authorization?: (() => ExplorePlan) | undefined;
}

export type SymbolRangeOutcome =
  | {
      readonly status: "resolved";
      readonly relativePath: string;
      /** Every primary definition for the path, in the graph's order; the caller picks its rule. */
      readonly definitions: readonly ExploreItem[];
    }
  | Rejected
  | { readonly status: "cancelled" };

/**
 * The next step every symbol-resolution refusal carries (T3): the file can still be inspected
 * directly with `read`, or the identifier searched with `search`. The same clause serves the
 * `edit`-prefixed mirrors of these refusals.
 */
export const SYMBOL_RESOLUTION_NEXT_STEP =
  "use `read` with offset/limit or `search` for the identifier";

/**
 * The pre-host-read half of symbol resolution, shared by `read` (`symbol`) and `edit` (`symbol`):
 * the same structural port and retrieval pipeline `explore` uses, scoped to this file, with the
 * index write off. No index is created here — a familiar tool must not pay a hidden index build —
 * and no range is invented when the graph cannot answer: the provider's own state is the one line
 * the caller gets. Refusals are prefixed with the calling tool's name (`read` by default, so its
 * shipped messages are unchanged; `edit` passes `"edit"` for its edit-prefixed mirrors).
 */
export async function resolveSymbolRange(
  deps: SymbolRangeDeps,
  call: SymbolCall & { readonly toolName?: "read" | "edit" },
): Promise<SymbolRangeOutcome> {
  const tool = call.toolName ?? "read";
  if (aborted(call.signal)) {
    return { status: "cancelled" };
  }
  const cwd = cwdOf(call.ctx);
  if (cwd === undefined) {
    return reject(
      `${tool}: the host did not provide a working directory, so symbol "${call.symbol}" cannot be resolved`,
    );
  }
  if (deps.resolveWorkspace === undefined) {
    const plan = symbolPlanOf(deps);
    if (plan.status === "refused") {
      return reject(
        `${tool}: symbol "${call.symbol}" cannot be resolved from ${call.path}: ${plan.reason}; ${SYMBOL_RESOLUTION_NEXT_STEP}`,
      );
    }
    return reject(
      `${tool}: symbol "${call.symbol}" cannot be resolved from ${call.path}: no workspace resolver is composed; ${SYMBOL_RESOLUTION_NEXT_STEP}`,
    );
  }
  const resolution = await deps.resolveWorkspace(cwd);
  if (resolution.status !== "resolved") {
    return reject(
      `${tool}: the workspace of ${cwd} cannot be resolved (${resolution.reason}): ${resolution.detail}`,
    );
  }
  const workspace = resolution.workspace;
  const absolute = isAbsolute(call.path) ? resolvePath(call.path) : resolvePath(cwd, call.path);
  const relativePath = relative(workspace.root, absolute) || ".";
  const plan = symbolPlanOf(deps);
  if (plan.status === "refused") {
    return reject(
      `${tool}: symbol "${call.symbol}" cannot be resolved from ${relativePath}: ${plan.reason}; ${SYMBOL_RESOLUTION_NEXT_STEP}`,
    );
  }
  const { sessionId, branchId } = sessionIdsOf(call.ctx as ToolSessionContext | undefined);
  const controller = new AbortController();
  const abort = (): void => controller.abort();
  call.signal?.addEventListener("abort", abort, { once: true });
  try {
    const result = await retrieveExploration(
      {
        query: call.symbol,
        ...(relativePath === "." ? {} : { scope: relativePath }),
        ctx: {
          workspace,
          sessionId,
          branchId,
          callId: call.toolCallId,
          role: plan.defaults.role,
          modelProfile: plan.defaults.modelProfile,
          authorizedScope: {
            readRoots: [workspace.root],
            allowedTools: [...plan.tools],
            policyVersion: `${tool}:symbol`,
          },
          deadlineMs: READ_SELECTOR_DEADLINE_MS,
          signal: controller.signal,
        },
      },
      // The same structural port `explore` takes, with the index write off: this path reads an
      // index that already exists or reports it missing.
      { structural: plan.structural, lazyIndex: false },
    );
    if (result.outcome === "cancelled") {
      return { status: "cancelled" };
    }
    const report = structuralReport(result);
    if (report.status === "no-matches") {
      return reject(
        `${tool}: symbol "${call.symbol}" was not found in ${relativePath}; ${SYMBOL_RESOLUTION_NEXT_STEP}`,
      );
    }
    if (report.status !== "answered") {
      const detail = report.detail === undefined ? "" : `: ${report.detail}`;
      return reject(
        `${tool}: symbol "${call.symbol}" cannot be resolved from ${relativePath}: the structural ` +
          `provider ${report.status}${detail}; ${SYMBOL_RESOLUTION_NEXT_STEP}`,
      );
    }
    const definitions = definitionsIn(result, relativePath);
    if (definitions.length === 0) {
      return reject(
        `${tool}: symbol "${call.symbol}" was not found in ${relativePath}; ${SYMBOL_RESOLUTION_NEXT_STEP}`,
      );
    }
    return { status: "resolved", relativePath, definitions };
  } catch (error) {
    if (aborted(call.signal)) {
      return { status: "cancelled" };
    }
    const detail = error instanceof Error ? error.message : String(error);
    return reject(
      `${tool}: symbol "${call.symbol}" could not be resolved from ${relativePath}: ${detail}; ${SYMBOL_RESOLUTION_NEXT_STEP}`,
    );
  } finally {
    call.signal?.removeEventListener("abort", abort);
  }
}

/**
 * One symbol read: resolve through the shared half above, then the host's own read of the range
 * the graph verified — exact current bytes, native notices. The first definition is the answer,
 * as shipped; only `edit` treats duplicates as ambiguous.
 */
async function resolveSymbol(deps: ReadReplacementDeps, call: SymbolCall): Promise<SymbolOutcome> {
  const ranged = await resolveSymbolRange(deps, call);
  if (ranged.status !== "resolved") {
    return ranged;
  }
  const definition = ranged.definitions[0] as ExploreItem;
  const cwd = cwdOf(call.ctx) ?? process.cwd();
  try {
    const native = await createReadToolDefinition(cwd).execute(
      call.toolCallId,
      { path: call.path, offset: definition.startLine, limit: definition.endLine - definition.startLine + 1 },
      call.signal,
      undefined,
      call.ctx as never,
    );
    const text = nativeText(native);
    if (text === undefined) {
      return reject(
        `read: symbol "${call.symbol}" resolved to ${ranged.relativePath}:${String(definition.startLine)}-` +
          `${String(definition.endLine)}, but the host returned no text for that range`,
      );
    }
    return {
      status: "resolved",
      text,
      details: {
        selector: "symbol",
        symbol: call.symbol,
        relativePath: ranged.relativePath,
        startLine: definition.startLine,
        endLine: definition.endLine,
      },
    };
  } catch (error) {
    if (aborted(call.signal)) {
      return { status: "cancelled" };
    }
    const detail = error instanceof Error ? error.message : String(error);
    return reject(
      `read: symbol "${call.symbol}" could not be resolved from ${ranged.relativePath}: ${detail}`,
    );
  }
}

/** The trailing notice the host appends to a cut read; never a file line, so it is kept apart. */
const HOST_READ_NOTICE_SUFFIX =
  /\n\n\[(?:Showing lines \d+-\d+ of \d+(?: \([^)]* limit\))?\. Use offset=\d+ to continue\.|\d+ more lines in file\. Use offset=\d+ to continue\.)\]$/;

/**
 * One marker line standing in for a whole block the agent already has (S10). Blocks the
 * shipped `delivered` registry holds were delivered by `search`; evidence-registry blocks
 * name their own source tool (a gate-on read delivery says so). Anything else keeps the
 * shipped `search` wording byte for byte.
 */
function deliveredBlockMarker(block: DeliveredBlock, sourceTool?: string, evidenceId?: string, blockBytes = 0, reuseGateOn = false): string {
  const name = block.symbol === undefined ? "" : `${block.symbol} `;
  const by = sourceTool === "read" ? "read" : "search";
  const base = `[lines ${String(block.startLine)}-${String(block.endLine)}: ${name}unchanged since delivered by ${by}]`;
  // T8 adaptive representation: the shipped natural marker stays for small blocks (<160B,
  // the SQZ utility floor) and whenever the contextReuse gate is off (byte parity). Gate-on
  // blocks at/above the floor append one hybrid reference per elided block header — never
  // per line, never a mandatory field/tool/chain.
  if (reuseGateOn && evidenceId !== undefined && evidenceId.length > 0 && blockBytes >= 160) {
    return `${base} [ev:${evidenceId}]`;
  }
  return base;
}

/** The contextReuse gate, fail-open: a throwing accessor reads as off (shipped behavior). */
function contextReuseOn(deps: ReadReplacementDeps): boolean {
  try {
    return deps.contextReuse?.() === true;
  } catch {
    return false;
  }
}

/** One elision candidate: a delivered block, optionally backed by an evidence entry. */
interface ElisionCandidate {
  readonly block: DeliveredBlock;
  readonly sourceTool?: string;
  readonly evidence?: EvidenceRecord;
  /** The exact line span elided in this window (the intersection for evidence candidates). */
  readonly effectiveStart?: number;
  readonly effectiveEnd?: number;
}

/** Hard byte cap for the elision freshness re-read (F13 bounded reads). */
export const ELISION_FRESHNESS_MAX_BYTES = 8 * 1024 * 1024;

/**
 * Reads, through a descriptor, only the text through `maxLine` (the furthest
 * line any elision candidate needs) and never more than
 * {@link ELISION_FRESHNESS_MAX_BYTES}. Returns `undefined` when the file is
 * not a regular file, cannot be read, or the needed lines lie past the cap —
 * in every such case freshness is unproven and the caller must not elide.
 */
async function readTextThroughLine(path: string, maxLine: number): Promise<string | undefined> {
  let handle;
  try {
    handle = await fsOpen(path, "r");
  } catch {
    return undefined;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) return undefined;
    const chunks: Buffer[] = [];
    let bytesRead = 0;
    let newlines = 0;
    while (newlines < maxLine) {
      if (bytesRead >= ELISION_FRESHNESS_MAX_BYTES) return undefined;
      const want = Math.min(64 * 1024, ELISION_FRESHNESS_MAX_BYTES - bytesRead);
      const buffer = Buffer.alloc(want);
      const { bytesRead: n } = await handle.read(buffer, 0, want, null);
      if (n === 0) break;
      bytesRead += n;
      const chunk = buffer.subarray(0, n);
      for (let i = chunk.indexOf(0x0a); i !== -1; i = chunk.indexOf(0x0a, i + 1)) newlines += 1;
      chunks.push(chunk);
    }
    const all = Buffer.concat(chunks);
    if (newlines < maxLine) return all.toString("utf8");
    let seen = 0;
    for (let i = all.indexOf(0x0a); i !== -1; i = all.indexOf(0x0a, i + 1)) {
      seen += 1;
      if (seen === maxLine) return all.subarray(0, i + 1).toString("utf8");
    }
    return all.toString("utf8");
  } catch {
    return undefined;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/**
 * The plain-read text with whole already-delivered blocks elided (S9–S10), or `undefined` when
 * nothing may be elided — in which case the caller returns the host result untouched, byte for
 * byte. A block is elided only when it lies wholly inside the window the host actually delivered
 * (never cutting a partially-seen or partially-windowed block), its delivered lines are the ones
 * in the text, and the file's current lines at that range still hash to the recorded fingerprint.
 * Any doubt — no registry, no workspace, a file that cannot be re-read, a nested script call —
 * delivers the full text.
 */
async function elidedDeliveredText(
  deps: ReadReplacementDeps,
  call: { readonly path: string; readonly offset: number | undefined; readonly ctx: unknown },
  text: string,
): Promise<string | undefined> {
  const delivered = deps.delivered;
  const reuseGateOn = contextReuseOn(deps);
  if (delivered === undefined && !(reuseGateOn && deps.evidence !== undefined)) {
    return undefined;
  }
  const parent = (call.ctx as { parentToolCallId?: unknown } | undefined)?.parentToolCallId;
  if (typeof parent === "string" && parent.length > 0) {
    return undefined;
  }
  // The host's lone-line notice for a first line over its byte bound carries no file lines.
  if (/^\[Line \d+ is /.test(text)) {
    return undefined;
  }
  const cwd = cwdOf(call.ctx);
  if (cwd === undefined) {
    return undefined;
  }
  let workspaceRoot: string;
  try {
    const resolution = await deps.resolveWorkspace(cwd);
    if (resolution.status !== "resolved") {
      return undefined;
    }
    workspaceRoot = resolution.workspace.root;
  } catch {
    return undefined;
  }
  const absolute = isAbsolute(call.path) ? resolvePath(call.path) : resolvePath(cwd, call.path);
  const relativePath = relative(workspaceRoot, absolute);
  if (relativePath.length === 0 || relativePath.startsWith("..") || isAbsolute(relativePath)) {
    return undefined;
  }
  // The shipped candidates are the search-delivered blocks (`delivered`); the gate-on
  // evidence arm adds registry entries (read-delivered windows and cross-tool records),
  // scope-matched to this call's session/branch and classified below before any elision.
  const candidates: ElisionCandidate[] = (delivered?.lookup(workspaceRoot, relativePath) ?? []).map((block) => ({ block }));
  if (reuseGateOn && deps.evidence !== undefined) {
    const { sessionId, branchId } = sessionIdsOf(call.ctx as ToolSessionContext | undefined);
    for (const entry of deps.evidence.candidates({
      workspace: workspaceRoot,
      path: relativePath,
      sessionId,
      branchId,
    })) {
      candidates.push({
        block: {
          startLine: entry.startLine,
          endLine: entry.endLine,
          fingerprint: entry.contentHash,
          ...(entry.symbol === undefined ? {} : { symbol: entry.symbol }),
          ...(entry.evidenceId === undefined ? {} : { evidenceId: entry.evidenceId }),
        },
        sourceTool: entry.sourceTool,
        evidence: entry,
      });
    }
    // A search block mirrored into both registries must elide once, through its
    // evidence-backed candidate (which carries the id and the sufficiency rule).
    const evidenceRanges = new Set(
      candidates.filter((c) => c.evidence !== undefined).map((c) => `${String(c.block.startLine)}-${String(c.block.endLine)}`),
    );
    for (let i = candidates.length - 1; i >= 0; i -= 1) {
      const c = candidates[i]!;
      if (c.evidence === undefined && evidenceRanges.has(`${String(c.block.startLine)}-${String(c.block.endLine)}`)) {
        candidates.splice(i, 1);
      }
    }
  }
  if (candidates.length === 0) {
    return undefined;
  }
  // Bounded freshness read: only the lines up to the furthest candidate are
  // needed to prove (or refute) freshness, and the byte count is capped. When
  // that bounded read cannot reach the furthest candidate line, freshness is
  // unproven and the caller falls back to delivering the host text untouched.
  const maxCandidateLine = Math.max(...candidates.map((c) => c.block.endLine));
  const currentText = await readTextThroughLine(absolute, maxCandidateLine);
  if (currentText === undefined) {
    return undefined;
  }
  const fileLines = splitDeliveredLines(currentText);
  const notice = HOST_READ_NOTICE_SUFFIX.exec(text);
  const suffix = notice === null ? "" : notice[0];
  const body = suffix.length === 0 ? text : text.slice(0, text.length - suffix.length);
  const trailingNewline = body.endsWith("\n");
  const bodyLines = splitDeliveredLines(body);
  if (bodyLines.length === 0) {
    return undefined;
  }
  const windowStart = Math.max(1, Math.floor(call.offset ?? 1));
  const windowEnd = windowStart + bodyLines.length - 1;
  const eligible: ElisionCandidate[] = [];
  for (const candidate of candidates) {
    const block = candidate.block;
    if (!(block.startLine >= 1 && block.endLine <= fileLines.length)) continue;
    // The whole recorded range is re-hashed against current file bytes first: freshness
    // is proven over the recorded range itself, never over a range cropped to fit.
    const currentHash = fingerprintDeliveredLines(fileLines.slice(block.startLine - 1, block.endLine));
    if (currentHash !== block.fingerprint) continue;
    if (candidate.evidence !== undefined) {
      // Visibility + freshness both required (ADR-0016 sufficiency over the recorded range).
      if (!classifySufficiency(candidate.evidence, currentHash).reusable) continue;
      // T8 partial overlap: elide only the exact intersection with this window and serve
      // the complement verbatim. The recorded range is never cropped to manufacture a hit;
      // its full-range hash above is what licences the intersection lines.
      const effectiveStart = Math.max(block.startLine, windowStart);
      const effectiveEnd = Math.min(block.endLine, windowEnd);
      if (effectiveStart > effectiveEnd) continue;
      const bodySlice = bodyLines.slice(effectiveStart - windowStart, effectiveEnd - windowStart + 1);
      const fileSlice = fileLines.slice(effectiveStart - 1, effectiveEnd);
      if (fingerprintDeliveredLines(bodySlice) !== fingerprintDeliveredLines(fileSlice)) continue;
      eligible.push({ ...candidate, effectiveStart, effectiveEnd });
    } else {
      // Shipped search-delivered blocks keep their whole-block rule exactly (byte parity,
      // gate off included): wholly inside the window, body lines hash-equal.
      if (!(block.startLine >= windowStart && block.endLine <= windowEnd)) continue;
      if (
        fingerprintDeliveredLines(bodyLines.slice(block.startLine - windowStart, block.endLine - windowStart + 1)) !==
        block.fingerprint
      ) continue;
      eligible.push({ ...candidate, effectiveStart: block.startLine, effectiveEnd: block.endLine });
    }
  }
  eligible.sort((a, b) => (a.effectiveStart ?? 0) - (b.effectiveStart ?? 0) || (b.effectiveEnd ?? 0) - (a.effectiveEnd ?? 0));
  if (eligible.length === 0) {
    return undefined;
  }
  const kept: ElisionCandidate[] = [];
  for (const candidate of eligible) {
    const last = kept[kept.length - 1];
    if (last !== undefined && (candidate.effectiveStart ?? 0) <= (last.effectiveEnd ?? 0)) {
      continue;
    }
    kept.push(candidate);
  }
  const output: string[] = [];
  let cursor = 0;
  for (const candidate of kept) {
    const start = candidate.effectiveStart ?? candidate.block.startLine;
    const end = candidate.effectiveEnd ?? candidate.block.endLine;
    const effectiveBlock: DeliveredBlock = { ...candidate.block, startLine: start, endLine: end };
    const blockBytes = Buffer.byteLength(fileLines.slice(start - 1, end).join("\n"), "utf8");
    const from = start - windowStart;
    const to = end - windowStart;
    output.push(
      ...bodyLines.slice(cursor, from),
      deliveredBlockMarker(effectiveBlock, candidate.sourceTool, candidate.block.evidenceId ?? candidate.evidence?.evidenceId, blockBytes, reuseGateOn),
    );
    cursor = to + 1;
  }
  output.push(...bodyLines.slice(cursor));
  const elided = `${output.join("\n")}${trailingNewline ? "\n" : ""}${suffix}`;
  return elided === text ? undefined : elided;
}

/**
 * Records one gate-on plain read's delivered window as session evidence (ADR-0016 B/C),
 * so a later read may elide that whole window — and only that window — when its bytes
 * still hash to the recorded fingerprint. The recorded range is exactly the lines the
 * host delivered (a truncation notice is not a file line, so a cropped read records
 * only its shown sub-range). Every failure — no workspace, a path outside it, a nested
 * script call — records nothing and never changes the read result (fail-open).
 */
async function recordReadEvidence(
  deps: ReadReplacementDeps,
  call: { readonly path: string; readonly offset: number | undefined; readonly ctx: unknown; readonly toolCallId?: string; readonly generation?: number },
  text: string,
): Promise<void> {
  const evidence = deps.evidence;
  if (evidence === undefined) {
    return;
  }
  try {
    const parent = (call.ctx as { parentToolCallId?: unknown } | undefined)?.parentToolCallId;
    if (typeof parent === "string" && parent.length > 0) {
      return;
    }
    if (/^\[Line \d+ is /.test(text)) {
      return;
    }
    const cwd = cwdOf(call.ctx);
    if (cwd === undefined) {
      return;
    }
    const resolution = await deps.resolveWorkspace(cwd);
    if (resolution.status !== "resolved") {
      return;
    }
    const workspaceRoot = resolution.workspace.root;
    const absolute = isAbsolute(call.path) ? resolvePath(call.path) : resolvePath(cwd, call.path);
    const relativePath = relative(workspaceRoot, absolute);
    if (relativePath.length === 0 || relativePath.startsWith("..") || isAbsolute(relativePath)) {
      return;
    }
    const notice = HOST_READ_NOTICE_SUFFIX.exec(text);
    const body = notice === null ? text : text.slice(0, text.length - notice[0].length);
    const bodyLines = splitDeliveredLines(body);
    if (bodyLines.length === 0) {
      return;
    }
    const startLine = Math.max(1, Math.floor(call.offset ?? 1));
    const { sessionId, branchId } = sessionIdsOf(call.ctx as ToolSessionContext | undefined);
    evidence.record({
      workspace: workspaceRoot,
      path: relativePath,
      startLine,
      endLine: startLine + bodyLines.length - 1,
      contentHash: fingerprintDeliveredLines(bodyLines),
      sourceTool: "read",
      ...(call.toolCallId === undefined ? {} : { toolCallId: call.toolCallId }),
      complete: true,
      freshnessClass: "verified-range",
      sessionId,
      branchId,
      // This result is being delivered to the session now; the claim is the bounded
      // ADR-0010 one (provable in a transcript), never proof the model retained it.
      observedInTranscript: true,
      ...(call.generation === undefined ? {} : { generation: call.generation }),
    });
  } catch {
    // Evidence recording is additive: a failure never changes the read result.
  }
}

/** The text of a native result, or `undefined` when it is not exactly one text block. */
function nativeText(result: { readonly content?: unknown }): string | undefined {
  const content = result.content;
  if (!Array.isArray(content) || content.length !== 1) {
    return undefined;
  }
  const block = content[0] as { type?: unknown; text?: unknown };
  return block.type === "text" && typeof block.text === "string" ? block.text : undefined;
}

/**
 * The annotation of one plain read (E02), or `undefined` when there is nothing verified to say.
 *
 * A read that begins exactly at a Markdown heading or at a configuration key is resolved through the
 * provider once; its verified span is what the block states. Anything else — a range that starts
 * inside a unit, a JSON value, a code file — carries no unit claim, and a code file may instead
 * contribute at most one documented constraint the returned bytes do not carry.
 */
async function plainReadAnnotation(
  deps: ReadReplacementDeps,
  call: {
    readonly toolCallId: string;
    readonly path: string;
    /** The 1-based line the returned bytes begin at; a unit claim only holds when it starts there. */
    readonly offset: number | undefined;
    readonly signal: AbortSignal | undefined;
    readonly ctx: unknown;
    readonly text: string;
  },
): Promise<string | undefined> {
  const startLine = Math.max(1, Math.floor(call.offset ?? 1));
  const candidate: ReadCandidate | undefined = readCandidate(call.text);
  const opened = await openLookup(deps, {
    toolCallId: call.toolCallId,
    signal: call.signal,
    ctx: call.ctx,
    path: call.path,
    label: `the range of ${call.path}`,
    policyVersion: "read:augmentation",
  });
  if (opened.status !== "open") {
    return undefined;
  }
  const { scope } = opened;
  try {
    if (candidate === undefined) {
      const constraint = await constraintIn(scope, {
        relativePath: scope.relativePath,
        returnedText: call.text,
        terms: pathTerms(scope.relativePath),
      });
      return constraint === undefined ? undefined : annotationBlock([constraint]);
    }
    const outcome = await scope.provider.extract(scope.request, {
      relativePath: scope.relativePath,
      selector: candidate.selector,
    });
    if (outcome.status !== "ok" && outcome.status !== "partial") {
      // A code or binary shape, a stale file or an oversized one: the arm says nothing about it.
      return undefined;
    }
    const item = outcome.value.items.length === 1 ? outcome.value.items[0] : undefined;
    const ref = item?.refs[0];
    const unit = ref?.unit;
    const verified =
      item !== undefined &&
      item.confidence === "verified" &&
      ref !== undefined &&
      unit !== undefined &&
      unit.extraction === "structured" &&
      unit.truncated === false &&
      ref.startLine === startLine;
    if (!verified || unit === undefined || ref === undefined) {
      return undefined;
    }
    return annotationBlock([
      spanUnitLine({
        relativePath: ref.relativePath,
        startLine: ref.startLine,
        endLine: ref.endLine,
        contentHash: ref.contentHash,
        unit,
      }) ?? "",
    ]);
  } catch {
    return undefined;
  } finally {
    scope.close();
  }
}

/** The verified range a selector's details carries, when it carries one. */
function rangeOf(details: ReadReplacementDetails): { readonly startLine?: number; readonly endLine?: number } {
  const value = details as { readonly startLine?: unknown; readonly endLine?: unknown } | undefined;
  return {
    ...(typeof value?.startLine === "number" ? { startLine: value.startLine } : {}),
    ...(typeof value?.endLine === "number" ? { endLine: value.endLine } : {}),
  };
}

/** A `reads` item that is not an operation object: the compact item schema admits it, so the handler names it. */
function readBatchItemShapeMessage(index: number): string {
  return `read: "reads" item ${String(index)} must be an object naming one operation.`;
}

/** A field of an item that is present with the wrong type. */
function readBatchItemFieldMessage(index: number, field: string, expected: string): string {
  return `read: "reads" item ${String(index)}: "${field}" must be ${expected}.`;
}

const READ_ITEM_FIELDS = new Set(["offset", "limit", "outline", "section", "key", "symbol"]);
const LEGACY_READ_FIELDS = ["offset", "limit", "section", "key", "symbol", "outline"] as const;

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Legacy normalization, shared by `prepareArguments` and the handler's direct-call fallback:
 * a top-level `{path,offset,limit}` / `{outline}` / one selector becomes `reads:[one item]`, and
 * `outline:false` alone drops away (the whole-file read). Shapes normalization cannot honour —
 * several selectors, a selector with paging, `outline:true` beside a selector, or any legacy
 * field beside an explicit `reads` — are returned untouched so the handler refuses them by name
 * instead of a silently dropped argument being believed applied. Pure `{path}` is unchanged.
 */
export function normalizeLegacyReadArguments(input: unknown): unknown {
  if (!isRecordValue(input)) return input;
  if (input["reads"] !== undefined) return input;
  const present = LEGACY_READ_FIELDS.filter((field) => input[field] !== undefined);
  if (present.length === 0) return input;
  const selectors = SELECTOR_FIELDS.filter((field) => input[field] !== undefined);
  const paging = PAGING_FIELDS.filter((field) => input[field] !== undefined);
  const outline = input["outline"];
  if (outline === true && selectors.length > 0) return input;
  if (selectors.length > 1) return input;
  if (selectors.length === 1 && paging.length > 0) return input;
  let item: Record<string, unknown>;
  if (selectors.length === 1) {
    const field = selectors[0] as string;
    item = { [field]: input[field] };
  } else if (outline === true) {
    item = {
      ...(paging.includes("offset") ? { offset: input["offset"] } : {}),
      ...(paging.includes("limit") ? { limit: input["limit"] } : {}),
      outline: true,
    };
  } else if (paging.length > 0) {
    item = {
      ...(paging.includes("offset") ? { offset: input["offset"] } : {}),
      ...(paging.includes("limit") ? { limit: input["limit"] } : {}),
    };
  } else {
    // Only `outline:false` was present: it never changed the read.
    const out: Record<string, unknown> = { ...input };
    delete out["outline"];
    return out;
  }
  const out: Record<string, unknown> = { ...input };
  for (const field of LEGACY_READ_FIELDS) delete out[field];
  out["reads"] = [item];
  return out;
}

/** The host calls this before schema validation, so legacy forms validate as the canonical `reads` form. */
export function prepareReadReplacementArguments(input: unknown): unknown {
  return normalizeLegacyReadArguments(input);
}

/**
 * Validates every `reads` item before anything is read: a per-item `path` (the retired cross-file
 * batch), unknown or wrongly-typed fields, mixed selector/paging/outline forms and empty items
 * are whole-call refusals by name. Runtime failures (a missing file, an unresolved selector)
 * stay per-item outcomes in a multi-operation call.
 */
function validateReadBatchItems(batch: readonly unknown[]): void {
  for (const [position, item] of batch.entries()) {
    const index = position + 1;
    if (!isRecordValue(item)) {
      throw new Error(readBatchItemShapeMessage(index));
    }
    const record = item;
    if ("path" in record && record["path"] !== undefined) {
      throw new Error(readItemPathMessage(index));
    }
    for (const field of Object.keys(record)) {
      if (field !== "path" && !READ_ITEM_FIELDS.has(field)) {
        throw new Error(
          `read: "reads" item ${String(index)}: unknown field "${field}"; an item is a range {offset?,limit?,outline?}, {symbol}, {key} or {section}.`,
        );
      }
    }
    const fields: readonly (readonly [string, "number" | "string" | "non-empty string" | "boolean"])[] = [
      ["offset", "number"],
      ["limit", "number"],
      ["section", "non-empty string"],
      ["key", "string"],
      ["symbol", "non-empty string"],
      ["outline", "boolean"],
    ];
    for (const [field, expected] of fields) {
      const value = record[field];
      if (value === undefined) continue;
      const valid =
        expected === "number"
          ? typeof value === "number"
          : expected === "boolean"
            ? typeof value === "boolean"
            : expected === "string"
              ? typeof value === "string"
              : typeof value === "string" && value.length > 0;
      if (!valid) throw new Error(readBatchItemFieldMessage(index, field, `a ${expected}`));
    }
    const selector = selectorOf(record as SelectorFields);
    if (selector.status === "rejected") throw new Error(selector.message);
    if (record["outline"] !== undefined && selector.status === "selector") {
      throw new Error(
        `read: "reads" item ${String(index)}: "outline" cannot be combined with "${selector.kind}"; ` +
          "an outline item is a range {offset?,limit?,outline:true} with no selector.",
      );
    }
    if (selector.status === "none") {
      const hasRange = record["offset"] !== undefined || record["limit"] !== undefined;
      if (!hasRange && record["outline"] !== true) throw new Error(readItemEmptyMessage(index));
    }
  }
}

/** The host's own execute signature, so nothing here re-states its callback or result types. */
type ReadExecute = NonNullable<
  ToolDefinition<typeof ReadReplacementInputSchema, ReadReplacementDetails>["execute"]
>;
type ReadExecuteResult = Awaited<ReturnType<ReadExecute>>;

/** One finished read: model-visible text, its target label and its structured details. */
interface ReadOutcome {
  /** What the model sees for this item, without a batch header. */
  readonly text: string;
  /** How this item's target reads in a header, for example `src/a.ts:5-7 (symbol "x")`. */
  readonly label: string;
  readonly details: ReadReplacementDetails;
  /** The host's own result object, for a plain read that nothing was added to. */
  readonly native?: ReadExecuteResult;
  readonly structuredContent: ReadExecuteResult["structuredContent"];
}

function structuredOutputsOn(deps: ReadReplacementDeps): boolean {
  try {
    const value = deps.structuredToolOutputs;
    return typeof value === "function" ? value() === true : value === true;
  } catch {
    return false;
  }
}

/** Delivered line count of a host text payload, excluding its trailing paging notice. */
function deliveredLineCount(text: string): number {
  const body = text.replace(HOST_READ_NOTICE_SUFFIX, "");
  if (body === "") return 0;
  const count = body.split("\n").length;
  return body.endsWith("\n") ? count - 1 : count;
}

function outlineSymbolsOf(details: ReadReplacementDetails): ReadStructuredOperation["symbols"] {
  const symbols = (details as ReadOutlineDetails | undefined)?.symbols;
  if (!Array.isArray(symbols)) return undefined;
  return symbols.map((s) => ({ kind: s.kind, name: s.name, signature: s.signature ?? "", startLine: s.startLine, endLine: s.endLine }));
}

/** The canonical operation for one finished read item; ranges only where a producer located them. */
function readStructuredOperation(
  index: number,
  params: ReadBatchItem & { readonly path: string },
  outcome: ReadOutcome,
): ReadStructuredOperation {
  const selector = selectorOf(params);
  const kind: ReadStructuredOperation["kind"] =
    params.outline === true && selector.status === "none"
      ? "outline"
      : selector.status === "selector"
        ? selector.kind
        : params.offset !== undefined || params.limit !== undefined
          ? "range"
          : "file";
  // The host's own structured text is exact; a nested (Code Mode) native call can deliver
  // an empty structured string for a ranged read while its text block is intact, so the
  // operation's own delivered text is the fallback — never an invented payload.
  const text =
    typeof outcome.structuredContent === "string" && outcome.structuredContent !== ""
      ? outcome.structuredContent
      : outcome.text !== ""
        ? outcome.text
        : typeof outcome.structuredContent === "string"
          ? outcome.structuredContent
          : undefined;
  const range = rangeOf(outcome.details);
  const truncation = (outcome.details as ReadToolDetails | undefined)?.truncation;
  let startLine = range.startLine;
  let endLine = range.endLine;
  if (startLine === undefined && (kind === "file" || kind === "range") && text !== undefined) {
    const requested = params.offset;
    const start = typeof requested === "number" && Number.isFinite(requested) && requested >= 1 ? Math.floor(requested) : 1;
    const count =
      truncation?.truncated === true && typeof truncation.outputLines === "number"
        ? truncation.outputLines
        : deliveredLineCount(text);
    if (count > 0) {
      startLine = start;
      endLine = start + count - 1;
    }
  }
  const symbols = kind === "outline" ? outlineSymbolsOf(outcome.details) : undefined;
  return {
    index,
    kind,
    ...(selector.status === "selector" ? { selector: selector.kind, value: selector.value } : {}),
    status: "read",
    ...(text === undefined ? {} : { text }),
    ...(startLine === undefined ? {} : { startLine }),
    ...(endLine === undefined ? {} : { endLine }),
    ...(symbols === undefined ? {} : { symbols }),
    ...(truncation?.truncated === true ? { truncated: true } : {}),
  };
}

/** The canonical operation for an item that was not read or errored, with no fabricated text/range. */
function failedReadOperation(
  index: number,
  item: ReadBatchItem,
  status: "not-read" | "error",
  error?: string,
): ReadStructuredOperation {
  const selector = selectorOf(item);
  return {
    index,
    kind:
      item.outline === true && selector.status === "none"
        ? "outline"
        : selector.status === "selector"
          ? selector.kind
          : item.offset !== undefined || item.limit !== undefined
            ? "range"
            : "file",
    ...(selector.status === "selector" ? { selector: selector.kind, value: selector.value } : {}),
    status,
    ...(error === undefined ? {} : { error }),
  };
}

function readStructuredResult(path: string, operations: readonly ReadStructuredOperation[], omitted: number): ReadStructuredResult {
  return { schemaVersion: "read-structured.v1", path, operations: [...operations], omitted };
}

/**
 * The replacement. Everything the host defines is inherited from its own definition; only the
 * parameter set (three selectors and the batch form) and the execution differ, and the native
 * execution is what answers a call that names a path and nothing else.
 */
export function createReadReplacementTool(
  deps: ReadReplacementDeps,
): ToolDefinition<typeof ReadReplacementInputSchema, ReadReplacementDetails> {
  /**
   * The explicit outline: one bounded capture of the current bytes (the host-stream chunk
   * semantics, stopped as soon as the capture cap is crossed), decoded and parsed once, and a
   * capped body-free listing returned. No second disk read, no temp copy, and no read snapshot:
   * an outline shows no body bytes, so it must not arm or refresh the snapshot guard. Every state
   * that cannot produce an exact listing is a named refusal.
   */
  async function captureExplicitOutline(
    path: string,
    signal: AbortSignal | undefined,
    ctx: Parameters<ReadExecute>[4],
  ): Promise<{ readonly text: string; readonly symbols: readonly ReadOutlineSymbol[]; readonly omitted: number }> {
    if (aborted(signal)) {
      throw new Error("Operation aborted");
    }
    if (langForReadPath(path) === undefined) {
      throw new Error(readOutlineUnsupportedMessage(path));
    }
    const cwd = cwdOf(ctx) ?? process.cwd();
    const absolute = isAbsolute(path) ? resolvePath(path) : resolvePath(cwd, path);
    const capture = createReadCapture();
    let sawAbort = false;
    try {
      for await (const _chunk of teeReadChunks(capture, readLocalFileChunks(absolute))) {
        if (aborted(signal)) {
          sawAbort = true;
          break;
        }
        if (capture.overCap) {
          break;
        }
      }
    } catch (error) {
      if (aborted(signal)) {
        throw new Error("Operation aborted");
      }
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(readOutlineReadFailureMessage(path, detail));
    }
    if (sawAbort || aborted(signal)) {
      throw new Error("Operation aborted");
    }
    if (capture.overCap) {
      throw new Error(readOutlineOverCapMessage(path));
    }
    const built = await buildExplicitReadOutline(
      {
        path,
        bytes: capturedBytes(capture),
        complete: capture.complete,
      },
      { signal },
    );
    switch (built.status) {
      case "ok":
        return { text: built.text, symbols: built.symbols, omitted: built.omitted };
      case "unsupported-language":
        throw new Error(readOutlineUnsupportedMessage(path));
      case "over-cap":
        throw new Error(readOutlineOverCapMessage(path));
      case "invalid-utf8":
        throw new Error(readOutlineInvalidUtf8Message(path));
      case "parser-failure":
        throw new Error(readOutlineParserFailureMessage(path));
      case "grammar-unavailable":
        throw new Error(readOutlineGrammarUnavailableMessage(path));
      case "incomplete":
        throw new Error(readOutlineIncompleteMessage(path));
    }
  }

  /** The explicit whole-file outline as a tool result; see {@link captureExplicitOutline}. */
  async function readExplicitOutline(
    path: string,
    signal: AbortSignal | undefined,
    ctx: Parameters<ReadExecute>[4],
  ): Promise<ReadExecuteResult> {
    const built = await captureExplicitOutline(path, signal, ctx);
    return {
      content: [{ type: "text" as const, text: built.text }],
      details: { selector: "outline", path, symbols: built.symbols, omitted: built.omitted },
      structuredContent: built.text,
    };
  }

  /** One item, whichever form it asks for; the caller decides how it is framed. */
  async function readOne(
    toolCallId: string,
    params: ReadBatchItem & { readonly path: string },
    signal: AbortSignal | undefined,
    onUpdate: Parameters<ReadExecute>[3],
    ctx: Parameters<ReadExecute>[4],
    /** Annotation/elision/evidence stay active for every single-file operation (S13). */
    annotate: boolean,
  ): Promise<ReadOutcome> {
    // F15: capture the generations this read started in, before any await below;
    // a clear meanwhile advances them and the snapshot/evidence writes drop.
    const snapshotGeneration = typeof deps.snapshots?.generation === "function" ? deps.snapshots.generation() : undefined;
    const evidenceGeneration = typeof deps.evidence?.generation === "function" ? deps.evidence.generation() : undefined;
    const selector = selectorOf(params);
    if (selector.status === "rejected") {
      throw new Error(selector.message);
    }
    if (selector.status === "none" && params.outline === true) {
      const outline = await captureExplicitOutline(params.path, signal, ctx);
      const details: ReadOutlineDetails = {
        selector: "outline",
        path: params.path,
        symbols: outline.symbols,
        omitted: outline.omitted,
      };
      if (params.offset === undefined && params.limit === undefined) {
        return {
          text: outline.text,
          label: `${params.path} (outline)`,
          details,
          structuredContent: outline.text,
        };
      }
      // Range + outline: only the symbol entries whose definition span intersects the native
      // range window — `offset` is the 1-based start line (default 1) and `limit` a line COUNT
      // (offset 10, limit 50 covers lines 10..59). No source text is returned for an outline item.
      const start = Math.max(1, Math.floor(params.offset ?? 1));
      const end = params.limit === undefined ? Number.POSITIVE_INFINITY : start + Math.max(0, Math.floor(params.limit)) - 1;
      const inWindow = outline.symbols.filter((s) => s.startLine <= end && s.endLine >= start);
      const formatted = formatExplicitReadOutline(params.path, inWindow);
      return {
        text: formatted.text,
        label: `${params.path} (outline ${String(start)}-${end === Number.POSITIVE_INFINITY ? "end" : String(end)})`,
        details: { ...details, symbols: formatted.symbols, omitted: formatted.omitted },
        structuredContent: formatted.text,
      };
    }
    if (selector.status === "none") {
      const cwd = cwdOf(ctx) ?? process.cwd();
      // T1/T2: a plain direct full-file read of a file with a registered grammar runs the host definition with
      // a tee over its own stream, capturing the exact bytes it shows and counts — never a second
      // read of disk. Every other shape (paged, batch item, nested codemode call, unsupported
      // extension) takes the host definition exactly as before. `annotate` marks the direct
      // single-file form; a batch item passes false.
      const parentMarker = (ctx as { parentToolCallId?: unknown } | undefined)?.parentToolCallId;
      const nested = typeof parentMarker === "string" && parentMarker.length > 0;
      const outlineEligible =
        annotate === true &&
        !nested &&
        params.offset === undefined &&
        params.limit === undefined &&
        langForReadPath(params.path) !== undefined;
      // T1 snapshots: a successful direct plain full-file read (any extension) tees the same
      // host stream into a snapshot capture. The cap is raised only for that capture — the
      // outline footer still refuses bytes past its own 1 MiB cap inside buildReadOutlineFooter,
      // so its shipped contract and output bytes are unchanged. Batch items (annotate false),
      // paged reads and nested codemode calls never capture for a snapshot.
      const snapshotEligible =
        deps.snapshots !== undefined &&
        annotate === true &&
        !nested &&
        params.offset === undefined &&
        params.limit === undefined;
      let capture: ReadCapture | undefined;
      let definition;
      if (outlineEligible || snapshotEligible) {
        capture = createReadCapture(
          snapshotEligible ? READ_SNAPSHOT_MAX_BYTES : READ_OUTLINE_MAX_CAPTURE_BYTES,
        );
        const tee = capture;
        definition = createReadToolDefinition(cwd, {
          operations: {
            // The host's own local fallbacks, stated so unusual reads (images, a non-streamable
            // range) keep the native semantics while the stream path is teed.
            access: (path) => fsAccess(path, fsConstants.R_OK),
            readFile: (path) => readFile(path),
            detectImageMimeType: detectSupportedImageMimeTypeFromFile,
            createReadStream: (path) => teeReadChunks(tee, readLocalFileChunks(path)),
          },
        });
      } else {
        definition = createReadToolDefinition(cwd);
      }
      const native = await definition.execute(
        toolCallId,
        {
          path: params.path,
          ...(params.offset === undefined ? {} : { offset: params.offset }),
          ...(params.limit === undefined ? {} : { limit: params.limit }),
        },
        signal,
        onUpdate,
        ctx,
      );
      const text = nativeText(native);
      const label = params.path;
      const details = (native as { details?: ReadReplacementDetails }).details;
      const untouched = {
        text: text ?? "",
        label,
        details,
        native,
        structuredContent: native.structuredContent,
      };
      // Not exactly one text block — an image, or a result this arm has nothing to say about.
      if (text === undefined) {
        return untouched;
      }
      // T1: record the internal snapshot from the exact bytes the host just streamed (never a
      // re-read, never the displayed/truncated text). Only a successful, complete capture of a
      // snapshot-eligible read records; an over-cap capture forgets any prior snapshot. The
      // hash never leaves this registry — output, details and structuredContent stay native.
      if (snapshotEligible && capture !== undefined && deps.snapshots !== undefined) {
        const failed = (native as { isError?: unknown }).isError === true;
        if (!failed) {
          if (capture.complete && !capture.overCap) {
            try {
              deps.snapshots.record(params.path, capturedBytes(capture), cwd, snapshotGeneration);
            } catch {
              // A snapshot failure never changes the read result.
            }
          } else if (capture.overCap) {
            try {
              deps.snapshots.forget(params.path, cwd);
            } catch {
              // As above: observing a snapshot must not cost the read.
            }
          }
        }
      }
      // T1: the continuation map, computed from the bytes the host just streamed (never a re-read)
      // and only when the host itself truncated this plain full read. It is held apart from the
      // text below and appended after the host's notice — and after any delivered-block elision,
      // whose line accounting reads the host text — while `details` and `structuredContent` stay
      // the host's own. No truncation, an incomplete or over-cap capture, undecodable bytes or a
      // failed parse all leave the result byte-for-byte native.
      let outlineFooter: string | undefined;
      if (outlineEligible && capture !== undefined && capture.complete && !capture.overCap) {
        const truncation = (details as ReadToolDetails | undefined)?.truncation;
        if (truncation?.truncated === true) {
          let nextOffset = truncation.outputLines + 1;
          for (const match of text.matchAll(/Use offset=(\d+) to continue\./g)) {
            const parsed = Number(match[1]);
            if (Number.isInteger(parsed) && parsed >= 1) {
              nextOffset = parsed;
            }
          }
          try {
            outlineFooter = await buildReadOutlineFooter({
              path: params.path,
              bytes: capturedBytes(capture),
              complete: capture.complete,
              shownLines: truncation.outputLines,
              nextOffset,
            });
          } catch {
            outlineFooter = undefined;
          }
        }
      }
      // S9–S10 reuse applies to a direct single-file read only (`annotate` marks that form; a
      // batch item answers `false` and keeps its current behaviour). When nothing may be elided
      // the text below is the host's own, so the result stays byte-identical to a native read.
      const elided =
        annotate === true
          ? await elidedDeliveredText(deps, { path: params.path, offset: params.offset, ctx }, text)
          : undefined;
      // ADR-0016 C (gate on only): record this read's delivered window as evidence for a
      // later read-to-read whole-block reuse. Recorded after elision is computed, from
      // the host's own text, so this call never elides against itself. Gate off (or no
      // registry wired) records nothing and every byte above stays as shipped.
      if (
        annotate === true &&
        contextReuseOn(deps) &&
        deps.evidence !== undefined &&
        (native as { isError?: unknown }).isError !== true
      ) {
        await recordReadEvidence(deps, { path: params.path, offset: params.offset, ctx, toolCallId, generation: evidenceGeneration }, text);
      }
      const visibleText = elided ?? text;
      const composedText = outlineFooter === undefined ? visibleText : `${visibleText}\n\n${outlineFooter}`;
      if (!annotate || deps.augmentation?.() !== true) {
        if (elided === undefined && outlineFooter === undefined) {
          return untouched;
        }
        return {
          text: composedText,
          label,
          details,
          native: { ...native, content: [{ type: "text" as const, text: composedText }] },
          structuredContent: native.structuredContent,
        };
      }
      const annotation = await plainReadAnnotation(deps, {
        toolCallId,
        path: params.path,
        offset: params.offset,
        signal,
        ctx,
        text,
      });
      if (annotation === undefined) {
        if (elided === undefined && outlineFooter === undefined) {
          return untouched;
        }
        return {
          text: composedText,
          label,
          details,
          native: { ...native, content: [{ type: "text" as const, text: composedText }] },
          structuredContent: native.structuredContent,
        };
      }
      // The model-facing text gains one block; `structuredContent` and `details` stay native, so a
      // programmatic caller sees exactly the bytes it saw before this arm existed. The outline
      // footer sits with the host bytes it continues; the annotation block stays at the tail.
      const annotated = appendAnnotation(composedText, annotation);
      return {
        text: annotated,
        label,
        details,
        native: { ...native, content: [{ type: "text" as const, text: annotated }] },
        structuredContent: native.structuredContent,
      };
    }
    if (selector.kind === "symbol") {
      const outcome = await resolveSymbol(deps, {
        toolCallId,
        path: params.path,
        symbol: selector.value,
        signal,
        ctx,
      });
      if (outcome.status === "cancelled") {
        // The host's own cancellation outcome for `read`, byte for byte.
        throw new Error("Operation aborted");
      }
      if (outcome.status === "rejected") {
        throw new Error(outcome.message);
      }
      return {
        text: outcome.text,
        label: symbolLabel(outcome.details),
        details: outcome.details,
        // The range's bytes are the verified answer; the header is model-facing only.
        structuredContent: outcome.text,
      };
    }
    const outcome = await resolveSelector(deps, {
      toolCallId,
      path: params.path,
      kind: selector.kind,
      value: selector.value,
      signal,
      ctx,
    });
    if (outcome.status === "cancelled") {
      throw new Error("Operation aborted");
    }
    if (outcome.status === "rejected") {
      throw new Error(outcome.message);
    }
    const annotation =
      annotate && deps.augmentation?.() === true
        ? await selectorAnnotation(deps, { toolCallId, signal, ctx, path: params.path }, outcome.details)
        : undefined;
    return {
      text: appendAnnotation(outcome.text, annotation),
      label: `${params.path} (${outcome.details.selector} "${selector.value}")`,
      details: outcome.details,
      // The native read's structured content is its text; a selector keeps that shape, and the
      // annotation is model-facing addition only, so the verified bytes stay exactly as verified.
      structuredContent: outcome.text,
    };
  }

  /** One operation of a multi-operation call: a framed block, its size, and its `details` entry. */
  async function readItem(
    toolCallId: string,
    path: string,
    item: ReadBatchItem,
    index: number,
    total: number,
    signal: AbortSignal | undefined,
    onUpdate: Parameters<ReadExecute>[3],
    ctx: Parameters<ReadExecute>[4],
  ): Promise<{
    readonly block: string;
    readonly bytes: number;
    readonly details: ReadBatchItemDetails;
    readonly operation: ReadStructuredOperation;
  }> {
    try {
      const outcome = await readOne(toolCallId, { ...item, path }, signal, onUpdate, ctx, true);
      const operation = readStructuredOperation(index, { ...item, path }, outcome);
      const block = `${readBatchItemHeader(index, total, outcome.label)}\n${outcome.text}`;
      const selector = selectorOf(item);
      return {
        block,
        bytes: Buffer.byteLength(block, "utf8"),
        operation,
        details: {
          path,
          status: "read",
          ...(selector.status === "selector"
            ? { selector: selector.kind, value: selector.value, ...rangeOf(outcome.details) }
            : item.outline === true
              ? { selector: "outline" as const, ...rangeOf(outcome.details) }
              : {}),
        },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const block = readBatchItemError(index, total, path, message);
      return {
        block,
        bytes: Buffer.byteLength(block, "utf8"),
        operation: failedReadOperation(index, item, "error", message),
        details: { path, status: "error", error: message },
      };
    }
  }

  /** The single-operation result shape: native untouched for a plain read, the symbol header where one belongs. */
  function singleResult(outcome: ReadOutcome, structured?: ReadStructuredResult): ReadExecuteResult {
    if (outcome.native !== undefined) {
      return structured === undefined ? outcome.native : { ...outcome.native, structuredContent: structured };
    }
    const isSymbol =
      outcome.details !== undefined && "selector" in outcome.details && outcome.details.selector === "symbol";
    return {
      content: [
        { type: "text" as const, text: isSymbol ? `[read: ${outcome.label}]\n${outcome.text}` : outcome.text },
      ],
      details: outcome.details,
      structuredContent: structured ?? outcome.structuredContent,
    };
  }

  const execute: ToolDefinition<typeof ReadReplacementInputSchema, ReadReplacementDetails>["execute"] =
    async (toolCallId, rawParams, signal, onUpdate, ctx) => {
      // Direct calls bypass the host's prepareArguments, so the handler applies the same legacy
      // normalization itself; mixed legacy shapes survive it and are refused by name below.
      const params = normalizeLegacyReadArguments(rawParams) as ReadReplacementInput;
      const batch = params.reads;
      if (batch === undefined) {
        // No reads: either the whole-file read ({path}), or a legacy shape normalization refused
        // to honour (outline beside a selector, mixed selectors, selector with paging).
        if (params.outline === true) {
          const field = OUTLINE_CONFLICT_FIELDS.find((name) => params[name] !== undefined);
          if (field !== undefined) throw new Error(readOutlineConflictMessage(field));
        }
        const selector = selectorOf(params);
        if (selector.status === "rejected") throw new Error(selector.message);
        if (typeof params.path !== "string" || params.path.length === 0) {
          const carried = Object.keys(params as Record<string, unknown>).length > 0;
          throw new Error(carried ? readMissingPathMessage(params) : READ_PATH_REQUIRED_MESSAGE);
        }
        if (params.outline === true) {
          const outlined = await readExplicitOutline(params.path, signal, ctx);
          if (!structuredOutputsOn(deps)) return outlined;
          return {
            ...outlined,
            structuredContent: readStructuredResult(params.path, [
              {
                index: 1,
                kind: "outline",
                status: "read",
                text: outlined.content[0]?.type === "text" ? outlined.content[0].text : undefined,
                symbols: outlineSymbolsOf(outlined.details as ReadReplacementDetails),
              },
            ], 0),
          };
        }
        const outcome = await readOne(toolCallId, { path: params.path }, signal, onUpdate, ctx, true);
        return singleResult(
          outcome,
          structuredOutputsOn(deps)
            ? readStructuredResult(params.path, [readStructuredOperation(1, { path: params.path }, outcome)], 0)
            : undefined,
        );
      }
      // Legacy top-level fields beside an explicit reads list cannot be honoured per file, so
      // they are refused by name instead of silently dropped or merged.
      for (const field of SINGLE_FILE_FIELDS) {
        if (params[field] !== undefined) throw new Error(readBatchFieldMessage(field));
      }
      if (params.outline !== undefined) {
        throw new Error(
          'read: top-level "outline" cannot be combined with "reads"; put "outline": true inside a "reads" item '
          + '(legacy top-level forms are normalized only when "reads" is absent).',
        );
      }
      if (!Array.isArray(batch)) {
        throw new Error('read: "reads" must be a non-empty list of operations on "path".');
      }
      if (batch.length === 0) throw new Error(READ_BATCH_EMPTY_MESSAGE);
      if (batch.length > READ_BATCH_MAX_ITEMS) throw new Error(readBatchTooManyMessage());
      validateReadBatchItems(batch);
      if (typeof params.path !== "string" || params.path.length === 0) {
        throw new Error(readMissingPathMessage(params));
      }
      const path = params.path;
      if (batch.length === 1) {
        const item = batch[0] as ReadBatchItem;
        const outcome = await readOne(toolCallId, { ...item, path }, signal, onUpdate, ctx, true);
        return singleResult(
          outcome,
          structuredOutputsOn(deps)
            ? readStructuredResult(path, [readStructuredOperation(1, { ...item, path }, outcome)], 0)
            : undefined,
        );
      }
      const blocks: string[] = [];
      const items: ReadBatchItemDetails[] = [];
      const operations: ReadStructuredOperation[] = [];
      let used = 0;
      let omitted = 0;
      for (const [position, item] of batch.entries()) {
        if (signal?.aborted === true) {
          throw new Error("Operation aborted");
        }
        const read = await readItem(toolCallId, path, item, position + 1, batch.length, signal, onUpdate, ctx);
        // The budget bounds the whole call, and nothing is cut mid-item. An item that crosses it is
        // omitted whole — but only after it was read: how many bytes come back is decided by the
        // host's own truncation and by the selectors, so it cannot be known before the read, and
        // the contract says so instead of promising a read that never happened. The first item is
        // always returned, because that case is the plain read.
        if (position > 0 && used + read.bytes > READ_BATCH_MAX_BYTES) {
          omitted = batch.length - position;
          for (const [restOffset, rest] of batch.slice(position).entries()) {
            items.push({ path, status: "not-read" });
            operations.push(failedReadOperation(position + restOffset + 1, rest, "not-read"));
          }
          break;
        }
        blocks.push(read.block);
        items.push(read.details);
        operations.push(read.operation);
        used += read.bytes + 2;
      }
      if (omitted > 0) {
        blocks.push(readBatchBudgetNotice(batch.length - omitted, batch.length));
      }
      const text = blocks.join("\n\n");
      return {
        content: [{ type: "text", text }],
        details: { items, omitted },
        structuredContent: structuredOutputsOn(deps) ? readStructuredResult(path, operations, omitted) : text,
      };
    };

  const definition = {
    ...nativeRead,
    description: nativeRead.description,
    promptSnippet: READ_PROMPT_SNIPPET,
    promptGuidelines: [...READ_PROMPT_GUIDELINES],
    parameters: ReadReplacementInputSchema,
    prepareArguments: prepareReadReplacementArguments,
    execute,
  };
  // Gate-on only: declare the canonical output schema. A live accessor decides per read of
  // the property (the composition wires the session flag); gate-off keeps the host's own.
  if (typeof deps.structuredToolOutputs === "function") {
    const readDep = deps.structuredToolOutputs;
    Object.defineProperty(definition, "outputSchema", {
      enumerable: true,
      configurable: true,
      get: () => (readDep() === true ? ReadStructuredResultSchema : nativeRead.outputSchema),
    });
  } else if (deps.structuredToolOutputs === true) {
    (definition as unknown as Record<string, unknown>)["outputSchema"] = ReadStructuredResultSchema;
  }
  /**
   * One cast, at the seam: the host's own renderers are typed for its details, and they read only
   * their own fields, so a selector result draws exactly as a native one does. Everything else is
   * the host's definition unchanged, and a divergence in the native half fails the fixtures.
   */
  return definition as unknown as ToolDefinition<typeof ReadReplacementInputSchema, ReadReplacementDetails>;
}

/** Registers the tool; the composition decides whether the mode and the gate allow it. */
export function registerReadReplacementTool(
  pi: Pick<ExtensionAPI, "registerTool">,
  deps: ReadReplacementDeps,
): { registered: boolean } {
  pi.registerTool(createReadReplacementTool(deps));
  return { registered: true };
}
