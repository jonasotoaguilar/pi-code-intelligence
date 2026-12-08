import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { ReplayCase } from "./types.ts";

/**
 * The replay corpus: 30-50 saved outputs with the facts a correct answer must still state.
 *
 * Real captures come from throwaway Git repositories (logs and statuses, captured with `LC_ALL=C`
 * so the text is English and reproducible) and from the committed Vitest fixtures. The rest are
 * hand-made to cover the shapes the gate names: a partial capture, a failed run behind an exit 0,
 * unknown formats, ANSI, Unicode, compound and pipeline scripts, and outputs past the display
 * limit. Nothing here is executed: a replay applies a parser to saved text only.
 */

const HERE = dirname(fileURLToPath(import.meta.url));

/** Repository root, used only to read the committed Vitest fixtures read-only. */
export const REPO_ROOT = resolve(HERE, "..", "..");
export const CAPTURES_DIR = join(HERE, "captures");

/** The host's display limits (ADR-0004): 2000 lines and 50 KB apply to the model-visible text. */
export const DISPLAY_MAX_LINES = 2_000;
export const DISPLAY_MAX_BYTES = 50 * 1024;

export interface DisplayCut {
  readonly visibleText: string;
  readonly truncation: {
    readonly truncated: true;
    readonly totalLines: number;
    readonly totalBytes: number;
    readonly outputLines: number;
    readonly outputBytes: number;
  };
  readonly omitted: {
    readonly lines: number;
    readonly bytes: number;
    readonly totalLines: number;
    readonly totalBytes: number;
  };
}

/**
 * Derives the display cut and the `details.truncation` payload the host would report for a
 * complete capture of `text`. The omitted counts are computed here, never asserted by hand.
 */
export function displayCut(text: string, maxLines = DISPLAY_MAX_LINES): DisplayCut {
  const lines = text.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  const shown = lines.slice(0, maxLines);
  const visibleText = `${shown.join("\n")}\n`;
  const totalBytes = Buffer.byteLength(text, "utf8");
  const outputBytes = Buffer.byteLength(visibleText, "utf8");
  return {
    visibleText,
    truncation: {
      truncated: true,
      totalLines: lines.length,
      totalBytes,
      outputLines: shown.length,
      outputBytes,
    },
    omitted: {
      lines: lines.length - shown.length,
      bytes: totalBytes - outputBytes,
      totalLines: lines.length,
      totalBytes,
    },
  };
}

const VITEST_FIXTURES = "tests/fixtures/outputs/vitest";

/** Passing per-file detail lines, so a synthetic report has a real body to compress. */
function passingLines(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `   ✓ case ${String(index + 1).padStart(2, "0")} passes 2ms`);
}

/** Every case in the corpus, in report order. */
export const REPLAY_CASES: readonly ReplayCase[] = [
  // ---- captured Git output (throwaway repository, LC_ALL=C) -------------------------------
  {
    id: "git-log-window-8-two-commits",
    command: "git log --oneline -8",
    origin: "captured",
    output: { kind: "capture", file: "git-log-2-of-8.txt" },
    exitCode: 0,
    captureLevel: "host-received",
    completeness: "complete",
    isError: false,
    expect: { rendered: false, unchangedOutput: true, status: "success" },
    note: "A two-commit log is smaller than any labelled rendering, so the original bytes are kept.",
  },
  {
    id: "git-log-window-3-one-commit",
    command: "git log --oneline -3",
    origin: "synthetic",
    output: { kind: "inline", text: "f983b86 add a\n" },
    exitCode: 0,
    captureLevel: "host-received",
    completeness: "complete",
    isError: false,
    expect: { rendered: false, unchangedOutput: true },
    note: "Requested window of three with one commit: still too small to render smaller.",
  },
  {
    id: "git-log-long-format-not-recognized",
    command: "git log -2",
    origin: "captured",
    output: { kind: "capture", file: "git-log-long.txt" },
    exitCode: 0,
    captureLevel: "host-received",
    completeness: "complete",
    isError: false,
    expect: { rendered: false, unchangedOutput: true },
    note: "The adapter claims git log, but the long format is not its shape, so the text is unchanged.",
  },
  {
    id: "git-status-clean",
    command: "git status -sb",
    origin: "captured",
    output: { kind: "capture", file: "git-status-clean.txt" },
    exitCode: 0,
    captureLevel: "host-received",
    completeness: "complete",
    isError: false,
    expect: { rendered: false, unchangedOutput: true },
    note: "An unchanged tree is one line; the rendering cannot be smaller.",
  },
  {
    id: "git-status-dirty-mixed",
    command: "git status -sb",
    origin: "captured",
    output: { kind: "capture", file: "git-status-dirty.txt" },
    exitCode: 0,
    captureLevel: "host-received",
    completeness: "complete",
    isError: false,
    expect: { rendered: false, unchangedOutput: true },
    note: "Modified, staged and untracked entries stay byte-identical.",
  },
  {
    id: "git-status-rename",
    command: "git status -sb",
    origin: "captured",
    output: { kind: "capture", file: "git-status-rename.txt" },
    exitCode: 0,
    captureLevel: "host-received",
    completeness: "complete",
    isError: false,
    expect: { rendered: false, unchangedOutput: true },
    note: "A rename keeps both paths.",
  },
  {
    id: "git-status-detached",
    command: "git status -sb",
    origin: "captured",
    output: { kind: "capture", file: "git-status-detached.txt" },
    exitCode: 0,
    captureLevel: "host-received",
    completeness: "complete",
    isError: false,
    expect: { rendered: false, unchangedOutput: true },
    note: "A detached HEAD is reported as such and never as a branch name.",
  },
  {
    id: "git-status-long-form",
    command: "git status",
    origin: "captured",
    output: { kind: "capture", file: "git-status-long.txt" },
    exitCode: 0,
    captureLevel: "host-received",
    completeness: "complete",
    isError: false,
    expect: { rendered: false, unchangedOutput: true },
    note: "The long form is not adapted; only the short status is.",
  },
  {
    id: "git-log-empty-repository",
    command: "git log --oneline",
    origin: "captured",
    output: { kind: "capture", file: "git-log-empty-repo.txt" },
    exitCode: 128,
    captureLevel: "host-received",
    completeness: "complete",
    isError: true,
    expect: { rendered: false, unchangedOutput: true },
    note: "A fatal message is not a log; the failure stays visible and the status stays 128.",
  },
  {
    id: "git-status-path-with-space",
    command: "git status -sb",
    origin: "captured",
    output: { kind: "capture", file: "git-status-path-with-space.txt" },
    exitCode: 0,
    captureLevel: "host-received",
    completeness: "complete",
    isError: false,
    expect: { rendered: false, unchangedOutput: true },
    note: "A quoted path keeps its quoting.",
  },
  {
    id: "git-status-400-entries",
    command: "git status -sb",
    origin: "synthetic",
    output: { kind: "capture", file: "git-status-many.txt" },
    exitCode: 0,
    captureLevel: "host-received",
    completeness: "complete",
    isError: false,
    expect: { rendered: false, unchangedOutput: true },
    note: "Four hundred entries: the labelled rendering would be larger than the original.",
  },
  {
    id: "git-status-2400-entries-display-cut",
    command: "git status -sb",
    origin: "synthetic",
    output: { kind: "capture", file: "git-status-2400.txt" },
    exitCode: 0,
    captureLevel: "host-received",
    completeness: "complete",
    isError: false,
    expect: {
      rendered: false,
      recallReference: true,
      lastLineRecoverable: true,
    },
    note: "Past the 2000-line display limit: the omitted tail must be readable through recall.",
  },

  // ---- captured Vitest output (committed fixtures, 5.1.2) --------------------------------
  {
    id: "vitest-passing",
    command: "npx vitest run",
    origin: "captured",
    output: { kind: "fixture", file: `${VITEST_FIXTURES}/passing.txt` },
    exitCode: 0,
    captureLevel: "host-received",
    completeness: "complete",
    isError: false,
    expect: { rendered: false, unchangedOutput: true },
    note: "A five-test report is smaller than any labelled rendering, so the original bytes are kept; nothing is lost because the original already states both totals.",
  },
  {
    id: "vitest-failing-5-of-100",
    command: "npx vitest run",
    origin: "captured",
    output: { kind: "fixture", file: `${VITEST_FIXTURES}/failing-5-of-100.txt` },
    exitCode: 1,
    captureLevel: "host-received",
    completeness: "complete",
    isError: true,
    expect: {
      rendered: true,
      status: "failure",
      counts: { tests: { total: 100, passed: 95, failed: 5, skipped: 0, todo: 0 } },
      failures: [
        { name: "case 1-07 rejects expired sessions", diagnostic: "AssertionError: expected 200 to be 401" },
        { name: "case 2-13 compares records", diagnostic: "to deeply equal" },
        { name: "case 3-09 throws on invalid input", diagnostic: "Error: empty token" },
        { name: "case 4-02 builds the greeting", diagnostic: "AssertionError: expected 'hello' to be 'hello world'" },
        { name: "case 5-18 resolves the token", diagnostic: "Error: token store unavailable" },
      ],
    },
    note: "Five failures of one hundred: every failure and diagnostic must survive.",
  },
  {
    id: "vitest-import-error",
    command: "npx vitest run",
    origin: "captured",
    output: { kind: "fixture", file: `${VITEST_FIXTURES}/import-error.txt` },
    exitCode: 1,
    captureLevel: "host-received",
    completeness: "complete",
    isError: true,
    expect: {
      rendered: true,
      status: "failure",
      counts: { tests: { total: 1, passed: 1, failed: 0, skipped: 0, todo: 0 } },
      suiteFailures: [
        { name: "src/broken-syntax.test.ts", diagnostic: "[PARSE_ERROR] Expected `,` or `)` but found `=>`" },
        { name: "src/imports-missing.test.ts", diagnostic: "Cannot find module './does-not-exist.ts'" },
      ],
    },
    note: "Two files fail to load: the suite failures are not test failures and must stay distinct.",
  },
  {
    id: "vitest-duplicate-test-names",
    command: "npx vitest run",
    origin: "captured",
    output: { kind: "fixture", file: `${VITEST_FIXTURES}/duplicate-names.txt` },
    exitCode: 1,
    captureLevel: "host-received",
    completeness: "complete",
    isError: true,
    expect: {
      rendered: true,
      status: "failure",
      counts: { tests: { total: 2, passed: 0, failed: 2, skipped: 0, todo: 0 } },
      failures: [
        { name: "renders the panel", diagnostic: "AssertionError: expected 'a' to be 'A'" },
        { name: "renders the panel", diagnostic: "AssertionError: expected 'b' to be 'B'" },
      ],
    },
    note: "The same test name in two files: both records must stay distinct and both survive.",
  },
  {
    id: "vitest-skipped-and-todo",
    command: "npx vitest run",
    origin: "captured",
    output: { kind: "fixture", file: `${VITEST_FIXTURES}/skipped-todo.txt` },
    exitCode: 0,
    captureLevel: "host-received",
    completeness: "complete",
    isError: false,
    expect: { rendered: false, unchangedOutput: true },
    note: "Four short totals: the labelled rendering would be larger, so the counters stay in their original words (2 passed, 1 skipped, 1 todo).",
  },
  {
    id: "vitest-nested-describes",
    command: "npx vitest run",
    origin: "captured",
    output: { kind: "fixture", file: `${VITEST_FIXTURES}/nested-describes.txt` },
    exitCode: 1,
    captureLevel: "host-received",
    completeness: "complete",
    isError: true,
    expect: {
      rendered: true,
      status: "failure",
      counts: { tests: { total: 3, passed: 1, failed: 2, skipped: 0, todo: 0 } },
      failures: [
        { name: "session store > expiry > rejects expired sessions", diagnostic: "expected 401 to be 400" },
        { name: "session store > rejects unknown sessions", diagnostic: "expected 'denied' to be 'allowed'" },
      ],
    },
    note: "Qualified names keep the describe nesting.",
  },

  // ---- hand-made captures -----------------------------------------------------------------
  {
    id: "vitest-partial-before-summary",
    command: "npx vitest run",
    origin: "synthetic",
    output: {
      kind: "inline",
      text: [
        " RUN  v5.1.2 /workspace/partial",
        "",
        " ❯ src/session.test.ts (31 tests | 1 failed) 45ms",
        "   × rejects expired sessions 4ms",
        ...passingLines(30),
        "",
        "⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯",
        "",
        " FAIL  src/session.test.ts > rejects expired sessions",
        "AssertionError: expected 200 to be 401 // Object.is equality",
        "",
        " ❯ src/session.test.ts:6:19",
        '      5|   expect(200).toBe(401);',
        "      6| });",
      ].join("\n"),
    },
    exitCode: 1,
    captureLevel: "host-received",
    completeness: "partial",
    isError: true,
    expect: {
      rendered: true,
      status: "failure",
      omitCounts: true,
      failures: [{ name: "rejects expired sessions", diagnostic: "AssertionError: expected 200 to be 401" }],
    },
    note: "The capture ends before the summary: the failure survives, no totals are claimed.",
  },
  {
    id: "vitest-failed-report-exit-zero",
    command: "vitest",
    origin: "synthetic",
    output: {
      kind: "inline",
      text: [
        " RUN  v5.1.2 /workspace/odd-exit",
        "",
        " FAIL  src/odd.test.ts > fails but the process exited zero",
        "AssertionError: expected 2 to be 3 // Object.is equality",
        "",
        " Test Files  1 failed (1)",
        "      Tests  1 failed (1)",
        "   Duration  12ms",
      ].join("\n"),
    },
    exitCode: 0,
    captureLevel: "host-received",
    completeness: "complete",
    isError: false,
    expect: {
      rendered: false,
      unchangedOutput: true,
      failures: [{ name: "fails but the process exited zero", diagnostic: "AssertionError: expected 2 to be 3" }],
    },
    note: "Exit 0 with a failed report whose layout the parser refuses: the text is kept byte-exact, so the failure stays visible and is never reported as a pass.",
  },
  {
    id: "vitest-ansi-colour",
    command: "npx vitest run",
    origin: "synthetic",
    output: {
      kind: "inline",
      text: [
        "\u001b[32m RUN \u001b[39m v5.1.2 /workspace/ansi",
        "",
        "\u001b[31m FAIL \u001b[39m src/colour.test.ts > rejects expired sessions",
        "\u001b[31mAssertionError: expected 200 to be 401 // Object.is equality",
        "",
        "\u001b[2m Test Files  1 failed (1)",
        "      Tests  1 failed (1)\u001b[22m",
      ].join("\n"),
    },
    exitCode: 1,
    captureLevel: "host-received",
    completeness: "complete",
    isError: true,
    expect: { rendered: false, unchangedOutput: true },
    note: "ANSI is not stripped by recognition, so the text is kept exactly.",
  },
  {
    id: "vitest-crlf",
    command: "npx vitest run",
    origin: "synthetic",
    output: {
      kind: "inline",
      text: [
        " RUN  v5.1.2 /workspace/crlf",
        "",
        " Test Files  1 passed (1)",
        "      Tests  2 passed (2)",
        "   Duration  7ms",
        "",
      ].join("\r\n"),
    },
    exitCode: 0,
    captureLevel: "host-received",
    completeness: "complete",
    isError: false,
    expect: { rendered: false, unchangedOutput: true },
    note: "CRLF parses, but the labelled rendering would be larger than the two totals lines, so the original bytes are kept.",
  },
  {
    id: "vitest-unicode-name",
    command: "npx vitest run",
    origin: "synthetic",
    output: {
      kind: "inline",
      text: [
        " RUN  v5.1.2 /workspace/unicode",
        "",
        " FAIL  src/unicode.test.ts > rejects café ☕ sessions",
        "AssertionError: expected «naïve» to be «naive»",
        "",
        " Test Files  1 failed (1)",
        "      Tests  1 failed (1)",
      ].join("\n"),
    },
    exitCode: 1,
    captureLevel: "host-received",
    completeness: "complete",
    isError: true,
    expect: {
      rendered: false,
      unchangedOutput: true,
      failures: [{ name: "rejects café ☕ sessions", diagnostic: "expected «naïve» to be «naive»" }],
    },
    note: "Multi-byte names and diagnostics survive byte-exactly: this layout is refused by the parser, so the original text is kept unchanged.",
  },
  {
    id: "vitest-no-test-files",
    command: "npx vitest run",
    origin: "synthetic",
    output: {
      kind: "inline",
      text: [" RUN  v5.1.2 /workspace/empty", "", " No test files found, exiting with code 1", ""].join("\n"),
    },
    exitCode: 1,
    captureLevel: "host-received",
    completeness: "complete",
    isError: true,
    expect: { rendered: false, unchangedOutput: true },
    note: "A run that found nothing is not a test report; nothing is claimed about counts.",
  },
  {
    id: "vitest-passing-partial-capture-level",
    command: "npx vitest run",
    origin: "synthetic",
    output: {
      kind: "inline",
      text: [
        " RUN  v5.1.2 /workspace/partial-level",
        "",
        " ❯ src/ok.test.ts (30 tests) 20ms",
        ...passingLines(30),
        "",
      ].join("\n"),
    },
    exitCode: 0,
    captureLevel: "partial",
    completeness: "complete",
    isError: false,
    expect: { rendered: true, status: "success", omitCounts: true },
    path: "direct",
    note: "A partial capture level never yields exhaustive totals, even with a summary present; only the pure entry point can express that level, so this case bypasses the hook.",
  },
  {
    id: "timeout-partial-capture",
    command: "npx vitest run",
    origin: "synthetic",
    output: {
      kind: "inline",
      text: [
        " RUN  v5.1.2 /workspace/slow",
        " ❯ src/slow.test.ts (2 tests | 1 failed) 900ms",
        "   × takes too long 900ms",
        "Command timed out after 1 seconds",
      ].join("\n"),
    },
    captureLevel: "partial",
    completeness: "partial",
    isError: true,
    expect: { rendered: false, unchangedOutput: true },
    note: "An interrupted run has no exit status; the kept text must never look like a success, and no totals are invented.",
  },
  {
    id: "abort-partial-capture",
    command: "npx vitest run",
    origin: "synthetic",
    output: {
      kind: "inline",
      text: [" RUN  v5.1.2 /workspace/abort", "Command aborted"].join("\n"),
    },
    captureLevel: "partial",
    completeness: "partial",
    isError: true,
    expect: { rendered: false, unchangedOutput: true },
    note: "An aborted capture is passed through; the status stays unknown.",
  },
  {
    id: "exit-127-command-not-found",
    command: "npx vitest run",
    origin: "synthetic",
    output: { kind: "inline", text: "/bin/bash: line 1: npx: command not found\n" },
    exitCode: 127,
    captureLevel: "host-received",
    completeness: "complete",
    isError: true,
    expect: { rendered: false, unchangedOutput: true },
    note: "A missing binary keeps its exact message and its 127.",
  },
  {
    id: "empty-output",
    command: "npx vitest run",
    origin: "synthetic",
    output: { kind: "inline", text: "" },
    exitCode: 0,
    captureLevel: "host-received",
    completeness: "complete",
    isError: false,
    expect: { rendered: false, unchangedOutput: true },
    note: "Empty output is not a report.",
  },

  // ---- compound, pipeline, redirect and background scripts --------------------------------
  {
    id: "list-semicolon-exit-zero",
    command: "npx vitest run; echo done",
    origin: "synthetic",
    output: {
      kind: "inline",
      text: [
        " RUN  v5.1.2 /workspace/list",
        " FAIL  src/a.test.ts > fails",
        "AssertionError: expected 1 to be 2",
        " Tests  1 failed (1)",
        "done",
      ].join("\n"),
    },
    exitCode: 0,
    captureLevel: "host-received",
    completeness: "complete",
    isError: false,
    expect: { rendered: false, unchangedOutput: true },
    note: "A list ending in a successful command exits 0 while the test run failed: the bytes and the failure must survive.",
  },
  {
    id: "pipeline-tail",
    command: "npx vitest run | tail -20",
    origin: "synthetic",
    output: {
      kind: "inline",
      text: ["      Tests  5 failed | 95 passed (100)", "   Duration  137ms"].join("\n"),
    },
    exitCode: 0,
    captureLevel: "host-received",
    completeness: "complete",
    isError: false,
    expect: { rendered: false, unchangedOutput: true },
    note: "A pipeline is opaque: the delivered bytes are not re-shaped.",
  },
  {
    id: "redirect-to-file",
    command: "npx vitest run > out.log 2>&1",
    origin: "synthetic",
    output: { kind: "inline", text: "" },
    exitCode: 1,
    captureLevel: "host-received",
    completeness: "complete",
    isError: true,
    expect: { rendered: false, unchangedOutput: true },
    note: "A redirect captures nothing; the empty delivered text stays empty and the failure is not hidden.",
  },
  {
    id: "compound-cd-and-run",
    command: "cd src && npx vitest run",
    origin: "synthetic",
    output: {
      kind: "inline",
      text: [" RUN  v5.1.2 /workspace/cd", " Tests  1 failed (1)"].join("\n"),
    },
    exitCode: 1,
    captureLevel: "host-received",
    completeness: "complete",
    isError: true,
    expect: { rendered: false, unchangedOutput: true },
    note: "A conditional list is opaque.",
  },
  {
    id: "background-and-wait",
    command: "npx vitest run & wait",
    origin: "synthetic",
    output: { kind: "inline", text: [" RUN  v5.1.2 /workspace/bg", " Tests  2 passed (2)"].join("\n") },
    exitCode: 0,
    captureLevel: "host-received",
    completeness: "complete",
    isError: false,
    expect: { rendered: false, unchangedOutput: true },
    note: "Background execution is opaque; interleaving is not a contract.",
  },
  {
    id: "pipeline-with-pipefail",
    command: "set -o pipefail; npx vitest run | tee out.log",
    origin: "synthetic",
    output: { kind: "inline", text: [" RUN  v5.1.2 /workspace/pipefail", " Tests  1 failed (1)"].join("\n") },
    exitCode: 1,
    captureLevel: "host-received",
    completeness: "complete",
    isError: true,
    expect: { rendered: false, unchangedOutput: true },
    note: "A pipeline with pipefail stays opaque and keeps its reported status.",
  },
  {
    id: "unknown-format-cargo",
    command: "cargo test",
    origin: "synthetic",
    output: {
      kind: "inline",
      text: ["running 3 tests", "test session::rejects_expired ... FAILED", "test result: FAILED. 2 passed; 1 failed"].join("\n"),
    },
    exitCode: 101,
    captureLevel: "host-received",
    completeness: "complete",
    isError: true,
    expect: { rendered: false, unchangedOutput: true },
    note: "An unsupported runner falls back; no adapter guesses the format.",
  },
  {
    id: "unknown-format-script",
    command: "./scripts/report.sh",
    origin: "synthetic",
    output: { kind: "inline", text: ["report: 2 stale sessions", "report: 0 errors"].join("\n") },
    exitCode: 0,
    captureLevel: "host-received",
    completeness: "complete",
    isError: false,
    expect: { rendered: false, unchangedOutput: true },
    note: "An unknown script output stays untouched.",
  },

  // ---- large opaque output past the display limit ----------------------------------------
  {
    id: "seq-3000-display-cut",
    command: "seq 1 3000",
    origin: "synthetic",
    output: { kind: "capture", file: "seq-3000.txt" },
    exitCode: 0,
    captureLevel: "host-received",
    completeness: "complete",
    isError: false,
    expect: { rendered: false, recallReference: true, lastLineRecoverable: true },
    note: "Three thousand lines: the display shows the first 2000, and recall must return the exact tail.",
  },
];

/** Resolves the saved text of one case: capture file, committed fixture, or inline. */
export function loadCaseText(replayCase: ReplayCase): string {
  switch (replayCase.output.kind) {
    case "inline":
      return replayCase.output.text;
    case "capture":
      return readFileSync(join(CAPTURES_DIR, replayCase.output.file), "utf8");
    case "fixture":
      return readFileSync(join(REPO_ROOT, replayCase.output.file), "utf8");
  }
}

export interface ResolvedCase {
  readonly case: ReplayCase;
  readonly text: string;
  readonly visibleText: string;
  readonly truncation?: DisplayCut["truncation"];
}

/** Cases whose captured text is longer than the display limit get a derived display cut. */
export function resolveCase(replayCase: ReplayCase): ResolvedCase {
  const text = loadCaseText(replayCase);
  const lines = text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
  if (replayCase.visibleText !== undefined) {
    return { case: replayCase, text, visibleText: replayCase.visibleText };
  }
  if (lines > DISPLAY_MAX_LINES && replayCase.expect.recallReference === true) {
    const cut = displayCut(text);
    return { case: replayCase, text, visibleText: cut.visibleText, truncation: cut.truncation };
  }
  return { case: replayCase, text, visibleText: text };
}

export function resolvedCases(): ResolvedCase[] {
  return REPLAY_CASES.map(resolveCase);
}

/** The omitted counts the display cut implies for one resolved case, when it has one. */
export function expectedOmission(resolved: ResolvedCase): DisplayCut["omitted"] | undefined {
  if (resolved.truncation === undefined) {
    return undefined;
  }
  const truncation = resolved.truncation;
  return {
    lines: truncation.totalLines - truncation.outputLines,
    bytes: truncation.totalBytes - truncation.outputBytes,
    totalLines: truncation.totalLines,
    totalBytes: truncation.totalBytes,
  };
}

/**
 * The expectation actually checked: a display-truncated case gets its omitted counts derived
 * from the truncation payload the host reported, so no hand-written byte count can rot.
 */
export function effectiveExpectation(resolved: ResolvedCase): ReplayCase["expect"] {
  const omission = expectedOmission(resolved);
  return omission === undefined ? resolved.case.expect : { ...resolved.case.expect, displayOmitted: omission };
}
