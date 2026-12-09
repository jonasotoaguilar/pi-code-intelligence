import { parseGitLog } from "./git-log.ts";
import { parseGitStatus } from "./git-status.ts";
import { parseJsTestReport } from "./js-test.ts";
import { parseExactSearch } from "./search.ts";
import { parseTypeScriptDiagnostics } from "./typescript.ts";
import { parseVitestReport } from "./vitest.ts";
import type { AdapterInput, AdapterOutcome, CommandHint } from "./types.ts";
import type { OutputRecord } from "./records.ts";

export type { AdapterInput, AdapterOutcome, CommandHint } from "./types.ts";
export type { OutputRecord } from "./records.ts";
export { parseGitLog } from "./git-log.ts";
export { parseGitStatus } from "./git-status.ts";
export { parseVitestReport } from "./vitest.ts";
export { parseExactSearch } from "./search.ts";
export { parseJsTestReport } from "./js-test.ts";
export { parseTypeScriptDiagnostics } from "./typescript.ts";

export type AdapterName = "git-log" | "git-status" | "vitest" | "search" | "js-test" | "typescript";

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
  if (first === "rg") {
    return "search";
  }
  if (first === "jest" || first === "tsc") {
    return first === "jest" ? "js-test" : "typescript";
  }
  if (first === "node" && rest.includes("--test")) {
    return "js-test";
  }
  if (first !== undefined && PACKAGE_RUNNERS.has(first)) {
    const near = rest.slice(0, 3);
    if (near.includes("vitest")) {
      return "vitest";
    }
    if (near.includes("jest")) {
      return "js-test";
    }
    if (near.includes("tsc")) {
      return "typescript";
    }
    return undefined;
  }
  return undefined;
}

export function runAdapter(adapter: AdapterName, input: AdapterInput): AdapterOutcome<OutputRecord> {
  switch (adapter) {
    case "git-log":
      return parseGitLog(input);
    case "git-status":
      return parseGitStatus(input);
    case "vitest":
      return parseVitestReport(input);
    case "search":
      return parseExactSearch(input);
    case "js-test":
      return parseJsTestReport(input);
    case "typescript":
      return parseTypeScriptDiagnostics(input);
  }
}

/**
 * Where a block of a given format starts, continues and (when the format prints one) ends. These
 * grammars only slice the capture; a slice is kept only after its own adapter parses it
 * completely, so a wrong guess can make a block raw but can never invent a record.
 */
interface BlockGrammar {
  adapter: AdapterName;
  start: RegExp;
  /** A line that ends the report and belongs to the block. */
  end?: RegExp;
  /** A line that continues the report; blank lines always continue. */
  continues?: RegExp;
}

const BLOCK_GRAMMARS: readonly BlockGrammar[] = [
  { adapter: "js-test", start: /^TAP version \d+$/, end: /^# duration_ms \d/ },
  { adapter: "js-test", start: /^(?:PASS|FAIL) \S+$/, end: /^Ran all test suites\.?$/ },
  { adapter: "vitest", start: /^\s*RUN\s+v\d/, end: /^\s*Duration\s{2,}/ },
  {
    adapter: "typescript",
    start: /^(?:error TS\d+|\S.*\(\d+,\d+\): error TS\d+):/,
    continues: /^(?:\s|error TS\d+:|\S.*\(\d+,\d+\): error TS\d+:)/,
  },
  { adapter: "git-status", start: /^(?!  )[ MADRCU?!]{2} \S/, continues: /^(?!  )[ MADRCU?!]{2} \S/ },
  { adapter: "git-status", start: /^## \S/, continues: /^(?:## \S|(?!  )[ MADRCU?!]{2} \S)/ },
  { adapter: "git-log", start: /^[0-9a-f]{7,40} \S/, continues: /^[0-9a-f]{7,40} \S/ },
  { adapter: "search", start: /^\S.*?:\d+(?::\d+)?:/, continues: /^\S.*?:\d+(?::\d+)?:/ },
];

/** Above this many lines a block is not attributed: bounded analysis, not a best effort. */
const MAX_BLOCK_LINES = 4_000;

export interface ReportBlock {
  adapter: AdapterName;
  /** 0-based, inclusive. */
  startLine: number;
  /** Exclusive. */
  endLine: number;
}

/**
 * Locate one report block starting at `start`, bounded to `MAX_BLOCK_LINES`. A block of a format
 * with an end marker is not offered when the marker is missing, so a truncated report is never
 * attributed as a complete one.
 */
export function findReportBlock(
  lines: readonly string[],
  start: number,
  known: ReadonlySet<AdapterName>,
): ReportBlock | undefined {
  const first = lines[start] ?? "";
  for (const grammar of BLOCK_GRAMMARS) {
    if (!known.has(grammar.adapter) || !grammar.start.test(first)) {
      continue;
    }
    const limit = Math.min(lines.length, start + MAX_BLOCK_LINES);
    let index = start;
    while (index < limit) {
      const line = lines[index] as string;
      index += 1;
      if (grammar.end !== undefined) {
        if (grammar.end.test(line)) {
          return { adapter: grammar.adapter, startLine: start, endLine: index };
        }
        continue;
      }
      const continues = line.trim() === "" || (grammar.continues?.test(line) ?? false);
      if (!continues) {
        return { adapter: grammar.adapter, startLine: start, endLine: index - 1 };
      }
    }
    if (grammar.end !== undefined) {
      return undefined;
    }
    // A report that runs past the bound is not bounded, so it is not attributed at all.
    return limit === lines.length ? { adapter: grammar.adapter, startLine: start, endLine: limit } : undefined;
  }
  return undefined;
}
