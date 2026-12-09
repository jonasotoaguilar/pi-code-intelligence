import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parseExactSearch } from "../../../../lib/output/adapters/search.ts";
import type { NormalizedSearchReport } from "../../../../lib/output/adapters/records.ts";
import { adapterFixture } from "../support.ts";

const DEFAULT = adapterFixture("exact-search/default.txt");
const VIMGREP = adapterFixture("exact-search/vimgrep.txt");
const NO_MATCH = adapterFixture("exact-search/no-match.txt");

const hint = (...words: string[]) => ({ words });

function parsed(text: string, words: readonly string[], exitCode?: number): NormalizedSearchReport {
  const outcome = parseExactSearch({
    outputText: text,
    hint: hint(...words),
    ...(exitCode === undefined ? {} : { exitCode }),
  });
  assert.equal(outcome.kind, "parsed", `expected a parsed outcome, got ${outcome.kind}`);
  if (outcome.kind !== "parsed") {
    throw new Error("unreachable");
  }
  return outcome.record;
}

function rejected(text: string, words: readonly string[], exitCode?: number): string {
  const outcome = parseExactSearch({
    outputText: text,
    hint: hint(...words),
    ...(exitCode === undefined ? {} : { exitCode }),
  });
  assert.equal(outcome.kind, "not-recognized", `expected not-recognized, got ${JSON.stringify(outcome).slice(0, 300)}`);
  return outcome.kind === "not-recognized" ? outcome.reason : "";
}

describe("parseExactSearch on captured ripgrep output", () => {
  test("the default shape keeps every file, line and matched text, and counts them", () => {
    const record = parsed(DEFAULT, ["rg", "-n", "timeout", "."]);
    assert.deepEqual(record, {
      kind: "search",
      matches: [
        { path: "./a.ts", line: 2, text: "const timeout = 2;" },
        { path: "./a.ts", line: 3, text: "// timeout again" },
        { path: "./b.ts", line: 1, text: "let b = timeout;" },
      ],
      fileCount: 2,
    });
  });

  test("the --vimgrep shape keeps the column as well", () => {
    const record = parsed(VIMGREP, ["rg", "-n", "--vimgrep", "timeout", "."]);
    assert.deepEqual(record.matches, [
      { path: "./a.ts", line: 2, column: 7, text: "const timeout = 2;" },
      { path: "./a.ts", line: 3, column: 4, text: "// timeout again" },
      { path: "./b.ts", line: 1, column: 9, text: "let b = timeout;" },
    ]);
    assert.equal(record.fileCount, 2);
  });

  test("--column selects the column shape exactly like --vimgrep", () => {
    assert.deepEqual(parsed(VIMGREP, ["rg", "--column", "timeout"]), parsed(VIMGREP, ["rg", "--vimgrep", "timeout"]));
  });

  test("a path containing a colon is not split into a file and a line", () => {
    const record = parsed("src/a:b.ts:12:7:match\n", ["rg", "--vimgrep"]);
    assert.deepEqual(record.matches, [{ path: "src/a:b.ts", line: 12, column: 7, text: "match" }]);
  });

  test("CRLF output parses to the same record", () => {
    assert.deepEqual(parsed(VIMGREP.replaceAll("\n", "\r\n"), ["rg", "--vimgrep"]), parsed(VIMGREP, ["rg", "--vimgrep"]));
  });
});

describe("parseExactSearch no-match result", () => {
  test("an empty capture with ripgrep's no-match exit status is an honest zero", () => {
    assert.equal(NO_MATCH, "");
    assert.deepEqual(parsed(NO_MATCH, ["rg", "-n", "timeout", "."], 1), { kind: "search", matches: [], fileCount: 0 });
  });

  test("an empty capture after a successful search is also an honest zero", () => {
    assert.deepEqual(parsed(NO_MATCH, ["rg", "-n", "timeout", "."], 0), { kind: "search", matches: [], fileCount: 0 });
  });

  test("an empty capture with no exit status proves nothing", () => {
    assert.match(rejected(NO_MATCH, ["rg", "-n", "timeout", "."]), /no exit status/);
  });
});

describe("parseExactSearch fallbacks", () => {
  test("a capture in the shape the command did not ask for is not guessed", () => {
    // A column the command never requested makes the line ambiguous, so it is refused, not guessed.
    assert.match(rejected(VIMGREP, ["rg", "-n", "timeout", "."]), /ambiguous/);
    rejected(DEFAULT, ["rg", "-n", "--vimgrep", "timeout", "."]);
  });

  test("context lines are not match records", () => {
    rejected("./a.ts-1-const a = 1;\n./a.ts:2:const timeout = 2;\n", ["rg", "-n", "-C1", "timeout"]);
  });

  test("a heading group has no match record for the path line", () => {
    rejected("./src/a.ts\n2:const timeout = 2;\n", ["rg", "-n", "--heading", "timeout"]);
  });

  test("unrelated text and ANSI output are not recognized", () => {
    rejected("some runner output\nthat is not a match list\n", ["rg", "x"]);
    rejected("\u001b[32m./a.ts:2:const timeout = 2;\u001b[0m\n", ["rg", "-n", "timeout"]);
  });

  test("a zero line or column is not a position", () => {
    rejected("./a.ts:0:const timeout = 2;\n", ["rg", "-n"]);
    rejected("./a.ts:2:0:const timeout = 2;\n", ["rg", "--vimgrep"]);
  });
});
