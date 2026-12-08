import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parseVitestReport } from "../../../../lib/output/adapters/vitest.ts";
import type { NormalizedTestReport } from "../../../../contracts/results.ts";
import { fixture, withoutLines } from "../support.ts";

const hint = (...words: string[]) => ({ words });
const VITEST = hint("npx", "vitest", "run");

const PASSING = fixture("vitest/passing.txt");
const FAILING = fixture("vitest/failing-5-of-100.txt");
const IMPORT_ERROR = fixture("vitest/import-error.txt");
const DUPLICATES = fixture("vitest/duplicate-names.txt");
const SKIPPED = fixture("vitest/skipped-todo.txt");
const NESTED = fixture("vitest/nested-describes.txt");

function parsed(text: string): NormalizedTestReport {
  const outcome = parseVitestReport({ outputText: text, hint: VITEST });
  assert.equal(outcome.kind, "parsed", `expected a parsed outcome, got ${outcome.kind}`);
  if (outcome.kind !== "parsed") {
    throw new Error("unreachable");
  }
  return outcome.record;
}

function rejected(text: string): string {
  const outcome = parseVitestReport({ outputText: text, hint: VITEST });
  assert.equal(
    outcome.kind,
    "not-recognized",
    `expected not-recognized, got ${outcome.kind}: ${JSON.stringify(outcome).slice(0, 400)}`,
  );
  return outcome.kind === "not-recognized" ? outcome.reason : "";
}

describe("parseVitestReport on captured output", () => {
  test("an all-passing run reports files and tests totals", () => {
    const record = parsed(PASSING);
    assert.equal(record.version, "5.1.2");
    assert.deepEqual(record.files, { total: 2, passed: 2, failed: 0, skipped: 0, todo: 0 });
    assert.deepEqual(record.tests, { total: 5, passed: 5, failed: 0, skipped: 0, todo: 0 });
    assert.deepEqual(record.failures, []);
    assert.deepEqual(record.suiteFailures, []);
    assert.equal(record.reportedStatus, "pass");
  });

  test("a 5-of-100 failure keeps exact totals and every failing test", () => {
    const record = parsed(FAILING);
    assert.deepEqual(record.files, { total: 5, passed: 0, failed: 5, skipped: 0, todo: 0 });
    assert.deepEqual(record.tests, { total: 100, passed: 95, failed: 5, skipped: 0, todo: 0 });
    assert.equal(record.failures.length, 5);
    assert.equal(record.reportedStatus, "fail");
    assert.deepEqual(
      record.failures.map((failure) => `${failure.file} > ${failure.name}`),
      [
        "src/suite-1.test.ts > case 1-07 rejects expired sessions",
        "src/suite-2.test.ts > case 2-13 compares records",
        "src/suite-3.test.ts > case 3-09 throws on invalid input",
        "src/suite-4.test.ts > case 4-02 builds the greeting",
        "src/suite-5.test.ts > case 5-18 resolves the token",
      ],
    );
  });

  test("each diagnostic is preserved verbatim, including the diff and the stack", () => {
    const record = parsed(FAILING);
    const assertion = record.failures[0];
    assert.ok(assertion !== undefined);
    assert.ok(FAILING.includes(assertion.diagnostic), "diagnostic must appear byte for byte in the original");
    assert.match(assertion.diagnostic, /^AssertionError: expected 200 to be 401 \/\/ Object\.is equality$/m);
    assert.match(assertion.diagnostic, /^- 401$/m);
    assert.match(assertion.diagnostic, /^ ❯ src\/suite-1\.test\.ts:13:27$/m);
    const thrown = record.failures[2];
    assert.ok(thrown !== undefined);
    assert.match(thrown.diagnostic, /^Error: empty token$/m);
  });

  test("diagnostics do not carry the separator footer or trailing blank lines", () => {
    for (const failure of parsed(FAILING).failures) {
      assert.doesNotMatch(failure.diagnostic, /⎯/);
      assert.equal(failure.diagnostic, failure.diagnostic.replace(/\n+$/, ""));
    }
  });

  test("duplicate test names in different files stay distinct records", () => {
    const record = parsed(DUPLICATES);
    assert.equal(record.failures.length, 2);
    assert.deepEqual(
      record.failures.map((failure) => [failure.file, failure.name]),
      [
        ["src/panel-a.test.ts", "renders the panel"],
        ["src/panel-b.test.ts", "renders the panel"],
      ],
    );
    assert.notEqual(record.failures[0]?.diagnostic, record.failures[1]?.diagnostic);
  });

  test("nested describe names are qualified", () => {
    const record = parsed(NESTED);
    assert.deepEqual(
      record.failures.map((failure) => `${failure.file} > ${failure.name}`),
      [
        "src/session.test.ts > session store > expiry > rejects expired sessions",
        "src/session.test.ts > session store > rejects unknown sessions",
      ],
    );
  });

  test("skipped and todo tests are counted", () => {
    const record = parsed(SKIPPED);
    assert.deepEqual(record.tests, { total: 4, passed: 2, failed: 0, skipped: 1, todo: 1 });
    assert.equal(record.reportedStatus, "pass");
  });

  test("a file import or transform failure is a suite failure, not a test result", () => {
    const record = parsed(IMPORT_ERROR);
    assert.deepEqual(record.files, { total: 3, passed: 1, failed: 2, skipped: 0, todo: 0 });
    assert.deepEqual(record.tests, { total: 1, passed: 1, failed: 0, skipped: 0, todo: 0 });
    assert.deepEqual(record.failures, []);
    assert.deepEqual(
      record.suiteFailures.map((failure) => failure.file),
      ["src/broken-syntax.test.ts", "src/imports-missing.test.ts"],
    );
    const missing = record.suiteFailures[1];
    assert.ok(missing !== undefined);
    assert.match(missing.diagnostic, /^Error: Cannot find module '\.\/does-not-exist\.ts'/);
    assert.equal(record.reportedStatus, "fail");
  });

  test("duration and start time are not part of the parsed record", () => {
    const changed = FAILING.replace(/Start at\s+\S+/, "Start at  23:59:59").replace(
      /Duration\s+[\d.]+m?s.*/,
      "Duration  9.99s (transform 1%, import 1%)",
    );
    assert.deepEqual(parsed(changed), parsed(FAILING));
  });

  test("CRLF output parses to the same record", () => {
    assert.deepEqual(parsed(PASSING.replaceAll("\n", "\r\n")), parsed(PASSING));
  });
});

describe("parseVitestReport partial capture", () => {
  test("a capture that ends before the summary is partial and claims no totals", () => {
    const truncated = withoutLines(FAILING, (line) => /^\s+(Test Files|Tests|Start at|Duration)\s/.test(line));
    const outcome = parseVitestReport({ outputText: truncated, hint: VITEST });
    assert.equal(outcome.kind, "partial");
    if (outcome.kind !== "partial") {
      throw new Error("unreachable");
    }
    assert.match(outcome.reason, /summary/);
    assert.equal(outcome.record.tests, undefined);
    assert.equal(outcome.record.files, undefined);
    assert.equal(outcome.record.failures.length, 5);
  });
});

describe("parseVitestReport fallbacks", () => {
  test("empty output is not recognized", () => {
    assert.match(rejected(""), /empty/);
  });

  test("unrelated text is not recognized", () => {
    rejected("Tests  5 passed (5)\n");
  });

  test("totals that do not add up are not recognized", () => {
    rejected(FAILING.replace("Tests  5 failed | 95 passed (100)", "Tests  3 failed | 95 passed (100)"));
  });

  test("a failure count that contradicts the listed failures is not recognized", () => {
    rejected(FAILING.replace("Failed Tests 5", "Failed Tests 4"));
  });

  test("a report whose summary misses a failing file is not recognized", () => {
    rejected(FAILING.replace("Test Files  5 failed (5)", "Test Files  2 failed (5)"));
  });

  test("an unhandled-errors section is not recognized", () => {
    rejected(
      PASSING.replace(
        " Test Files",
        "⎯⎯⎯⎯⎯⎯ Unhandled Errors 1 ⎯⎯⎯⎯⎯⎯\n\nError: boom\n\n⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯\n\n Test Files",
      ),
    );
  });

  test("an unmatched line before the summary is not recognized", () => {
    rejected(PASSING.replace(" RUN  v5.1.2 /workspace/passing", " RUN  v5.1.2 /workspace/passing\nstderr | something odd"));
  });

  test("ANSI control sequences are not recognized", () => {
    rejected(`\u001b[32m Test Files\u001b[0m  2 passed (2)\n`);
  });

  test("a summary with counts that overflow its total is not recognized", () => {
    rejected(PASSING.replace("Tests  5 passed (5)", "Tests  6 passed (5)"));
  });
});
