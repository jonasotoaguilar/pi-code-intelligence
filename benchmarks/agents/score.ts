/**
 * Partial credit for a set answer.
 *
 * Spec: odd/tasks/benchmark-realignment.md, S3 ("better analysis of task/result"). An exact-match
 * verifier collapses every difference to pass or fail: an answer that names 18 of 20 required files
 * scores exactly like one that names none. Measured on the corpus, that is the difference between
 * signal and silence - both arms "fail" the large enumeration tasks and nothing says how close they
 * were.
 *
 * This is additive: the probe stays the authority on pass/fail, and this reports how near a failing
 * answer came. No weight, no threshold, no new requirement.
 */

export interface SetScore {
  /** Required files the answer named. */
  readonly matched: number;
  /** Required files in the gold set. */
  readonly required: number;
  /** Files the answer named beyond the gold set. */
  readonly extra: number;
  /** matched / required, 0 when the gold set is empty. */
  readonly recall: number;
  /** matched / named, 0 when the answer named nothing. */
  readonly precision: number;
  /** Whether the answer is exactly the gold set, i.e. the probe's own verdict. */
  readonly exact: boolean;
}

/** Score an answer's `files` list against the task's gold, ignoring order and duplicates. */
export function scoreFileSet(named: readonly string[], gold: readonly string[]): SetScore {
  const wanted = new Set(gold);
  const answered = new Set(named);
  let matched = 0;
  for (const path of answered) {
    if (wanted.has(path)) {
      matched += 1;
    }
  }
  const extra = answered.size - matched;
  return {
    matched,
    required: wanted.size,
    extra,
    recall: wanted.size === 0 ? 0 : matched / wanted.size,
    precision: answered.size === 0 ? 0 : matched / answered.size,
    exact: extra === 0 && matched === wanted.size,
  };
}

/**
 * The file list an answer names: `files`, or `importers` for the two-hop shape that reports the
 * definition separately. Absent means the answer is not a file set and must not be scored, which is
 * different from scoring it zero - a silent zero is how a measurement lies.
 */
export function namedFiles(answer: unknown): readonly string[] | undefined {
  if (typeof answer !== "object" || answer === null) {
    return undefined;
  }
  for (const key of ["files", "importers"]) {
    const value = (answer as Record<string, unknown>)[key];
    if (Array.isArray(value) && value.every((entry) => typeof entry === "string")) {
      return value as readonly string[];
    }
  }
  return undefined;
}

interface ProbeTestResult {
  readonly name: string;
  readonly passed: boolean;
}

function probeTests(output: string): ProbeTestResult[] {
  const results: ProbeTestResult[] = [];
  for (const line of output.split("\n")) {
    const match = /^(ok|not ok) \d+ - (.+)$/.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined) {
      results.push({ passed: match[1] === "ok", name: match[2] });
    }
  }
  return results;
}

function tapSummary(output: string): { readonly tests: number; readonly pass: number } | undefined {
  let tests: number | undefined;
  let pass: number | undefined;
  for (const line of output.split("\n")) {
    const testsMatch = /^# tests (\d+)$/.exec(line);
    if (testsMatch?.[1] !== undefined) {
      tests = Number(testsMatch[1]);
    }
    const passMatch = /^# pass (\d+)$/.exec(line);
    if (passMatch?.[1] !== undefined) {
      pass = Number(passMatch[1]);
    }
  }
  return tests === undefined || pass === undefined || tests <= 0 ? undefined : { tests, pass };
}

/** Which quantity a partial score actually is; the two must never share one field name silently. */
export type PartialScoreSource = "editable-files" | "tap-summary" | "subtests";

export interface TaggedPartialScore {
  readonly score: number;
  readonly source: PartialScoreSource;
}

/**
 * Partial score in [0, 1] for a probe run, with its source named. For a task that names the files
 * it may edit and whose probe has a per-file byte test for every one of them, this is the fraction
 * of those files whose test passed (`editable-files`). When any editable file has no probe test the
 * editable fraction does not exist and the score falls back to the TAP `# pass/# tests` fraction
 * (`tap-summary`), or to the fraction of subtests passed when no summary was reported
 * (`subtests`); undefined when the probe reported no test at all.
 */
export function probePartialScoreWithSource(
  output: string,
  editable: readonly string[] = [],
): TaggedPartialScore | undefined {
  const tests = probeTests(output);
  const files = [...new Set(editable)];
  if (files.length > 0) {
    let matched = 0;
    let allMatched = true;
    for (const file of files) {
      const relevant = tests.filter((result) => result.name.includes(file));
      if (relevant.length === 0) {
        allMatched = false;
        break;
      }
      if (relevant.every((result) => result.passed)) {
        matched += 1;
      }
    }
    if (allMatched) {
      return { score: matched / files.length, source: "editable-files" };
    }
  }
  const summary = tapSummary(output);
  if (summary !== undefined) {
    return { score: Math.max(0, Math.min(1, summary.pass / summary.tests)), source: "tap-summary" };
  }
  if (tests.length > 0) {
    const passed = tests.filter((result) => result.passed).length;
    return { score: passed / tests.length, source: "subtests" };
  }
  return undefined;
}

/**
 * Untagged partial score, kept for existing callers/tests. New reporting should use
 * {@link probePartialScoreWithSource} so the quantity behind the number stays explicit.
 */
export function probePartialScore(output: string, editable: readonly string[] = []): number | undefined {
  return probePartialScoreWithSource(output, editable)?.score;
}
