import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { MAX_SCRIPT_BYTES, classifyScript, type ClassificationReason } from "../../../lib/shell/classification.ts";
import type { ScriptShape } from "../../../contracts/shell.ts";

interface Case {
  command: string;
  shape: ScriptShape;
  reason: ClassificationReason;
  note: string;
}

/** Fixture families follow docs/SHELL_EXECUTION.md §1 (shapes) and §6 (SH-03, SH-05, SH-13). */
const CASES: readonly Case[] = [
  // Standalone commands: one plain command, plain words, optional quotes.
  { command: "git log --oneline -8", shape: "simple", reason: "simple", note: "standalone git log" },
  { command: "git status --short", shape: "simple", reason: "simple", note: "standalone git status" },
  { command: "npx vitest run", shape: "simple", reason: "simple", note: "standalone test runner" },
  { command: "  git log --oneline  ", shape: "simple", reason: "simple", note: "surrounding whitespace" },
  { command: "rg -n 'session' src", shape: "simple", reason: "simple", note: "single quotes" },
  { command: 'grep -rn "timeout" src', shape: "simple", reason: "simple", note: "double quotes" },
  { command: "git log --format='%h %s' -8", shape: "simple", reason: "simple", note: "quoted format" },
  { command: "echo hello world", shape: "simple", reason: "simple", note: "plain words" },
  { command: "node scripts/check-boundaries.ts", shape: "simple", reason: "simple", note: "path word" },
  { command: "./scripts/test.sh", shape: "simple", reason: "simple", note: "relative executable" },
  { command: "git --no-pager log --oneline -3", shape: "simple", reason: "simple", note: "global flag" },
  { command: 'echo "a & b"', shape: "simple", reason: "simple", note: "quoted operator" },
  { command: "echo 'a | b'", shape: "simple", reason: "simple", note: "quoted pipe" },
  { command: 'echo ">"', shape: "simple", reason: "simple", note: "quoted redirect" },
  { command: "echo a\\ b", shape: "simple", reason: "simple", note: "escaped space" },
  { command: 'echo "a \\"b\\" c"', shape: "simple", reason: "simple", note: "escaped quotes" },
  { command: "echo 'héllo wörld ✓'", shape: "simple", reason: "simple", note: "unicode words" },
  { command: "echo '🙂'", shape: "simple", reason: "simple", note: "astral plane word" },
  { command: "git/status --short", shape: "simple", reason: "simple", note: "no expansion in a slash word" },

  // Pipelines: only the final observed data may be shaped.
  { command: "rg -n 'session' src | head -30", shape: "pipeline", reason: "pipeline", note: "SH-02 producer pipe" },
  { command: "grep -rn timeout src | wc -l", shape: "pipeline", reason: "pipeline", note: "SH-02 count pipe" },
  { command: "cat package.json | sed -n '1,5p'", shape: "pipeline", reason: "pipeline", note: "SH-02 transform pipe" },
  { command: "git log --oneline | head -3", shape: "pipeline", reason: "pipeline", note: "git through head" },

  // Lists: sequencing, conditional and newline separated.
  { command: "npm test && git status --short", shape: "list", reason: "list", note: "conditional list" },
  { command: "npm test || tail -80 test.log", shape: "list", reason: "list", note: "recovery list" },
  { command: "npm test; git log -5; git status --short", shape: "list", reason: "list", note: "independent batch" },
  { command: "git status --short\ngit diff --stat", shape: "list", reason: "list", note: "newline list" },
  { command: "false; true", shape: "list", reason: "list", note: "SH-03 aggregate exit" },
  { command: "false && true", shape: "list", reason: "list", note: "SH-03 conditional exit" },
  { command: "echo a;", shape: "simple", reason: "simple", note: "a trailing terminator adds no command" },
  { command: "git log --oneline -8\n", shape: "simple", reason: "simple", note: "a trailing newline adds no command" },
  { command: "npm test |", shape: "opaque", reason: "parse-error", note: "a pipeline without a consumer" },
  { command: "npm test && ", shape: "opaque", reason: "parse-error", note: "a conditional without a branch" },
  { command: 'echo "a\nb"', shape: "simple", reason: "simple", note: "quoted newline is not a separator" },

  // Mixed: lists and pipelines in one script.
  { command: "npm test; rg -n 'timeout' src | head -20", shape: "mixed", reason: "mixed", note: "list plus pipeline" },
  { command: "npm test && npm run lint | tee lint.log", shape: "mixed", reason: "mixed", note: "conditional plus pipeline" },
  { command: "false && true; true | cat", shape: "mixed", reason: "mixed", note: "mixed SH-03" },

  // Opaque: everything static analysis cannot bound.
  { command: "npm test > test.log 2>&1", shape: "opaque", reason: "redirection", note: "SH-07 redirect" },
  { command: "npm test > test.log 2>&1; tail -80 test.log", shape: "opaque", reason: "redirection", note: "SH-07 redirect plus tail" },
  { command: "npm test |& tail -5", shape: "pipeline", reason: "pipeline", note: "SH-07 |& pipe" },
  { command: "npm test & git log -5 & wait", shape: "opaque", reason: "background", note: "SH-08 parallel" },
  { command: "npm test &", shape: "opaque", reason: "background", note: "trailing background" },
  { command: "(cd pkg && npm test)", shape: "opaque", reason: "subshell-or-group", note: "subshell" },
  { command: "{ npm test; }", shape: "opaque", reason: "subshell-or-group", note: "group" },
  { command: "echo {a,b}.ts", shape: "opaque", reason: "subshell-or-group", note: "brace expansion" },
  { command: "! grep -q timeout src/a.ts", shape: "opaque", reason: "history-expansion", note: "negation or history expansion" },
  { command: "echo $(git rev-parse HEAD)", shape: "opaque", reason: "expansion", note: "command substitution" },
  { command: "echo $(git rev-parse HEAD) && echo done", shape: "opaque", reason: "expansion", note: "substitution plus list" },
  { command: "echo `git rev-parse HEAD`", shape: "opaque", reason: "command-substitution", note: "backticks" },
  { command: "cat <<EOF\nhi\nEOF", shape: "opaque", reason: "redirection", note: "heredoc" },
  { command: "MODE=test npm test", shape: "opaque", reason: "assignment", note: "leading assignment" },
  { command: "export MODE=test; npm test", shape: "opaque", reason: "dynamic-command", note: "shell state" },
  { command: "cd packages/api && npm test", shape: "opaque", reason: "dynamic-command", note: "runtime cwd" },
  { command: 'eval "$CMD"', shape: "opaque", reason: "expansion", note: "eval plus expansion" },
  { command: "eval 'git log'", shape: "opaque", reason: "dynamic-command", note: "eval" },
  { command: "source ./env.sh", shape: "opaque", reason: "dynamic-command", note: "source" },
  { command: ". ./env.sh", shape: "opaque", reason: "dynamic-command", note: "dot source" },
  { command: "bash -c 'npm test'", shape: "opaque", reason: "shell-invocation", note: "bash -c" },
  { command: "/bin/sh -c 'echo hi'", shape: "opaque", reason: "shell-invocation", note: "sh -c by path" },
  { command: "find src -type f -exec grep -l timeout", shape: "opaque", reason: "find-exec", note: "find -exec" },
  { command: "find . -name '*.ts' -exec rm {} \\;", shape: "opaque", reason: "subshell-or-group", note: "find -exec with braces" },
  { command: "find src -type f", shape: "simple", reason: "simple", note: "find without -exec" },
  { command: "xargs rm < list.txt", shape: "opaque", reason: "redirection", note: "input redirection" },
  { command: "echo *.ts", shape: "opaque", reason: "glob", note: "glob expansion" },
  { command: "echo [abc]", shape: "opaque", reason: "glob", note: "bracket glob" },
  { command: "echo $HOME", shape: "opaque", reason: "expansion", note: "variable expansion" },
  { command: "echo ${HOME}", shape: "opaque", reason: "expansion", note: "braced expansion" },
  { command: "echo ~/x", shape: "opaque", reason: "tilde-expansion", note: "tilde expansion" },
  { command: "echo hi # comment", shape: "opaque", reason: "comment", note: "trailing comment" },
  { command: "echo a \\\n b", shape: "opaque", reason: "line-continuation", note: "escaped newline" },
  { command: "echo 'unterminated", shape: "opaque", reason: "parse-error", note: "unterminated quote" },
  { command: "echo a\\", shape: "opaque", reason: "parse-error", note: "trailing backslash" },
  { command: 'echo "a\u0000b"', shape: "opaque", reason: "control-character", note: "NUL byte" },
  { command: "echo \ud800", shape: "opaque", reason: "invalid-encoding", note: "lone surrogate" },
  { command: "", shape: "opaque", reason: "empty-script", note: "empty input" },
  { command: "   \n\t ", shape: "opaque", reason: "empty-script", note: "whitespace only" },
  {
    command: `echo ${"a".repeat(MAX_SCRIPT_BYTES)}`,
    shape: "opaque",
    reason: "too-large",
    note: "over the byte bound (SH-13)",
  },
];

describe("classifyScript table", () => {
  for (const entry of CASES) {
    test(`${entry.shape}: ${entry.note}`, () => {
      const result = classifyScript(entry.command);
      assert.equal(result.shape, entry.shape);
      assert.equal(result.reason, entry.reason);
    });
  }

  test("the table covers every shape and at least 40 command strings", () => {
    assert.ok(CASES.length >= 40, `expected at least 40 cases, got ${CASES.length}`);
    const shapes = new Set(CASES.map((entry) => entry.shape));
    assert.deepEqual([...shapes].sort(), ["list", "mixed", "opaque", "pipeline", "simple"]);
  });

  test("a command just under the byte bound still classifies", () => {
    const command = `echo ${"a".repeat(MAX_SCRIPT_BYTES - 8)}`;
    assert.equal(classifyScript(command).shape, "simple");
  });
});

describe("classifyScript spans and hints", () => {
  test("a standalone command gets one span covering the whole command", () => {
    const result = classifyScript("git status --short");
    assert.equal(result.byteLength, 18);
    assert.deepEqual(result.candidateOperations, [
      { startByte: 0, endByte: 18, kind: "command", commandWord: "git" },
    ]);
    assert.deepEqual(result.words, ["git", "status", "--short"]);
  });

  test("a list reports one span per top-level segment in source order", () => {
    const command = "npm test; git log -5; git status --short";
    const result = classifyScript(command);
    assert.equal(result.byteLength, command.length);
    assert.deepEqual(result.candidateOperations, [
      { startByte: 0, endByte: 8, kind: "command", commandWord: "npm" },
      { startByte: 10, endByte: 20, kind: "command", commandWord: "git" },
      { startByte: 22, endByte: 40, kind: "command", commandWord: "git" },
    ]);
    assert.deepEqual(result.words, []);
  });

  test("a pipeline reports the producer and the consumer", () => {
    const result = classifyScript("rg -n 'session' src | head -30");
    assert.deepEqual(
      result.candidateOperations.map((operation) => operation.commandWord),
      ["rg", "head"],
    );
  });

  test("spans are UTF-8 byte offsets, not code unit offsets", () => {
    const result = classifyScript("echo 'héllo' | cat");
    assert.equal(result.byteLength, 19);
    assert.deepEqual(result.candidateOperations[1], {
      startByte: 16,
      endByte: 19,
      kind: "command",
      commandWord: "cat",
    });
  });

  test("a quoted command word is reported without its quotes", () => {
    const result = classifyScript("'git' status --short");
    assert.equal(result.shape, "simple");
    assert.equal(result.candidateOperations[0]?.commandWord, "git");
    assert.deepEqual(result.words, ["git", "status", "--short"]);
  });

  test("quoted words keep their inner spacing as one word", () => {
    const result = classifyScript("echo 'a b' c");
    assert.deepEqual(result.words, ["echo", "a b", "c"]);
  });

  test("a quote inside a word continues that word", () => {
    assert.deepEqual(classifyScript('echo a"b"').words, ["echo", "ab"]);
    assert.deepEqual(classifyScript("echo a'b'c").words, ["echo", "abc"]);
  });

  test("astral characters count as one character and four bytes", () => {
    const result = classifyScript("echo '🙂' | cat");
    assert.equal(result.byteLength, 17);
    assert.deepEqual(result.candidateOperations[1], {
      startByte: 14,
      endByte: 17,
      kind: "command",
      commandWord: "cat",
    });
  });

  test("opaque scripts claim no candidate operation", () => {
    const result = classifyScript("npm test > test.log 2>&1");
    assert.deepEqual(result.candidateOperations, []);
    assert.deepEqual(result.words, []);
  });

  test("command words are labeled as hints, not proof", () => {
    const result = classifyScript("git log --oneline -8");
    assert.ok(result.limitations.some((limitation) => limitation.includes("hint")));
  });

  test("a simple command exposes one segment with its own plain words", () => {
    const result = classifyScript("git log --oneline -8");
    assert.deepEqual(result.segments, [{ startByte: 0, endByte: 20, words: ["git", "log", "--oneline", "-8"] }]);
  });

  test("a list exposes one segment per command, with that command's own words", () => {
    const result = classifyScript("npm test; git log -5; git status --short");
    assert.deepEqual(
      result.segments.map((segment) => segment.words),
      [
        ["npm", "test"],
        ["git", "log", "-5"],
        ["git", "status", "--short"],
      ],
    );
    assert.deepEqual(
      result.segments.map((segment) => [segment.startByte, segment.endByte]),
      result.candidateOperations.map((operation) => [operation.startByte, operation.endByte]),
    );
  });

  test("a pipeline exposes the producer and the consumer as separate segments", () => {
    const result = classifyScript("rg -n 'session' src | head -30");
    assert.deepEqual(
      result.segments.map((segment) => segment.words),
      [
        ["rg", "-n", "session", "src"],
        ["head", "-30"],
      ],
    );
  });

  test("quoted words keep their inner spacing inside a segment", () => {
    const result = classifyScript("git log --format='%h %s'; echo 'a b'");
    assert.deepEqual(result.segments.map((segment) => segment.words), [
      ["git", "log", "--format=%h %s"],
      ["echo", "a b"],
    ]);
  });

  test("an opaque script exposes no segments at all", () => {
    for (const command of ["npm test > test.log 2>&1", "echo $(git rev-parse HEAD)", "   "]) {
      assert.deepEqual(classifyScript(command).segments, []);
    }
  });

  test("segments are hints, like the candidate operations", () => {
    const result = classifyScript("npm test; git status --short");
    assert.ok(result.limitations.some((limitation) => limitation.includes("hint")));
  });

  test("classification is deterministic and does not execute anything", () => {
    const command = "npm test; git status --short";
    assert.deepEqual(classifyScript(command), classifyScript(command));
  });
});
