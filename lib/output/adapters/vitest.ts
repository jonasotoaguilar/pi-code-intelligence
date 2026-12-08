import type {
  Counts,
  NormalizedTestReport,
  TestFailure,
  TestSuiteFailure,
} from "../../../contracts/results.ts";
import { toLines, unusableText, type AdapterInput, type AdapterOutcome } from "./types.ts";

/**
 * Parse the default reporter output of Vitest (captured fixtures are 5.1.2).
 *
 * Only shapes this parser can bound are accepted: a ` RUN ` header, optional per-file result
 * sections, `Failed Tests`/`Failed Suites` sections and the closing summary. Anything else —
 * unhandled errors, console-output blocks, recognizer-level inconsistencies — makes the report
 * `not-recognized`, and the caller then uses the original text unchanged. A capture that ends
 * before the summary is `partial`: the failures are kept, no totals are claimed.
 */

const RUN_HEADER = /^\s*RUN\s+v(\S+)(?:\s+\S.*)?$/;
const FILE_SECTION = /^ (?:❯|✓|×|↓|↯) (\S+) \((.*)\)(?: \S.*)?$/;
const FILE_DETAIL_LINE = /^\s{2,}(?:×|↓|✓|❯)\s/;
const FAIL_LINE = /^ FAIL  (.+)$/;

const KNOWN_SECTIONS: Record<string, "tests" | "suites"> = {
  "Failed Tests": "tests",
  "Failed Suites": "suites",
};

const SUMMARY_LABELS = ["Test Files", "Tests", "Start at", "Duration"] as const;

export function parseVitestReport(input: AdapterInput): AdapterOutcome<NormalizedTestReport> {
  const unusable = unusableText(input.outputText);
  if (unusable !== undefined) {
    return { kind: "not-recognized", reason: unusable };
  }

  const lines = toLines(input.outputText);
  const summaryIndex = findSummaryStart(lines);
  const bodyLines = summaryIndex === -1 ? lines : lines.slice(0, summaryIndex);

  const body = parseBody(bodyLines);
  if ("error" in body) {
    return { kind: "not-recognized", reason: body.error };
  }

  const base: NormalizedTestReport = {
    kind: "vitest",
    ...(body.version === undefined ? {} : { version: body.version }),
    failures: body.failures,
    suiteFailures: body.suiteFailures,
    reportedStatus: body.failures.length > 0 || body.suiteFailures.length > 0 ? "fail" : "pass",
  };

  if (summaryIndex === -1) {
    if (body.version === undefined && body.failures.length === 0 && body.suiteFailures.length === 0) {
      return { kind: "not-recognized", reason: "text does not look like a vitest report" };
    }
    return {
      kind: "partial",
      record: base,
      reason: "capture ends before the test summary; totals are unknown",
      limitations: ["the capture ends before the test summary, so totals are not exhaustive"],
    };
  }

  const summary = parseSummary(lines.slice(summaryIndex));
  if ("error" in summary) {
    return { kind: "not-recognized", reason: summary.error };
  }
  if (body.version === undefined && summary.files.total === 0 && body.failures.length === 0) {
    return { kind: "not-recognized", reason: "text does not look like a vitest report" };
  }

  const problem = checkConsistency(summary.files, summary.tests, body);
  if (problem !== undefined) {
    return { kind: "not-recognized", reason: problem };
  }

  return {
    kind: "parsed",
    record: { ...base, files: summary.files, tests: summary.tests },
    limitations: [],
  };
}

interface Body {
  version?: string;
  failures: TestFailure[];
  suiteFailures: TestSuiteFailure[];
}

interface Summary {
  files: Counts;
  tests: Counts;
}

function findSummaryStart(lines: readonly string[]): number {
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (/^\s*Test Files\s{2,}/.test(lines[index] as string)) {
      return index;
    }
  }
  return -1;
}

function parseBody(lines: readonly string[]): Body | { error: string } {
  const body: Body = { failures: [], suiteFailures: [] };
  let inFileSection = false;
  let section: "tests" | "suites" | undefined;
  let sectionCount = 0;
  let seenSectionCount = 0;
  let pendingFile: { failed: number; listed: number } | undefined;

  const flushFile = (): string | undefined => {
    if (pendingFile === undefined) {
      return undefined;
    }
    if (pendingFile.failed !== pendingFile.listed) {
      return `a file section lists ${pendingFile.listed} failed tests but claims ${pendingFile.failed}`;
    }
    pendingFile = undefined;
    return undefined;
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] as string;

    if (line.trim() === "") {
      // A blank line inside a failure block belongs to its diagnostic.
      const last =
        section === "tests" ? body.failures.at(-1) : section === "suites" ? body.suiteFailures.at(-1) : undefined;
      if (last !== undefined) {
        last.diagnostic = `${last.diagnostic}\n`;
      }
      continue;
    }

    const header = RUN_HEADER.exec(line);
    if (header !== null) {
      if (index !== firstNonBlank(lines)) {
        return { error: "the RUN header is not the first line" };
      }
      body.version = header[1] as string;
      continue;
    }

    const ruleLine = isRuleLine(line);
    const sectionLabel = ruleLine ? separatorLabel(line) : undefined;
    if (sectionLabel !== undefined) {
      const failure = flushFile();
      if (failure !== undefined) {
        return { error: failure };
      }
      inFileSection = false;
      const parsed = parseSectionLabel(sectionLabel);
      if (parsed === undefined) {
        return { error: `unrecognized report section: ${JSON.stringify(sectionLabel)}` };
      }
      section = parsed.kind;
      sectionCount = parsed.count;
      seenSectionCount = 0;
      continue;
    }
    if (ruleLine) {
      // A pure rule line is a block footer such as `⎯⎯⎯[1/5]⎯`; it ends the previous block.
      continue;
    }

    if (section !== undefined) {
      const fail = FAIL_LINE.exec(line);
      if (fail === null) {
        // Diagnostic continuation lines belong to the previous FAIL block.
        const last = section === "tests" ? body.failures.at(-1) : body.suiteFailures.at(-1);
        if (last === undefined) {
          return { error: `unexpected line before the first FAIL block: ${JSON.stringify(line.slice(0, 80))}` };
        }
        last.diagnostic = last.diagnostic === "" ? line : `${last.diagnostic}\n${line}`;
        continue;
      }
      const identity = fail[1] as string;
      if (section === "tests") {
        const split = identity.indexOf(" > ");
        if (split === -1) {
          return { error: `failed test line has no test name: ${JSON.stringify(identity)}` };
        }
        body.failures.push({ file: identity.slice(0, split), name: identity.slice(split + 3), diagnostic: "" });
      } else {
        const suite = /^(\S+) \[ \1 \]$/.exec(identity);
        if (suite === null) {
          return { error: `failed suite line is not self-identifying: ${JSON.stringify(identity)}` };
        }
        body.suiteFailures.push({ file: suite[1] as string, diagnostic: "" });
      }
      seenSectionCount += 1;
      continue;
    }

    if (line.startsWith(" ")) {
      const file = FILE_SECTION.exec(line);
      if (file !== null) {
        const failure = flushFile();
        if (failure !== undefined) {
          return { error: failure };
        }
        const counts = parseFileCounts(file[2] as string);
        if (counts === undefined) {
          return { error: `file section counts are not recognized: ${JSON.stringify(file[2])}` };
        }
        pendingFile = { failed: counts.failed, listed: 0 };
        inFileSection = true;
        continue;
      }
      if (inFileSection && FILE_DETAIL_LINE.test(line)) {
        if (/^\s+×\s/.test(line) && pendingFile !== undefined) {
          pendingFile.listed += 1;
        }
        continue;
      }
      return { error: `unexpected line in the results section: ${JSON.stringify(line.slice(0, 80))}` };
    }

    return { error: `unexpected line outside a report section: ${JSON.stringify(line.slice(0, 80))}` };
  }

  const failure = flushFile();
  if (failure !== undefined) {
    return { error: failure };
  }
  if (section !== undefined && sectionCount !== seenSectionCount) {
    return {
      error: `"${section === "tests" ? "Failed Tests" : "Failed Suites"}" announces ${sectionCount} entries but ${seenSectionCount} were listed`,
    };
  }
  for (const failureRecord of body.failures) {
    failureRecord.diagnostic = trimDiagnostic(failureRecord.diagnostic);
    if (failureRecord.diagnostic === "") {
      return { error: `failed test has no diagnostic text: ${failureRecord.file} > ${failureRecord.name}` };
    }
  }
  for (const suiteFailure of body.suiteFailures) {
    suiteFailure.diagnostic = trimDiagnostic(suiteFailure.diagnostic);
    if (suiteFailure.diagnostic === "") {
      return { error: `failed suite has no diagnostic text: ${suiteFailure.file}` };
    }
  }
  return body;
}

function firstNonBlank(lines: readonly string[]): number {
  for (const [index, line] of lines.entries()) {
    if (line.trim() !== "") {
      return index;
    }
  }
  return -1;
}

/**
 * Vitest draws block banners and footers with horizontal rule characters, so a rule line is made
 * of those characters plus a plain label. Diagnostic source frames also use box drawing
 * characters (`╭─[...]`, `───╯`), and those are not rule lines.
 */
function isRuleLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.startsWith("⎯") && !trimmed.startsWith("─")) {
    return false;
  }
  const label = trimmed.replace(/[⎯─]/g, "").replace(/\[\d+\/\d+\]/g, "").trim();
  return label === "" || /^[\p{L}\p{N} ]+$/u.test(label);
}

/** The `⎯⎯⎯ Failed Tests 5 ⎯⎯⎯` banner: a line made of rule characters carrying a label. */
function separatorLabel(line: string): string | undefined {
  const trimmed = line.trimStart();
  const label = trimmed
    .replace(/[⎯─]/g, "")
    .replace(/\[\d+\/\d+\]/g, "")
    .trim();
  return label === "" ? undefined : label;
}

function parseSectionLabel(label: string): { kind: "tests" | "suites"; count: number } | undefined {
  for (const [name, kind] of Object.entries(KNOWN_SECTIONS)) {
    const match = new RegExp(`^${name} (\\d+)$`).exec(label);
    if (match !== null) {
      return { kind, count: Number(match[1]) };
    }
  }
  return undefined;
}

function trimDiagnostic(diagnostic: string): string {
  return diagnostic.replace(/\n+$/, "");
}

function parseFileCounts(expr: string): { tests: number; failed: number } | undefined {
  const pieces = expr.split("|").map((piece) => piece.trim());
  const first = /^(\d+) tests?$/.exec(pieces[0] as string);
  if (first === null) {
    return undefined;
  }
  let failed = 0;
  for (const piece of pieces.slice(1)) {
    const match = /^(\d+) (failed|skipped|todo)$/.exec(piece);
    if (match === null) {
      return undefined;
    }
    if (match[2] === "failed") {
      failed = Number(match[1]);
    }
  }
  return { tests: Number(first[1]), failed };
}

function parseSummary(lines: readonly string[]): Summary | { error: string } {
  const counts = new Map<string, Counts>();
  let sawLabels = 0;
  for (const line of lines) {
    if (line.trim() === "") {
      continue;
    }
    const label = SUMMARY_LABELS.find((candidate) => line.trimStart().startsWith(`${candidate} `));
    if (label === undefined) {
      return { error: `unexpected line in the report summary: ${JSON.stringify(line.slice(0, 80))}` };
    }
    sawLabels += 1;
    if (label === "Start at" || label === "Duration") {
      continue;
    }
    const expr = line.trimStart().slice(label.length);
    const parsed = parseCounts(expr);
    if (parsed === undefined) {
      return { error: `summary counts are not recognized for "${label}": ${JSON.stringify(expr.trim())}` };
    }
    counts.set(label, parsed);
  }

  const files = counts.get("Test Files");
  const tests = counts.get("Tests");
  if (sawLabels < 2 || files === undefined || tests === undefined) {
    return { error: "the report summary is missing the Test Files or Tests totals" };
  }
  return { files, tests };
}

/** `5 failed | 95 passed (100)`: every category listed, and the sum must equal the total. */
function parseCounts(expr: string): Counts | undefined {
  const totalMatch = /\((\d+)\)\s*$/.exec(expr);
  if (totalMatch === null) {
    return undefined;
  }
  const counts: Counts = { total: Number(totalMatch[1]), passed: 0, failed: 0, skipped: 0, todo: 0 };
  const body = expr.slice(0, totalMatch.index);
  for (const piece of body.split("|")) {
    const match = /^\s*(\d+) (passed|failed|skipped|todo)\s*$/.exec(piece);
    if (match === null) {
      return undefined;
    }
    const category = match[2] as "passed" | "failed" | "skipped" | "todo";
    counts[category] += Number(match[1]);
  }
  const sum = counts.passed + counts.failed + counts.skipped + counts.todo;
  return sum === counts.total ? counts : undefined;
}

function checkConsistency(files: Counts, tests: Counts, body: Body): string | undefined {
  if (body.failures.length !== tests.failed) {
    return `the summary reports ${tests.failed} failed tests but ${body.failures.length} failures were listed`;
  }
  const failingFiles = new Set(body.failures.map((failure) => failure.file));
  const failedFiles = failingFiles.size + body.suiteFailures.length;
  if (failedFiles !== files.failed) {
    return `the summary reports ${files.failed} failed test files but ${failedFiles} files failed`;
  }
  return undefined;
}
