import { parseGitLog } from "./git-log.ts";
import { parseGitStatus } from "./git-status.ts";
import { parseVitestReport } from "./vitest.ts";
import type { AdapterInput, AdapterOutcome, CommandHint } from "./types.ts";
import type { NormalizedRecord } from "../../../contracts/results.ts";

export type { AdapterInput, AdapterOutcome, CommandHint } from "./types.ts";
export { parseGitLog } from "./git-log.ts";
export { parseGitStatus } from "./git-status.ts";
export { parseVitestReport } from "./vitest.ts";

export type AdapterName = "git-log" | "git-status" | "vitest";

const PACKAGE_RUNNERS = new Set(["npx", "pnpm", "bunx", "yarn", "npm", "bun"]);
const SHORT_STATUS_FLAGS = new Set(["-s", "-sb", "-bs", "--short"]);

/**
 * Choose an adapter from the command words only. Anything not recognized here is not adapted at
 * all: this slice never guesses which tool produced an output format.
 */
export function selectAdapter(hint: CommandHint): AdapterName | undefined {
  const [first, ...rest] = hint.words;
  if (first === "git") {
    const subcommand = rest.find((word) => !word.startsWith("-"));
    if (subcommand === "log") {
      return "git-log";
    }
    if (subcommand === "status") {
      const short = rest.some((word) => SHORT_STATUS_FLAGS.has(word) || word.startsWith("--short"));
      return short ? "git-status" : undefined;
    }
    return undefined;
  }
  if (first === "vitest") {
    return "vitest";
  }
  if (first !== undefined && PACKAGE_RUNNERS.has(first) && rest.slice(0, 3).includes("vitest")) {
    return "vitest";
  }
  return undefined;
}

export function runAdapter(adapter: AdapterName, input: AdapterInput): AdapterOutcome<NormalizedRecord> {
  switch (adapter) {
    case "git-log":
      return parseGitLog(input);
    case "git-status":
      return parseGitStatus(input);
    case "vitest":
      return parseVitestReport(input);
  }
}
