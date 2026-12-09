import type { GitStatusEntry, NormalizedGitStatus } from "../../../contracts/results.ts";
import { toLines, unusableText, type AdapterInput, type AdapterOutcome } from "./types.ts";

const STATUS_CHARS = new Set([" ", "M", "A", "D", "R", "C", "U", "?", "!"]);

/**
 * Parse `git status --short`/`-sb`. The two status columns are kept verbatim so staged,
 * unstaged, untracked, deleted and renamed states are never flattened; the long human format
 * (localized, multi-line, file lists) is refused instead of guessed at.
 */
export function parseGitStatus(input: AdapterInput): AdapterOutcome<NormalizedGitStatus> {
  const unusable = unusableText(input.outputText);
  // A clean worktree prints nothing, so empty output is a valid, empty report.
  if (unusable === "output contains ANSI control sequences" || unusable === "output is not valid UTF-8") {
    return { kind: "not-recognized", reason: unusable };
  }
  if (input.outputText.trim() === "") {
    return { kind: "parsed", record: { kind: "git-status", entries: [] }, limitations: [] };
  }

  let branch: string | undefined;
  const entries: GitStatusEntry[] = [];

  for (const line of toLines(input.outputText)) {
    if (line === "") {
      continue;
    }
    if (line.startsWith("## ")) {
      if (branch !== undefined || entries.length > 0) {
        return { kind: "not-recognized", reason: "the branch line is not the first line" };
      }
      const value = line.slice(3).trim();
      if (value === "") {
        return { kind: "not-recognized", reason: "the branch line is empty" };
      }
      branch = value;
      continue;
    }

    const indexChar = line[0] ?? "";
    const worktreeChar = line[1] ?? "";
    if (!STATUS_CHARS.has(indexChar) || !STATUS_CHARS.has(worktreeChar) || indexChar === "" || worktreeChar === "") {
      return {
        kind: "not-recognized",
        reason: `line does not start with two short-status columns: ${JSON.stringify(line.slice(0, 80))}`,
      };
    }
    if (indexChar === " " && worktreeChar === " ") {
      // git never prints an entry with no change in either column; such a line is other output.
      return {
        kind: "not-recognized",
        reason: `line has no status change in either column: ${JSON.stringify(line.slice(0, 80))}`,
      };
    }
    if (line[2] !== " ") {
      return { kind: "not-recognized", reason: `short-status line has no space after the columns: ${JSON.stringify(line)}` };
    }

    const rest = line.slice(3);
    if (rest === "") {
      return { kind: "not-recognized", reason: "short-status line has no path" };
    }

    const renamed = indexChar === "R" || worktreeChar === "R" || indexChar === "C" || worktreeChar === "C";
    if (renamed) {
      const arrow = rest.indexOf(" -> ");
      if (arrow === -1) {
        return { kind: "not-recognized", reason: "rename entry without ` -> `" };
      }
      const previous = unquotePath(rest.slice(0, arrow));
      const current = unquotePath(rest.slice(arrow + 4));
      if (previous === undefined || current === undefined) {
        return { kind: "not-recognized", reason: "rename entry has a path git quoted with escapes this parser does not decode" };
      }
      entries.push({ index: indexChar, worktree: worktreeChar, path: current, previousPath: previous });
      continue;
    }

    const path = unquotePath(rest);
    if (path === undefined) {
      return { kind: "not-recognized", reason: "entry has a path git quoted with escapes this parser does not decode" };
    }
    entries.push({ index: indexChar, worktree: worktreeChar, path });
  }

  return {
    kind: "parsed",
    record: branch === undefined ? { kind: "git-status", entries } : { kind: "git-status", branch, entries },
    limitations: [],
  };
}

/**
 * Undo git's path quoting for the escapes it emits for ordinary characters. Octal escapes (bytes
 * outside UTF-8 passwords-free ASCII, and the core.quotePath default) are refused, not guessed.
 */
function unquotePath(raw: string): string | undefined {
  const quoted = raw.startsWith('"');
  if (!quoted) {
    return raw.endsWith('"') ? undefined : raw;
  }
  if (!raw.endsWith('"') || raw.length < 2) {
    return undefined;
  }
  const body = raw.slice(1, -1);
  let result = "";
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index] as string;
    if (char !== "\\") {
      result += char;
      continue;
    }
    const escape = body[index + 1];
    index += 1;
    switch (escape) {
      case '"':
      case "\\":
        result += escape;
        break;
      case "t":
        result += "\t";
        break;
      case "n":
        result += "\n";
        break;
      default:
        return undefined;
    }
  }
  return result;
}
