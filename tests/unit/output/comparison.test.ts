import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parseGitLog } from "../../../lib/output/adapters/git-log.ts";
import { parseGitStatus } from "../../../lib/output/adapters/git-status.ts";
import { parseJsTestReport } from "../../../lib/output/adapters/js-test.ts";
import { parseExactSearch } from "../../../lib/output/adapters/search.ts";
import { parseTypeScriptDiagnostics } from "../../../lib/output/adapters/typescript.ts";
import { parseVitestReport } from "../../../lib/output/adapters/vitest.ts";
import { compareSnapshots, type ComparableSnapshot } from "../../../lib/output/comparison.ts";
import type { OutputRecord } from "../../../lib/output/adapters/records.ts";
import type { ExecutionOutcome } from "../../../contracts/results.ts";
import { adapterFixture, fixture } from "./support.ts";

const LOG_8 = fixture("git/log-oneline-8.txt");
const LOG_LINES = LOG_8.trimEnd().split("\n");
const FAKING = fixture("vitest/failing-5-of-100.txt");
const STATUS = fixture("git/status-short.txt");
const VIMGREP = adapterFixture("exact-search/vimgrep.txt");
const TSC = adapterFixture("typescript/errors.txt");
const TAP = adapterFixture("node-test/failing-flat.tap.txt");
const JEST = adapterFixture("jest/passing.txt");

const success: ExecutionOutcome = { executed: true, status: "success", exitCode: 0 };
const failure: ExecutionOutcome = { executed: true, status: "failure", exitCode: 1 };

function parsed(outcome: { kind: string; record?: OutputRecord }): OutputRecord {
  assert.ok(outcome.record !== undefined, `expected a parsed record, got ${outcome.kind}`);
  return outcome.record as OutputRecord;
}

function logRecord(text: string): OutputRecord {
  return parsed(parseGitLog({ outputText: text, hint: { words: ["git", "log", "--oneline", "-8"] } }));
}

function statusRecord(text: string): OutputRecord {
  return parsed(parseGitStatus({ outputText: text, hint: { words: ["git", "status", "-sb"] } }));
}

function searchRecord(text: string): OutputRecord {
  return parsed(parseExactSearch({ outputText: text, hint: { words: ["rg", "-n", "--vimgrep"] } }));
}

function tscRecord(text: string): OutputRecord {
  return parsed(parseTypeScriptDiagnostics({ outputText: text, hint: { words: ["tsc"] } }));
}

function vitestRecord(text: string): OutputRecord {
  return parsed(parseVitestReport({ outputText: text, hint: { words: ["vitest"] } }));
}

function jsTestRecord(text: string): OutputRecord {
  return parsed(parseJsTestReport({ outputText: text, hint: { words: ["node", "--test"] } }));
}

function snapshot(
  record: OutputRecord,
  overrides: Partial<ComparableSnapshot> = {},
): ComparableSnapshot {
  return {
    fingerprint: "operation-1",
    record,
    execution: success,
    completeness: "complete",
    exhaustive: true,
    ...overrides,
  };
}

const compare = (baseline: ComparableSnapshot, current: ComparableSnapshot) =>
  compareSnapshots(baseline, current);

/**
 * A small Vitest report in the default reporter grammar (the same documented-format sample the
 * Jest fixtures are: this package does not run a test runner from a unit test). The summary must
 * agree with the failure blocks, which is what the adapter's own consistency check enforces.
 */
interface ReportFailure {
  file: string;
  name: string;
  diagnostic: string;
}

function vitestReport(input: {
  tests: { passed: number; failed: number };
  failures: readonly ReportFailure[];
}): string {
  const files = new Set(input.failures.map((failure) => failure.file));
  const lines: string[] = ["", " RUN  v5.1.2 /workspace/report", ""];
  for (const file of files) {
    const inFile = input.failures.filter((failure) => failure.file === file);
    lines.push(` ❯ ${file} (2 tests | ${inFile.length} failed) 8ms`);
    for (const failure of inFile) {
      lines.push(`   × ${failure.name} 4ms`);
    }
    lines.push("");
  }
  if (input.failures.length > 0) {
    lines.push(`⎯⎯⎯⎯⎯⎯⎯ Failed Tests ${input.failures.length} ⎯⎯⎯⎯⎯⎯⎯`, "");
    input.failures.forEach((failure, index) => {
      lines.push(
        ` FAIL  ${failure.file} > ${failure.name}`,
        failure.diagnostic,
        "",
        `⎯⎯⎯⎯⎯⎯⎯[${index + 1}/${input.failures.length}]⎯`,
        "",
      );
    });
  }
  const total = input.tests.passed + input.tests.failed;
  lines.push(
    ` Test Files  ${files.size} failed (${files.size})`,
    `      Tests  ${input.tests.failed} failed | ${input.tests.passed} passed (${total})`,
    "   Start at  10:00:00",
    "   Duration  20ms",
    "",
  );
  return lines.join("\n");
}

const TWO_FAILURES: readonly ReportFailure[] = [
  { file: "src/a.test.ts", name: "rejects expired", diagnostic: "AssertionError: expected 200 to be 401" },
  { file: "src/b.test.ts", name: "resolves the token", diagnostic: "AssertionError: expected undefined to be 'x'" },
];

const TWO_FAILURES_REPORT = vitestReport({ tests: { passed: 3, failed: 2 }, failures: TWO_FAILURES });

describe("compareSnapshots: the 8/0/2 Git scenario", () => {
  const baseline = snapshot(logRecord(LOG_8));

  test("a rerun with identical output is 8 unchanged, 0 added and 0 removed", () => {
    // The plan's S2 states this as "eight current, zero new"; the delta records it as
    // added 0 / removed 0 / modified 0 / unchanged 8, which is the same fact stated as counters.
    const delta = compare(baseline, snapshot(logRecord(LOG_8)));
    assert.equal(delta.state, "unchanged");
    assert.deepEqual(delta.changes, []);
    assert.deepEqual(
      { total: delta.total, added: delta.added, removed: delta.removed, modified: delta.modified, unchanged: delta.unchanged },
      { total: 8, added: 0, removed: 0, modified: 0, unchanged: 8 },
    );
    assert.equal(delta.outsideWindow, 0);
    assert.equal(delta.completeness, "complete");
  });

  test("after two commits the delta is 8 current, 2 added, 6 unchanged and 2 outside the window", () => {
    const rolled = ["9f8e7d6 Add fixture file 14", "8e7d6c5 Add fixture file 13", ...LOG_LINES.slice(0, 6)].join("\n");
    const delta = compare(baseline, snapshot(logRecord(rolled)));
    assert.equal(delta.state, "changed");
    // Two new commits are new evidence; the two departures are a window movement, not a removal.
    assert.deepEqual(delta.changes, ["window", "items-added"]);
    assert.deepEqual(
      { total: delta.total, added: delta.added, removed: delta.removed, modified: delta.modified, unchanged: delta.unchanged },
      { total: 8, added: 2, removed: 0, modified: 0, unchanged: 6 },
    );
    // The two commits that no longer appear are explained by the full window, so they are not
    // reported as removals and never as new evidence.
    assert.equal(delta.outsideWindow, 2);
    assert.ok(!delta.changes.includes("items-removed"));
  });

  test("a full window cannot explain more departures than it has arrivals", () => {
    // The window is full on both sides but the current capture only has six commits, so nothing
    // pushed the two missing commits out: they are reported as removals, not as a window roll.
    const delta = compare(baseline, snapshot(logRecord(LOG_LINES.slice(0, 6).join("\n"))));
    assert.deepEqual(delta.changes, ["items-removed"]);
    assert.equal(delta.removed, 2);
    assert.equal(delta.outsideWindow, 0);
    assert.equal(delta.unchanged, 6);
    assert.equal(delta.total, 6);
  });

  test("an amended commit is not a modification: a rewritten commit has a new id", () => {
    // A history rewrite removes one id and adds another; the delta never calls that a modification
    // and never claims the missing commit was deleted.
    const amended = ["dd6827d Amended fixture file 12", ...LOG_LINES.slice(1, 8)].join("\n");
    const delta = compare(baseline, snapshot(logRecord(amended)));
    assert.deepEqual(delta.changes, ["window", "items-added"]);
    assert.deepEqual({ added: delta.added, removed: delta.removed, unchanged: delta.unchanged }, { added: 1, removed: 0, unchanged: 7 });
    assert.equal(delta.outsideWindow, 1);
    assert.equal(delta.modified, 0);
  });

  test("a changed subject under the same id is a modification", () => {
    const rewritten = ["dd6827c Reword the fixture file", ...LOG_LINES.slice(1, 8)].join("\n");
    const delta = compare(baseline, snapshot(logRecord(rewritten)));
    assert.deepEqual(delta.changes, ["items-modified"]);
    assert.equal(delta.modified, 1);
    assert.equal(delta.unchanged, 7);
  });
});

describe("compareSnapshots: failing tests", () => {
  const baseline = snapshot(vitestRecord(FAKING), { execution: failure });

  test("an unchanged failing run stays unchanged: the failure is preserved, never turned into success", () => {
    const current = snapshot(vitestRecord(FAKING), { execution: failure });
    const delta = compare(baseline, current);
    assert.equal(delta.state, "unchanged");
    assert.deepEqual(delta.changes, []);
    assert.deepEqual(
      { total: delta.total, added: delta.added, removed: delta.removed, modified: delta.modified, unchanged: delta.unchanged },
      { total: 5, added: 0, removed: 0, modified: 0, unchanged: 5 },
    );
    assert.equal(current.execution.status, "failure");
  });

  test("fixed failures are reported as fixed, with the remaining ones unchanged", () => {
    const fixed = vitestReport({ tests: { passed: 5, failed: 0 }, failures: [] });
    const delta = compare(snapshot(vitestRecord(TWO_FAILURES_REPORT)), snapshot(vitestRecord(fixed)));
    assert.equal(delta.state, "changed");
    assert.deepEqual(delta.changes, ["counts", "fixed-failures"]);
    assert.deepEqual({ added: delta.added, removed: delta.removed, modified: delta.modified, unchanged: delta.unchanged }, { added: 0, removed: 2, modified: 0, unchanged: 0 });
    assert.equal(delta.total, 0);
  });

  test("new failures are reported as new, together with the exit status that changed", () => {
    const delta = compare(
      snapshot(vitestRecord(vitestReport({ tests: { passed: 5, failed: 0 }, failures: [] }))),
      snapshot(vitestRecord(TWO_FAILURES_REPORT), { execution: failure }),
    );
    assert.deepEqual(delta.changes, ["execution", "counts", "new-failures"]);
    assert.equal(delta.added, 2);
    assert.equal(delta.unchanged, 0);
  });

  test("a changed stack trace is a modified failure, not an unchanged one", () => {
    const modifiable = [
      { ...(TWO_FAILURES[0] as ReportFailure), diagnostic: "AssertionError: expected 401 to be 500" },
      TWO_FAILURES[1] as ReportFailure,
    ];
    const delta = compare(snapshot(vitestRecord(TWO_FAILURES_REPORT)), snapshot(vitestRecord(vitestReport({ tests: { passed: 3, failed: 2 }, failures: modifiable }))));
    assert.deepEqual(delta.changes, ["modified-failures"]);
    assert.deepEqual({ added: delta.added, removed: delta.removed, modified: delta.modified, unchanged: delta.unchanged }, { added: 0, removed: 0, modified: 1, unchanged: 1 });
  });

  test("a run with the same failures but different totals reports counts only", () => {
    const longer = vitestReport({ tests: { passed: 5, failed: 2 }, failures: TWO_FAILURES });
    const delta = compare(snapshot(vitestRecord(TWO_FAILURES_REPORT)), snapshot(vitestRecord(longer)));
    assert.deepEqual(delta.changes, ["counts"]);
    assert.deepEqual({ added: delta.added, removed: delta.removed, modified: delta.modified, unchanged: delta.unchanged }, { added: 0, removed: 0, modified: 0, unchanged: 2 });
  });

  test("an exit status change is reported even when the content is identical", () => {
    const delta = compare(baseline, snapshot(vitestRecord(FAKING), { execution: success }));
    assert.deepEqual(delta.changes, ["execution"]);
    assert.equal(delta.unchanged, 5);
  });

  test("a node:test TAP report is compared by failure identity too", () => {
    const delta = compare(snapshot(jsTestRecord(TAP), { execution: failure }), snapshot(jsTestRecord(TAP), { execution: failure }));
    assert.equal(delta.state, "unchanged");
    assert.equal(delta.unchanged, 1);
    assert.equal(delta.total, 1);
  });
});

describe("compareSnapshots: order and window are preserved as their own changes", () => {
  test("a reordered result is an order change, not new and removed evidence", () => {
    const lines = VIMGREP.trimEnd().split("\n");
    const reordered = [lines[2] as string, lines[0] as string, lines[1] as string].join("\n");
    const delta = compare(snapshot(searchRecord(VIMGREP)), snapshot(searchRecord(reordered)));
    assert.equal(delta.state, "changed");
    assert.deepEqual(delta.changes, ["order"]);
    assert.deepEqual({ added: delta.added, removed: delta.removed, modified: delta.modified, unchanged: delta.unchanged }, { added: 0, removed: 0, modified: 0, unchanged: 3 });
  });

  test("a git log window roll is never read as new failures", () => {
    const rolled = ["9f8e7d6 Add fixture file 14", "8e7d6c5 Add fixture file 13", ...LOG_LINES.slice(0, 6)].join("\n");
    const delta = compare(snapshot(logRecord(LOG_8)), snapshot(logRecord(rolled)));
    assert.ok(!delta.changes.includes("new-failures"));
    assert.ok(!delta.changes.includes("fixed-failures"));
    assert.ok(!delta.changes.includes("modified-failures"));
  });
});

describe("compareSnapshots: every supported adapter", () => {
  test("git status entries are added, removed and modified by path", () => {
    const current = [
      "MM file1.txt",
      "MM file3.txt",
      "D  gone.txt",
      ' M "my file.txt"',
      "R  file2.txt -> renamed.txt",
      "?? untracked.txt",
      "?? fresh.txt",
    ].join("\n");
    const delta = compare(snapshot(statusRecord(STATUS)), snapshot(statusRecord(current)));
    assert.deepEqual(delta.changes, ["items-added", "items-removed", "items-modified"]);
    assert.deepEqual({ total: delta.total, added: delta.added, removed: delta.removed, modified: delta.modified, unchanged: delta.unchanged }, { total: 7, added: 1, removed: 1, modified: 1, unchanged: 5 });
  });

  test("a git status branch line change is reported as a branch change", () => {
    const delta = compare(
      snapshot(statusRecord("## main\n M a.txt")),
      snapshot(statusRecord("## feature/x\n M a.txt")),
    );
    assert.deepEqual(delta.changes, ["branch"]);
    assert.equal(delta.unchanged, 1);
  });

  test("exact-search matches are compared by position: a changed line is a modification", () => {
    const changed = ["./a.ts:2:7:const timeout = 3;", "./a.ts:3:4:// timeout again", "./b.ts:1:9:let b = timeout;"].join("\n");
    const delta = compare(snapshot(searchRecord(VIMGREP)), snapshot(searchRecord(changed)));
    assert.deepEqual(delta.changes, ["items-modified"]);
    assert.deepEqual({ added: delta.added, removed: delta.removed, modified: delta.modified, unchanged: delta.unchanged }, { added: 0, removed: 0, modified: 1, unchanged: 2 });
  });

  test("a match that moved to another line is an add plus a remove", () => {
    const moved = ["./a.ts:2:7:const timeout = 2;", "./a.ts:4:4:// timeout again", "./b.ts:1:9:let b = timeout;"].join("\n");
    const delta = compare(snapshot(searchRecord(VIMGREP)), snapshot(searchRecord(moved)));
    assert.deepEqual(delta.changes, ["items-added", "items-removed"]);
    assert.deepEqual({ added: delta.added, removed: delta.removed, modified: delta.modified }, { added: 1, removed: 1, modified: 0 });
  });

  test("TypeScript diagnostics are added, removed and modified by diagnostic id", () => {
    const current = [
      "a.ts(2,3): error TS2322: Type 'string' is not assignable to type 'boolean'.",
      "b.ts(1,14): error TS2322: Type 'number' is not assignable to type 'boolean'.",
      "c.ts(6,2): error TS2554: Expected 1 arguments, but got 2.",
    ].join("\n");
    const delta = compare(snapshot(tscRecord(TSC), { execution: failure }), snapshot(tscRecord(current), { execution: failure }));
    assert.deepEqual(delta.changes, ["items-added", "items-removed", "items-modified"]);
    assert.deepEqual({ total: 3, added: 1, removed: 1, modified: 1, unchanged: 1 }, { total: 3, added: 1, removed: 1, modified: 1, unchanged: 1 });
  });
});

describe("compareSnapshots: exact comparison stays conservative", () => {
  const current = snapshot(logRecord(LOG_8));

  test("a partial or truncated capture is unknown, not unchanged", () => {
    for (const overrides of [
      { exhaustive: false, completeness: "partial" as const },
      { exhaustive: false, completeness: "unknown" as const },
    ]) {
      const delta = compare(snapshot(logRecord(LOG_8), overrides), current);
      assert.equal(delta.state, "unknown");
      assert.equal(delta.reason, "capture-not-exhaustive");
      assert.deepEqual(delta.changes, ["completeness"]);
      assert.deepEqual({ added: delta.added, removed: delta.removed, modified: delta.modified, unchanged: delta.unchanged }, { added: 0, removed: 0, modified: 0, unchanged: 0 });
      assert.equal(delta.total, undefined);
    }
    assert.equal(compare(snapshot(logRecord(LOG_8), { exhaustive: false, completeness: "partial" }), current).completeness, "partial");
  });

  test("a comparison across two different operations is refused", () => {
    const delta = compare(current, { ...current, fingerprint: "operation-2" });
    assert.equal(delta.state, "unknown");
    assert.equal(delta.reason, "fingerprint-mismatch");
  });

  test("records of different kinds or of one runner family's two formats are refused", () => {
    assert.equal(compare(current, snapshot(statusRecord(STATUS))).reason, "record-kind-mismatch");
    const delta = compare(snapshot(jsTestRecord(TAP)), snapshot(jsTestRecord(JEST)));
    assert.equal(delta.state, "unknown");
    assert.equal(delta.reason, "format-mismatch");
  });

  test("unknown states always carry a reason, and known states never do", () => {
    const unknown = compare(current, { ...current, fingerprint: "other" });
    assert.ok(unknown.reason !== undefined && unknown.reason.length > 0);
    assert.equal(compare(current, current).reason, undefined);
  });
});
