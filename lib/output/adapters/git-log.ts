import type { GitLogCommit, NormalizedGitLog } from "../../../contracts/results.ts";
import { toLines, unusableText, type AdapterInput, type AdapterOutcome } from "./types.ts";

/** `git log --oneline`: abbreviated id, one space, the subject line. */
const COMMIT = /^([0-9a-f]{7,40}) (.+)$/;

/**
 * Parse `git log --oneline` output. Positional order is the output order; a stated limit in the
 * command (`-8`, `-n 8`, `--max-count=8`) becomes the window size, and more records than that
 * window is treated as an unparsable report rather than a guess about what happened.
 */
export function parseGitLog(input: AdapterInput): AdapterOutcome<NormalizedGitLog> {
  const unusable = unusableText(input.outputText);
  if (unusable !== undefined) {
    return { kind: "not-recognized", reason: unusable };
  }

  const commits: GitLogCommit[] = [];
  for (const line of toLines(input.outputText)) {
    if (line.trim() === "") {
      continue;
    }
    const match = COMMIT.exec(line);
    if (match === null) {
      return {
        kind: "not-recognized",
        reason: `line is not an oneline commit record (truncated or unexpected format): ${JSON.stringify(line.slice(0, 80))}`,
      };
    }
    commits.push({ id: match[1] as string, subject: match[2] as string });
  }

  const windowSize = parseWindowSize(input.hint.words);
  if (windowSize !== undefined && commits.length > windowSize) {
    return {
      kind: "not-recognized",
      reason: `output lists ${commits.length} commits but the requested window is ${windowSize}`,
    };
  }

  return {
    kind: "parsed",
    record: windowSize === undefined ? { kind: "git-log", commits } : { kind: "git-log", commits, windowSize },
    limitations: [],
  };
}

/** Read a positive commit limit from the command words; a request for all history states none. */
export function parseWindowSize(words: readonly string[]): number | undefined {
  for (const [index, word] of words.entries()) {
    const maxCount = /^--max-count=(\d+)$/.exec(word);
    if (maxCount !== null) {
      return toWindow(maxCount[1] as string);
    }
    const attached = /^-\d+$/.exec(word);
    if (attached !== null) {
      return toWindow(word.slice(1));
    }
    const nFlag = /^-n(\d+)$/.exec(word);
    if (nFlag !== null) {
      return toWindow(nFlag[1] as string);
    }
    if (word === "-n") {
      const value = words[index + 1];
      if (value !== undefined && /^\d+$/.test(value)) {
        return toWindow(value);
      }
    }
  }
  return undefined;
}

function toWindow(digits: string): number | undefined {
  const value = Number(digits);
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}
