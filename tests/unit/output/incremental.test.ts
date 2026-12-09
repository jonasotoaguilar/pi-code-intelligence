import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { DEFAULT_CONFIG, type Config } from "../../../contracts/config.ts";
import type { Completeness, ExecutionOutcome } from "../../../contracts/results.ts";
import type { OutputRecord } from "../../../lib/output/adapters/records.ts";
import { renderIncrementalResult, type IncrementalInput } from "../../../lib/output/incremental.ts";
import { validateIncrementalResult } from "../../../lib/output/integrity.ts";

/**
 * Incremental rendering (O06, requirements 1-5): what a result looks like against a stored
 * baseline of the same operation fingerprint, and every case where it must not claim a delta.
 *
 * The three axes never collapse: the execution line, the capture completeness and the comparison
 * state are each stated on their own. Unshown content is never called absent (ADR-0010 keeps
 * omission disabled) and the complete stored form stays one recall call away.
 */

const SUCCESS: ExecutionOutcome = { executed: true, status: "success", exitCode: 0 };
const FAILURE: ExecutionOutcome = { executed: true, status: "failure", exitCode: 1 };
const PROFILE = DEFAULT_CONFIG.output;
const RECOVERY_OFF = "Recovery: the complete captured form is available for this session only (raw retention is off).";

function failures(file: string, name: string, diagnostic: string) {
  return { file, name, diagnostic };
}

type VitestRecord = Extract<OutputRecord, { kind: "vitest" }>;

const counts = (total: number, passed: number, failed: number) => ({
  total,
  passed,
  failed,
  skipped: 0,
  todo: 0,
});

function vitestRecord(options: {
  failures: ReturnType<typeof failures>[];
  tests?: ReturnType<typeof counts>;
  files?: ReturnType<typeof counts>;
  version?: string;
}): VitestRecord {
  return {
    kind: "vitest",
    ...(options.version === undefined ? {} : { version: options.version }),
    ...(options.tests === undefined ? {} : { tests: options.tests }),
    ...(options.files === undefined ? {} : { files: options.files }),
    failures: options.failures,
    suiteFailures: [],
    reportedStatus: "fail",
  };
}

/** Two identical failures, as an unchanged rerun would see them. */
const BASELINE_FAILURES = [
  failures("src/a.test.ts", "rejects expired", "AssertionError: expected 200 to be 401"),
  failures("src/b.test.ts", "resolves the token", "AssertionError: expected undefined to be 'x'"),
];

const BASELINE = vitestRecord({
  failures: BASELINE_FAILURES,
  tests: counts(4, 2, 2),
  files: counts(1, 0, 1),
});

const CURRENT_SAME = vitestRecord({
  failures: BASELINE_FAILURES.map((failure) => ({ ...failure })),
  tests: counts(4, 2, 2),
  files: counts(1, 0, 1),
});

const CURRENT_CHANGED = vitestRecord({
  failures: [
    failures("src/a.test.ts", "rejects expired", "AssertionError: expected 200 to be 401"),
    failures("src/b.test.ts", "resolves the token", "AssertionError: expected undefined to be 'y'"),
    failures("src/c.test.ts", "logs out", "AssertionError: expected 302 to be 200"),
    failures("src/d.test.ts", "rotates the secret", "Error: secret store unavailable"),
  ],
  tests: counts(6, 2, 4),
  files: counts(2, 0, 2),
});

/** A realistic stand-in for the full form of the same capture: longer than any delta below. */
const FULL_TEXT_SAME = "the full rendering of the identical capture\n".repeat(40);

function input(overrides: Partial<IncrementalInput> = {}): IncrementalInput {
  return {
    fingerprint: "operation-1",
    record: CURRENT_SAME,
    execution: SUCCESS,
    completeness: "complete",
    exhaustive: true,
    fullText: FULL_TEXT_SAME,
    recall: { id: "R7k3m9-011" },
    baseline: {
      fingerprint: "operation-1",
      id: "R7k3m9-001",
      record: BASELINE,
      execution: SUCCESS,
      completeness: "complete",
      exhaustive: true,
    },
    sessionRenders: 0,
    chain: 0,
    profile: PROFILE,
    ...overrides,
  };
}

function deltaText(overrides: Partial<IncrementalInput> = {}): string {
  const outcome = renderIncrementalResult(input(overrides));
  assert.equal(outcome.kind, "delta", `expected a delta, got ${JSON.stringify(outcome)}`);
  assert.ok(outcome.kind === "delta");
  return outcome.result.text;
}

describe("incremental rendering: no baseline", () => {
  test("without a stored baseline the full form is kept and no comparison is claimed", () => {
    const outcome = renderIncrementalResult(input({ baseline: undefined }));
    assert.equal(outcome.kind, "full");
    assert.ok(outcome.kind === "full");
    assert.equal(outcome.reason, "no-baseline");
    assert.equal(outcome.comparison, "none");
  });

  test("a baseline is only usable for the same fingerprint", () => {
    const outcome = renderIncrementalResult(input({ fingerprint: "operation-2" }));
    assert.equal(outcome.kind, "full");
    assert.ok(outcome.kind === "full");
    assert.equal(outcome.reason, "comparison-unknown");
    assert.equal(outcome.comparison, "unknown");
  });
});

describe("incremental rendering: a proven, identical baseline", () => {
  test("states execution, capture completeness and the unchanged comparison independently", () => {
    assert.equal(
      deltaText(),
      [
        "Execution: SUCCESS (exit 0)",
        "Result: UNCHANGED — the command ran again; identical to R7k3m9-001 (capture complete; new failures: 0, fixed failures: 0, modified failures: 0, unchanged failures: 2).",
        "Current: tests 4 total, 2 passed, 2 failed, 0 skipped, 0 todo; test files 1 total, 0 passed, 1 failed.",
        "Not omitted: 2 items are unchanged and not repeated above; nothing here claims that unlisted content is absent, and the complete captured form is one recall call away (R7k3m9-011).",
        RECOVERY_OFF,
        "Recall: R7k3m9-011 for the exact captured output.",
        "",
      ].join("\n"),
    );
  });

  test("the typed result keeps the three axes apart", () => {
    const outcome = renderIncrementalResult(input());
    assert.ok(outcome.kind === "delta");
    assert.equal(outcome.result.contentState, "unchanged");
    assert.deepEqual(outcome.result.execution, SUCCESS);
    assert.equal(outcome.result.completeness, "complete");
    assert.deepEqual(outcome.result.recall, { id: "R7k3m9-011" });
    assert.equal(outcome.delta.state, "unchanged");
    assert.deepEqual(outcome.delta.changes, []);
  });
});

describe("incremental rendering: a proven, changed baseline", () => {
  test("lists what changed and states what did not", () => {
    assert.equal(
      deltaText({ record: CURRENT_CHANGED, execution: FAILURE }),
      [
        "Execution: FAILED (exit 1)",
        "Result: CHANGED compared with R7k3m9-001 (capture complete; new failures: 2, fixed failures: 0, modified failures: 1, unchanged failures: 1).",
        "Execution changed: was SUCCESS (exit 0), now FAILED (exit 1).",
        "Counts: the aggregate counts differ from R7k3m9-001.",
        "Current: tests 6 total, 2 passed, 4 failed, 0 skipped, 0 todo; test files 2 total, 0 passed, 2 failed.",
        "New failures (2):",
        "src/c.test.ts > logs out",
        "AssertionError: expected 302 to be 200",
        "src/d.test.ts > rotates the secret",
        "Error: secret store unavailable",
        "Modified failures (1):",
        "src/b.test.ts > resolves the token",
        "AssertionError: expected undefined to be 'y'",
        "Not omitted: 1 item is unchanged and not repeated above; nothing here claims that unlisted content is absent, and the complete captured form is one recall call away (R7k3m9-011).",
        RECOVERY_OFF,
        "Recall: R7k3m9-011 for the exact captured output.",
        "",
      ].join("\n"),
    );
  });

  test("a withdrawal is a departure from this capture, never a claim about the output", () => {
    const text = deltaText();
    assert.match(text, /nothing here claims that unlisted content is absent/u);
    assert.doesNotMatch(text, /no failures|no matches|no commits|no entries/iu);
  });

  test("the typed result keeps the changed comparison and the execution apart", () => {
    const outcome = renderIncrementalResult(input({ record: CURRENT_CHANGED, execution: FAILURE }));
    assert.ok(outcome.kind === "delta");
    assert.equal(outcome.result.contentState, "changed");
    assert.equal(outcome.result.execution.status, "failure");
    assert.equal(outcome.result.completeness, "complete");
    assert.equal(outcome.delta.state, "changed");
    assert.equal(outcome.delta.added, 2);
    assert.equal(outcome.delta.modified, 1);
  });

  test("resolved items are named from the baseline without repeating their old diagnostics", () => {
    const text = deltaText({
      record: vitestRecord({
        failures: [BASELINE_FAILURES[0]!],
        tests: counts(2, 1, 1),
        files: counts(1, 0, 1),
      }),
    });
    assert.match(text, /Resolved failures \(1\): present in R7k3m9-001 and absent from this capture; why is not observed\./u);
    assert.match(text, /src\/b\.test\.ts > resolves the token/u);
    assert.doesNotMatch(text, /expected undefined to be 'x'/u);
  });
});

describe("incremental rendering: every adapter keeps its changed items", () => {
  type StatusRecord = Extract<OutputRecord, { kind: "git-status" }>;
  const entry = (index: string, worktree: string, path: string): StatusRecord["entries"][number] => ({
    index,
    worktree,
    path,
  });
  const STATUS_BASELINE: StatusRecord = {
    kind: "git-status",
    branch: "main",
    entries: [
      entry("M", " ", "src/a.ts"),
      entry(" ", "M", "src/b.ts"),
      entry("?", "?", "src/c.ts"),
      entry("A", " ", "src/d.ts"),
      entry(" ", "M", "src/e.ts"),
      entry("M", " ", "src/f.ts"),
      entry("D", " ", "src/g.ts"),
      entry(" ", "D", "src/h.ts"),
    ],
  };
  const STATUS_CURRENT: StatusRecord = {
    ...STATUS_BASELINE,
    entries: STATUS_BASELINE.entries.map((item) =>
      item.path === "src/b.ts" ? entry(" ", "M", "src/b.ts") : item,
    ),
  };

  const LONG_FULL = "the full rendering of the same capture\n".repeat(40);

  test("an identical git status is an unchanged delta that lists no evidence again", () => {
    const outcome = renderIncrementalResult(
      input({
        record: STATUS_CURRENT,
        baseline: {
          fingerprint: "operation-1",
          id: "R7k3m9-001",
          record: STATUS_BASELINE,
          execution: SUCCESS,
          completeness: "complete",
          exhaustive: true,
        },
        fullText: LONG_FULL,
      }),
    );
    assert.ok(outcome.kind === "delta", JSON.stringify(outcome));
    assert.equal(outcome.delta.state, "unchanged");
    assert.equal(outcome.delta.unchanged, 8);
    assert.match(outcome.result.text, /Result: UNCHANGED — the command ran again; identical to R7k3m9-001/u);
    assert.match(outcome.result.text, /Current: 8 entries: 4 staged, 3 unstaged, 1 untracked, 0 renamed\./u);
    assert.match(outcome.result.text, /Not omitted: 8 items are unchanged/u);
  });

  test("a real status change is named with its exact entry", () => {
    const changed: StatusRecord = {
      ...STATUS_BASELINE,
      entries: STATUS_BASELINE.entries.map((item) =>
        item.path === "src/g.ts" ? entry(" ", "D", "src/g.ts") : item,
      ),
    };
    const outcome = renderIncrementalResult(
      input({
        record: changed,
        baseline: {
          fingerprint: "operation-1",
          id: "R7k3m9-001",
          record: STATUS_BASELINE,
          execution: SUCCESS,
          completeness: "complete",
          exhaustive: true,
        },
        fullText: LONG_FULL,
      }),
    );
    assert.ok(outcome.kind === "delta", JSON.stringify(outcome));
    assert.equal(outcome.delta.modified, 1);
    assert.match(outcome.result.text, /Modified \(1\):\n D src\/g\.ts/u);
  });
});

describe("incremental rendering: a comparison that cannot be proven", () => {
  test("different record kinds render the full form instead", () => {
    const otherKind: OutputRecord = {
      kind: "git-log",
      commits: [{ id: "c92a31b", subject: "Fix expired tokens" }],
    };
    const outcome = renderIncrementalResult(input({ record: otherKind }));
    assert.equal(outcome.kind, "full");
    assert.ok(outcome.kind === "full");
    assert.equal(outcome.reason, "comparison-unknown");
    assert.equal(outcome.comparison, "unknown");
    assert.equal(outcome.detail, "record-kind-mismatch");
  });

  test("a partial capture is never compared and never rendered as complete", () => {
    const outcome = renderIncrementalResult(
      input({ completeness: "partial", exhaustive: false }),
    );
    assert.equal(outcome.kind, "full");
    assert.ok(outcome.kind === "full");
    assert.equal(outcome.reason, "comparison-unknown");
    assert.equal(outcome.detail, "capture-not-exhaustive");
  });

  test("an unknown completeness is refused the same way", () => {
    const outcome = renderIncrementalResult(
      input({ completeness: "unknown" as Completeness, exhaustive: false }),
    );
    assert.equal(outcome.kind, "full");
    assert.ok(outcome.kind === "full");
    assert.equal(outcome.detail, "capture-not-exhaustive");
  });

  test("a baseline that was not exhaustive cannot support a delta", () => {
    const outcome = renderIncrementalResult(
      input({ baseline: { ...input().baseline!, completeness: "partial", exhaustive: false } }),
    );
    assert.equal(outcome.kind, "full");
    assert.ok(outcome.kind === "full");
    assert.equal(outcome.detail, "capture-not-exhaustive");
  });
});

describe("incremental rendering: repetition hints", () => {
  test("a proven earlier render of the same fingerprint is stated once", () => {
    const text = deltaText({ sessionRenders: 2 });
    const mentions = text.split("\n").filter((line) => line.startsWith("Repetition: "));
    assert.deepEqual(mentions, ["Repetition: this operation has been rendered 2 times before in this session."]);
    assert.equal(text.match(/Repetition: /gu)?.length, 1);
  });

  test("a first render carries no repetition hint", () => {
    assert.doesNotMatch(deltaText({ sessionRenders: 0 }), /Repetition: /u);
  });

  test("one earlier render is stated in the singular", () => {
    assert.match(deltaText({ sessionRenders: 1 }), /rendered 1 time before/u);
  });
});

describe("incremental rendering: output profile policies", () => {
  test("raw mode never renders a delta", () => {
    const profile: Config["output"] = { ...PROFILE, mode: "raw" };
    const outcome = renderIncrementalResult(input({ profile }));
    assert.equal(outcome.kind, "full");
    assert.ok(outcome.kind === "full");
    assert.equal(outcome.reason, "mode:raw");
  });

  test("a zero chain bound never renders a delta", () => {
    const outcome = renderIncrementalResult(input({ profile: { ...PROFILE, maxDeltaChain: 0 } }));
    assert.equal(outcome.kind, "full");
    assert.ok(outcome.kind === "full");
    assert.equal(outcome.reason, "delta-chain:0");
  });

  test("the chain bound forces a full render when it is reached", () => {
    const outcome = renderIncrementalResult(
      input({ profile: { ...PROFILE, maxDeltaChain: 2 }, chain: 2 }),
    );
    assert.equal(outcome.kind, "full");
    assert.ok(outcome.kind === "full");
    assert.equal(outcome.reason, "delta-chain-exhausted");
  });

  test("the delta reports the chain position after this render", () => {
    const outcome = renderIncrementalResult(input({ chain: 1 }));
    assert.ok(outcome.kind === "delta");
    assert.equal(outcome.chain, 2);
  });

  test("raw retention states a durable recovery window", () => {
    const outcome = renderIncrementalResult(
      input({ profile: { ...PROFILE, retainRaw: true, retentionDays: 30 } }),
    );
    assert.ok(outcome.kind === "delta");
    assert.match(
      outcome.result.text,
      /Recovery: the complete captured form is retained for 30 days \(raw retention is on\)\./u,
    );
  });
});

describe("incremental rendering: cost and integrity", () => {
  test("a delta that is not cheaper than the full form is rejected", () => {
    const outcome = renderIncrementalResult(input({ fullText: "tiny\n" }));
    assert.equal(outcome.kind, "full");
    assert.ok(outcome.kind === "full");
    assert.equal(outcome.reason, "not-smaller-than-full");
  });

  test("every rendered delta passes the incremental integrity check", () => {
    const outcome = renderIncrementalResult(input({ record: CURRENT_CHANGED, execution: FAILURE }));
    assert.ok(outcome.kind === "delta");
    assert.deepEqual(
      validateIncrementalResult({
        rendered: outcome.result,
        record: CURRENT_CHANGED,
        delta: outcome.delta,
        detail: outcome.detail,
        exhaustive: true,
        baselineId: "R7k3m9-001",
      }),
      [],
    );
  });

  test("integrity rejects a delta that lost a new failure", () => {
    const outcome = renderIncrementalResult(input({ record: CURRENT_CHANGED, execution: FAILURE }));
    assert.ok(outcome.kind === "delta");
    const tampered = {
      ...outcome.result,
      text: outcome.result.text.replace("src/d.test.ts > rotates the secret\nError: secret store unavailable\n", ""),
    };
    const problems = validateIncrementalResult({
      rendered: tampered,
      record: CURRENT_CHANGED,
      delta: outcome.delta,
      detail: outcome.detail,
      exhaustive: true,
      baselineId: "R7k3m9-001",
    });
    assert.ok(problems.length > 0);
    assert.match(problems.join("; "), /src\/d\.test\.ts > rotates the secret/u);
  });

  test("integrity rejects a delta that claims the wrong comparison state", () => {
    const outcome = renderIncrementalResult(input());
    assert.ok(outcome.kind === "delta");
    const tampered = { ...outcome.result, text: outcome.result.text.replace("Result: UNCHANGED", "Result: CHANGED") };
    const problems = validateIncrementalResult({
      rendered: tampered,
      record: CURRENT_SAME,
      delta: outcome.delta,
      detail: outcome.detail,
      exhaustive: true,
      baselineId: "R7k3m9-001",
    });
    assert.ok(problems.some((problem) => /comparison state/u.test(problem)));
  });
});
