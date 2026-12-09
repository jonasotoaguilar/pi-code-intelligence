import type { Counts } from "../../../contracts/results.ts";
import type { JsTestFailure, NormalizedJsTestReport } from "./records.ts";
import { toLines, unusableText, type AdapterInput, type AdapterOutcome } from "./types.ts";

/**
 * The JavaScript test runner family: Jest's default reporter and `node:test` TAP output.
 *
 * The format is decided by the captured text, never by the command word. Each parser accepts one
 * grammar and proves its own totals: Jest's `Tests:`/`Test Suites:` summaries must equal the
 * suites and failure blocks that were listed, and TAP's plan plus `# tests`/`# pass`/`# fail`
 * counters must equal the result lines that were read. A contradiction, an unknown line, a
 * console block or a capture that ends before the summary makes the whole report
 * `not-recognized`, and the caller keeps the original text: a runner that prints nothing at all
 * is never turned into an empty, passing report.
 */

export function parseJsTestReport(input: AdapterInput): AdapterOutcome<NormalizedJsTestReport> {
  const unusable = unusableText(input.outputText);
  if (unusable === "output contains ANSI control sequences" || unusable === "output is not valid UTF-8") {
    return { kind: "not-recognized", reason: unusable };
  }

  const lines = toLines(input.outputText);
  const first = lines.find((line) => line.trim() !== "");
  if (first === undefined) {
    return { kind: "not-recognized", reason: "empty output: no runner report was captured" };
  }
  if (TAP_HEADER.test(first)) {
    return parseTap(lines);
  }
  if (JEST_SUITE.test(first) || lines.some((line) => JEST_TESTS_SUMMARY.test(line))) {
    return parseJest(lines);
  }
  return { kind: "not-recognized", reason: "text does not look like a Jest or node:test TAP report" };
}

const TAP_HEADER = /^TAP version (\d+)$/;
const JEST_SUITE = /^(PASS|FAIL) (\S+)$/;
const JEST_HEADING = /^ {2}● (.+)$/;
const JEST_FAILED_SUITE_HEADING = "Test suite failed to run";
const JEST_TESTS_SUMMARY = /^Tests:\s+(.+)$/;
const JEST_SUITES_SUMMARY = /^Test Suites:\s+(.+)$/;
const JEST_IGNORED = [/^Snapshots:\s+/, /^Time:\s+/, /^Ran all test suites\.?$/];

/**
 * A stack frame: `at fn (path:line:col)` or `at path:line:col`. Runner-internal frames
 * (`node:internal`, `node_modules/`) never identify the file under test.
 */
const STACK_FRAME = /\(([^()\n]+):(\d+):(\d+)\)|at ([^\s()]+):(\d+):(\d+)/g;

function parseJest(lines: readonly string[]): AdapterOutcome<NormalizedJsTestReport> {
  const suites: Array<{ path: string; status: "PASS" | "FAIL" }> = [];
  const blocks: Array<{ name: string; diagnostic: string }> = [];
  let current: { name: string; lines: string[] } | undefined;
  let tests: Counts | undefined;
  let files: Counts | undefined;

  const closeBlock = (): void => {
    if (current === undefined) {
      return;
    }
    blocks.push({ name: current.name, diagnostic: trimBlanks(current.lines).join("\n") });
    current = undefined;
  };

  for (const line of lines) {
    const suite = JEST_SUITE.exec(line);
    if (suite !== null) {
      closeBlock();
      suites.push({ path: suite[2] as string, status: suite[1] as "PASS" | "FAIL" });
      continue;
    }

    const heading = JEST_HEADING.exec(line);
    if (heading !== null) {
      closeBlock();
      current = { name: heading[1] as string, lines: [] };
      continue;
    }

    const testsSummary = JEST_TESTS_SUMMARY.exec(line);
    if (testsSummary !== null) {
      closeBlock();
      const parsed = parseJestCounts(testsSummary[1] as string);
      if (parsed === undefined) {
        return { kind: "not-recognized", reason: `Tests summary is not recognized: ${JSON.stringify(testsSummary[1])}` };
      }
      if (tests !== undefined) {
        return { kind: "not-recognized", reason: "the report carries more than one Tests summary" };
      }
      tests = parsed;
      continue;
    }

    const suitesSummary = JEST_SUITES_SUMMARY.exec(line);
    if (suitesSummary !== null) {
      closeBlock();
      const parsed = parseJestCounts(suitesSummary[1] as string);
      if (parsed === undefined) {
        return {
          kind: "not-recognized",
          reason: `Test Suites summary is not recognized: ${JSON.stringify(suitesSummary[1])}`,
        };
      }
      if (files !== undefined) {
        return { kind: "not-recognized", reason: "the report carries more than one Test Suites summary" };
      }
      files = parsed;
      continue;
    }

    if (JEST_IGNORED.some((pattern) => pattern.test(line))) {
      closeBlock();
      continue;
    }

    if (current !== undefined) {
      current.lines.push(line);
      continue;
    }

    if (line.trim() === "") {
      continue;
    }

    return {
      kind: "not-recognized",
      reason: `line is outside any Jest report section: ${JSON.stringify(line.slice(0, 80))}`,
    };
  }
  closeBlock();

  if (tests === undefined || files === undefined) {
    return { kind: "not-recognized", reason: "the Jest summary is missing the Tests or Test Suites totals" };
  }
  if (suites.length !== files.total || suites.filter((suite) => suite.status === "FAIL").length !== files.failed) {
    return {
      kind: "not-recognized",
      reason: `the summary reports ${files.failed} failed and ${files.total} total suites but ${suites.length} suite lines were listed`,
    };
  }

  const failedPaths = suites.filter((suite) => suite.status === "FAIL").map((suite) => suite.path);
  const failures: JsTestFailure[] = [];
  const suiteFailures: JsTestFailure[] = [];
  for (const block of blocks) {
    if (block.diagnostic.trim() === "") {
      return { kind: "not-recognized", reason: `failure block "${block.name}" has no diagnostic text` };
    }
    const file = framePath(block.diagnostic);
    if (file === undefined) {
      return { kind: "not-recognized", reason: `failure block "${block.name}" does not identify its file` };
    }
    if (!failedPaths.some((path) => path === file || path.endsWith(file) || file.endsWith(path))) {
      return {
        kind: "not-recognized",
        reason: `failure block "${block.name}" names ${file}, which no failing suite line confirms`,
      };
    }
    if (block.name === JEST_FAILED_SUITE_HEADING) {
      suiteFailures.push({ file, name: block.name, diagnostic: block.diagnostic });
    } else {
      failures.push({ file, name: block.name, diagnostic: block.diagnostic });
    }
  }

  if (failures.length !== tests.failed) {
    return {
      kind: "not-recognized",
      reason: `the summary reports ${tests.failed} failed tests but ${failures.length} failure blocks were listed`,
    };
  }
  if (suiteFailures.length > files.failed) {
    return {
      kind: "not-recognized",
      reason: `the summary reports ${files.failed} failed suites but ${suiteFailures.length} suites failed to run`,
    };
  }

  return {
    kind: "parsed",
    record: {
      kind: "js-test",
      format: "jest",
      tests,
      files,
      failures,
      suiteFailures,
      reportedStatus: tests.failed > 0 || files.failed > 0 ? "fail" : "pass",
    },
    limitations: [],
  };
}

/** `1 failed, 2 passed, 3 total`: every category listed, and their sum must equal the total. */
function parseJestCounts(expr: string): Counts | undefined {
  const pieces = expr.split(",").map((piece) => piece.trim());
  let total: number | undefined;
  const counts: Counts = { total: 0, passed: 0, failed: 0, skipped: 0, todo: 0 };
  for (const piece of pieces) {
    const match = /^(\d+) (passed|failed|skipped|todo|total)$/.exec(piece);
    if (match === null) {
      return undefined;
    }
    const value = Number(match[1]);
    if (match[2] === "total") {
      if (total !== undefined) {
        return undefined;
      }
      total = value;
      continue;
    }
    counts[match[2] as "passed" | "failed" | "skipped" | "todo"] = value;
  }
  if (total === undefined) {
    return undefined;
  }
  const sum = counts.passed + counts.failed + counts.skipped + counts.todo;
  return sum === total ? { ...counts, total } : undefined;
}

/** The first stack frame that names a file under test, without runner-internal frames. */
function framePath(diagnostic: string): string | undefined {
  for (const match of diagnostic.matchAll(STACK_FRAME)) {
    const path = match[1] ?? match[4];
    if (path === undefined || path.startsWith("node:") || path.includes("node_modules/")) {
      continue;
    }
    return path;
  }
  return undefined;
}

const TAP_SUBTEST = /^(\s*)# Subtest: (.+)$/;
const TAP_RESULT = /^(\s*)(not ok|ok) (\d+)(?: - (.*))?$/;
const TAP_PLAN = /^(\s*)1\.\.(\d+)$/;
const TAP_SUMMARY = /^# (tests|suites|pass|fail|cancelled|skipped|todo) (\d+)$/;
const TAP_DURATION = /^# duration_ms \d+(?:\.\d+)?$/;
const TAP_YAML_START = /^(\s*)---$/;
const TAP_YAML_END = /^(\s*)\.\.\.$/;
const TAP_DIRECTIVE = /^(.*?)\s+# (SKIP|TODO)\b.*$/;
const TAP_BLOCK_TYPE = /^\s*type: '?([\w-]+)'?\s*$/;
const TAP_BLOCK_LOCATION = /^\s*location: '(.+):(\d+):(\d+)'\s*$/;

interface TapResult {
  indent: number;
  ok: boolean;
  name: string;
  /** `# Subtest:` labels enclosing this result, outermost first. */
  ancestors: string[];
  directive?: "SKIP" | "TODO";
  block: string[];
  type?: "test" | "suite";
  location?: string;
}

function parseTap(lines: readonly string[]): AdapterOutcome<NormalizedJsTestReport> {
  const results: TapResult[] = [];
  const stack: Array<{ indent: number; name: string }> = [];
  const summary = new Map<string, number>();
  let plan: number | undefined;
  const header = lines.findIndex((line) => TAP_HEADER.test(line));
  if (header === -1) {
    return { kind: "not-recognized", reason: "the TAP report has no version header" };
  }
  let index = header + 1;

  while (index < lines.length) {
    const line = lines[index] as string;
    index += 1;

    if (line.trim() === "" || TAP_DURATION.test(line)) {
      continue;
    }

    const subtest = TAP_SUBTEST.exec(line);
    if (subtest !== null) {
      const indent = (subtest[1] as string).length;
      while (stack.length > 0 && (stack[stack.length - 1] as { indent: number }).indent >= indent) {
        stack.pop();
      }
      stack.push({ indent, name: subtest[2] as string });
      continue;
    }

    const result = TAP_RESULT.exec(line);
    if (result !== null) {
      const indent = (result[1] as string).length;
      const description = result[4] ?? "";
      const directive = TAP_DIRECTIVE.exec(description);
      const name = directive === null ? description : (directive[1] as string);
      if (name.trim() === "") {
        return { kind: "not-recognized", reason: `TAP result line has no test name: ${JSON.stringify(line)}` };
      }
      const block = readTapBlock(lines, index);
      index = block.next;
      const entry: TapResult = {
        indent,
        ok: result[2] === "ok",
        name,
        ancestors: stack.filter((frame) => frame.indent < indent).map((frame) => frame.name),
        block: block.lines,
      };
      if (directive !== null) {
        entry.directive = directive[2] as "SKIP" | "TODO";
      }
      for (const blockLine of entry.block) {
        const type = TAP_BLOCK_TYPE.exec(blockLine);
        if (type !== null) {
          const value = type[1] as string;
          if (value !== "test" && value !== "suite") {
            return { kind: "not-recognized", reason: `TAP result has an unknown type: ${JSON.stringify(value)}` };
          }
          entry.type = value;
        }
        const location = TAP_BLOCK_LOCATION.exec(blockLine);
        if (location !== null) {
          entry.location = location[1] as string;
        }
      }
      results.push(entry);
      continue;
    }

    const planMatch = TAP_PLAN.exec(line);
    if (planMatch !== null) {
      if ((planMatch[1] as string).length === 0) {
        if (plan !== undefined) {
          return { kind: "not-recognized", reason: "the output carries more than one top-level TAP plan" };
        }
        plan = Number(planMatch[2]);
      }
      continue;
    }

    const summaryMatch = TAP_SUMMARY.exec(line);
    if (summaryMatch !== null) {
      summary.set(summaryMatch[1] as string, Number(summaryMatch[2]));
      continue;
    }

    return {
      kind: "not-recognized",
      reason: `line is not part of a node:test TAP report: ${JSON.stringify(line.slice(0, 80))}`,
    };
  }

  for (const entry of results) {
    if (entry.type === undefined) {
      return { kind: "not-recognized", reason: `TAP result "${entry.name}" does not state whether it is a test or a suite` };
    }
  }

  const topLevel = results.filter((entry) => entry.indent === 0);
  if (plan === undefined) {
    return { kind: "not-recognized", reason: "the TAP report has no top-level plan" };
  }
  if (plan !== topLevel.length) {
    return {
      kind: "not-recognized",
      reason: `the TAP plan announces ${plan} top-level results but ${topLevel.length} were listed`,
    };
  }

  const required = ["tests", "pass", "fail", "skipped", "todo"] as const;
  for (const label of required) {
    if (!summary.has(label)) {
      return { kind: "not-recognized", reason: `the TAP summary is missing "# ${label}"` };
    }
  }
  const tally = {
    total: summary.get("tests") as number,
    passed: summary.get("pass") as number,
    failed: summary.get("fail") as number,
    skipped: summary.get("skipped") as number,
    todo: summary.get("todo") as number,
  };
  if (tally.passed + tally.failed + tally.skipped + tally.todo !== tally.total) {
    return {
      kind: "not-recognized",
      reason: `the TAP summary lists ${tally.total} tests but its categories sum to ${tally.passed + tally.failed + tally.skipped + tally.todo}`,
    };
  }

  const leafResults = results.filter((entry) => entry.type === "test");
  if (leafResults.length !== tally.total) {
    return {
      kind: "not-recognized",
      reason: `the TAP summary reports ${tally.total} tests but ${leafResults.length} test results were listed`,
    };
  }
  const failing = leafResults.filter((entry) => !entry.ok);
  const skipped = leafResults.filter((entry) => entry.directive === "SKIP").length;
  const todo = leafResults.filter((entry) => entry.directive === "TODO").length;
  if (failing.length !== tally.failed || skipped !== tally.skipped || todo !== tally.todo) {
    return {
      kind: "not-recognized",
      reason: `the TAP summary counts ${tally.failed} failed, ${tally.skipped} skipped and ${tally.todo} todo but the result lines show ${failing.length}, ${skipped} and ${todo}`,
    };
  }
  const failedSuites = results.filter((entry) => entry.type === "suite" && !entry.ok);
  if (failedSuites.length > (summary.get("suites") ?? failedSuites.length)) {
    return {
      kind: "not-recognized",
      reason: `the TAP summary reports ${summary.get("suites") as number} suites but ${failedSuites.length} suite results failed`,
    };
  }

  const failures: JsTestFailure[] = [];
  const suiteFailures: JsTestFailure[] = [];
  for (const entry of [...failing, ...failedSuites]) {
    if (entry.block.length === 0) {
      return { kind: "not-recognized", reason: `TAP result "${entry.name}" has no failure block` };
    }
    const diagnostic = entry.block.join("\n");
    const name = qualifiedTapName(entry);
    if (entry.type === "test") {
      failures.push(withFile({ name, diagnostic }, entry.location));
    } else {
      suiteFailures.push(withFile({ name, diagnostic }, entry.location));
    }
  }

  return {
    kind: "parsed",
    record: {
      kind: "js-test",
      format: "node-test",
      tests: tally,
      failures,
      suiteFailures,
      reportedStatus: tally.failed > 0 || (summary.get("cancelled") ?? 0) > 0 ? "fail" : "pass",
    },
    limitations: ["node:test TAP does not report a per-file suite total"],
  };
}

/**
 * A `---` block ends at the first `...` line with the same indentation; a result line without a
 * block simply has none. The block is kept verbatim, so a failure diagnostic is exact text.
 */
function readTapBlock(lines: readonly string[], from: number): { lines: string[]; next: number } {
  const start = TAP_YAML_START.exec(lines[from] ?? "");
  if (start === null) {
    return { lines: [], next: from };
  }
  const indent = (start[1] as string).length;
  const block: string[] = [];
  let index = from;
  while (index < lines.length) {
    const line = lines[index] as string;
    block.push(line);
    index += 1;
    const end = TAP_YAML_END.exec(line);
    if (end !== null && (end[1] as string).length === indent) {
      return { lines: block, next: index };
    }
  }
  return { lines: block, next: index };
}

/**
 * `# Subtest:` labels nest by indentation, so a failing leaf keeps the name it was reported under
 * (`session store > expiry > rejects expired sessions`), exactly as the other adapters qualify
 * nested names.
 */
function qualifiedTapName(entry: TapResult): string {
  return entry.ancestors.length === 0 ? entry.name : `${entry.ancestors.join(" > ")} > ${entry.name}`;
}

function withFile(failure: JsTestFailure, location: string | undefined): JsTestFailure {
  return location === undefined ? failure : { file: location, ...failure };
}

function trimBlanks(lines: readonly string[]): string[] {
  const trimmed = [...lines];
  while (trimmed.length > 0 && (trimmed[0] as string).trim() === "") {
    trimmed.shift();
  }
  while (trimmed.length > 0 && (trimmed[trimmed.length - 1] as string).trim() === "") {
    trimmed.pop();
  }
  return trimmed;
}
