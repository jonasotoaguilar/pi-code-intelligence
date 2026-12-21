import type { ExploreGroup, ExploreItem, ExploreProviderReport, ExploreResult } from "../../../contracts/tools.ts";
import { EXPLORE_EMPTY_STATEMENT } from "../../../contracts/tools.ts";

/**
 * Model-visible rendering of an `explore` result (TOOL_CONTRACTS §3).
 *
 * Labels are stable and predictable, a group order is fixed, primary source lines are shown with a
 * line-number gutter so the exact bytes stay recognizable, and every gap is printed: unresolved
 * identifiers, limitations, provider states and the token estimate.
 */

const GUTTER = (line: number): string => `  ${String(line)} | `;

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
  let line = `${labelOf(group, item)}: ${parts.join(" ")}`;
  if (item.group === "test") {
    line += " (static match, not coverage)";
  }
  line += itemLabels(item);
  return line;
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

function snippetLines(item: ExploreItem): string[] {
  if (item.snippet === undefined) {
    return [];
  }
  const body = item.snippet.endsWith("\n") ? item.snippet.slice(0, -1) : item.snippet;
  // A context-expanded excerpt starts before the item range; its gutter follows the excerpt,
  // while a plain snippet (no snippetStartLine) starts at the item's own first line.
  const firstLine = item.snippetStartLine ?? item.startLine;
  return body
    .split("\n")
    .map((text, index) => `${GUTTER(firstLine + index)}${text}`);
}

function providerLine(provider: ExploreProviderReport): string {
  const detail = provider.detail === undefined ? "" : ` — ${provider.detail}`;
  return `${provider.name} (${provider.role}) ${provider.status}${detail}`;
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

export function formatExploreResult(result: ExploreResult): string {
  const lines: string[] = [];
  const heading = outcomeLine(result);
  if (heading !== undefined) {
    lines.push(heading);
  }
  if (result.scope !== undefined) {
    lines.push(`Scope: ${result.scope}`);
  }
  for (const group of result.groups) {
    for (const item of group.items) {
      lines.push(itemLine(group, item));
      lines.push(...snippetLines(item));
      if (item.snippetTruncated === true) {
        lines.push("  … snippet truncated by the per-item line budget");
      }
    }
  }
  for (const entry of result.coverage.unresolved) {
    lines.push(`Unresolved: ${entry}`);
  }
  for (const limit of result.coverage.limits) {
    lines.push(`Limitations: ${limit}`);
  }
  const truncated = result.coverage.truncated ? "; truncated" : "";
  lines.push(`Coverage: ${result.coverage.completeness}${truncated}`);
  if (result.coverage.providers.length > 0) {
    lines.push(`providers: ${result.coverage.providers.map(providerLine).join("; ")}`);
  }
  lines.push(`Budget: ~${String(result.coverage.estimatedTokens)} model-visible tokens (estimate, bytes/4)`);
  return lines.join("\n");
}
