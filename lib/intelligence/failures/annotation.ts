import { MAX_ANNOTATION_LINES, annotationBlock, hashLabel } from "../augmentation/index.ts";
import type { FailureRetrievalResult } from "./retrieve.ts";

/**
 * What E04 has to say about a capture, in the E02 annotation block and nothing else.
 *
 * A Bash capture's native text is never rewritten: this block is appended after it, and the bytes
 * the host produced stay an exact prefix. The block is a pointer, not the answer — the exact current
 * source of the failures that moved, the location it was verified at, and the hash it was verified
 * against, so a reader can check the claim itself.
 *
 * Everything stated here restates a field of the retrieval result: a verified span, a limit, a stale
 * location or an unresolved one. Nothing is recomputed, and nothing is claimed when the derivation
 * produced no new or modified failure: an empty delimiter pair is never emitted.
 */

/** One line never carries more than the block allows, and never a newline of its own. */
function oneLine(value: string): string {
  return value.replace(/[\r\n\t]+/gu, " ").replace(/\s{2,}/gu, " ").trim();
}

function countsLine(result: FailureRetrievalResult): string | undefined {
  const counts = result.counts;
  if (counts === undefined) {
    return undefined;
  }
  return (
    `Failures: ${String(counts.new)} new, ${String(counts.modified)} modified, ${String(counts.fixed)} fixed, ` +
    `${String(counts.unchanged)} unchanged from the stored comparison of this operation; exact current ` +
    "source is retrieved for new and modified failures only."
  );
}

/** One verified span: where it is, what failed there, and the current line itself. */
function spanLine(span: FailureRetrievalResult["spans"][number]): string {
  const change = span.change === "new" ? "New" : "Modified";
  return (
    `${change} failure source ${span.relativePath}:${String(span.startLine)} ` +
    `(${hashLabel(span.contentHash)}): ${span.identity} — current line: ${oneLine(span.text)}`
  );
}

/** Everything the block could not show, stated instead of dropped. */
function coverageLine(result: FailureRetrievalResult, shown: number): string | undefined {
  const parts: string[] = [];
  if (shown < result.spans.length) {
    parts.push(`${String(shown)} of ${String(result.spans.length)} verified spans shown`);
  }
  if (result.stale.length > 0) {
    const locations = result.stale
      .map((stale) => `${stale.relativePath}:${String(stale.startLine)} ${stale.reason}`);
    parts.push(`stale: ${locations.join(", ")}`);
  }
  if (result.limits.length > 0) {
    parts.push(`limits: ${result.limits.join(", ")}`);
  }
  if (result.unresolved.length > 0) {
    parts.push(`unresolved: ${result.unresolved.join("; ")}`);
  }
  return parts.length === 0 ? undefined : `Failure coverage: ${parts.join("; ")}.`;
}

/**
 * The block's lines, at most `MAX_ANNOTATION_LINES`: the comparison's counters, the verified spans
 * that fit, and one coverage line for everything else. A capture the comparison found no new or
 * modified failure in emits nothing at all: a fixed failure retrieves no source, so there is no
 * failure statement to make and an empty delimiter pair is never written.
 */
export function failureAnnotationLines(result: FailureRetrievalResult): string[] {
  const counts = countsLine(result);
  if (counts === undefined || result.anchors.length === 0) {
    return [];
  }
  // Two lines are always left for the counters and for the coverage statement when there is one.
  const roomyBudget = MAX_ANNOTATION_LINES - 1;
  const tightBudget = Math.max(0, MAX_ANNOTATION_LINES - 2);
  const needsCoverage =
    result.stale.length > 0 || result.limits.length > 0 || result.unresolved.length > 0 ||
    result.spans.length > tightBudget;
  const budget = needsCoverage ? tightBudget : roomyBudget;
  const shown = result.spans.slice(0, budget);
  const lines = [counts, ...shown.map(spanLine)];
  const coverage = coverageLine(result, shown.length);
  if (coverage !== undefined) {
    lines.push(coverage);
  }
  return lines.slice(0, MAX_ANNOTATION_LINES);
}

/** The delimited block for one retrieval, or `undefined` when there is nothing verified to say. */
export function failureAnnotationBlock(result: FailureRetrievalResult): string | undefined {
  return annotationBlock(failureAnnotationLines(result));
}
