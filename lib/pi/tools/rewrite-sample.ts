/**
 * The pure bounded change-sample machinery of the rewrite preview, isolated from the
 * preview factory in `rewrite.ts` so its anchoring and omitted-count arithmetic can be
 * reviewed and tested directly. This module owns only the sample: building the bounded
 * before/after snippets around the first change of one already-matched file, without
 * materializing the full transformed text. File opening, matching, enumeration and
 * coverage reporting stay with the caller; the line-ending and offset rules are the
 * shared ones in `literal-replacements.ts`, restated arithmetically over every match
 * before any sample text is sliced.
 */

import { normalizedToOriginalOffsets } from "./literal-replacements.ts";

/** Characters one before/after snippet of a target's preview may carry. */
export const REWRITE_PREVIEW_MAX_PREVIEW_CHARS = 1_024;

/**
 * Worst-case transformed characters per file above which the preview still renders its bounded
 * change sample but flags `outputExceedsBound`. The guard is computed before any replacement
 * text is built; the preview never materializes the full transformed text at any size.
 */
export const REWRITE_PREVIEW_MAX_OUTPUT_CHARS_PER_FILE = 1_048_576;

/** Original characters of context shown before the first change in each snippet. */
export const REWRITE_PREVIEW_SNIPPET_CONTEXT_CHARS = 384;

export interface ChangeSample {
  readonly beforePreview: string;
  readonly afterPreview: string;
  readonly omittedBeforeChars: number;
  readonly omittedOriginalAfterChars: number;
  readonly omittedAfterChars: number;
  readonly transformedLengthChars: number;
  readonly outputExceedsBound: boolean;
}

/**
 * The one shared original-coordinate layout of a matched file: exact transformed length and
 * worst-case output bound, plus the original-span and line-ending lookups both surfaces need.
 */
export interface RewriteMatchLayout {
  readonly transformedLengthChars: number;
  readonly outputExceedsBound: boolean;
  readonly originalStart: (match: number) => number;
  readonly originalEnd: (match: number) => number;
  readonly lineEndingAt: (offset: number) => string;
}

/**
 * One matched span in LF-normalized coordinates with its own rendered replacement: the
 * generic form literal matches (uniform length and replacement) and AST matches (variable
 * spans and rendered templates) both reduce to.
 */
export interface RewriteSpan {
  readonly start: number;
  readonly end: number;
  readonly replacement: string;
}

/**
 * Lays matches out in original coordinates exactly once. Occurrence offsets are in
 * LF-normalized coordinates; the original span and the line-ending-adapted replacement length
 * of each match follow the same rules as the shared splice in `literal-replacements.ts`
 * (untouched segments keep their bytes, a replacement's `\n`s take the ending of the line it
 * lands on). The removed span is the true original span, so a CRLF-spanning match subtracts
 * more than its normalized length. Both the preview sample and apply preflight use this one
 * calculation, arithmetically over every match, without materializing the transformed text.
 */
export function layoutRewriteMatches(
  content: string,
  matches: readonly number[],
  normalizedOldLength: number,
  normalizedNew: string,
): RewriteMatchLayout {
  return layoutRewriteSpans(
    content,
    matches.map((match) => ({ start: match, end: match + normalizedOldLength, replacement: normalizedNew })),
  );
}

/**
 * One matched span reduced to arithmetic only: normalized span plus its rendered
 * replacement's length and line-feed count. Lets the layout (transformed length, output
 * bound) be computed for retained or dropped rendered text alike — over-bound AST targets
 * keep only these shapes, never every rendered replacement string.
 */
export interface RewriteSpanShape {
  readonly start: number;
  readonly end: number;
  readonly renderedLength: number;
  readonly lfCount: number;
}

/** Line-feed count of a text, without allocating. */
export function countLineFeeds(text: string): number {
  let count = 0;
  for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1)) count += 1;
  return count;
}

/**
 * The generic-span layout: `originalStart`/`originalEnd` index spans, and each span's own
 * replacement drives the transformed-length and worst-case output arithmetic.
 */
export function layoutRewriteSpans(content: string, spans: readonly RewriteSpan[]): RewriteMatchLayout {
  return layoutRewriteSpanShapes(
    content,
    spans.map((span) => ({
      start: span.start,
      end: span.end,
      renderedLength: span.replacement.length,
      lfCount: countLineFeeds(span.replacement),
    })),
  );
}

/**
 * The shape-only layout behind `layoutRewriteSpans`: identical arithmetic driven by each
 * shape's rendered length/line-feed count instead of retained replacement strings.
 */
export function layoutRewriteSpanShapes(content: string, shapes: readonly RewriteSpanShape[]): RewriteMatchLayout {
  const hasCr = content.includes("\r");
  const offsets = hasCr ? normalizedToOriginalOffsets(content) : undefined;
  const originalStart = (match: number): number =>
    offsets === undefined
      ? (shapes[match]?.start ?? content.length)
      : (offsets[shapes[match]?.start ?? content.length] ?? content.length);
  const originalEnd = (match: number): number =>
    offsets === undefined
      ? (shapes[match]?.end ?? content.length)
      : (offsets[shapes[match]?.end ?? content.length] ?? content.length);

  // Line-ending lookup over precomputed newline positions (bounded by the per-file byte cap),
  // so the per-match length arithmetic stays linear even with matches at nearly every offset.
  const newlinePositions: number[] = [];
  if (hasCr) {
    for (let at = content.indexOf("\n"); at !== -1; at = content.indexOf("\n", at + 1)) {
      newlinePositions.push(at);
    }
  }
  const lineEndingAt = (offset: number): string => {
    if (!hasCr) return "\n";
    let low = 0;
    let high = newlinePositions.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if ((newlinePositions[mid] as number) < offset) low = mid + 1;
      else high = mid;
    }
    if (low < newlinePositions.length) {
      const at = newlinePositions[low] as number;
      return at > 0 && content[at - 1] === "\r" ? "\r\n" : "\n";
    }
    if (low > 0) {
      const at = newlinePositions[low - 1] as number;
      return at > 0 && content[at - 1] === "\r" ? "\r\n" : "\n";
    }
    return "\r";
  };
  // Only a CRLF ending grows a replacement (each `\n` becomes two characters); a lone-CR
  // ending replaces `\n` with `\r` at equal length, exactly as the shared splice builds it.
  // The worst case assumes every replacement lands on a CRLF line and grows by its full
  // line-feed count, so the bound never depends on where matches happen to sit.
  const effectiveNewLengthAt = (spanIndex: number): number => {
    const shape = shapes[spanIndex];
    const renderedLength = shape?.renderedLength ?? 0;
    return lineEndingAt(originalStart(spanIndex)) === "\r\n" ? renderedLength + (shape?.lfCount ?? 0) : renderedLength;
  };

  // The removed span is measured in original characters: a match containing CRLF pairs is
  // longer in the original than its normalized length.
  let effectiveTotal = 0;
  let removedSpanTotal = 0;
  let worstCaseReplacementTotal = 0;
  for (let index = 0; index < shapes.length; index += 1) {
    const start = originalStart(index);
    effectiveTotal += effectiveNewLengthAt(index);
    const shape = shapes[index];
    worstCaseReplacementTotal += (shape?.renderedLength ?? 0) + (shape?.lfCount ?? 0);
    removedSpanTotal += originalEnd(index) - start;
  }
  const transformedLengthChars = content.length - removedSpanTotal + effectiveTotal;
  const worstCaseOutputChars = content.length - removedSpanTotal + worstCaseReplacementTotal;
  const outputExceedsBound = worstCaseOutputChars > REWRITE_PREVIEW_MAX_OUTPUT_CHARS_PER_FILE;
  return { transformedLengthChars, outputExceedsBound, originalStart, originalEnd, lineEndingAt };
}

/**
 * Builds the bounded before/after sample around the first change without materializing the
 * full transformed text, rendering from the shared `layoutRewriteMatches` coordinates. The
 * sample itself stops at the preview bound, slicing at most one oversized replacement.
 */
export function buildChangeSample(
  content: string,
  bom: string,
  matches: readonly number[],
  normalizedOldLength: number,
  normalizedNew: string,
): ChangeSample {
  return buildSpansChangeSample(
    content,
    bom,
    matches.map((match) => ({ start: match, end: match + normalizedOldLength, replacement: normalizedNew })),
  );
}

/** Precomputed whole-file totals for a sample rendered from a retained prefix of spans. */
export interface ChangeSampleTotals {
  readonly transformedLengthChars: number;
  readonly outputExceedsBound: boolean;
}

/**
 * The generic-span form of `buildChangeSample`: spans are in LF-normalized coordinates,
 * sorted and non-overlapping, and the sample anchors at the first span's start (the first
 * AST change) with the same bounded-window and omitted-count arithmetic. `totals` overrides
 * the layout's whole-file figures when `spans` is only the bounded prefix the sample window
 * can reach (over-bound AST targets retain no full span set); the layout still resolves
 * original coordinates and line endings for the spans that are present.
 */
export function buildSpansChangeSample(
  content: string,
  bom: string,
  spans: readonly RewriteSpan[],
  totals?: ChangeSampleTotals,
): ChangeSample {
  const layout = layoutRewriteSpans(content, spans);
  const { originalStart, originalEnd, lineEndingAt } = layout;
  const transformedLengthChars = totals?.transformedLengthChars ?? layout.transformedLengthChars;
  const outputExceedsBound = totals?.outputExceedsBound ?? layout.outputExceedsBound;

  const firstOriginalStart = originalStart(0);
  const startOriginal = Math.max(0, firstOriginalStart - REWRITE_PREVIEW_SNIPPET_CONTEXT_CHARS);
  const bomPrefix = bom !== "" && startOriginal === 0 ? bom : "";
  const budget = REWRITE_PREVIEW_MAX_PREVIEW_CHARS - bomPrefix.length;

  let sample = "";
  let position = startOriginal;
  for (let index = 0; index < spans.length; index += 1) {
    if (sample.length >= budget) break;
    const matchStart = originalStart(index);
    const matchEnd = originalEnd(index);
    if (matchStart > position) {
      const take = Math.min(matchStart - position, budget - sample.length);
      sample += content.slice(position, position + take);
      position += take;
      if (position < matchStart) break;
    }
    const ending = lineEndingAt(matchStart);
    const spanReplacement = spans[index]?.replacement ?? "";
    const replacement = ending === "\n" ? spanReplacement : spanReplacement.replaceAll("\n", ending);
    const takeReplacement = Math.min(replacement.length, budget - sample.length);
    sample += replacement.slice(0, takeReplacement);
    position = matchEnd;
    if (takeReplacement < replacement.length) break;
  }
  if (sample.length < budget) {
    sample += content.slice(position, position + (budget - sample.length));
  }

  const omittedBeforeChars = startOriginal;
  const omittedAfterChars = transformedLengthChars - (omittedBeforeChars + sample.length);
  return {
    beforePreview: bomPrefix + content.slice(startOriginal, startOriginal + budget),
    afterPreview: bomPrefix + sample,
    omittedBeforeChars,
    omittedOriginalAfterChars: Math.max(0, content.length - startOriginal - budget),
    omittedAfterChars,
    transformedLengthChars,
    outputExceedsBound,
  };
}
