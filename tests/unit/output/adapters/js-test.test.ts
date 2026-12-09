import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parseJsTestReport } from "../../../../lib/output/adapters/js-test.ts";
import type { NormalizedJsTestReport } from "../../../../lib/output/adapters/records.ts";
import { adapterFixture } from "../support.ts";

const JEST_FAILING = adapterFixture("jest/failing.txt");
const JEST_PASSING = adapterFixture("jest/passing.txt");
const JEST_SUITE_ERROR = adapterFixture("jest/suite-load-error.txt");
const TAP_FLAT = adapterFixture("node-test/failing-flat.tap.txt");
const TAP_SKIPPED = adapterFixture("node-test/mixed-results.tap.txt");
const TAP_NESTED = adapterFixture("node-test/nested.tap.txt");
const TAP_LOAD_ERROR = adapterFixture("node-test/load-error.tap.txt");

const JEST = { words: ["npx", "jest"] };
const NODE_TEST = { words: ["node", "--test"] };

function parsed(text: string, hint: { words: string[] } = JEST): NormalizedJsTestReport {
  const outcome = parseJsTestReport({ outputText: text, hint });
  assert.equal(outcome.kind, "parsed", `expected a parsed outcome, got ${JSON.stringify(outcome).slice(0, 300)}`);
  if (outcome.kind !== "parsed") {
    throw new Error("unreachable");
  }
  return outcome.record;
}

function rejected(text: string, hint: { words: string[] } = JEST): string {
  const outcome = parseJsTestReport({ outputText: text, hint });
  assert.equal(outcome.kind, "not-recognized", `expected not-recognized, got ${JSON.stringify(outcome).slice(0, 300)}`);
  return outcome.kind === "not-recognized" ? outcome.reason : "";
}

describe("parseJsTestReport: Jest", () => {
  test("a failing run reports exact totals, the exact failure identity and its diagnostic", () => {
    const record = parsed(JEST_FAILING);
    assert.equal(record.format, "jest");
    assert.deepEqual(record.tests, { total: 3, passed: 2, failed: 1, skipped: 0, todo: 0 });
    assert.deepEqual(record.files, { total: 2, passed: 1, failed: 1, skipped: 0, todo: 0 });
    assert.equal(record.failures.length, 1);
    assert.equal(record.failures[0]?.file, "src/panel.test.js");
    assert.equal(record.failures[0]?.name, "panel › renders the panel");
    const diagnostic = record.failures[0]?.diagnostic as string;
    assert.ok(JEST_FAILING.includes(diagnostic), "the diagnostic must be a verbatim slice of the capture");
    assert.match(diagnostic, /^    expect\(received\)\.toBe\(expected\) \/\/ Object\.is equality$/m);
    assert.match(diagnostic, /^    Expected: "open"$/m);
    assert.match(diagnostic, /^      at Object\.<anonymous> \(src\/panel\.test\.js:4:24\)$/m);
    assert.deepEqual(record.suiteFailures, []);
    assert.equal(record.reportedStatus, "fail");
  });

  test("an all-passing run reports totals and no failures", () => {
    const record = parsed(JEST_PASSING);
    assert.deepEqual(record.tests, { total: 3, passed: 3, failed: 0, skipped: 0, todo: 0 });
    assert.deepEqual(record.files, { total: 2, passed: 2, failed: 0, skipped: 0, todo: 0 });
    assert.deepEqual(record.failures, []);
    assert.deepEqual(record.suiteFailures, []);
    assert.equal(record.reportedStatus, "pass");
  });

  test("a suite that cannot load is a suite failure, never a test result", () => {
    const record = parsed(JEST_SUITE_ERROR);
    assert.deepEqual(record.tests, { total: 1, passed: 1, failed: 0, skipped: 0, todo: 0 });
    assert.deepEqual(record.files, { total: 2, passed: 1, failed: 1, skipped: 0, todo: 0 });
    assert.deepEqual(record.failures, []);
    assert.deepEqual(
      record.suiteFailures.map((failure) => [failure.file, failure.name]),
      [["src/broken.test.js", "Test suite failed to run"]],
    );
    assert.match(record.suiteFailures[0]?.diagnostic as string, /^\s+Cannot find module '\.\/does-not-exist' from 'src\/broken\.test\.js'$/m);
    assert.equal(record.reportedStatus, "fail");
  });

  test("a failed-test count that contradicts the listed blocks is not recognized", () => {
    assert.match(
      rejected(JEST_FAILING.replace("Tests:       1 failed, 2 passed, 3 total", "Tests:       2 failed, 1 passed, 3 total")),
      /failure blocks/,
    );
  });

  test("a suite total that contradicts the PASS/FAIL lines is not recognized", () => {
    assert.match(
      rejected(JEST_FAILING.replace("Test Suites: 1 failed, 1 passed, 2 total", "Test Suites: 1 failed, 2 passed, 3 total")),
      /suite lines/,
    );
  });

  test("a failure block that no failing suite line confirms is not recognized", () => {
    assert.match(
      rejected(JEST_FAILING.replace("FAIL src/panel.test.js", "FAIL src/other.test.js")),
      /failing suite line/,
    );
  });

  test("a summary missing its suite totals is not recognized", () => {
    assert.match(rejected(JEST_FAILING.replace(/^Test Suites: .*\n/m, "")), /Test Suites/);
  });
});

describe("parseJsTestReport: node:test TAP", () => {
  test("a flat TAP stream reports exact totals and the exact failure identity", () => {
    const record = parsed(TAP_FLAT, NODE_TEST);
    assert.equal(record.format, "node-test");
    assert.deepEqual(record.tests, { total: 3, passed: 2, failed: 1, skipped: 0, todo: 0 });
    assert.equal(record.files, undefined);
    assert.equal(record.failures.length, 1);
    assert.equal(record.failures[0]?.name, "fails");
    assert.equal(record.failures[0]?.file, "/workspace/tap3/a.test.mjs");
    const diagnostic = record.failures[0]?.diagnostic as string;
    assert.ok(TAP_FLAT.includes(diagnostic), "the diagnostic must be a verbatim slice of the capture");
    assert.match(diagnostic, /^  failureType: 'testCodeFailure'$/m);
    assert.match(diagnostic, /^    1 !== 2$/m);
    assert.equal(record.reportedStatus, "fail");
  });

  test("skip and todo directives are counted, not reported as failures", () => {
    const record = parsed(TAP_SKIPPED, NODE_TEST);
    assert.deepEqual(record.tests, { total: 4, passed: 1, failed: 1, skipped: 1, todo: 1 });
    assert.deepEqual(
      record.failures.map((failure) => failure.name),
      ["subtracts"],
    );
    assert.equal(record.reportedStatus, "fail");
  });

  test("nested subtests qualify the leaf name and keep the aggregate suite failures", () => {
    const record = parsed(TAP_NESTED, NODE_TEST);
    assert.deepEqual(record.tests, { total: 2, passed: 1, failed: 1, skipped: 0, todo: 0 });
    assert.deepEqual(
      record.failures.map((failure) => failure.name),
      ["session store > expiry > rejects expired sessions"],
    );
    assert.deepEqual(
      record.suiteFailures.map((failure) => failure.name),
      ["session store > expiry", "session store"],
    );
    for (const failure of [...record.failures, ...record.suiteFailures]) {
      assert.equal(failure.file, "/workspace/tap2/nested.test.mjs");
    }
    assert.deepEqual(
      Object.keys(record).sort(),
      ["failures", "format", "kind", "reportedStatus", "suiteFailures", "tests"],
    );
  });

  test("a summary count that contradicts the result lines is not recognized", () => {
    assert.match(
      rejected(TAP_FLAT.replace("# pass 2", "# pass 1").replace("# fail 1", "# fail 2"), NODE_TEST),
      /result lines show/,
    );
  });

  test("a top-level plan that contradicts the listed results is not recognized", () => {
    assert.match(rejected(TAP_FLAT.replace("1..3", "1..4"), NODE_TEST), /plan announces/);
  });

  test("a summary that does not add up is not recognized", () => {
    assert.match(rejected(TAP_FLAT.replace("# tests 3", "# tests 4"), NODE_TEST), /categories sum/);
  });
});

describe("parseJsTestReport fallbacks", () => {
  test("empty output is not turned into an empty passing report", () => {
    rejected("", JEST);
    rejected("", NODE_TEST);
  });

  test("a TAP stream with module-loading diagnostics is not recognized", () => {
    assert.match(rejected(TAP_LOAD_ERROR, NODE_TEST), /not part of a node:test TAP report/);
  });

  test("unrelated text is not recognized, whichever runner the command named", () => {
    rejected("some output\nthat is not a report\n", JEST);
    rejected("some output\nthat is not a report\n", NODE_TEST);
    rejected("Tests  5 passed (5)\n", JEST);
  });

  test("ANSI output is not recognized", () => {
    rejected("\u001b[32mPASS\u001b[0m src/a.test.js\n", JEST);
    rejected(`\u001b[32m${TAP_FLAT}\u001b[0m`, NODE_TEST);
  });
});
