import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parseGitLog } from "../../../../lib/output/adapters/git-log.ts";
import { fixture } from "../support.ts";

const hint = (...words: string[]) => ({ words });

const LOG_3 = fixture("git/log-oneline-3.txt");
const LOG_8 = fixture("git/log-oneline-8.txt");
const LOG_12 = fixture("git/log-oneline-12.txt");

function parsed(text: string, words: readonly string[]) {
  const outcome = parseGitLog({ outputText: text, hint: hint(...words) });
  assert.equal(outcome.kind, "parsed", `expected a parsed outcome, got ${outcome.kind}`);
  if (outcome.kind !== "parsed") {
    throw new Error("unreachable");
  }
  return outcome.record;
}

describe("parseGitLog on captured output", () => {
  test("keeps commit identity, subject and positional order", () => {
    const record = parsed(LOG_3, ["git", "log", "--oneline", "-8"]);
    assert.deepEqual(record, {
      kind: "git-log",
      windowSize: 8,
      commits: [
        { id: "4b8e23c", subject: "Add fixture file 3" },
        { id: "84e85cd", subject: "Add fixture file 2" },
        { id: "df1216a", subject: "Add fixture file 1" },
      ],
    });
  });

  test("a full window keeps every record and the requested window size", () => {
    const record = parsed(LOG_8, ["git", "log", "--oneline", "-8"]);
    assert.equal(record.commits.length, 8);
    assert.equal(record.windowSize, 8);
    assert.equal(record.commits[0]?.id, "dd6827c");
    assert.equal(record.commits[7]?.id, "090ed95");
  });

  test("fewer commits than the window is not an inconsistency", () => {
    const record = parsed(LOG_3, ["git", "log", "--oneline", "-20"]);
    assert.equal(record.commits.length, 3);
    assert.equal(record.windowSize, 20);
  });

  test("reads the window from -n and --max-count", () => {
    assert.equal(parsed(LOG_12, ["git", "log", "--oneline", "-n", "12"]).windowSize, 12);
    assert.equal(parsed(LOG_12, ["git", "log", "--oneline", `--max-count=12`]).windowSize, 12);
    assert.equal(parsed(LOG_3, ["git", "log", "--oneline", "-n", "3"]).windowSize, 3);
  });

  test("without a stated limit the window stays unknown, not guessed", () => {
    const record = parsed(LOG_12, ["git", "log", "--oneline"]);
    assert.equal(record.windowSize, undefined);
    assert.equal(record.commits.length, 12);
  });

  test("CRLF output parses to the same records", () => {
    assert.deepEqual(parsed(LOG_3.replaceAll("\n", "\r\n"), ["git", "log", "--oneline", "-8"]), parsed(LOG_3, [
      "git",
      "log",
      "--oneline",
      "-8",
    ]));
  });
});

describe("parseGitLog fallbacks", () => {
  function rejected(text: string, words: readonly string[]) {
    const outcome = parseGitLog({ outputText: text, hint: hint(...words) });
    assert.equal(outcome.kind, "not-recognized", `expected not-recognized, got ${outcome.kind}`);
    return outcome;
  }

  test("empty output is not a recognized report", () => {
    assert.match(rejected("", ["git", "log", "--oneline"]).reason, /empty/);
  });

  test("a line without a commit id is not recognized", () => {
    const malformed = `4b8e23c Add fixture file 3\nnot a commit line\n`;
    rejected(malformed, ["git", "log", "--oneline", "-8"]);
  });

  test("a truncated last line is not recognized", () => {
    rejected(`4b8e23c Add fixture file 3\n84e85`, ["git", "log", "--oneline", "-8"]);
  });

  test("more records than the requested window is an inconsistency", () => {
    const outcome = rejected(LOG_8, ["git", "log", "--oneline", "-3"]);
    assert.match(outcome.reason, /window/);
  });

  test("ANSI control sequences are not recognized", () => {
    rejected(`\u001b[33m4b8e23c\u001b[0m Add fixture file 3\n`, ["git", "log", "--oneline"]);
  });

  test("non-UTF-8 text is not recognized", () => {
    rejected(`4b8e23c Add fixture \ud800\n`, ["git", "log", "--oneline"]);
  });

  test("unrelated text is not recognized", () => {
    rejected("## main\n M file1.txt\n", ["git", "log", "--oneline"]);
  });
});
