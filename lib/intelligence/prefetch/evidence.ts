/**
 * The evidence block a scoped task prefetch may inject, and the rule that decides it is worth one.
 *
 * Only locations are published — a path, a line range and the code name when the provider knew
 * one. Source text is deliberately left out: the model can read the file itself, and prompt bytes
 * are the scarce resource this arm exists to spend carefully.
 *
 * A location is **strong** when the path it points at is source, a contract or a test. It is
 * **weak** when every location is a configuration or documentation mention of the name: that is
 * exactly what the model's own `grep` would return, so injecting it would add nothing. With no
 * strong location the arm injects nothing at all.
 *
 * The rendered block is bounded twice: by the number of locations and by its byte length. A
 * location that does not fit is dropped whole (a line range cut in half would name the wrong
 * code), and the omissions are stated in the block itself.
 */

import type { ExploreGroupName, ExploreItem, ExploreResult } from "../../../contracts/tools.ts";
import { classifyPath } from "../ranking/select.ts";
import { mergePrefetchCaps, type PrefetchCaps } from "./caps.ts";
import type { PrefetchNames } from "./extract.ts";

/** The heading every evidence block starts with; it names no task text of its own. */
const EVIDENCE_HEADING = "Prefetched evidence for the names this task uses:";

/** Extensions whose content is prose about code rather than code. */
const PROSE_SUFFIX = /\.(?:md|mdx|markdown|txt|rst|adoc)$/iu;

export interface PrefetchEvidenceItem {
  readonly relativePath: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly group: ExploreGroupName;
  readonly symbol?: string;
  readonly relatedSymbol?: string;
}

export type PrefetchEvidenceStatus = "found" | "weak" | "empty";

export interface PrefetchEvidence {
  readonly status: PrefetchEvidenceStatus;
  readonly items: readonly PrefetchEvidenceItem[];
  /** Why nothing was published; absent exactly when the status is `found`. */
  readonly reason?: string;
  /** The block to append; present exactly when the status is `found`. */
  readonly text?: string;
  readonly bytes: number;
}

interface Collected extends PrefetchEvidenceItem {
  /** Source, contract or test evidence rather than a documentation or configuration mention. */
  readonly strong: boolean;
  /** The location is inside a path the task named, or carries a symbol it named. */
  readonly named: boolean;
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function isStrong(relativePath: string): boolean {
  if (PROSE_SUFFIX.test(relativePath)) {
    return false;
  }
  return classifyPath(relativePath) !== "config";
}

function isNamed(
  item: { readonly relativePath: string; readonly symbol?: string },
  names: PrefetchNames,
): boolean {
  if (names.paths.some((path) => item.relativePath === path || item.relativePath.startsWith(`${path}/`))) {
    return true;
  }
  if (item.symbol === undefined) {
    return false;
  }
  const bare = item.symbol.split(/\.|::/u).at(-1) ?? item.symbol;
  return names.symbols.some((symbol) => {
    const namedBare = symbol.split(/\.|::/u).at(-1) ?? symbol;
    return symbol === item.symbol || namedBare.toLowerCase() === bare.toLowerCase();
  });
}

function collect(results: readonly ExploreResult[], names: PrefetchNames): Collected[] {
  const collected = new Map<string, Collected>();
  for (const result of results) {
    for (const group of result.groups) {
      for (const item of group.items as readonly ExploreItem[]) {
        const key = `${item.relativePath}:${String(item.startLine)}-${String(item.endLine)}`;
        if (collected.has(key)) {
          continue;
        }
        const candidate: PrefetchEvidenceItem = {
          relativePath: item.relativePath,
          startLine: item.startLine,
          endLine: item.endLine,
          group: group.group,
          ...(item.symbol === undefined ? {} : { symbol: item.symbol }),
          ...(item.relatedSymbol === undefined ? {} : { relatedSymbol: item.relatedSymbol }),
        };
        collected.set(key, {
          ...candidate,
          strong: isStrong(item.relativePath),
          named: isNamed(candidate, names),
        });
      }
    }
  }
  // Deterministic order: what the task named first, then path and line, so two runs over the same
  // evidence render the same bytes.
  return [...collected.values()].sort(
    (left, right) =>
      Number(right.named) - Number(left.named) ||
      left.relativePath.localeCompare(right.relativePath) ||
      left.startLine - right.startLine ||
      left.endLine - right.endLine,
  );
}

function itemLine(item: PrefetchEvidenceItem): string {
  const target =
    item.symbol === undefined
      ? item.relatedSymbol === undefined
        ? ""
        : ` → ${item.relatedSymbol}`
      : ` — ${item.symbol}`;
  const test = item.group === "test" ? " (test candidate)" : "";
  return `  ${item.relativePath}:${String(item.startLine)}-${String(item.endLine)}${target}${test}`;
}

function render(
  items: readonly PrefetchEvidenceItem[],
  caps: PrefetchCaps,
): { text: string; bytes: number; kept: number } {
  const lines = items.map(itemLine);
  let text = EVIDENCE_HEADING;
  let bytes = byteLength(EVIDENCE_HEADING);
  let kept = 0;
  for (const line of lines) {
    if (kept >= caps.maxItems) {
      break;
    }
    const cost = 1 + byteLength(line);
    if (bytes + cost > caps.maxBytes) {
      break;
    }
    text += `\n${line}`;
    bytes += cost;
    kept += 1;
  }
  const omitted = lines.length - kept;
  if (omitted > 0) {
    const note = `  … ${String(omitted)} more location${omitted === 1 ? "" : "s"} omitted by the prefetch bound`;
    const cost = 1 + byteLength(note);
    if (bytes + cost <= caps.maxBytes) {
      text += `\n${note}`;
      bytes += cost;
    }
  }
  return { text, bytes, kept };
}

/**
 * The evidence block one gather may publish, or the reason it may not.
 *
 * `results` are the retrieval outcomes for the symbols the task named; nothing here queries a
 * provider, so the decision is a pure function of what was already gathered and the caps.
 */
export function composePrefetchEvidence(
  results: readonly ExploreResult[],
  names: PrefetchNames,
  options: Partial<PrefetchCaps> | undefined = undefined,
): PrefetchEvidence {
  const caps = mergePrefetchCaps(options);
  const collected = collect(results, names);
  if (collected.length === 0) {
    return { status: "empty", items: [], bytes: 0, reason: "no provider returned a location for the named symbols" };
  }
  const strong = collected.filter((item) => item.strong);
  if (strong.length === 0) {
    return {
      status: "weak",
      items: [],
      bytes: 0,
      reason: "every match is a configuration or documentation mention, which the model can find itself",
    };
  }
  const kept = strong.slice(0, caps.maxItems);
  const { text, bytes, kept: published } = render(strong, caps);
  if (published === 0) {
    return {
      status: "empty",
      items: [],
      bytes: 0,
      reason: `the evidence did not fit the ${String(caps.maxBytes)}-byte prefetch bound`,
    };
  }
  return {
    status: "found",
    items: kept.slice(0, published),
    text,
    bytes,
  };
}
