import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import {
  EDIT_BATCH_MAX_BYTES,
  EDIT_BATCH_MAX_FILES,
  EDIT_PROMPT_GUIDELINES,
  EDIT_PROMPT_SNIPPET,
  editBatchPartialNotice,
  editBatchTooManyMessage,
} from "../../../lib/pi/tools/edit.ts";

/**
 * The published `edit` surface (T9, S2, S10): the prompt metadata the host does not inherit, the
 * two bounds the description states, the non-atomic contract and the concurrency mechanism. The
 * risk this pins is a changed bound or a reworded snippet leaving the contract describing a tool
 * that is no longer shipped — and, for this tool, a contract that reads as atomic, or as safe after
 * a failed write, when it is neither.
 */

const CONTRACT = readFileSync(new URL("../../../contracts/TOOL_CONTRACTS.md", import.meta.url), "utf8");

/** The `### edit` section, so an assertion cannot be satisfied by another tool's text. */
function editSection(): string {
  const start = CONTRACT.indexOf("### edit\n");
  const end = CONTRACT.indexOf("### The loadout seam");
  assert.ok(start !== -1 && end > start, "the contract carries the edit section");
  return CONTRACT.slice(start, end);
}

/** Claims an earlier round wrote, each of which the code or the host refuses to keep. */
const WITHDRAWN = [
  "the description and the prompt text are spread from its definition",
  "does not change whether a turn is spent",
  "never reached a handler",
  "wrote nothing",
  "a failed file was not written",
  "not edited:",
  "files changed and",
  "the one case this rule is stricter than the host",
  "1 948 bytes",
];

describe("edit contract", () => {
  test("the prompt metadata names edit and keeps the host's own two rules", () => {
    assert.match(EDIT_PROMPT_SNIPPET.toLowerCase(), /\bedit\b/);
    assert.ok(EDIT_PROMPT_GUIDELINES.length > 0 && EDIT_PROMPT_GUIDELINES.length <= 2, "at most two short bullets");
    for (const guideline of EDIT_PROMPT_GUIDELINES) {
      assert.match(guideline.toLowerCase(), /\bedit\b/, guideline);
    }
  });

  test("the description is the host's own and the capabilities ride in prompt metadata", () => {
    const section = editSection();
    assert.match(section, /the host's own description with appended sentences advertising `replace_all`/);
    assert.match(section, /`range` with `newText` for 1-based inclusive lines/);
    assert.equal(section.includes("Also edits several files in one call"), false, "the description sentence is gone");
    assert.match(EDIT_PROMPT_SNIPPET, /`files`/);
    assert.match(EDIT_PROMPT_GUIDELINES.join("\n"), /not atomic/);
  });

  test("the compact item schema moves validation into the handler and names its refusals", () => {
    const section = editSection();
    assert.match(section, /`files` is a compact array of `{}` items with `minItems: 1`/);
    for (const message of [
      'edit: "files" item 2 must be an object with a string "path".',
      'edit: "files" item 2 must carry a non-empty "edits" array.',
      'edit: "files" item 2 edit 1 must be an object with string "oldText" and "newText".',
    ]) {
      assert.ok(section.includes(message), `the contract quotes the refusal: ${message}`);
    }
  });

  test("both bounds are named once and stated the same way everywhere", () => {
    assert.match(editBatchTooManyMessage(), new RegExp(`at most ${String(EDIT_BATCH_MAX_FILES)} files`));
    // T38: the footer counts what is known and never claims a file reported as failed was untouched.
    assert.match(editBatchPartialNotice(1, 1), /1 of 2 files reported edited and 1 refused or failed/);
    assert.equal(/did not/.test(editBatchPartialNotice(1, 1)), false, "a failed file may still have changed");
    const section = editSection();
    assert.ok(section.includes(String(EDIT_BATCH_MAX_FILES)), "the contract states the file bound");
    assert.ok(section.includes(String(EDIT_BATCH_MAX_BYTES)), "the contract states the byte budget");
  });

  test("the contract states the form rule as a runtime refusal and that the batch is not atomic", () => {
    const section = editSection();
    // T34/L46: the input schema composes nothing at its root, so no root rule may be claimed here.
    assert.equal(
      section.includes("states the form rule as the JSON Schema rule it is"),
      false,
      "the form rule is the handler's: a root composition keyword is what the providers refuse",
    );
    assert.match(section, /exclusive in the handler/);
    assert.match(section, /refused by name/);
    assert.ok(section.includes("minItems: 1"), "an empty batch is still a schema violation");
    // The missing-`path` text is this handler's, not the host's, and the contract says so.
    assert.match(section, /this tool's own text rather than the host's missing-`path` message/);
    // The `Type.Unsafe` construction is stated once, in the `read` section, for both tools.
    assert.match(section, /wrapped in `Type.Unsafe`|reason the `read` section gives/);
    assert.match(section, /\*\*Not atomic\.\*\*/);
    assert.ok(section.includes("`isError: true`"), "a partial batch is reported as a failed call");
  });

  test("the outcome wording counts what is known and the footer never claims an unchanged file", () => {
    const section = editSection();
    // T38: a real write failure left changed bytes behind an error status, so both the entry line
    // and the footer are worded by what the result knows.
    assert.match(section, /refused or failed: <message>/);
    assert.match(section, /X of N files reported edited and Y refused or failed/);
    assert.match(section, /cannot tell a refusal from a write that failed part-way/);
    assert.match(section, /may still have changed bytes if its failure happened during the host's write/);
  });

  test("the write promise is scoped to refusals and names the hash test and its refusals", () => {
    const section = editSection();
    assert.match(section, /happen before the host's `writeFile`/);
    assert.match(section, /before and after ten such refusals/);
    assert.match(section, /not made atomic by this package/);
    assert.match(section, /left three bytes behind while the call reported an error/);
    // The contract may not widen the hash test to "each refusal" again.
    assert.equal(/hashes .* before and after each refusal/.test(section), false, "the test covers ten refusals");
  });

  test("the invalidation rule states the session mark and the content it does not compare", () => {
    const section = editSection();
    assert.match(section, /one pending invalidation for the session, not a per-path ledger/);
    assert.match(section, /a path reported `edited` is taken as a change even when two such entries restore the original bytes/);
    assert.match(section, /does not read or compare the file/);
  });

  test("the fuzzy match is guidance, not a condition the tool enforces", () => {
    const section = editSection();
    assert.match(section, /also accepts a unique fuzzy match/);
    assert.match(section, /guidance and not a condition the tool enforces/);
  });

  test("the contract names the concurrency mechanism and the nesting it refuses", () => {
    const section = editSection();
    assert.ok(section.includes("`withFileMutationQueue`"), "the per-file queue is named");
    assert.match(section, /does not wrap the host's execution in a second/);
    assert.match(section, /did not settle in a 2 000 ms probe/);
  });

  test("the sentences an earlier round could not back are gone", () => {
    const section = editSection();
    for (const withdrawn of WITHDRAWN) {
      assert.equal(section.includes(withdrawn), false, `the contract withdrew: ${withdrawn}`);
    }
    assert.equal(/Of the 1 172-byte delta/.test(section), false, "the byte breakdown was deleted");
  });

  test("the section says it is documentation and claims no backing it does not check", () => {
    const section = editSection();
    assert.match(section, /documentation, not guarantees/);
    assert.equal(/<!-- pinned by /.test(section), false, "no comment claims a backing test the repository does not check");
  });

  test("the range form's refusals and semantics are quoted in the contract", () => {
    const section = editSection();
    for (const message of [
      'edit: "range" and "edits" are mutually exclusive; pass "range", "path" and "newText" alone for a range edit.',
      'edit: "range" and "files" are mutually exclusive; pass "range", "path" and "newText" alone for a range edit.',
      'edit: "range" and "replace_all" are mutually exclusive; pass "range", "path" and "newText" alone for a range edit.',
      'edit: "range" requires a non-empty "path".',
      'edit: "range" requires a string "newText" (use "" to delete the selected lines).',
      'edit: "newText" contains an unpaired surrogate and is not well-formed UTF-16; pass valid text instead.',
      'edit: unknown field "oldText" beside "range"; pass only "path", "range" and "newText".',
      'edit: "range" must be an object with integer "startLine" and "endLine".',
      'edit: "range" startLine and endLine must be integers >= 1 with startLine <= endLine.',
      "edit: range file is not valid UTF-8 in <path>; nothing was changed.",
      "edit: range <start>-<end> is out of range for <path> (<n> line(s)); use `read` to re-read the file and retry within 1..<n>; nothing was changed.",
      "edit: range file changed after it was read in <path>; use `read` to re-read the file and retry fresh; nothing was changed.",
      "edit: range produced no change in <path>; check that newText differs from the selected lines; nothing was changed.",
      "Successfully edited lines <start>-<end> in <path>.",
    ]) {
      assert.ok(section.includes(message), `the contract quotes the range text: ${message}`);
    }
    assert.match(section, /four forms are exclusive in the handler/);
    assert.equal(section.includes("The two forms are exclusive"), false, "the contract no longer claims two forms");
    assert.equal(section.includes("The three forms are exclusive"), false, "the contract no longer claims three forms");
    assert.match(section, /bypass the host's `prepareArguments` legacy rewrite/);
    assert.match(section, /empty deletes the selected lines and their terminators/);
    assert.match(section, /final unterminated line gains none/);
    assert.match(section, /`details` `\{range:\{startLine,endLine\}, replacedLines\}`/);
  });

  test("the symbol form's refusals and semantics are quoted in the contract", () => {
    const section = editSection();
    for (const message of [
      'edit: "symbol" and "range" are mutually exclusive; pass "symbol", "path" and "newText" alone for a symbol edit.',
      'edit: "symbol" requires a non-empty "path".',
      'edit: "symbol" requires a string "newText" (use "" to delete the symbol\'s lines).',
      'edit: "symbol" requires a non-empty string "symbol".',
      'edit: unknown field "oldText" beside "symbol"; pass only "path", "symbol" and "newText".',
      'edit: symbol "x" cannot be resolved from <path>: no structural provider is composed; use `read` with offset/limit or `search` for the identifier',
      'edit: symbol "x" was not found in <path>; use `read` with offset/limit or `search` for the identifier',
      "primary definitions (lines <ranges>); pass \"range\" with explicit lines instead; nothing was changed.",
      'Successfully edited symbol "<name>" lines <start>-<end> in <path>.',
    ]) {
      assert.ok(section.includes(message), `the contract quotes the symbol text: ${message}`);
    }
    assert.match(section, /resolveSymbolRange/);
    assert.match(section, /inside\*\* the per-file mutation queue/);
    assert.match(section, /`details` `\{symbol, relativePath, range:\{startLine,endLine\}, replacedLines\}`/);
    assert.match(section, /`symbol` is an optional non-empty string/);
    assert.match(section, /\{ path: string; symbol: string; newText: string \}/);
  });

  test("error quotes containing backticked tool names are one double-backtick code span", () => {
    // A single-backtick span around a quote that itself contains `read`/`search` renders split
    // and strips the literal tool markers; the double-backtick span keeps one code span.
    for (const line of CONTRACT.split("\n")) {
      for (const match of line.matchAll(/``[^`]*`(read|search)`[^`]*``/g)) {
        assert.ok(match[0].startsWith("``") && match[0].endsWith("``"), `double-backtick span: ${match[0]}`);
      }
    }
    for (const message of [
      'edit: range <start>-<end> is out of range for <path> (<n> line(s)); use `read` to re-read the file and retry within 1..<n>; nothing was changed.',
      'edit: range file changed after it was read in <path>; use `read` to re-read the file and retry fresh; nothing was changed.',
      'edit: symbol "x" cannot be resolved from <path>: no structural provider is composed; use `read` with offset/limit or `search` for the identifier',
      'edit: symbol "x" was not found in <path>; use `read` with offset/limit or `search` for the identifier',
      'read: symbol "x" was not found in <path>; use `read` with offset/limit or `search` for the identifier',
      'read: symbol "x" cannot be resolved from <path>: the structural provider <status>[: <detail>]; use `read` with offset/limit or `search` for the identifier',
      'read: symbol "x" cannot be resolved from <path>: no structural provider is composed; use `read` with offset/limit or `search` for the identifier',
      'read: symbol "x" cannot be resolved from <path>: <denial reason>; use `read` with offset/limit or `search` for the identifier',
    ]) {
      assert.ok(CONTRACT.includes("``" + message + "``"), `one double-backtick span quotes: ${message}`);
    }
  });

  test("the inventory row names edit's additive batch, and write stays preserved", () => {
    const row = CONTRACT.split("\n").find((line) => line.startsWith("| edit |"));
    assert.ok(row !== undefined, "the tool inventory carries an edit row");
    assert.match(row, /replacement/);
    assert.match(row, /`files`/);
    const write = CONTRACT.split("\n").find((line) => line.startsWith("| write |"));
    assert.ok(write !== undefined, "write keeps its own row");
    assert.match(write, /preserve native/);
  });
});
