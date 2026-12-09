import type { RecallLine, RecallResult } from "../../../contracts/tools.ts";
import type { RecallSnapshotLevel } from "./service.ts";
import { executionLine, partialStatement } from "../../output/labels.ts";

/**
 * Model-visible text for a recall result: the same facts the structured result carries, in the
 * labeled form of contracts/TOOL_CONTRACTS.md §3. Every state names itself, and a stored read
 * always says it is not evidence about the current workspace.
 */

const STATE_LABELS = {
  "not-found": "Not found",
  expired: "Expired",
  denied: "Denied",
  unavailable: "Unavailable",
} as const;

/** A one-line command label; the byte-exact command stays in the structured result. */
export function commandLabel(command: string): string {
  const lines = command.split("\n");
  return lines.length === 1 ? command : `${lines[0] ?? ""} … (${lines.length} lines)`;
}

/**
 * Which stored snapshot this page came from. The exact captured bytes are the evidence, so a page
 * served from a derived form always says that those bytes are no longer stored.
 */
export function snapshotLine(level: RecallSnapshotLevel): string {
  switch (level) {
    case "raw":
      return "Snapshot: raw — the exact captured bytes.";
    case "normalized":
      return "Snapshot: normalized — the exact captured bytes are no longer stored; this is the stored normalized form.";
    case "rendered":
      return "Snapshot: rendered — the exact captured bytes are no longer stored; this is the stored rendered form.";
  }
}

export function formatRecallResult(result: RecallResult, servedLevel?: RecallSnapshotLevel): string {
  const lines: string[] = [`Recall: ${result.status === "found" || result.status === "partial" ? result.record.id : result.id}`];

  if (result.status === "not-found" || result.status === "expired" || result.status === "denied" || result.status === "unavailable") {
    lines.push(`${STATE_LABELS[result.status]}: ${result.message}`);
    lines.push(`Note: ${result.note}`);
    return lines.join("\n");
  }

  lines.push(`Recorded: ${result.record.receivedAt}`);
  lines.push(`Command: ${commandLabel(result.record.command)}`);
  lines.push(executionLine(result.record.execution));
  lines.push(
    `Capture: ${result.record.captureLevel}, completeness ${result.record.completeness}; ${result.page.totalLines} lines, ${result.page.totalBytes} bytes stored`,
  );
  if (servedLevel !== undefined) {
    lines.push(snapshotLine(servedLevel));
  }
  if (result.status === "partial") {
    lines.push(partialStatement(result.record.completeness));
  }

  if (result.page.mode === "matches") {
    lines.push(...matchLines(result));
  } else {
    lines.push(...lineLines(result, result.lines ?? []));
  }

  lines.push(`Note: ${result.note}`);
  return lines.join("\n");
}

function lineLines(result: Extract<RecallResult, { status: "found" | "partial" }>, returned: RecallLine[]): string[] {
  const { page } = result;
  const lines: string[] = [];
  if (returned.length === 0) {
    lines.push(`Lines: none at offset ${page.offset} (${page.totalLines} stored lines).`);
  } else {
    const first = returned[0]?.number ?? page.offset;
    const last = returned[returned.length - 1]?.number ?? first;
    lines.push(`Lines ${first}-${last} of ${page.totalLines} (${returned.length} shown):`);
    for (const line of returned) {
      lines.push(`  ${line.number} | ${line.text}`);
    }
  }

  if (page.omittedBefore !== undefined) {
    const count = page.omittedBefore.to - page.omittedBefore.from + 1;
    lines.push(`Omitted before: lines ${page.omittedBefore.from}-${page.omittedBefore.to} (${count} lines).`);
  }
  if (page.omittedAfter !== undefined) {
    const count = page.omittedAfter.to - page.omittedAfter.from + 1;
    lines.push(
      `Omitted after: lines ${page.omittedAfter.from}-${page.omittedAfter.to} (${count} lines, ${page.omittedBytes} bytes); continue with offset=${page.omittedAfter.from}.`,
    );
  }
  if (page.limitedByBytes === true) {
    lines.push(`Partial page: the response byte cap ended this page; continue with a lower limit or a later offset.`);
  }
  return lines;
}

function matchLines(result: Extract<RecallResult, { status: "found" | "partial" }>): string[] {
  const { page } = result;
  const matches = result.matches ?? [];
  const total = page.totalMatches ?? matches.length;
  const lines: string[] = [`matches: ${matches.length} of ${total} for literal query "${result.query ?? ""}"`];

  const shown = new Set<number>();
  for (const match of matches) {
    for (const line of match.before) {
      if (shown.has(line.number)) continue;
      shown.add(line.number);
      lines.push(`  ${line.number} : ${line.text}`);
    }
    if (!shown.has(match.number)) {
      shown.add(match.number);
    }
    lines.push(`  ${match.number} | ${match.text}`);
    for (const line of match.after) {
      if (shown.has(line.number)) continue;
      shown.add(line.number);
      lines.push(`  ${line.number} : ${line.text}`);
    }
  }

  const remaining = total - (page.offset - 1) - matches.length;
  if (remaining > 0) {
    lines.push(`Omitted after: ${remaining} further matching lines; continue with offset=${page.offset + matches.length}.`);
  }
  if (page.limitedByBytes === true) {
    lines.push(`Partial page: the response byte cap ended this page; continue with a lower limit or a later offset.`);
  }
  return lines;
}
