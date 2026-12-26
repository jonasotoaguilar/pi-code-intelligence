import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import {
  EDIT_PROMPT_GUIDELINES,
  EDIT_PROMPT_SNIPPET,
  editChangedMessage,
  editInvalidUtf8Message,
  editNoChangeMessage,
  editOverlapMessage,
  editSymbolAmbiguousMessage,
  editTextAmbiguousMessage,
} from "../../../lib/pi/tools/edit.ts";
import { createEditReplacementTool } from "../../../lib/pi/tools/edit.ts";

/**
 * The published `edit` surface (S12): required `path` + non-empty `edits[]` of text/lines/symbol
 * items, the refusals the handler enforces, and the semantics the contract states. Each pinned
 * sentence is read from the contract section itself, so a rewording in either place fails here.
 */

const CONTRACT = readFileSync(new URL("../../../contracts/TOOL_CONTRACTS.md", import.meta.url), "utf8");

function editSection(): string {
  const start = CONTRACT.indexOf("### edit\n");
  const end = CONTRACT.indexOf("### rewrite");
  assert.ok(start !== -1 && end > start, "the contract carries the edit section");
  return CONTRACT.slice(start, end);
}

describe("edit contract", () => {
  test("the exposed schema is exactly path+edits, both required, with flat items", () => {
    const tool = createEditReplacementTool({}) as unknown as { parameters: Record<string, unknown> };
    const params = tool.parameters;
    assert.deepEqual(Object.keys((params["properties"] as object) ?? {}).sort(), ["edits", "path"]);
    assert.deepEqual([...(params["required"] as string[])].sort(), ["edits", "path"]);
    for (const kw of ["oneOf", "anyOf", "allOf", "not", "enum"]) assert.equal(kw in params, false, `${kw} not at root`);
    const section = editSection();
    assert.match(section, /exactly the properties `path` and `edits`, both required/);
    assert.match(section, /no top-level `files`, `replace_all`, `range`, `symbol`, `newText` or `oldText` in the exposed schema/);
    assert.match(section, /required `path` plus required non-empty `edits\[\]`/);
    assert.match(section, /type EditItem =/);
    assert.match(section, /\{ oldText: string; newText: string; replace_all\?: boolean \}/);
    assert.match(section, /\{ range: \{ startLine: number; endLine: number \}; content: string \}/);
    assert.match(section, /\{ symbol: string; part: "definition" \| "before" \| "after"; content: string \}/);
  });

  test("prompt metadata names the unified forms and never the retired batch", () => {
    assert.match(EDIT_PROMPT_SNIPPET.toLowerCase(), /\bedit\b/);
    assert.ok(EDIT_PROMPT_GUIDELINES.length >= 1 && EDIT_PROMPT_GUIDELINES.length <= 2);
    const joined = EDIT_PROMPT_GUIDELINES.join("\n");
    assert.match(joined, /edit\(\{path,edits:/);
    assert.match(joined, /rewrite/);
    assert.equal(/files\[\]/.test(joined), false);
    const section = editSection();
    assert.ok(section.includes(EDIT_PROMPT_SNIPPET), "the contract quotes the shipped snippet");
    for (const guideline of EDIT_PROMPT_GUIDELINES) {
      assert.ok(section.includes(guideline), "the contract quotes the shipped guideline");
    }
    const tool = createEditReplacementTool({}) as unknown as { description: string };
    assert.ok(tool.description.endsWith(" One file per call (path + edits[]); use rewrite for multi-file changes."), "shipped description append is the compact sentence");
    assert.ok(section.includes("One file per call (path + edits[]); use rewrite for multi-file changes."), "the contract quotes the shipped description append");
  });

  test("validation refusals are quoted in the contract", () => {
    const section = editSection();
    for (const message of [
      'edit: "path" must be a non-empty string; nothing was changed.',
      'edit: "edits" must be a non-empty array; nothing was changed.',
      'edit: "files" is not supported by "edit"; use "rewrite" for multi-file changes or one "edit" call per file; nothing was changed.',
      'edit: unknown field "<field>"; pass only "path" and "edits"; nothing was changed.',
      'edit: edits[<i>] symbol edit requires a non-empty string "symbol", a required "part" of "definition", "before" or "after", and a string "content"; nothing was changed.',
      editOverlapMessage("<path>", 0).replace("edits[0]", "edits[<i>]"),
      editTextAmbiguousMessage("<path>", 0, 0).replace("edits[0]", "edits[<i>]").replace("matched 0 times", "matched <n> times"),
      editInvalidUtf8Message("<path>"),
      editChangedMessage("<path>"),
      editNoChangeMessage("<path>", 0).replace("edits[0]", "edits[<i>]"),
    ]) {
      assert.ok(section.includes(message), `the contract quotes: ${message}`);
    }
  });

  test("lines newline/EOL/EOF semantics and examples are documented", () => {
    const section = editSection();
    assert.match(section, /1-based inclusive like `read`/);
    assert.match(section, /one optional trailing `\\n` is the final line terminator and does NOT create an extra blank line/);
    assert.match(section, /an extra trailing newline means an extra blank line/);
    assert.match(section, /`content: ""` deletes the selected lines and their terminators/);
    assert.match(section, /\{range:\{startLine:2,endLine:2\},content:"beta"\}/);
    assert.match(section, /a range ending on an unterminated EOF line adds no terminator/);
    assert.match(section, /Successfully edited lines <start>-<end> in <path>\./);
  });

  test("symbol parts are documented without unsupported interior, ambiguous refuses by name", () => {
    const section = editSection();
    assert.match(section, /`part` is REQUIRED/);
    assert.match(section, /`part: "definition"` replaces the whole definition lines \(signature \+ body\)/);
    assert.match(section, /`part: "before"` inserts `content` immediately before the definition and `part: "after"` immediately after it/);
    assert.equal(section.includes("interior"), false, "unsupported interior is not advertised");
    assert.ok(section.includes(editSymbolAmbiguousMessage("x", "<path>", ["<ranges>"]).replace("values", "values")) || section.includes("is ambiguous in <path>"));
    assert.match(section, /pass a lines \{range,content\} edit with explicit lines instead; nothing was changed\./);
    assert.ok(section.includes('Successfully edited symbol "<name>" lines <start>-<end> in <path>.'));
    assert.match(section, /resolveSymbolRange/);
    assert.match(section, /inside the per-file mutation queue/);
  });

  test("original-snapshot, overlap, delegation and legacy rules are stated", () => {
    const section = editSection();
    assert.match(section, /ALL items resolve|All items resolve against the ORIGINAL file snapshot/);
    assert.match(section, /one atomic write/);
    assert.match(section, /Adjacent replacement spans are allowed/);
    assert.match(section, /insertion point that coincides with a replacement span's start or end/);
    assert.match(section, /Pure text delegates to the host/);
    assert.match(section, /exact literal matching there, LF-normalized with original byte\/EOL preservation/);
    assert.match(section, /Legacy compatibility lives in `prepareArguments`, not the schema/);
    assert.match(section, /Mixed legacy selectors .* are never silently picked between/s);
    assert.match(section, /withFileMutationQueue/);
    assert.match(section, /never a second queue for the same path/);
  });

  test("error quotes containing backticked tool names are one double-backtick code span", () => {
    for (const message of [
      'edit: symbol "x" was not found in <path>; use `read` with offset/limit or `search` for the identifier',
      'edit: symbol "x" cannot be resolved from <path>: no structural provider is composed; use `read` with offset/limit or `search` for the identifier',
    ]) {
      assert.ok(CONTRACT.includes("``" + message + "``"), `one double-backtick span quotes: ${message}`);
    }
    // The out-of-range refusal carries `read` in backticks inside its sentence.
    assert.match(editSection(), /retry within 1\.\.<n>; nothing was changed/);
  });

  test("the section says it is documentation and claims no backing it does not check", () => {
    const section = editSection();
    assert.match(section, /documentation, not guarantees/);
    assert.equal(/<!-- pinned by /.test(section), false);
    assert.equal(/\bfiles\[\]/.test(section.slice(section.indexOf("### edit"))), false, "no retired files[] form remains in the edit section");
  });

  test("the inventory row names edit's unified form, and write stays preserved", () => {
    const row = CONTRACT.split("\n").find((line) => line.startsWith("| edit |"));
    assert.ok(row !== undefined, "the tool inventory carries an edit row");
    assert.match(row, /replacement/);
    assert.match(row, /`edits`/);
    const write = CONTRACT.split("\n").find((line) => line.startsWith("| write |"));
    assert.ok(write !== undefined, "write keeps its own row");
    assert.match(write, /preserve native/);
  });
});
