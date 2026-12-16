import { MAX_ANNOTATION_LINE_CHARS, MAX_ANNOTATION_LINES, annotationBlock, hashLabel } from "../augmentation/index.ts";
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
  const sections = coverageSections(result, shown);
  if (sections.length === 0) {
    return undefined;
  }
  return fitCoverage(sections);
}

/** One statement of the coverage line: its name, its entries, and how its entries are separated. */
interface CoverageSection {
  /** `stale`, `limits` or `unresolved`; empty for the spans count, which reads as a sentence. */
  readonly name: string;
  readonly entries: readonly string[];
  readonly separator: string;
}

/**
 * Who gets the budget first when the line cannot hold everything.
 *
 * The claim order is not the reading order: an unresolved entry names a failure the block did not
 * retrieve **and why**, which a reader cannot reconstruct, while the spans count can be taken by
 * counting the span lines above it. So text stays in its familiar order and the budget is claimed in
 * this one.
 */
const COVERAGE_CLAIM_ORDER: readonly string[] = ["unresolved", "stale", "limits", ""];

const COVERAGE_PREFIX = "Failure coverage: ";

function coverageSections(result: FailureRetrievalResult, shown: number): CoverageSection[] {
  const sections: CoverageSection[] = [];
  if (shown < result.spans.length) {
    sections.push({
      name: "",
      entries: [`${String(shown)} of ${String(result.spans.length)} verified spans shown`],
      separator: ", ",
    });
  }
  if (result.stale.length > 0) {
    sections.push({
      name: "stale",
      entries: result.stale.map((stale) => `${stale.relativePath}:${String(stale.startLine)} ${stale.reason}`),
      separator: ", ",
    });
  }
  if (result.limits.length > 0) {
    sections.push({ name: "limits", entries: result.limits, separator: ", " });
  }
  if (result.unresolved.length > 0) {
    sections.push({ name: "unresolved", entries: result.unresolved, separator: "; " });
  }
  return sections;
}

/** The line as it would read with `kept[n]` entries of section `n`; `-1` omits the section. */
function coverageText(sections: readonly CoverageSection[], kept: readonly number[]): string {
  const parts: string[] = [];
  for (const [index, section] of sections.entries()) {
    const count = kept[index] ?? -1;
    if (count < 0) {
      continue;
    }
    const label = section.name === "" ? "" : `${section.name}: `;
    if (count === 0) {
      parts.push(`${label}${String(section.entries.length)} not shown`);
      continue;
    }
    const listed = section.entries.slice(0, count).join(section.separator);
    const dropped = section.entries.length - count;
    const omitted = dropped > 0 ? `${section.separator}+${String(dropped)} more` : "";
    parts.push(`${label}${listed}${omitted}`);
  }
  return parts.length === 0 ? "" : `${COVERAGE_PREFIX}${parts.join("; ")}.`;
}

/**
 * The one coverage line, assembled so that no cut can land inside an entry or inside a count.
 *
 * The block bounds a line at `MAX_ANNOTATION_LINE_CHARS` and its renderer cuts the tail at that
 * bound, so anything written over the bound is not shown — the reader gets `+1 m` of an omission it
 * cannot count, or a sentence that stops before its reason. This assembles the line under the bound
 * instead: whole entries only, an intact `+N more` for what did not fit, `N not shown` for a section
 * with nothing kept, and a section that cannot even say that is left out rather than written as a
 * fragment. Entries are accepted one at a time in claim order and each acceptance is re-rendered, so
 * the final line is a state that was checked, not one that was hoped for.
 */
function fitCoverage(sections: readonly CoverageSection[]): string | undefined {
  const kept = sections.map(() => 0);
  const active = sections.map(() => true);
  const render = (): string => {
    const live = kept.map((count, index) => (active[index] === true ? count : -1));
    return coverageText(sections, live);
  };
  const fits = (): boolean => {
    const text = render();
    return text.length > 0 && text.length <= MAX_ANNOTATION_LINE_CHARS;
  };
  // A section that cannot be named at all inside the bound is the first thing to go, and the least
  // important section is the one whose claim is weakest.
  for (const name of [...COVERAGE_CLAIM_ORDER].reverse()) {
    if (fits()) break;
    const index = sections.findIndex((section) => section.name === name);
    if (index !== -1) active[index] = false;
  }
  if (!fits()) {
    return undefined;
  }
  for (const name of COVERAGE_CLAIM_ORDER) {
    const index = sections.findIndex((section) => section.name === name);
    const section = sections[index];
    if (section === undefined || active[index] !== true) continue;
    while ((kept[index] ?? 0) < section.entries.length) {
      kept[index] = (kept[index] ?? 0) + 1;
      if (!fits()) {
        kept[index] = (kept[index] ?? 0) - 1;
        break;
      }
    }
  }
  return render();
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
