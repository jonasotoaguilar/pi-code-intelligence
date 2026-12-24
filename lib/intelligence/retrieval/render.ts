import type { ExploreGroup, ExploreItem, ExploreProviderReport, ExploreResult } from "../../../contracts/tools.ts";
import { EXPLORE_EMPTY_STATEMENT } from "../../../contracts/tools.ts";
import { estimateRenderedTokens } from "./budgets.ts";

/**
 * Model-visible rendering of an `explore` result (TOOL_CONTRACTS §3).
 *
 * Labels are stable and predictable, a group order is fixed, primary source lines are shown with a
 * line-number gutter so the exact bytes stay recognizable, and every gap is printed: unresolved
 * identifiers, limitations, provider states and the token estimate.
 *
 * Efficiency shape (T8): per-item group prefixes stay (they are the greppable/parseable location
 * lines other consumers read), but everything repeated around them is stated once — the test
 * static-match caveat once per test group, per-group shown counts in the footer, and overlapping
 * excerpt lines for one file delivered once. A complete footer is one compact Coverage line.
 * The Budget number prices the exact rendered bytes (labels, gutters, headers, footers), and a
 * decisive Stop line is always the last line.
 */

const GUTTER = (line: number): string => `  ${String(line)} | `;

/** The once-per-test-group caveat line (test items themselves carry no repeated suffix). */
export const TEST_GROUP_NOTE = "Test candidate (static match, not coverage):";

function itemLabels(item: ExploreItem): string {
  const labels: string[] = [];
  // `inferred` is the normal state of a graph edge; only an ambiguity needs a warning label.
  if (item.confidence === "ambiguous") {
    labels.push(item.confidence);
  }
  if (item.freshness !== "current") {
    labels.push(item.freshness);
  }
  return labels.length === 0 ? "" : ` [${labels.join(", ")}]`;
}

function location(item: ExploreItem): string {
  return `${item.relativePath}:${String(item.startLine)}-${String(item.endLine)}`;
}

const GROUP_PREFIX: Readonly<Record<ExploreItem["group"], string>> = {
  primary: "Primary implementation",
  contract: "Contract",
  caller: "Caller",
  dependency: "Dependency",
  test: "Test candidate",
  reference: "Reference",
};

function labelOf(group: ExploreGroup, item: ExploreItem): string {
  // A knowledge pool carries its content kind in the group label (TOOL_CONTRACTS §2), so a
  // documented constraint is never printed as generic code reference. Every other group keeps the
  // stable shipped prefix, so a disabled capability never changes a rendered byte.
  const knowledge = group.group === "reference" && group.label !== GROUP_PREFIX.reference;
  return knowledge ? group.label : GROUP_PREFIX[item.group];
}

function itemLine(group: ExploreGroup, item: ExploreItem): string {
  const parts = [location(item)];
  if (item.symbol !== undefined) {
    parts.push(`— ${item.symbol}`);
  }
  if (item.relatedSymbol !== undefined) {
    parts.push(`→ ${item.relatedSymbol}`);
  }
  if (item.signature !== undefined && item.signature.length > 0) {
    parts.push(`— ${item.signature}`);
  }
  return `${labelOf(group, item)}: ${parts.join(" ")}${itemLabels(item)}`;
}

/**
 * Identity of one delivered source line: path, gutter number and exact text. Overlapping
 * excerpts of one file (context>0 neighbours, or a primary snippet meeting a caller excerpt)
 * deliver the line once instead of paying its bytes again per item.
 */
export function snippetLineKeys(item: ExploreItem): string[] {
  if (item.snippet === undefined) {
    return [];
  }
  const body = item.snippet.endsWith("\n") ? item.snippet.slice(0, -1) : item.snippet;
  const firstLine = item.snippetStartLine ?? item.startLine;
  return body.split("\n").map((text, index) => `${item.relativePath}\0${String(firstLine + index)}\0${text}`);
}

function snippetLines(item: ExploreItem, delivered: ReadonlySet<string>): string[] {
  if (item.snippet === undefined) {
    return [];
  }
  const body = item.snippet.endsWith("\n") ? item.snippet.slice(0, -1) : item.snippet;
  // A context-expanded excerpt starts before the item range; its gutter follows the excerpt,
  // while a plain snippet (no snippetStartLine) starts at the item's own first line.
  const firstLine = item.snippetStartLine ?? item.startLine;
  const keys = snippetLineKeys(item);
  return body
    .split("\n")
    .map((text, index) => `${GUTTER(firstLine + index)}${text}`)
    .filter((_line, index) => !delivered.has(keys[index] as string));
}

/**
 * The exact lines one item renders, given the source lines already delivered earlier in the
 * result. Shaping prices this, and the renderer prints this, so the charged bytes and the
 * printed bytes can never drift apart.
 */
export function renderItemLines(group: ExploreGroup, item: ExploreItem, delivered: ReadonlySet<string>): string[] {
  const lines = [itemLine(group, item), ...snippetLines(item, delivered)];
  if (item.snippetTruncated === true) {
    lines.push("  … snippet truncated by the per-item line budget");
  }
  return lines;
}

function providerLine(provider: ExploreProviderReport): string {
  const detail = provider.detail === undefined ? "" : ` — ${provider.detail}`;
  return `${provider.name} (${provider.role}) ${provider.status}${detail}`;
}

function providersText(result: ExploreResult): string {
  return result.coverage.providers.map(providerLine).join("; ");
}

/** Per-group shown counts, compact: `primary 1, caller 2`. Knowledge kinds keep their label. */
function shownCounts(result: ExploreResult): string {
  if (result.groups.length === 0 || result.groups.every((group) => group.items.length === 0)) {
    return "none";
  }
  return result.groups
    .filter((group) => group.items.length > 0)
    .map((group) => {
      const name =
        group.group === "reference" && group.label !== GROUP_PREFIX.reference ? group.label : group.group;
      return `${name} ${String(group.items.length)}`;
    })
    .join(", ");
}

function outcomeLine(result: ExploreResult): string | undefined {
  const message = result.message === undefined ? "" : ` ${result.message}`;
  switch (result.outcome) {
    case "empty":
      return `Result: EMPTY — ${EXPLORE_EMPTY_STATEMENT}`;
    case "denied":
      return `Denied:${message.length === 0 ? " the requested scope is not readable" : message}`;
    case "cancelled":
      return `Cancelled:${message.length === 0 ? " the call was cancelled" : message}`;
    case "timeout":
      return `Timed out:${message.length === 0 ? " the retrieval budget was spent" : message}`;
    case "error":
      return `Error:${message.length === 0 ? " the retrieval pipeline failed" : message}`;
    default:
      return undefined;
  }
}

/**
 * The decisive final line, consistent with the coverage above it: stop on complete, a named
 * next action on partial, and empty never upgraded to proof of absence.
 */
function stopLine(result: ExploreResult): string {
  switch (result.outcome) {
    case "denied":
      return "Stop: denied — fix the denied scope above; this is not an empty result.";
    case "cancelled":
      return "Stop: cancelled — retry only with a narrower or explicit request; this is not an empty result.";
    case "timeout":
      return "Stop: timed out — narrow the scope or query; incomplete coverage is not proof of absence.";
    case "error":
      return "Stop: error — do not claim evidence from this call.";
    default:
      break;
  }
  // Pagination partiality outranks empty/complete: an offset past the end over zero entries
  // (or any search-pagination limit) is a partial page, never an empty or complete stop.
  if (result.coverage.limits.some((limit) => limit.startsWith("search-pagination:offset-past-end"))) {
    return "Stop: partial — this offset is past the end (see the notice above); no entries are shown on this page, so do not claim complete-within-scope from it.";
  }
  if (result.coverage.limits.some((limit) => limit.startsWith("search-pagination:offset-skipped"))) {
    return "Stop: partial — leading entries were skipped by offset (see the search-pagination limit above); this page alone is not complete-within-scope.";
  }
  if (result.coverage.limits.some((limit) => limit.startsWith("search-pagination:"))) {
    return "Stop: partial — page the remaining entries by offset (see the search-pagination limit above); do not claim completeness from this page.";
  }
  if (result.outcome === "empty") {
    return "Stop: empty — no matching evidence within scope/coverage; empty is not proof of absence.";
  }
  if (isCompleteResult(result)) {
    return "Stop: complete-within-scope — stop; no limits or unresolved gaps.";
  }
  return "Stop: partial — act on the named limit/unresolved above once (narrow scope or query the gap); do not claim completeness, and partial is not proof of absence.";
}

/** One completeness predicate for both Stop and footer: a complete coverage label alone never hides gaps. */
function isCompleteResult(result: ExploreResult): boolean {
  return (
    result.coverage.completeness === "complete-within-scope" &&
    result.coverage.unresolved.length === 0 &&
    result.coverage.limits.length === 0 &&
    !result.coverage.truncated
  );
}

function renderWithEstimate(result: ExploreResult, estimatedTokens: number): string {
  const lines: string[] = [];
  const heading = outcomeLine(result);
  if (heading !== undefined) {
    lines.push(heading);
  }
  if (result.scope !== undefined) {
    lines.push(`Scope: ${result.scope}`);
  }
  const delivered = new Set<string>();
  for (const group of result.groups) {
    if (group.group === "test" && group.items.length > 0) {
      lines.push(TEST_GROUP_NOTE);
    }
    for (const item of group.items) {
      lines.push(...renderItemLines(group, item, delivered));
      for (const key of snippetLineKeys(item)) {
        delivered.add(key);
      }
    }
  }
  const budgetText = `Budget: ~${String(estimatedTokens)} model-visible tokens (estimate, bytes/4)`;
  const complete = isCompleteResult(result);
  if (complete) {
    // Compact complete footer: one Coverage line carries completeness, shown counts, providers
    // and the budget; there are no gaps to list, so no Unresolved/Limitations lines exist.
    const providers = providersText(result);
    lines.push(
      `Coverage: complete-within-scope; shown: ${shownCounts(result)}${providers.length === 0 ? "" : `; providers: ${providers}`}; ${budgetText}`,
    );
  } else {
    for (const entry of result.coverage.unresolved) {
      lines.push(`Unresolved: ${entry}`);
    }
    for (const limit of result.coverage.limits) {
      lines.push(`Limitations: ${limit}`);
    }
    const truncated = result.coverage.truncated ? "; truncated" : "";
    lines.push(`Coverage: ${result.coverage.completeness}${truncated}; shown: ${shownCounts(result)}`);
    if (result.coverage.providers.length > 0) {
      lines.push(`providers: ${providersText(result)}`);
    }
    lines.push(budgetText);
  }
  lines.push(stopLine(result));
  return lines.join("\n");
}

export function formatExploreResult(result: ExploreResult, pricedPrefix = ""): string {
  // The Budget number prices the exact rendered text, footer included; iterate to a fixed point
  // because the number's own digits are part of the priced bytes. A caller that prepends its
  // own route header passes that prefix here, so the Budget prices the COMPLETE visible
  // response (header + body), while the returned text stays the body the caller appends it to.
  let estimated = result.coverage.estimatedTokens;
  let text = renderWithEstimate(result, estimated);
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const priced = estimateRenderedTokens(pricedPrefix + text);
    if (priced === estimated) {
      break;
    }
    estimated = priced;
    text = renderWithEstimate(result, estimated);
  }
  return text;
}
