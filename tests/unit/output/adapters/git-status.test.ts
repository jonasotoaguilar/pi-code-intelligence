import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parseGitStatus } from "../../../../lib/output/adapters/git-status.ts";
import { fixture } from "../support.ts";

const hint = (...words: string[]) => ({ words });
const STATUS_SHORT = fixture("git/status-short.txt");
const STATUS_SB = fixture("git/status-sb.txt");

function parsed(text: string, words: readonly string[]) {
  const outcome = parseGitStatus({ outputText: text, hint: hint(...words) });
  assert.equal(outcome.kind, "parsed", `expected a parsed outcome, got ${outcome.kind}`);
  if (outcome.kind !== "parsed") {
    throw new Error("unreachable");
  }
  return outcome.record;
}

describe("parseGitStatus on captured output", () => {
  test("keeps path, both status columns and positional order", () => {
    assert.deepEqual(parsed(STATUS_SHORT, ["git", "status", "--short"]), {
      kind: "git-status",
      entries: [
        { index: " ", worktree: "M", path: "file1.txt" },
        { index: "M", worktree: "M", path: "file3.txt" },
        { index: "D", worktree: " ", path: "gone.txt" },
        { index: " ", worktree: "M", path: "my file.txt" },
        { index: "R", worktree: " ", path: "renamed.txt", previousPath: "file2.txt" },
        { index: " ", worktree: "M", path: "staged.txt" },
        { index: "?", worktree: "?", path: "untracked.txt" },
      ],
    });
  });

  test("a quoted path is unquoted", () => {
    const record = parsed(STATUS_SHORT, ["git", "status", "--short"]);
    assert.equal(record.entries.some((entry) => entry.path === "my file.txt"), true);
  });

  test("a rename keeps the previous path", () => {
    const record = parsed(STATUS_SHORT, ["git", "status", "--short"]);
    const rename = record.entries.find((entry) => entry.index === "R");
    assert.deepEqual(rename, { index: "R", worktree: " ", path: "renamed.txt", previousPath: "file2.txt" });
  });

  test("-sb keeps the branch line", () => {
    const record = parsed(STATUS_SB, ["git", "status", "-sb"]);
    assert.equal(record.branch, "main");
    assert.equal(record.entries.length, 7);
  });

  test("--short has no branch line", () => {
    assert.equal(parsed(STATUS_SHORT, ["git", "status", "--short"]).branch, undefined);
  });

  test("a branch line is accepted even when the hint does not ask for it", () => {
    assert.equal(parsed(STATUS_SB, ["git", "status", "--short"]).branch, "main");
  });

  test("an empty worktree is a valid report with no entries", () => {
    assert.deepEqual(parsed("", ["git", "status", "--short"]), { kind: "git-status", entries: [] });
  });

  test("CRLF output parses to the same records", () => {
    assert.deepEqual(
      parsed(STATUS_SHORT.replaceAll("\n", "\r\n"), ["git", "status", "--short"]),
      parsed(STATUS_SHORT, ["git", "status", "--short"]),
    );
  });
});

describe("parseGitStatus fallbacks", () => {
  function rejected(text: string, words: readonly string[]) {
    const outcome = parseGitStatus({ outputText: text, hint: hint(...words) });
    assert.equal(outcome.kind, "not-recognized", `expected not-recognized, got ${outcome.kind}`);
    return outcome;
  }

  test("a line with no status change in either column is not recognized", () => {
    // git never prints an unchanged entry, so such a line is some other command's output.
    rejected("   × case 1-07 rejects expired sessions\n", ["git", "status", "--short"]);
  });

  test("an unknown status code is not recognized", () => {
    rejected("X  src/a.ts\n", ["git", "status", "--short"]);
  });

  test("a line with no path is not recognized", () => {
    rejected(" M \n", ["git", "status", "--short"]);
  });

  test("a status line without the separating space is not recognized", () => {
    rejected("MMsrc/a.ts\n", ["git", "status", "--short"]);
  });

  test("an octal-escaped quoted path is not decoded and is not recognized", () => {
    rejected(' M "caf\\303\\251.txt"\n', ["git", "status", "--short"]);
  });

  test("the long status format is not recognized", () => {
    rejected(`En la rama main\nCambios a ser confirmados:\n\tmodificados: file3.txt\n`, [
      "git",
      "status",
      "--short",
    ]);
  });

  test("ANSI control sequences are not recognized", () => {
    rejected("\u001b[31m M\u001b[0m file1.txt\n", ["git", "status", "--short"]);
  });
});
