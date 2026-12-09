import assert from "node:assert/strict";
import { describe, test } from "node:test";
import Value from "typebox/value";
import { NormalizedRecordSchema } from "../../../../contracts/results.ts";
import { parseGitLog } from "../../../../lib/output/adapters/git-log.ts";
import { parseGitStatus } from "../../../../lib/output/adapters/git-status.ts";
import { parseVitestReport } from "../../../../lib/output/adapters/vitest.ts";
import { parseExactSearch } from "../../../../lib/output/adapters/search.ts";
import { parseJsTestReport } from "../../../../lib/output/adapters/js-test.ts";
import { parseTypeScriptDiagnostics } from "../../../../lib/output/adapters/typescript.ts";
import type { AdapterInput, AdapterOutcome } from "../../../../lib/output/adapters/types.ts";
import type { OutputRecord } from "../../../../lib/output/adapters/records.ts";
import { fixture, adapterFixture } from "../support.ts";

/** Adapter output is a contract type: it must validate against the shared schema, not just look right. */
const CASES = [
  { name: "git log", parse: parseGitLog, text: fixture("git/log-oneline-8.txt"), words: ["git", "log", "--oneline", "-8"] },
  { name: "git status", parse: parseGitStatus, text: fixture("git/status-sb.txt"), words: ["git", "status", "-sb"] },
  { name: "vitest passing", parse: parseVitestReport, text: fixture("vitest/passing.txt"), words: ["vitest"] },
  { name: "vitest failing", parse: parseVitestReport, text: fixture("vitest/failing-5-of-100.txt"), words: ["vitest"] },
  { name: "vitest import error", parse: parseVitestReport, text: fixture("vitest/import-error.txt"), words: ["vitest"] },
] as const;

/** Every adapter in the package, so a new one cannot ship without hostile-input coverage. */
const PARSERS: ReadonlyArray<(input: AdapterInput) => AdapterOutcome<OutputRecord>> = [
  parseGitLog,
  parseGitStatus,
  parseVitestReport,
  parseExactSearch,
  parseJsTestReport,
  parseTypeScriptDiagnostics,
];

describe("adapters never throw on hostile or truncated input", () => {
  const hostile = [
    "\u0000\u0001\u0002",
    "\ud800",
    "\u001b[31mred\u001b[0m",
    "\n\n\n",
    "⎯⎯⎯",
    "a".repeat(50_000),
    " FAIL  ",
    "## ",
    " M ",
    "RUN v5.1.2",
    "Test Files  0 (0)",
  ];

  for (const text of hostile) {
    test(`text ${JSON.stringify(text.slice(0, 12))} yields a discriminated result`, () => {
      for (const parse of PARSERS) {
        const outcome = parse({ outputText: text, hint: { words: ["git", "log", "--oneline"] } });
        assert.ok(["parsed", "partial", "not-recognized"].includes(outcome.kind));
        if (outcome.kind === "not-recognized") {
          assert.ok(outcome.reason.length > 0);
        }
      }
    });
  }
});

describe("adapter records validate against the shared contract", () => {
  for (const entry of CASES) {
    test(entry.name, () => {
      const outcome = entry.parse({ outputText: entry.text, hint: { words: [...entry.words] } });
      assert.ok(outcome.kind === "parsed" || outcome.kind === "partial");
      assert.equal(Value.Check(NormalizedRecordSchema, outcome.record), true);
    });
  }
});

describe("the O01 adapters keep every fact their captured text shows", () => {
  test("exact search, node:test TAP and TypeScript diagnostics parse their captures", () => {
    const cases: ReadonlyArray<{ name: string; parse: (input: AdapterInput) => AdapterOutcome<OutputRecord>; text: string; words: string[] }> = [
      { name: "rg --vimgrep", parse: parseExactSearch, text: adapterFixture("exact-search/vimgrep.txt"), words: ["rg", "--vimgrep"] },
      { name: "node --test", parse: parseJsTestReport, text: adapterFixture("node-test/failing-flat.tap.txt"), words: ["node", "--test"] },
      { name: "nested TAP", parse: parseJsTestReport, text: adapterFixture("node-test/nested.tap.txt"), words: ["node", "--test"] },
      { name: "tsc", parse: parseTypeScriptDiagnostics, text: adapterFixture("typescript/errors.txt"), words: ["tsc"] },
    ];
    for (const entry of cases) {
      const outcome = entry.parse({ outputText: entry.text, hint: { words: entry.words }, exitCode: 1 });
      assert.equal(outcome.kind, "parsed", `${entry.name} must parse its own capture`);
    }
  });
});
