/**
 * On-demand extraction for the knowledge provider (TECHNICAL_SPEC §3.2, §3.5).
 *
 * Every span is sliced from the bytes the source reader just verified: the file hash is recorded
 * in every ref and a hash mismatch is `stale` before any unit is produced. A unit is built only
 * after its first line is re-checked against the scanned line and, for JSON, after the slice
 * round-trips to the value the pointer names. A construct the scanner refuses to expand, a parse
 * failure, an ambiguous duplicate and a bound cut each keep their own reported state; nothing
 * here throws for a malformed document.
 */

import { lstat } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";

import type {
  Confidence,
  Evidence,
  EvidenceOutcome,
  EvidenceResult,
  ExtractedUnit,
  ExtractionState,
  SourceRef,
  StaleLocation,
} from "../../../contracts/evidence.ts";
import type { RequestContext } from "../../../contracts/workspace.ts";
import { resolveReadablePath } from "../../workspace/scope.ts";
import { readSourceRange } from "../../workspace/source.ts";
import {
  classifyByPath,
  classifyKnowledgePath,
  isForeignPath,
  type KnowledgeClassification,
  type KnowledgeFormat,
} from "./classify.ts";
import { isValidPointer, scanJson, valueAtPointer } from "./json.ts";
import type { KnowledgeLimits } from "./limits.ts";
import { headingPath, scanMarkdown, type MarkdownUnit } from "./markdown.ts";
import { scanToml } from "./toml.ts";
import { scanYaml } from "./yaml.ts";

const PROVIDER = "knowledge";
const REVISION = "knowledge/1";
const LINE_PARSER = "lines/1";

type EvidenceItems = EvidenceResult<Evidence>;

interface ReadFile {
  readonly relativePath: string;
  readonly contentHash: string;
  readonly text: string;
  readonly lineCount: number;
}

interface UnitSpec {
  readonly kind: ExtractedUnit["kind"];
  readonly headingAncestry?: readonly string[];
  readonly propertyPath?: string;
  readonly parser: string;
  readonly extractionLabel: string;
  readonly evidenceKind: "document-section" | "configuration" | "source";
  readonly extraction: ExtractionState;
  readonly confidence: Confidence;
  readonly startLine: number;
  readonly endLine: number;
  /** The scanned raw first line; a mismatch degrades the unit to exact lines. */
  readonly head?: string;
  /** Present for an offset-based unit (a JSON value), absent for a line-based one. */
  readonly startOffset?: number;
  readonly endOffset?: number;
  readonly anchor: string;
}

interface Draft {
  readonly units: readonly UnitSpec[];
  readonly limits: readonly string[];
  readonly unresolved: readonly string[];
}

/* -------------------------------------------------------------------------- */
/* Line and byte helpers                                                      */
/* -------------------------------------------------------------------------- */

/** A trailing newline does not create another line, matching `lib/workspace/source.ts`. */
function lineStarts(text: string): number[] {
  if (text.length === 0) {
    return [];
  }
  const starts = [0];
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 10 && index + 1 < text.length) {
      starts.push(index + 1);
    }
  }
  return starts;
}

function sliceRange(text: string, startLine: number, endLine: number): string {
  const starts = lineStarts(text);
  const count = starts.length;
  const from = starts[startLine - 1] ?? 0;
  const to = endLine < count ? (starts[endLine] ?? text.length) : text.length;
  return text.slice(from, to);
}

function prefixWithinBytes(text: string, maxBytes: number): string {
  let used = 0;
  let prefix = "";
  for (const character of text) {
    const bytes = Buffer.byteLength(character, "utf8");
    if (used + bytes > maxBytes) {
      break;
    }
    used += bytes;
    prefix += character;
  }
  return prefix;
}

interface Span {
  readonly startLine: number;
  readonly endLine: number;
  readonly text: string;
  readonly truncated: boolean;
  readonly limit?: string;
}

interface BoundInput {
  readonly text: string;
  readonly startLine: number;
  readonly endLine: number;
  /** Present for an offset-based unit such as a JSON value; absent means the whole lines. */
  readonly startOffset?: number;
  readonly endOffset?: number;
  readonly maxLines: number;
  readonly maxBytes: number;
}

/**
 * Applies the line bound, then the byte bound.
 *
 * A line-based unit is cut on a line boundary whenever one fits. A JSON value is cut from its own
 * offsets, so its returned text is the value's source slice and never its whole line; a further
 * line cut keeps the value's first bytes inside the allowed lines. Both cuts set `truncated` and
 * name the limit, so a caller never sees a silent short answer.
 */
function boundSpan(input: BoundInput): Span {
  const starts = lineStarts(input.text);
  const startLine = input.startLine;
  let endLine = input.endLine;
  let truncated = false;
  let limit: string | undefined;

  const startOffset = input.startOffset ?? starts[startLine - 1] ?? 0;
  let endOffset =
    input.endOffset ?? (endLine < starts.length ? (starts[endLine] ?? input.text.length) : input.text.length);

  if (endLine - startLine + 1 > input.maxLines) {
    endLine = startLine + input.maxLines - 1;
    truncated = true;
    limit = `max-lines:${input.maxLines}`;
    endOffset = Math.min(endOffset, starts[endLine] ?? input.text.length);
  }

  let slice = input.text.slice(startOffset, endOffset);
  if (Buffer.byteLength(slice, "utf8") > input.maxBytes) {
    truncated = true;
    limit = `max-bytes:${input.maxBytes}`;
    if (input.startOffset !== undefined) {
      slice = prefixWithinBytes(slice, input.maxBytes);
    } else {
      let bestEnd = startLine - 1;
      let best = "";
      for (let line = startLine; line <= endLine; line += 1) {
        const candidate = sliceRange(input.text, startLine, line);
        if (Buffer.byteLength(candidate, "utf8") > input.maxBytes) {
          break;
        }
        best = candidate;
        bestEnd = line;
      }
      endLine = bestEnd === startLine - 1 ? startLine : bestEnd;
      slice =
        best === ""
          ? prefixWithinBytes(sliceRange(input.text, startLine, startLine), input.maxBytes)
          : best;
    }
  }
  return limit === undefined
    ? { startLine, endLine, text: slice, truncated }
    : { startLine, endLine, text: slice, truncated, limit };
}

/* -------------------------------------------------------------------------- */
/* Outcome helpers                                                            */
/* -------------------------------------------------------------------------- */

function emptyResult(unresolved: string[], limits: string[] = []): EvidenceItems {
  return { items: [], completeness: "unknown", unresolved, limits };
}

function unsupported(capability: string, detail: string): EvidenceOutcome {
  return { status: "unsupported", capability, detail };
}

function staleOutcome(stale: readonly StaleLocation[]): EvidenceOutcome {
  return {
    status: "stale",
    value: emptyResult(stale.map((location) => location.detail)),
    stale,
  };
}

function noMatches(unresolved: readonly string[], limits: readonly string[] = []): EvidenceOutcome {
  return {
    status: "no-matches",
    value: { items: [], completeness: "complete-within-scope", unresolved: [...unresolved], limits: [...limits] },
  };
}

type WholeRead = Exclude<Awaited<ReturnType<typeof readSourceRange>>, { status: "denied" | "missing" | "stale" }>;

/** Reads one verified range and maps the non-valued outcomes to this provider's states. */
async function readVerified(
  ctx: RequestContext,
  request: { relativePath: string; expectedContentHash?: string; startLine?: number; endLine?: number },
  maxLines: number,
): Promise<{ status: "read"; read: WholeRead } | { status: "outcome"; outcome: EvidenceOutcome }> {
  const outcome = await readSourceRange(
    ctx,
    {
      relativePath: request.relativePath,
      ...(request.startLine === undefined ? {} : { startLine: request.startLine }),
      ...(request.endLine === undefined ? {} : { endLine: request.endLine }),
      ...(request.expectedContentHash === undefined
        ? {}
        : { expectedContentHash: request.expectedContentHash }),
    },
    { maxLines },
  );
  if (outcome.status === "denied") {
    return { status: "outcome", outcome };
  }
  if (outcome.status === "missing") {
    return {
      status: "outcome",
      outcome: staleOutcome([
        {
          relativePath: outcome.relativePath,
          startLine: 0,
          endLine: 0,
          reason: "path-missing",
          detail: outcome.detail,
        },
      ]),
    };
  }
  if (outcome.status === "stale") {
    return { status: "outcome", outcome: staleOutcome([outcome.stale]) };
  }
  return { status: "read", read: outcome };
}

/* -------------------------------------------------------------------------- */
/* Evidence construction                                                      */
/* -------------------------------------------------------------------------- */

interface ResolvedSpan extends Span {
  readonly extraction: ExtractionState;
  readonly parser: string;
  readonly extractionLabel: string;
  readonly evidenceKind: UnitSpec["evidenceKind"];
  readonly limit?: string;
}

function buildItem(
  ctx: RequestContext,
  read: ReadFile,
  classification: KnowledgeClassification,
  spec: UnitSpec,
  span: ResolvedSpan,
): Evidence {
  const unit: ExtractedUnit = {
    kind: spec.kind,
    ...(spec.headingAncestry === undefined ? {} : { headingAncestry: [...spec.headingAncestry] }),
    ...(spec.propertyPath === undefined ? {} : { propertyPath: spec.propertyPath }),
    extraction: span.extraction,
    parser: span.parser,
    truncated: span.truncated,
  };
  const ref: SourceRef = {
    workspaceId: ctx.workspace.id,
    relativePath: read.relativePath,
    contentHash: read.contentHash,
    startLine: span.startLine,
    endLine: span.endLine,
    contentKind: classification.contentKind,
    unit,
  };
  const base = {
    id: `${PROVIDER}:${read.relativePath}:${span.startLine}-${span.endLine}:${spec.anchor}`,
    provenance: {
      provider: PROVIDER,
      operation: "extract",
      revision: REVISION,
      extraction: span.extractionLabel,
    },
    confidence: spec.confidence,
    freshness: "current" as const,
    refs: [ref],
  };
  if (spec.evidenceKind === "document-section") {
    return { ...base, kind: "document-section", text: span.text };
  }
  if (spec.evidenceKind === "configuration") {
    return { ...base, kind: "configuration", text: span.text };
  }
  return { ...base, kind: "source", text: span.text };
}

function finalize(
  ctx: RequestContext,
  read: ReadFile,
  classification: KnowledgeClassification,
  draft: Draft,
  maxLines: number,
  maxBytes: number,
): EvidenceOutcome {
  const limits = [...draft.limits];
  const items: Evidence[] = [];
  for (const spec of draft.units) {
    let extraction = spec.extraction;
    let parser = spec.parser;
    let extractionLabel = spec.extractionLabel;
    let evidenceKind = spec.evidenceKind;
    if (spec.head !== undefined) {
      const first = sliceRange(read.text, spec.startLine, spec.startLine).trim();
      if (first !== spec.head) {
        extraction = "line-fallback";
        parser = LINE_PARSER;
        extractionLabel = LINE_PARSER;
        evidenceKind = "source";
        limits.push(`span-mismatch:${spec.startLine}`);
      }
    }
    const span = boundSpan({
      text: read.text,
      startLine: spec.startLine,
      endLine: spec.endLine,
      ...(spec.startOffset === undefined ? {} : { startOffset: spec.startOffset }),
      ...(spec.endOffset === undefined ? {} : { endOffset: spec.endOffset }),
      maxLines,
      maxBytes,
    });
    if (span.limit !== undefined) {
      limits.push(span.limit);
    }
    items.push(
      buildItem(ctx, read, classification, { ...spec, evidenceKind }, {
        startLine: span.startLine,
        endLine: span.endLine,
        text: span.text,
        truncated: span.truncated,
        extraction,
        parser,
        extractionLabel,
        evidenceKind,
        ...(span.limit === undefined ? {} : { limit: span.limit }),
      }),
    );
  }
  const value: EvidenceItems = {
    items,
    completeness: limits.length > 0 ? "partial" : "complete-within-scope",
    unresolved: [...draft.unresolved],
    limits,
  };
  if (limits.length > 0) {
    return { status: "partial", value, limits };
  }
  return { status: "ok", value };
}

/* -------------------------------------------------------------------------- */
/* Whole-document and line fallbacks                                          */
/* -------------------------------------------------------------------------- */

function wholeDocumentDraft(read: ReadFile, limits: readonly string[] = [], unresolved: readonly string[] = []): Draft {
  return {
    units: [
      {
        kind: "text",
        parser: LINE_PARSER,
        extractionLabel: LINE_PARSER,
        evidenceKind: "source",
        extraction: "line-fallback",
        confidence: "inferred",
        startLine: 1,
        endLine: read.lineCount,
        anchor: "text",
      },
    ],
    limits,
    unresolved,
  };
}

/* -------------------------------------------------------------------------- */
/* Markdown                                                                   */
/* -------------------------------------------------------------------------- */

function matchesSection(unit: MarkdownUnit, ancestry: readonly string[], title: string): boolean {
  if (unit.kind !== "section" || unit.title !== title) {
    return false;
  }
  if (ancestry.length === 0) {
    return true;
  }
  return unit.ancestry.length === ancestry.length && ancestry.every((part, index) => unit.ancestry[index] === part);
}

function sectionSpec(unit: MarkdownUnit, confidence: Confidence): UnitSpec {
  const path = headingPath(unit.ancestry, unit.title);
  return {
    kind: "section",
    headingAncestry: [...unit.ancestry, unit.title],
    parser: "markdown/1",
    extractionLabel: "markdown-headings/1",
    evidenceKind: "document-section",
    extraction: "structured",
    confidence,
    startLine: unit.startLine,
    endLine: unit.endLine,
    head: unit.headingLine,
    anchor: path,
  };
}

/**
 * A `section` selector is either a bare heading title or its ancestry joined by ` > `, outermost
 * first (`Project handbook > Configuration > Nested limits`). Exact text only: a title that
 * itself contains ` > ` is not addressable by this syntax, which is reported by `no-matches`.
 */
function draftMarkdown(read: ReadFile, selector: string | undefined): Draft | EvidenceOutcome {
  const scan = scanMarkdown(read.text);
  const limits: string[] = [];
  const unresolved: string[] = [];
  for (const note of scan.notes) {
    if (note.startsWith("unterminated-fence:")) {
      limits.push(note);
    } else if (note.startsWith("duplicate-heading-path:")) {
      unresolved.push(note);
    } else if (note === "heading-free") {
      limits.push(note);
    }
  }

  if (selector === undefined) {
    return wholeDocumentDraft(read, limits, unresolved);
  }

  const parts = selector.split(" > ").map((part) => part.trim());
  const title = parts[parts.length - 1] ?? "";
  const ancestry = parts.slice(0, -1);
  const matches = scan.units.filter((unit) => matchesSection(unit, ancestry, title));
  if (matches.length === 0) {
    return noMatches([`section-not-found:${selector}`], limits);
  }
  if (matches.length === 1) {
    const unit = matches[0];
    return unit === undefined
      ? noMatches([`section-not-found:${selector}`], limits)
      : { units: [sectionSpec(unit, "verified")], limits, unresolved };
  }
  const path = headingPath(matches[0]?.ancestry ?? [], matches[0]?.title ?? "");
  limits.push(`duplicate-heading-path:${path}`);
  return {
    units: matches.map((unit) => sectionSpec(unit, "ambiguous")),
    limits,
    unresolved,
  };
}

/* -------------------------------------------------------------------------- */
/* JSON                                                                       */
/* -------------------------------------------------------------------------- */

function jsonSpec(
  pointer: string,
  startLine: number,
  endLine: number,
  startOffset: number,
  endOffset: number,
  confidence: Confidence,
): UnitSpec {
  return {
    kind: "property",
    propertyPath: pointer,
    parser: "json/1",
    extractionLabel: "json-pointer/1",
    evidenceKind: "configuration",
    extraction: "structured",
    confidence,
    startLine,
    endLine,
    startOffset,
    endOffset,
    anchor: pointer === "" ? "root" : pointer,
  };
}

function draftJson(read: ReadFile, pointer: string): Draft | EvidenceOutcome {
  const scan = scanJson(read.text);
  if (!scan.ok) {
    const label = `json-parse-error:${scan.reason}@line:${scan.line}`;
    return wholeDocumentDraft(read, [label], [label]);
  }
  if (!isValidPointer(pointer)) {
    return unsupported(
      "knowledge:json-pointer",
      `"${pointer}" is not an RFC 6901 JSON Pointer (it must be "" or start with "/", with ~0/~1 escapes)`,
    );
  }
  const matches = scan.units.filter((unit) => unit.pointer === pointer);
  if (matches.length === 0) {
    return noMatches([`pointer-not-found:${pointer}`]);
  }

  const parsed = JSON.parse(read.text) as unknown;
  const duplicates = matches.length > 1;
  for (const unit of matches) {
    const slice = read.text.slice(unit.startOffset, unit.endOffset);
    let value: unknown;
    try {
      value = JSON.parse(slice);
    } catch {
      return wholeDocumentDraft(read, [`json-span-mismatch:${pointer}`], [`json-span-mismatch:${pointer}`]);
    }
    if (!duplicates && !isDeepStrictEqual(value, valueAtPointer(parsed, pointer))) {
      return wholeDocumentDraft(read, [`json-span-mismatch:${pointer}`], [`json-span-mismatch:${pointer}`]);
    }
  }

  if (duplicates) {
    const label = `duplicate-key:${pointer}`;
    return {
      units: matches.map((unit) =>
        jsonSpec(pointer, unit.startLine, unit.endLine, unit.startOffset, unit.endOffset, "ambiguous"),
      ),
      limits: [label],
      unresolved: [label],
    };
  }
  const only = matches[0];
  return only === undefined
    ? noMatches([`pointer-not-found:${pointer}`])
    : {
        units: [
          jsonSpec(pointer, only.startLine, only.endLine, only.startOffset, only.endOffset, "verified"),
        ],
        limits: [],
        unresolved: [],
      };
}

/* -------------------------------------------------------------------------- */
/* YAML and TOML                                                              */
/* -------------------------------------------------------------------------- */

function noteLabel(note: string, path: string): string {
  if (note === "anchor" || note === "block-scalar" || note === "flow-collection") {
    return `${note}:${path}`;
  }
  return note;
}

function parentKeyPath(path: string): string {
  const index = path.lastIndexOf(".");
  return index === -1 ? "" : path.slice(0, index);
}

interface ConfigUnitSpecInput {
  readonly kind: ExtractedUnit["kind"];
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly head: string;
  readonly parser: string;
  readonly extractionLabel: string;
  readonly confidence: Confidence;
}

function configSpec(input: ConfigUnitSpecInput): UnitSpec {
  return {
    kind: input.kind,
    propertyPath: input.path,
    parser: input.parser,
    extractionLabel: input.extractionLabel,
    evidenceKind: "configuration",
    extraction: "structured",
    confidence: input.confidence,
    startLine: input.startLine,
    endLine: input.endLine,
    head: input.head,
    anchor: input.path,
  };
}

function draftYaml(read: ReadFile, path: string | undefined): Draft | EvidenceOutcome {
  const scan = scanYaml(read.text);
  const blocking = scan.problems.filter((problem) => !problem.startsWith("duplicate-key:"));
  if (blocking.length > 0) {
    const label = `yaml-parse-problem:${blocking[0] ?? "unknown"}`;
    return wholeDocumentDraft(read, [label], [label]);
  }
  if (path === undefined) {
    return wholeDocumentDraft(read);
  }
  if (path === "<<" || path.endsWith(".<<")) {
    return unsupported(
      "knowledge:yaml-merge-key",
      "a merge key is not expanded: the merged mapping comes from an anchor graph this provider does not build",
    );
  }

  const matches = scan.units.filter((unit) => unit.path === path);
  if (matches.length === 0) {
    const parent = parentKeyPath(path);
    const mergeParents = scan.units
      .filter((unit) => unit.notes.includes("merge-key-not-expanded"))
      .map((unit) => parentKeyPath(unit.path));
    if (mergeParents.some((candidate) => candidate === parent || parent.startsWith(`${candidate}.`))) {
      return unsupported(
        "knowledge:yaml-merge-key",
        `"${path}" may come from a merged mapping; merge keys are not expanded`,
      );
    }
    return noMatches([`key-path-not-found:${path}`]);
  }

  if (matches.length > 1) {
    const label = scan.problems.find((problem) => problem.startsWith(`duplicate-key:${path}:`)) ??
      `duplicate-key:${path}`;
    return {
      units: matches.map((unit) =>
        configSpec({
          kind: "property",
          path: unit.path,
          startLine: unit.startLine,
          endLine: unit.endLine,
          head: unit.head,
          parser: "yaml-keys/1",
          extractionLabel: "yaml-keys/1",
          confidence: "ambiguous",
        }),
      ),
      limits: [label],
      unresolved: [label],
    };
  }

  const unit = matches[0];
  if (unit === undefined) {
    return noMatches([`key-path-not-found:${path}`]);
  }
  const base: ConfigUnitSpecInput = {
    kind: "property",
    path: unit.path,
    startLine: unit.startLine,
    endLine: unit.endLine,
    head: unit.head,
    parser: "yaml-keys/1",
    extractionLabel: "yaml-keys/1",
    confidence: "verified",
  };
  if (unit.notes.includes("merge-key-not-expanded")) {
    return unsupported("knowledge:yaml-merge-key", `"${path}" is a merge key and is not expanded`);
  }
  for (const note of ["alias-not-expanded", "unsafe-tag-not-evaluated", "tag-not-evaluated"]) {
    if (unit.notes.includes(note)) {
      return {
        units: [
          {
            ...configSpec(base),
            kind: "text",
            extraction: "line-fallback",
            parser: LINE_PARSER,
            extractionLabel: LINE_PARSER,
            evidenceKind: "source",
          },
        ],
        limits: [note],
        unresolved: [note],
      };
    }
  }
  return {
    units: [configSpec(base)],
    limits: [],
    unresolved: unit.notes
      .filter((note) => ["anchor", "block-scalar", "flow-collection"].includes(note))
      .map((note) => noteLabel(note, path)),
  };
}

function draftToml(read: ReadFile, path: string | undefined): Draft | EvidenceOutcome {
  const scan = scanToml(read.text);
  const blocking = scan.problems.filter((problem) => !problem.startsWith("duplicate-key:"));
  if (blocking.length > 0) {
    const label = `toml-parse-problem:${blocking[0] ?? "unknown"}`;
    return wholeDocumentDraft(read, [label], [label]);
  }
  if (path === undefined) {
    return wholeDocumentDraft(read);
  }

  const unproven = scan.units.find(
    (unit) =>
      unit.kind === "table" &&
      unit.notes.includes("subtable-under-array") &&
      (path === unit.path || path.startsWith(`${unit.path}.`)),
  );
  if (unproven !== undefined) {
    return unsupported(
      "knowledge:toml-subtable-under-array",
      `"${path}" is a sub-table below an array of tables; this scanner does not flatten it into a guessed path`,
    );
  }

  const matches = scan.units.filter((unit) => unit.path === path);
  if (matches.length === 0) {
    return noMatches([`key-path-not-found:${path}`]);
  }
  if (matches.some((unit) => unit.notes.includes("subtable-under-array"))) {
    return unsupported(
      "knowledge:toml-subtable-under-array",
      `"${path}" is a sub-table below an array of tables; this scanner does not flatten it into a guessed path`,
    );
  }

  const specFor = (unit: (typeof matches)[number], confidence: Confidence): UnitSpec =>
    configSpec({
      kind: "property",
      path: unit.path,
      startLine: unit.startLine,
      endLine: unit.endLine,
      head: unit.head,
      parser: "toml-keys/1",
      extractionLabel: "toml-keys/1",
      confidence,
    });

  if (matches.length > 1) {
    const label = scan.problems.find((problem) => problem.startsWith(`duplicate-key:${path}:`)) ??
      `duplicate-key:${path}`;
    return {
      units: matches.map((unit) => specFor(unit, "ambiguous")),
      limits: [label],
      unresolved: [label],
    };
  }
  const only = matches[0];
  return only === undefined
    ? noMatches([`key-path-not-found:${path}`])
    : { units: [specFor(only, "verified")], limits: [], unresolved: [] };
}

/* -------------------------------------------------------------------------- */
/* Entry point                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Refuses a file over the size bound before reading it, instead of loading it and then reporting.
 * A denied or missing path is left to the reader, which owns those outcomes.
 */
async function refuseOversized(
  ctx: RequestContext,
  relativePath: string,
  limits: KnowledgeLimits,
): Promise<EvidenceOutcome | undefined> {
  const guarded = await resolveReadablePath(ctx.authorizedScope, ctx.workspace, relativePath);
  if (guarded.status === "denied") {
    return undefined;
  }
  const info = await lstat(guarded.realPath).catch(() => undefined);
  if (info !== undefined && info.isFile() && info.size > limits.maxFileBytes) {
    return unsupported(
      "knowledge:resource-too-large",
      `${relativePath} is ${info.size} bytes; the knowledge provider reads at most ${limits.maxFileBytes}`,
    );
  }
  return undefined;
}

/** Reads the whole file, or one explicit range, and reports a terminal read outcome as its own. */
async function readRequest(
  ctx: RequestContext,
  request: { relativePath: string; expectedContentHash?: string; startLine?: number; endLine?: number; maxLines?: number },
  limits: KnowledgeLimits,
): Promise<{ status: "read"; read: WholeRead } | { status: "outcome"; outcome: EvidenceOutcome }> {
  return await readVerified(
    ctx,
    request,
    request.maxLines ?? (request.startLine === undefined ? Number.MAX_SAFE_INTEGER : limits.maxLines),
  );
}

function readFileOf(read: WholeRead): ReadFile {
  return {
    relativePath: read.ref.relativePath,
    contentHash: read.ref.contentHash,
    text: read.text,
    lineCount: read.lineCount,
  };
}

export async function extractKnowledge(
  ctx: RequestContext,
  request: {
    relativePath: string;
    expectedContentHash?: string;
    selector?: { section?: string; propertyPath?: string; lines?: { from: number; to: number } };
    maxLines?: number;
    maxBytes?: number;
  },
  limits: KnowledgeLimits,
): Promise<EvidenceOutcome> {
  if (ctx.signal.aborted) {
    return { status: "cancelled" };
  }

  const selector = request.selector;
  const selectors = [selector?.section, selector?.propertyPath, selector?.lines].filter(
    (value) => value !== undefined,
  );
  if (selectors.length > 1) {
    return unsupported(
      "knowledge:selector",
      "one of section, propertyPath or lines per request; the provider does not choose between them",
    );
  }

  const maxLines = request.maxLines ?? limits.maxLines;
  const maxBytes = request.maxBytes ?? limits.maxBytes;
  const byPath = classifyByPath(request.relativePath);
  if (byPath === undefined && isForeignPath(request.relativePath)) {
    return unsupported(
      "knowledge:format",
      `${request.relativePath} is a code or binary format; the knowledge provider parses documentation and configuration only`,
    );
  }

  const oversized = await refuseOversized(ctx, request.relativePath, limits);
  if (oversized !== undefined) {
    return oversized;
  }

  if (selector?.lines !== undefined) {
    const read = await readRequest(
      ctx,
      {
        relativePath: request.relativePath,
        ...(request.expectedContentHash === undefined
          ? {}
          : { expectedContentHash: request.expectedContentHash }),
        startLine: selector.lines.from,
        endLine: selector.lines.to,
        maxLines,
      },
      limits,
    );
    if (read.status === "outcome") {
      return read.outcome;
    }
    const file = readFileOf(read.read);
    const classification = byPath ?? classifyKnowledgePath(request.relativePath, file.text);
    if (classification === undefined) {
      return unsupported(
        "knowledge:format",
        `${request.relativePath} has no knowledge representation; the exact line span is not reported as knowledge`,
      );
    }
    return finalize(
      ctx,
      file,
      classification,
      {
        units: [
          {
            kind: "text",
            parser: LINE_PARSER,
            extractionLabel: LINE_PARSER,
            evidenceKind: "source",
            extraction: "line-fallback",
            confidence: "verified",
            startLine: read.read.ref.startLine,
            endLine: read.read.ref.endLine,
            anchor: "lines",
          },
        ],
        limits: read.read.status === "partial" ? [read.read.limit] : [],
        unresolved: [],
      },
      maxLines,
      maxBytes,
    );
  }

  const read = await readRequest(
    ctx,
    {
      relativePath: request.relativePath,
      ...(request.expectedContentHash === undefined ? {} : { expectedContentHash: request.expectedContentHash }),
    },
    limits,
  );
  if (read.status === "outcome") {
    return read.outcome;
  }
  const file = readFileOf(read.read);
  const classification = byPath ?? classifyKnowledgePath(request.relativePath, file.text);
  if (classification === undefined) {
    return unsupported(
      "knowledge:format",
      `${request.relativePath} has no knowledge representation; no heading or property claim is made`,
    );
  }

  if (selector?.section !== undefined && classification.format !== "markdown") {
    return unsupported(
      "knowledge:section",
      `sections are addressable only in Markdown; ${request.relativePath} is classified as ${classification.format}`,
    );
  }
  if (selector?.propertyPath !== undefined && classification.format !== "json" &&
    classification.format !== "yaml" && classification.format !== "toml") {
    return unsupported(
      "knowledge:property-path",
      `property paths are addressable only in JSON, YAML and TOML; ${request.relativePath} is classified as ${classification.format}`,
    );
  }

  const draft = dispatchDraft(classification.format, file, selector);
  if ("status" in draft) {
    return draft;
  }
  return finalize(ctx, file, classification, draft, maxLines, maxBytes);
}

function dispatchDraft(
  format: KnowledgeFormat,
  read: ReadFile,
  selector: { section?: string; propertyPath?: string } | undefined,
): Draft | EvidenceOutcome {
  switch (format) {
    case "markdown":
      return draftMarkdown(read, selector?.section);
    case "json":
      return draftJson(read, selector?.propertyPath ?? "");
    case "yaml":
      return draftYaml(read, selector?.propertyPath);
    case "toml":
      return draftToml(read, selector?.propertyPath);
    case "text":
      return wholeDocumentDraft(read);
  }
}
