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
