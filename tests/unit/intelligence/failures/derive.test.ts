import assert from "node:assert/strict";
import { describe, test } from "node:test";

import type { ExecutionOutcome } from "../../../../contracts/results.ts";
import { compareCaptureDetail, type ComparableSnapshot } from "../../../../lib/output/comparison.ts";
import type { OutputRecord } from "../../../../lib/output/adapters/records.ts";
import {
  DEFAULT_MAX_FAILURE_ANCHORS,
  deriveFailures,
  type FailureDerivation,
} from "../../../../lib/intelligence/failures/index.ts";

/**
 * E04 requirement 1: which failures the stored comparison calls new or modified, and nothing else.
 *
 * The comparison is the only source of truth here. Fixed failures and unchanged failures retrieve
 * nothing, an `unknown` comparison retrieves nothing, and every location an anchor carries was
 * printed by the capture itself — the parser never guesses a line from a test name.
 */

const FAILURE_EXECUTION: ExecutionOutcome = { executed: true, status: "failure", exitCode: 1 };

type VitestRecord = Extract<OutputRecord, { kind: "vitest" }>;

function counts(total: number, passed: number, failed: number) {
  return { total, passed, failed, skipped: 0, todo: 0 };
}

function failure(file: string, name: string, diagnostic: string) {
  return { file, name, diagnostic };
}

function vitestRecord(failures: ReturnType<typeof failure>[], suiteFailures: Array<{ file: string; diagnostic: string }> = []): VitestRecord {
  return {
    kind: "vitest",
    tests: counts(failures.length + 1, 1, failures.length),
    files: counts(1, 0, 1),
    failures,
    suiteFailures,
    reportedStatus: "fail",
  };
}

function snapshot(record: OutputRecord, overrides: Partial<ComparableSnapshot> = {}): ComparableSnapshot {
  return {
    fingerprint: "operation-1",
    record,
    execution: FAILURE_EXECUTION,
    completeness: "complete",
    exhaustive: true,
    ...overrides,
  };
}

function derive(baseline: OutputRecord, current: OutputRecord): FailureDerivation {
  return deriveFailures({
    comparison: compareCaptureDetail(snapshot(baseline), snapshot(current)),
    record: current,
  });
}

/** A captured Vitest diagnostic: the assertion, then the frame the runner printed. */
function vitestDiagnostic(file: string, line: number, column: number, asserted: string): string {
  return [
    "AssertionError: expected 200 to be 401 // Object.is equality",
    "",
    "- Expected",
    "+ Received",
    "",
    "- 401",
    "+ 200",
    "",
    ` \u276f ${file}:${line}:${column}`,
    `      ${line}|   ${asserted}`,
    "       |",
  ].join("\n");
}

const FIRST = failure(
  "src/suite-1.test.ts",
  "case 1-07 rejects expired sessions",
  vitestDiagnostic("src/suite-1.test.ts", 13, 27, "expect(response.status).toBe(401);"),
);
const SECOND = failure(
  "src/suite-2.test.ts",
  "case 2-13 compares records",
  vitestDiagnostic("src/suite-2.test.ts", 9, 24, "expect(record).toEqual(expected);"),
);
const THIRD = failure(
  "src/suite-3.test.ts",
  "case 3-09 throws on invalid input",
  vitestDiagnostic("src/suite-3.test.ts", 7, 21, 'parse("");'),
);
const FOURTH = failure(
  "src/suite-4.test.ts",
  "case 4-02 builds the greeting",
  vitestDiagnostic("src/suite-4.test.ts", 12, 19, 'expect(greeting).toBe("hello world");'),
);

describe("failure derivation: what the stored comparison names", () => {
  test("new, fixed, modified and unchanged failures are each derived from the comparison", () => {
    const baseline = vitestRecord([FIRST, SECOND, THIRD]);
    const current = vitestRecord([
      FIRST,
      { ...SECOND, diagnostic: `${SECOND.diagnostic}\n\nAssertionError: expected state to be 'closed'` },
      FOURTH,
    ]);

    const derivation = derive(baseline, current);

    assert.equal(derivation.status, "derived");
    assert.deepEqual(derivation.counts, { new: 1, fixed: 1, modified: 1, unchanged: 1 });
    // Only the two failures that moved are anchors, in the current capture's own order.
    assert.deepEqual(
      derivation.anchors.map((anchor) => ({ identity: anchor.identity, change: anchor.change })),
      [
        { identity: "src/suite-2.test.ts > case 2-13 compares records", change: "modified" },
        { identity: "src/suite-4.test.ts > case 4-02 builds the greeting", change: "new" },
      ],
    );
    assert.deepEqual(derivation.limits, []);
    assert.deepEqual(derivation.unresolved, []);
  });

  test("an identical rerun retrieves nothing and repeats no unchanged failure", () => {
    const derivation = derive(vitestRecord([FIRST, SECOND]), vitestRecord([FIRST, SECOND]));

    assert.equal(derivation.status, "derived");
    assert.deepEqual(derivation.anchors, []);
    assert.deepEqual(derivation.counts, { new: 0, fixed: 0, modified: 0, unchanged: 2 });
    assert.deepEqual(derivation.limits, []);
  });

  test("a fixed failure is counted but retrieves no source", () => {
    const derivation = derive(
      vitestRecord([FIRST, SECOND]),
      vitestRecord([FIRST]),
    );

    assert.deepEqual(derivation.anchors, []);
    assert.deepEqual(derivation.counts, { new: 0, fixed: 1, modified: 0, unchanged: 1 });
  });

  test("an unprovable comparison derives nothing and states why", () => {
    const current = vitestRecord([FIRST, SECOND]);
    const derivation = deriveFailures({
      comparison: compareCaptureDetail(
        snapshot(vitestRecord([FIRST, SECOND])),
        snapshot(current, { fingerprint: "operation-2" }),
      ),
      record: current,
    });

    assert.equal(derivation.status, "refused");
    assert.equal(derivation.refusal, "comparison-unknown");
    assert.equal(derivation.reason, "fingerprint-mismatch");
    assert.deepEqual(derivation.anchors, []);
    assert.deepEqual(derivation.comparison, { state: "unknown", reason: "fingerprint-mismatch" });
  });

  test("a comparison of something that is not a failure report derives nothing", () => {
    const baseline: OutputRecord = {
      kind: "git-log",
      commits: [{ id: "e38d30f", subject: "Add fixture file 7" }],
    };
    const current: OutputRecord = {
      kind: "git-log",
      commits: [
        { id: "e38d30f", subject: "Add fixture file 7" },
        { id: "a1b2c3d", subject: "Add fixture file 8" },
      ],
    };

    const derivation = derive(baseline, current);

    assert.equal(derivation.status, "refused");
    assert.equal(derivation.refusal, "not-a-failure-report");
    assert.deepEqual(derivation.anchors, []);
    assert.equal(derivation.comparison.state, "changed");
  });
});

describe("failure derivation: a comparison that does not describe this capture", () => {
  test("an item the current capture does not hold is reported, never turned into an anchor", () => {
    const other = vitestRecord([failure("src/other.test.ts", "another case", "Error: other")]);

    const derivation = deriveFailures({
      comparison: compareCaptureDetail(snapshot(vitestRecord([])), snapshot(other)),
      record: vitestRecord([FIRST]),
    });

    assert.equal(derivation.status, "derived");
    assert.deepEqual(derivation.anchors, []);
    assert.equal(derivation.unresolved.length, 1);
    assert.match(derivation.unresolved[0] ?? "", /src\/other\.test\.ts > another case is reported new/u);
  });

  test("a comparison that answered in another item family is refused, not applied", () => {
    const current = vitestRecord([FIRST]);
    const compilerComparison = compareCaptureDetail(
      snapshot({ kind: "typescript", diagnostics: [], errors: 0 }),
      snapshot({
        kind: "typescript",
        diagnostics: [{ id: "a.ts(2,3) TS2322", code: "TS2322", path: "a.ts", line: 2, column: 3, message: "mismatch" }],
        errors: 1,
      }),
    );

    const derivation = deriveFailures({ comparison: compilerComparison, record: current });

    assert.equal(derivation.status, "refused");
    assert.equal(derivation.refusal, "not-a-failure-report");
    assert.deepEqual(derivation.anchors, []);
  });
});

describe("failure derivation: the source location comes from the capture", () => {
  test("a Vitest frame gives the file, line and column", () => {
    const derivation = derive(vitestRecord([]), vitestRecord([FIRST, SECOND]));

    assert.deepEqual(
      derivation.anchors.map((anchor) => [anchor.capturedPath, anchor.line, anchor.column]),
      [
        ["src/suite-1.test.ts", 13, 27],
        ["src/suite-2.test.ts", 9, 24],
      ],
    );
  });

  test("a Jest stack frame gives the file, line and column", () => {
    const diagnostic = [
      "expect(received).toBe(expected) // Object.is equality",
      "",
      'Expected: "open"',
      'Received: "closed"',
      "",
      "   3 | test(\"renders the panel\", () => {",
      "> 4 |   expect(panel().state).toBe(\"closed\");",
      '      at Object.<anonymous> (src/panel.test.js:4:24)',
    ].join("\n");
    const derivation = derive(
      { kind: "js-test", format: "jest", tests: counts(2, 1, 1), files: counts(1, 0, 1), failures: [], suiteFailures: [], reportedStatus: "pass" },
      {
        kind: "js-test",
        format: "jest",
        tests: counts(2, 1, 1),
        files: counts(1, 0, 1),
        failures: [failure("src/panel.test.js", "panel \u203a renders the panel", diagnostic)],
        suiteFailures: [],
        reportedStatus: "fail",
      },
    );

    assert.deepEqual(
      derivation.anchors.map((anchor) => [anchor.capturedPath, anchor.line, anchor.column]),
      [["src/panel.test.js", 4, 24]],
    );
  });

  test("a node:test TAP location is read from the result block", () => {
    const diagnostic = [
      "---",
      "duration_ms: 2.596505",
      "type: 'test'",
      "location: '/workspace/tap3/a.test.mjs:4:1'",
      "failureType: 'testCodeFailure'",
      "error: |-",
      "  Expected values to be strictly equal:",
      "stack: |-",
      "  TestContext.<anonymous> (file:///workspace/tap3/a.test.mjs:4:30)",
      "  Test.runInAsyncScope (node:async_hooks:214:14)",
      "...",
    ].join("\n");
    const derivation = derive(
      {
        kind: "js-test",
        format: "node-test",
        tests: counts(1, 0, 1),
        failures: [],
        suiteFailures: [],
        reportedStatus: "pass",
      },
      {
        kind: "js-test",
        format: "node-test",
        tests: counts(1, 0, 1),
        failures: [failure("/workspace/tap3/a.test.mjs", "fails", diagnostic)],
        suiteFailures: [],
        reportedStatus: "fail",
      },
    );

    // A runner-internal frame (`node:async_hooks`) is never the failing file.
    assert.deepEqual(
      derivation.anchors.map((anchor) => [anchor.capturedPath, anchor.line, anchor.column]),
      [["/workspace/tap3/a.test.mjs", 4, 1]],
    );
  });

  test("a capture that prints no location keeps the file and invents no line", () => {
    const derivation = derive(
      vitestRecord([]),
      vitestRecord([failure("src/opaque.test.ts", "does the thing", "Error: secret store unavailable")]),
    );

    assert.equal(derivation.anchors.length, 1);
    const anchor = derivation.anchors[0];
    assert.equal(anchor?.capturedPath, "src/opaque.test.ts");
    assert.equal(anchor?.line, undefined);
    assert.equal(anchor?.column, undefined);
  });

  test("identical test names in different files stay distinct failures", () => {
    const diagnostic = (file: string, value: string) =>
      vitestDiagnostic(file, 4, 15, `expect("${value}").toBe("X");`);
    const derivation = derive(
      vitestRecord([]),
      vitestRecord([
        failure("src/panel-a.test.ts", "renders the panel", diagnostic("src/panel-a.test.ts", "a")),
        failure("src/panel-b.test.ts", "renders the panel", diagnostic("src/panel-b.test.ts", "b")),
      ]),
    );

    assert.deepEqual(
      derivation.anchors.map((anchor) => anchor.identity),
      ["src/panel-a.test.ts > renders the panel", "src/panel-b.test.ts > renders the panel"],
    );
  });

  test("a suite that failed to load keeps its file identity", () => {
    const derivation = derive(
      vitestRecord([], []),
      vitestRecord(
        [],
        [
          {
            file: "src/imports-missing.test.ts",
            diagnostic: [
              "Error: Cannot find module './does-not-exist.ts'",
              " \u276f src/imports-missing.test.ts:2:1",
              '      2| import { absent } from "./does-not-exist.ts";',
            ].join("\n"),
          },
        ],
      ),
    );

    assert.equal(derivation.anchors.length, 1);
    assert.equal(derivation.anchors[0]?.kind, "suite");
    assert.equal(derivation.anchors[0]?.identity, "src/imports-missing.test.ts");
    assert.deepEqual(
      [derivation.anchors[0]?.capturedPath, derivation.anchors[0]?.line, derivation.anchors[0]?.column],
      ["src/imports-missing.test.ts", 2, 1],
    );
  });
});

describe("failure derivation: compiler diagnostics", () => {
  const diagnostic = (path: string, line: number, column: number, code: string, message: string) => ({
    id: `${path}(${line},${column}) ${code}`,
    code,
    path,
    line,
    column,
    message,
  });

  test("a TypeScript diagnostic carries its own path, line, column and code", () => {
    const baseline: OutputRecord = {
      kind: "typescript",
      diagnostics: [],
      errors: 0,
    };
    const current: OutputRecord = {
      kind: "typescript",
      diagnostics: [
        diagnostic("a.ts", 2, 3, "TS2322", "Type 'string' is not assignable to type 'number'."),
        diagnostic("b.ts", 1, 14, "TS2322", "Type 'number' is not assignable to type 'boolean'."),
      ],
      errors: 2,
    };

    const derivation = derive(baseline, current);

    assert.deepEqual(derivation.counts, { new: 2, fixed: 0, modified: 0, unchanged: 0 });
    assert.deepEqual(
      derivation.anchors.map((anchor) => ({
        identity: anchor.identity,
        kind: anchor.kind,
        code: anchor.code,
        path: anchor.capturedPath,
        line: anchor.line,
        column: anchor.column,
      })),
      [
        { identity: "a.ts(2,3) TS2322", kind: "diagnostic", code: "TS2322", path: "a.ts", line: 2, column: 3 },
        { identity: "b.ts(1,14) TS2322", kind: "diagnostic", code: "TS2322", path: "b.ts", line: 1, column: 14 },
      ],
    );
  });

  test("a project-wide diagnostic has no location and invents none", () => {
    const baseline: OutputRecord = { kind: "typescript", diagnostics: [], errors: 0 };
    const current: OutputRecord = {
      kind: "typescript",
      diagnostics: [{ id: "TS2688", code: "TS2688", message: "Cannot find type definition file for 'nonexistent-types'." }],
      errors: 1,
    };

    const derivation = derive(baseline, current);

    assert.equal(derivation.anchors.length, 1);
    assert.equal(derivation.anchors[0]?.code, "TS2688");
    assert.equal(derivation.anchors[0]?.capturedPath, undefined);
    assert.equal(derivation.anchors[0]?.line, undefined);
  });
});

describe("failure derivation: the per-call anchor cap", () => {
  test("the cap bounds the anchors and is reported as a coverage limit when it bites", () => {
    const many = Array.from({ length: DEFAULT_MAX_FAILURE_ANCHORS + 2 }, (_, index) =>
      failure(`src/suite-${String(index)}.test.ts`, `case ${String(index)} fails`, `Error: case ${String(index)}`),
    );

    const derivation = derive(vitestRecord([]), vitestRecord(many));

    assert.equal(derivation.anchors.length, DEFAULT_MAX_FAILURE_ANCHORS);
    // The counters still state what the comparison proved, so the cap is visibly a read bound.
    assert.equal(derivation.counts.new, DEFAULT_MAX_FAILURE_ANCHORS + 2);
    assert.deepEqual(derivation.limits, [`failure-anchors-limit:${String(DEFAULT_MAX_FAILURE_ANCHORS)}`]);
  });

  test("an explicit cap replaces the default", () => {
    const many = Array.from({ length: 3 }, (_, index) =>
      failure(`src/suite-${String(index)}.test.ts`, `case ${String(index)} fails`, `Error: case ${String(index)}`),
    );

    const derivation = deriveFailures(
      { comparison: compareCaptureDetail(snapshot(vitestRecord([])), snapshot(vitestRecord(many))), record: vitestRecord(many) },
      { maxAnchors: 1 },
    );

    assert.equal(derivation.anchors.length, 1);
    assert.deepEqual(derivation.limits, ["failure-anchors-limit:1"]);
  });
});
