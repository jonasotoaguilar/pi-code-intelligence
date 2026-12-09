import type { NormalizedSearchReport, SearchMatch } from "./records.ts";
import { toLines, unusableText, type AdapterInput, type AdapterOutcome } from "./types.ts";

/**
 * Parse ripgrep's plain match output (`path:line:text`, or `path:line:column:text` with
 * `--column`/`--vimgrep`).
 *
 * Only the two documented match shapes are accepted, and only the shape the command asked for:
 * context lines, `--heading` group headers, JSON output and anything else make the report
 * `not-recognized`, because a count over a partial grammar would be invented. A run with no
 * matches prints nothing and exits 1, so empty output is an honest zero only when the exit status
 * says the search ran; without an exit status an empty capture proves nothing.
 */

/** `path:line:column:text`, the `--column`/`--vimgrep` shape. */
const MATCH_WITH_COLUMN = /^(.*?):(\d+):(\d+):(.*)$/;
/** `path:line:text`, the default shape; paths may contain a colon, so the path group is lazy. */
const MATCH_WITH_LINE = /^(.*?):(\d+):(.*)$/;

export function parseExactSearch(input: AdapterInput): AdapterOutcome<NormalizedSearchReport> {
  const unusable = unusableText(input.outputText);
  if (unusable === "output contains ANSI control sequences" || unusable === "output is not valid UTF-8") {
    return { kind: "not-recognized", reason: unusable };
  }

  if (input.outputText.trim() === "") {
    if (input.exitCode === 0 || input.exitCode === 1) {
      return { kind: "parsed", record: { kind: "search", matches: [], fileCount: 0 }, limitations: [] };
    }
    return {
      kind: "not-recognized",
      reason: "empty output and no exit status: a no-match result cannot be confirmed",
    };
  }

  const withColumn = input.hint.words.some((word) => word === "--column" || word === "--vimgrep");
  const pattern = withColumn ? MATCH_WITH_COLUMN : MATCH_WITH_LINE;
  const matches: SearchMatch[] = [];
  const paths = new Set<string>();

  for (const line of withoutTrailingBlank(toLines(input.outputText))) {
    const match = pattern.exec(line);
    if (match === null) {
      return {
        kind: "not-recognized",
        reason: `line is not a ${withColumn ? "path:line:column:text" : "path:line:text"} match record: ${JSON.stringify(line.slice(0, 80))}`,
      };
    }
    const path = match[1] as string;
    if (path === "") {
      return { kind: "not-recognized", reason: "match record has no path" };
    }
    const lineNumber = parsePosition(match[2] as string);
    if (lineNumber === undefined) {
      return { kind: "not-recognized", reason: `match record has an invalid line number: ${match[2] as string}` };
    }
    if (withColumn) {
      const column = parsePosition(match[3] as string);
      if (column === undefined) {
        return { kind: "not-recognized", reason: `match record has an invalid column: ${match[3] as string}` };
      }
      matches.push({ path, line: lineNumber, column, text: match[4] as string });
    } else {
      const text = match[3] as string;
      if (/^\d+:/.test(text)) {
        // Without --column the two shapes are indistinguishable: refuse instead of guessing.
        return {
          kind: "not-recognized",
          reason: `line is ambiguous without a requested column: ${JSON.stringify(line.slice(0, 80))}`,
        };
      }
      matches.push({ path, line: lineNumber, text });
    }
    paths.add(path);
  }

  return {
    kind: "parsed",
    record: { kind: "search", matches, fileCount: paths.size },
    limitations: withColumn ? [] : ["matches carry no column: the command did not ask for one"],
  };
}

/** Lines and columns are 1-based; a zero or an unsafe integer is not a position. */
function parsePosition(digits: string): number | undefined {
  const value = Number(digits);
  return Number.isSafeInteger(value) && value >= 1 ? value : undefined;
}

/** `toLines` keeps the empty element after a final newline; a trailing blank line is not a match. */
function withoutTrailingBlank(lines: readonly string[]): readonly string[] {
  return lines.length > 0 && lines[lines.length - 1] === "" ? lines.slice(0, -1) : lines;
}
