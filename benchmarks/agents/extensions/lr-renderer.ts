/**
 * Benchmark-only compact renderer for LR/LPR (T25, S64, proposal §4 R).
 *
 * Wraps the L1S tool registration (`createL1SSearchTool` over the real product handler):
 * retrieval, ranking, authorization and the handler are unchanged; only the model-facing
 * text is re-rendered from the product result's `structuredContent` under a byte budget.
 * `structuredContent` and the original `details` pass through untouched for Code Mode and
 * internal records; `details.compactRenderer` carries only small delivery metadata
 * (state/shown/next/evidence bytes), never a second copy of the visible summary.
 *
 * Budget (exact, §4 R): at most 8 initial locations without an explicit `limit`, at most 40
 * with one (up to the cap); 3200 UTF-8 bytes visible in total including header/cursor;
 * 240 bytes per snippet; at most one context line per side, only when available. Engine
 * order is preserved, overlapping ranges of the same file and revision merge without
 * losing labels, and a multi-byte UTF-8 character is never cut.
 *
 * Limits without a product change: the shipped `ExploreResult` items carry no code
 * revision (provenance is only provider+operation), so "same revision" merging in the
 * adapter assumes the single-call snapshot the handler already works from; a location
 * input that does carry a revision merges only with equal revisions. Results without
 * structured locations (errors, text-only fallbacks) keep the original render unchanged.
 */

import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";

import { DISCOVERY_V1_ENV } from "./discovery-v1.ts";
import { createL1SSearchTool } from "./l1s-search.ts";
import { P_GUIDELINE } from "../variants/discovery-v1.ts";

export const LR_MAX_VISIBLE_BYTES = 3200;
export const LR_MAX_SNIPPET_BYTES = 240;
export const LR_MAX_INITIAL_LOCATIONS = 8;
export const LR_MAX_LOCATIONS_WITH_LIMIT = 40;

const encoder = new TextEncoder();
export function utf8Bytes(text: string): number {
  return encoder.encode(text).length;
}

/** Truncate to at most `maxBytes` UTF-8 bytes, never splitting a multi-byte character. */
export function truncateUtf8Bytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  let used = 0;
  let out = "";
  for (const ch of text) {
    const b = utf8Bytes(ch);
    if (used + b > maxBytes) break;
    used += b;
    out += ch;
  }
  return out;
}

export interface CompactLocationInput {
  readonly path: string;
  readonly startLine: number;
  readonly endLine?: number;
  readonly label?: string;
  /** Snippet text; first line is the matched line, further lines render as continuations. */
  readonly snippet?: string;
  readonly contextBefore?: string;
  readonly contextAfter?: string;
  /** Same-file merging requires equal revisions (both may be absent within one call). */
  readonly revision?: string;
}

export interface CompactProviderStatus {
  readonly name: string;
  readonly status: string;
}

export interface CompactCoverageInput {
  readonly completeness?: string;
  readonly unresolved?: readonly string[];
  readonly limits?: readonly string[];
  readonly truncated?: boolean;
  readonly outcome?: string;
  readonly providers?: readonly CompactProviderStatus[];
}

export type CompactState = "complete" | "partial" | "unknown";

export interface CompactEvidenceRecord {
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly labels: readonly string[];
  /** UTF-8 bytes of this block's lines as actually delivered in the final text. */
  readonly bytes: number;
}

export interface CompactRendered {
  readonly text: string;
  readonly state: CompactState;
  readonly shown: number;
  readonly nextOffset?: number;
  readonly reason?: string;
  readonly evidence: readonly CompactEvidenceRecord[];
  readonly deliveredBytes: number;
}

export interface RenderCompactOptions {
  readonly locations: readonly CompactLocationInput[];
  /** Total engine results, when known. Absent: only the returned page is known. */
  readonly total?: number;
  readonly coverage?: CompactCoverageInput;
  /** The model's explicit `limit`, when the request carried one. */
  readonly explicitLimit?: number;
  /** Engine results already consumed before this page (the request `offset`). */
  readonly offset?: number;
  /** Whether `next offset=` pagination truly resumes this query. Default derived, see below. */
  readonly resumable?: boolean;
  /** Test seam for the byte budget. */
  readonly maxVisibleBytes?: number;
  /** Called once, after the final text is built, with evidence over delivered bytes only. */
  readonly onEvidence?: (records: readonly CompactEvidenceRecord[]) => void;
  /** Non-resumable truncation: keep this original render instead of the compact one. */
  readonly originalText?: string;
  readonly nonResumableTruncation?: boolean;
}

interface MergedLocation {
  readonly path: string;
  start: number;
  end: number;
  readonly labels: string[];
  readonly snippets: string[];
  contextBefore?: string;
  contextAfter?: string;
  readonly revision?: string;
  contributors: number;
}

/** Merge overlapping ranges of the same file and revision, preserving engine (first-seen) order and every label. */
export function mergeCompactLocations(locations: readonly CompactLocationInput[]): MergedLocation[] {
  const merged: MergedLocation[] = [];
  for (const loc of locations) {
    const start = loc.startLine;
    const end = loc.endLine ?? loc.startLine;
    const labels = loc.label !== undefined && loc.label.length > 0 ? [loc.label] : [];
    let target = merged.find(
      (m) => m.path === loc.path && m.revision === loc.revision && start <= m.end && m.start <= end,
    );
    if (target === undefined) {
      target = {
        path: loc.path, start, end, labels: [...labels], snippets: [],
        ...(loc.contextBefore !== undefined ? { contextBefore: loc.contextBefore } : {}),
        ...(loc.contextAfter !== undefined ? { contextAfter: loc.contextAfter } : {}),
        ...(loc.revision !== undefined ? { revision: loc.revision } : {}),
        contributors: 0,
      };
      merged.push(target);
    }
    target.start = Math.min(target.start, start);
    target.end = Math.max(target.end, end);
    for (const label of labels) if (!target.labels.includes(label)) target.labels.push(label);
    if (loc.snippet !== undefined && loc.snippet.length > 0 && !target.snippets.includes(loc.snippet)) {
      target.snippets.push(loc.snippet);
    }
    target.contextBefore ??= loc.contextBefore;
    target.contextAfter ??= loc.contextAfter;
    target.contributors += 1;
  }
  return merged;
}

const UNKNOWN_PROVIDER_STATUSES = new Set(["unavailable", "timeout", "failed", "cancelled", "denied", "not-initialized", "unsupported"]);
const UNKNOWN_OUTCOMES = new Set(["timeout", "cancelled", "error", "denied"]);

/**
 * State derivation: `complete` only with demonstrated coverage (`complete-within-scope`,
 * no limits/unresolved/truncation, every known result shown); `unknown` on timeout,
 * unavailable backend or uncertain coverage; otherwise `partial` with the concrete
 * reason taken from coverage limits/unresolved or the renderer's own cut.
 */
export function deriveCompactState(input: {
  readonly coverage?: CompactCoverageInput;
  readonly allShown: boolean;
  readonly rendererTruncated: boolean;
}): { readonly state: CompactState; readonly reason?: string } {
  const cov = input.coverage ?? {};
  if (
    (cov.outcome !== undefined && UNKNOWN_OUTCOMES.has(cov.outcome)) ||
    cov.completeness === "unknown" ||
    (cov.providers ?? []).some((p) => UNKNOWN_PROVIDER_STATUSES.has(p.status))
  ) {
    return { state: "unknown", reason: cov.limits?.[0] ?? cov.unresolved?.[0] ?? "coverage uncertain" };
  }
  const backendLimit = (cov.limits ?? [])[0] ?? (cov.unresolved ?? [])[0];
  if (
    cov.completeness === "complete-within-scope" &&
    input.allShown &&
    !input.rendererTruncated &&
    (cov.limits ?? []).length === 0 &&
    (cov.unresolved ?? []).length === 0 &&
    cov.truncated !== true
  ) {
    return { state: "complete" };
  }
  const reason = backendLimit ?? (input.rendererTruncated ? "renderer budget" : cov.truncated === true ? "backend truncated" : "more results than shown");
  return { state: "partial", reason };
}

function firstLine(text: string): string {
  return text.split("\n")[0] ?? "";
}

function locationLines(block: MergedLocation, snippetCap: number): string[] {
  const range = block.start === block.end ? `${block.start}` : `${block.start}-${block.end}`;
  const label = block.labels.length > 0 ? ` [${block.labels.join(",")}]` : "";
  const lines: string[] = [];
  if (block.contextBefore !== undefined) {
    lines.push(truncateUtf8Bytes(firstLine(block.contextBefore), LR_MAX_SNIPPET_BYTES));
  }
  const snippetText = block.snippets.join(" ");
  const snippetLines = snippetText.length > 0 ? snippetText.split("\n") : [];
  const mainSnippet = snippetLines.length > 0 ? truncateUtf8Bytes(snippetLines[0] ?? "", snippetCap) : "";
  lines.push(`${block.path}:${range}${label}${mainSnippet.length > 0 ? ` ${mainSnippet}` : ""}`);
  // Continuation snippet lines (multi-line matched text), each within the per-snippet cap.
  let used = utf8Bytes(mainSnippet);
  for (const extra of snippetLines.slice(1)) {
    if (used >= snippetCap) break;
    const piece = truncateUtf8Bytes(firstLine(extra), snippetCap - used);
    used += utf8Bytes(piece);
    if (piece.length > 0) lines.push(piece);
  }
  if (block.contextAfter !== undefined) {
    lines.push(truncateUtf8Bytes(firstLine(block.contextAfter), LR_MAX_SNIPPET_BYTES));
  }
  return lines;
}

export function renderCompactLocations(options: RenderCompactOptions): CompactRendered {
  const maxBytes = options.maxVisibleBytes ?? LR_MAX_VISIBLE_BYTES;
  const offset = Math.max(0, Math.floor(options.offset ?? 0));
  const merged = mergeCompactLocations(options.locations);
  const contributorTotal = merged.reduce((sum, b) => sum + b.contributors, 0);
  const total = options.total ?? contributorTotal;
  const maxLocations =
    options.explicitLimit === undefined
      ? LR_MAX_INITIAL_LOCATIONS
      : Math.min(LR_MAX_LOCATIONS_WITH_LIMIT, Math.max(1, Math.floor(options.explicitLimit)));

  const coverage = options.coverage ?? {};
  // Non-resumable truncation keeps the original render with its stated limitation.
  if (options.nonResumableTruncation === true && options.originalText !== undefined) {
    const { state, reason } = deriveCompactState({ coverage, allShown: false, rendererTruncated: true });
    const rendered: CompactRendered = {
      text: options.originalText, state, shown: 0, ...(reason !== undefined ? { reason } : {}),
      evidence: [], deliveredBytes: utf8Bytes(options.originalText),
    };
    return rendered;
  }

  const shownBlocks: MergedLocation[] = [];
  let rendererTruncated = false;
  for (const block of merged) {
    if (shownBlocks.length >= maxLocations) { rendererTruncated = true; break; }
    shownBlocks.push(block);
  }
  if (merged.length > shownBlocks.length) rendererTruncated = true;

  const build = (blocks: readonly MergedLocation[]): { text: string; evidence: CompactEvidenceRecord[] } => {
    const consumed = blocks.reduce((s, b) => s + b.contributors, 0);
    const allShown = blocks.length === merged.length && !rendererTruncated && offset + consumed >= total;
    const { state } = deriveCompactState({ coverage, allShown, rendererTruncated });
    const resumable =
      options.resumable ??
      (options.total !== undefined ? offset + consumed < total : rendererTruncated && coverage.truncated !== true);
    const hasNext = state === "partial" && resumable && (rendererTruncated || offset + consumed < total);
    const header = `${state} | ${consumed} shown${hasNext ? ` | next offset=${offset + consumed}` : ""}`;
    // `shown` in the header counts results consumed (contributors), matching the cursor;
    // blocks merged from overlapping contributors count every contributor they carry.
    const evidence: CompactEvidenceRecord[] = [];
    const bodyLines: string[] = [];
    for (const block of blocks) {
      const lines = locationLines(block, LR_MAX_SNIPPET_BYTES);
      evidence.push({
        path: block.path, startLine: block.start, endLine: block.end,
        labels: [...block.labels], bytes: utf8Bytes(lines.join("\n")),
      });
      bodyLines.push(...lines);
    }
    return { text: [header, ...bodyLines].join("\n"), evidence };
  };

  let built = build(shownBlocks);
  // Byte budget: drop trailing blocks (never skip ahead to a smaller later block, so the
  // cursor advances over exactly the results delivered and nothing is skipped).
  while (utf8Bytes(built.text) > maxBytes && shownBlocks.length > 1) {
    shownBlocks.pop();
    rendererTruncated = true;
    built = build(shownBlocks);
  }
  if (utf8Bytes(built.text) > maxBytes && shownBlocks.length === 1) {
    // A single oversized row: shrink its snippet (UTF-8 safe) to fit the total budget.
    const block = shownBlocks[0]!;
    const range = block.start === block.end ? `${block.start}` : `${block.start}-${block.end}`;
    const label = block.labels.length > 0 ? ` [${block.labels.join(",")}]` : "";
    const prefix = `${block.path}:${range}${label}`;
    const { state } = deriveCompactState({ coverage, allShown: false, rendererTruncated: true });
    const consumed = block.contributors;
    const header = `${state} | ${consumed} shown | next offset=${offset + consumed}`;
    const budgetForSnippet = Math.max(0, maxBytes - utf8Bytes(header) - 1 - utf8Bytes(prefix) - 1);
    const snippet = truncateUtf8Bytes(firstLine(block.snippets.join(" ")), Math.min(LR_MAX_SNIPPET_BYTES, budgetForSnippet));
    const line = snippet.length > 0 ? `${prefix} ${snippet}` : prefix;
    const text = `${header}\n${line}`;
    built = {
      text,
      evidence: [{ path: block.path, startLine: block.start, endLine: block.end, labels: [...block.labels], bytes: utf8Bytes(line) }],
    };
    rendererTruncated = true;
  }

  const consumed = shownBlocks.reduce((s, b) => s + b.contributors, 0);
  const allShown = shownBlocks.length === merged.length && !rendererTruncated && offset + consumed >= total;
  const { state, reason } = deriveCompactState({ coverage, allShown, rendererTruncated });
  const resumable =
    options.resumable ??
    (options.total !== undefined ? offset + consumed < total : rendererTruncated && coverage.truncated !== true);
  const hasNext = state === "partial" && resumable && (rendererTruncated || offset + consumed < total);
  const evidence = built.evidence;
  // Evidence is recorded after the final render, over bytes actually delivered only.
  options.onEvidence?.(evidence);
  return {
    text: built.text,
    state,
    shown: consumed,
    ...(hasNext ? { nextOffset: offset + consumed } : {}),
    ...(reason !== undefined ? { reason } : {}),
    evidence,
    deliveredBytes: utf8Bytes(built.text),
  };
}

/* -------------------------------------------------------------------------- */
/* Cursor fingerprints: a cursor is valid only for its query/scope/revision.  */
/* -------------------------------------------------------------------------- */

export interface CompactCursorFingerprint {
  readonly query: string;
  readonly scope?: string;
  readonly revision?: string;
}

export interface CompactCursor extends CompactCursorFingerprint {
  readonly offset: number;
}

export function cursorFingerprint(input: CompactCursorFingerprint): CompactCursorFingerprint {
  return {
    query: input.query,
    ...(input.scope !== undefined && input.scope.length > 0 ? { scope: input.scope } : {}),
    ...(input.revision !== undefined && input.revision.length > 0 ? { revision: input.revision } : {}),
  };
}

export function isCursorCurrent(cursor: CompactCursor, current: CompactCursorFingerprint): boolean {
  const fp = cursorFingerprint(current);
  return cursor.query === fp.query && (cursor.scope ?? undefined) === fp.scope && (cursor.revision ?? undefined) === fp.revision;
}

/** A requested offset resumes only under the fingerprint that issued it; otherwise it resets to 0. */
export function resolveCompactOffset(requestedOffset: number, cursor: CompactCursor | undefined, current: CompactCursorFingerprint): number {
  if (requestedOffset <= 0) return 0;
  return cursor !== undefined && isCursorCurrent(cursor, current) ? Math.floor(requestedOffset) : 0;
}

/* -------------------------------------------------------------------------- */
/* Adapter: product `structuredContent` -> canonical compact locations        */
/* -------------------------------------------------------------------------- */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function labelFor(item: Record<string, unknown>): string | undefined {
  const kind = typeof item["kind"] === "string" ? item["kind"] : undefined;
  const group = typeof item["group"] === "string" ? item["group"] : undefined;
  if (kind === "text-match") return "textual";
  if (group === "caller") return "caller";
  if (group === "primary" && kind === "symbol") return "definition";
  if (group === "test") return "test";
  return group ?? kind;
}

function locationsFromExploreResult(structured: Record<string, unknown>): CompactLocationInput[] | undefined {
  const groups = structured["groups"];
  if (!Array.isArray(groups)) return undefined;
  const locations: CompactLocationInput[] = [];
  for (const group of groups) {
    if (!isRecord(group) || !Array.isArray(group["items"])) continue;
    for (const raw of group["items"]) {
      if (!isRecord(raw)) continue;
      const path = raw["relativePath"];
      const startLine = raw["startLine"];
      if (typeof path !== "string" || typeof startLine !== "number") continue;
      const endLine = typeof raw["endLine"] === "number" ? raw["endLine"] : startLine;
      const snippet = typeof raw["snippet"] === "string" ? raw["snippet"] : undefined;
      const snippetStart = typeof raw["snippetStartLine"] === "number" ? raw["snippetStartLine"] : startLine;
      let matched: string | undefined;
      let contextBefore: string | undefined;
      let contextAfter: string | undefined;
      if (snippet !== undefined) {
        const lines = snippet.split("\n");
        const from = startLine - snippetStart;
        const to = endLine - snippetStart;
        if (from >= 0 && from < lines.length) {
          matched = lines.slice(from, Math.max(from + 1, to + 1)).join("\n");
          if (from > 0) contextBefore = lines[from - 1];
          if (to + 1 < lines.length) contextAfter = lines[to + 1];
        } else {
          matched = lines[0];
        }
      }
      const revisionRaw = raw["revision"] ?? raw["codeRevision"];
      locations.push({
        path,
        startLine,
        endLine,
        ...(labelFor(raw) !== undefined ? { label: labelFor(raw) } : {}),
        ...(matched !== undefined ? { snippet: matched } : {}),
        ...(contextBefore !== undefined ? { contextBefore } : {}),
        ...(contextAfter !== undefined ? { contextAfter } : {}),
        ...(typeof revisionRaw === "string" ? { revision: revisionRaw } : {}),
      });
    }
  }
  return locations;
}

function locationsFromOperationsResult(structured: Record<string, unknown>): CompactLocationInput[] | undefined {
  const blocks = structured["blocks"];
  if (!Array.isArray(blocks)) return undefined;
  const locations: CompactLocationInput[] = [];
  for (const raw of blocks) {
    if (!isRecord(raw) || typeof raw["path"] !== "string") continue;
    const range = isRecord(raw["range"]) ? raw["range"] : undefined;
    const lines = Array.isArray(raw["lines"]) ? raw["lines"].filter((l): l is string => typeof l === "string") : [];
    const symbols = Array.isArray(raw["symbols"]) ? raw["symbols"] : [];
    locations.push({
      path: raw["path"],
      startLine: typeof range?.["startLine"] === "number" ? range["startLine"] : 1,
      ...(typeof range?.["endLine"] === "number" ? { endLine: range["endLine"] } : {}),
      label: symbols.length > 0 ? "definition" : range === undefined ? "textual" : "textual",
      ...(lines.length > 0 ? { snippet: lines.join("\n") } : {}),
    });
  }
  return locations;
}

function coverageFromStructured(structured: Record<string, unknown>): CompactCoverageInput {
  const cov = isRecord(structured["coverage"]) ? structured["coverage"] : {};
  const providers = Array.isArray(cov["providers"])
    ? cov["providers"]
        .filter(isRecord)
        .map((p) => ({ name: String(p["name"] ?? ""), status: String(p["status"] ?? "") }))
    : [];
  return {
    ...(typeof cov["completeness"] === "string" ? { completeness: cov["completeness"] } : {}),
    ...(Array.isArray(cov["unresolved"]) ? { unresolved: cov["unresolved"].filter((u): u is string => typeof u === "string") } : {}),
    ...(Array.isArray(cov["limits"]) ? { limits: cov["limits"].filter((l): l is string => typeof l === "string") } : {}),
    ...(typeof cov["truncated"] === "boolean" ? { truncated: cov["truncated"] } : {}),
    ...(typeof structured["outcome"] === "string" ? { outcome: structured["outcome"] } : {}),
    ...(providers.length > 0 ? { providers } : {}),
  };
}

/* -------------------------------------------------------------------------- */
/* Wrapping the L1S registration and the bench extension                      */
/* -------------------------------------------------------------------------- */

type AnyTool = ToolDefinition<any, any>;

export interface CompactRendererToolOptions {
  /** Prompt guidelines for the declared tool (LR: none; LPR: the P guideline). */
  readonly promptGuidelines?: readonly string[];
  readonly onEvidence?: (records: readonly CompactEvidenceRecord[]) => void;
}

/**
 * Decorates an L1S-shaped tool: delegates verbatim (including its offset param, reset to 0
 * when the requested offset was not issued for the current query/scope fingerprint), then
 * re-renders the product result's structured locations compactly. Errors and results
 * without structured locations keep the original render untouched.
 */
export function createCompactRendererTool(inner: AnyTool, options: CompactRendererToolOptions = {}): AnyTool {
  const issued = new Set<string>();
  const keyFor = (fp: CompactCursorFingerprint, offset: number) =>
    `${fp.query} ${fp.scope ?? ""} ${fp.revision ?? ""} ${offset}`;
  return {
    ...inner,
    ...(options.promptGuidelines !== undefined ? { promptGuidelines: [...options.promptGuidelines] } : {}),
    async execute(toolCallId: string, params: Record<string, unknown>, signal: unknown, onUpdate: unknown, ctx: unknown) {
      const fp = cursorFingerprint({
        query: typeof params["query"] === "string" ? params["query"] : "",
        ...(typeof params["scope"] === "string" ? { scope: params["scope"] } : {}),
      });
      const requestedOffset = typeof params["offset"] === "number" ? Math.max(0, Math.floor(params["offset"])) : 0;
      const effectiveOffset = requestedOffset > 0 && !issued.has(keyFor(fp, requestedOffset)) ? 0 : requestedOffset;
      const result = (await inner.execute(
        toolCallId,
        (effectiveOffset === requestedOffset ? params : { ...params, offset: effectiveOffset }) as never,
        signal as never,
        onUpdate as never,
        ctx as never,
      )) as unknown as Record<string, unknown>;
      if (result["isError"] === true || !isRecord(result["structuredContent"])) {
        return result as never; // original render preserved (non-resumable / no structured locations)
      }
      const structured = result["structuredContent"] as Record<string, unknown>;
      const locations = locationsFromExploreResult(structured) ?? locationsFromOperationsResult(structured);
      if (locations === undefined || locations.length === 0) {
        return result as never;
      }
      const coverage = coverageFromStructured(structured);
      const rendered = renderCompactLocations({
        locations,
        ...(coverage.completeness === "complete-within-scope" ? { total: locations.length } : {}),
        coverage,
        ...(typeof params["limit"] === "number" ? { explicitLimit: params["limit"] } : {}),
        offset: effectiveOffset,
        // The L1S schema carries a real offset, so a renderer cut is resumable by re-query.
        resumable: true,
        onEvidence: options.onEvidence,
      });
      if (rendered.nextOffset !== undefined) issued.add(keyFor(fp, rendered.nextOffset));
      const details = isRecord(result["details"]) ? result["details"] : {};
      return {
        ...result,
        content: [{ type: "text", text: rendered.text }],
        details: {
          ...details,
          compactRenderer: {
            state: rendered.state,
            shown: rendered.shown,
            ...(rendered.nextOffset !== undefined ? { nextOffset: rendered.nextOffset } : {}),
            ...(rendered.reason !== undefined ? { reason: rendered.reason } : {}),
            deliveredBytes: rendered.deliveredBytes,
            evidence: rendered.evidence,
          },
        },
      } as never;
    },
  } as AnyTool;
}

/** LR registers the wrapped L1S tool with no guidelines; LPR the same tool with P as its only guideline. */
export function lrRendererExtension(pi: ExtensionAPI): void {
  const variant = process.env[DISCOVERY_V1_ENV];
  const tool = createL1SSearchTool({});
  pi.registerTool(
    createCompactRendererTool(tool as AnyTool, {
      promptGuidelines: variant === "LPR" ? [P_GUIDELINE] : [],
    }),
  );
}

export default lrRendererExtension;
