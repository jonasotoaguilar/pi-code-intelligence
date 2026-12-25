import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import {
  READ_BATCH_MAX_BYTES,
  READ_BATCH_MAX_ITEMS,
  READ_PATH_REQUIRED_MESSAGE,
  READ_PROMPT_GUIDELINES,
  READ_PROMPT_SNIPPET,
  readBatchBudgetNotice,
  readBatchFieldMessage,
  readBatchTooManyMessage,
} from "../../../lib/pi/tools/read.ts";

/**
 * The published `read` surface (T8, S9, S11): the prompt metadata the host does not inherit, the
 * batch bound the description states, and the contract document that has to agree with both.
 *
 * T38 reduced the section's absolute sentences to three kinds: ones that name the test backing them
 * in an HTML comment, ones scoped to what the code does, and ones deleted. The tests below hold the
 * reduced text to that shape: the claims that survive are the ones with evidence, and the sentences
 * an independent verification found false stay deleted.
 */

const CONTRACT = readFileSync(new URL("../../../contracts/TOOL_CONTRACTS.md", import.meta.url), "utf8");

/** The `### read` section, so an assertion cannot be satisfied by another tool's text. */
function readSection(): string {
  const start = CONTRACT.indexOf("### read\n");
  const end = CONTRACT.indexOf("### grep\n");
  assert.ok(start !== -1 && end > start, "the contract carries the read section");
  return CONTRACT.slice(start, end);
}

/** Claims an earlier round wrote, each of which the code or the provider refuses to keep. */
const WITHDRAWN = [
  "the only route that would have sent it",
  "never carried the union, in any sampling mode",
  "does not change whether a turn is spent",
  "never reached a handler",
  "after the host coerced",
  "An item that would cross the bound is not read",
  "rejected before reading",
  "a heading that matches nothing returns the available candidates",
];

describe("read contract", () => {
  test("the prompt metadata names read and keeps the host's own guideline", () => {
    assert.match(READ_PROMPT_SNIPPET.toLowerCase(), /\bread\b/);
    assert.ok(READ_PROMPT_GUIDELINES.length > 0 && READ_PROMPT_GUIDELINES.length <= 2, "at most two short bullets");
    for (const guideline of READ_PROMPT_GUIDELINES) {
      assert.match(guideline.toLowerCase(), /\bread\b/, guideline);
    }
    assert.ok(READ_PROMPT_GUIDELINES.includes("Use read instead of cat or sed."));
  });

  test("the description is the host's own and the additive capabilities ride in prompt metadata", () => {
    const section = readSection();
    assert.match(section, /the host's own description, byte for byte/);
    for (const name of ["section", "key", "symbol", "reads", "outline"]) {
      assert.ok(READ_PROMPT_SNIPPET.includes(name), `the snippet names ${name}: ${READ_PROMPT_SNIPPET}`);
    }
    assert.equal(section.includes("Also reads a Markdown"), false, "the appended description sentence is gone");
  });

  test("the compact item schema moves validation into the handler and names its refusals", () => {
    const section = readSection();
    assert.match(section, /`reads` is optional \(omitted = the native whole-file read\)/);
    assert.match(section, /`minItems: 1`, `maxItems: 10`/);
    for (const message of [
      'read: "reads" item 2 must be an object naming one operation.',
      'read: "reads" item 2: "section" must be a non-empty string.',
      'read: "reads" item 1: "path" is not allowed inside "reads"; one call reads one file — make a separate read call (or Code Mode call) per file.',
      'read: "reads" item 1 is empty; name one operation (offset/limit range, outline:true, symbol, key or section) — omit "reads" entirely to read the whole file.',
    ]) {
      assert.ok(section.includes(message), `the contract quotes the refusal: ${message}`);
    }
  });

  test("the contract quotes the shipped path suffix and both missing-path refusals", () => {
    const section = readSection();
    assert.ok(
      section.includes(
        "Path to the file to read (relative or absolute) The one file this call reads; use `reads` for several operations on it, or omit `reads` for the whole file.",
      ),
      "the contract quotes the shipped path description suffix",
    );
    assert.ok(section.includes(READ_PATH_REQUIRED_MESSAGE), "the contract quotes the empty-call refusal");
    assert.ok(section.includes('Validation failed for tool "read":'), "the contract quotes the host refusal");
    assert.ok(section.includes("{offset:1}"), "the contract names the operation call without path");
    assert.ok(section.includes("read.ts:2163"), "the contract cites the missing-path branch");
  });

  test("the bound is one budget and one item count, stated the same way everywhere", () => {
    assert.match(readBatchBudgetNotice(1, 2), new RegExp(`${String(READ_BATCH_MAX_BYTES)} bytes`));
    assert.match(readBatchTooManyMessage(), new RegExp(`at most ${String(READ_BATCH_MAX_ITEMS)} items`));
    const section = readSection();
    assert.ok(section.includes(String(READ_BATCH_MAX_BYTES)), "the contract states the batch byte budget");
    assert.ok(section.includes(String(READ_BATCH_MAX_ITEMS)), "the contract states the item bound");
  });

  test("the contract states the form rule as a runtime refusal with nothing composed at the root", () => {
    const section = readSection();
    // T34/L46: the input schema composes nothing at its root, so no root rule may be claimed here.
    assert.equal(
      section.includes("states the form rule as the JSON Schema rule it is"),
      false,
      "the form rule is the handler's: a root composition keyword is what the providers refuse",
    );
    assert.equal(
      /carries the host's own `path`, `offset` and `limit` objects by reference/.test(section),
      false,
      "`path` is the host's object plus one sentence on its description",
    );
    assert.match(section, /form rule is the handler's/);
    assert.match(section, /`path` is required, `reads` is optional/);
    assert.ok(section.includes("minItems: 1"), "an empty reads list is still a schema violation");
    // The retained provider citations, which are the backing for "not portable".
    for (const citation of [
      "anthropic-messages.ts:1833",
      "openai-responses-shared.ts:510",
      "google-shared.ts:461-481",
    ]) {
      assert.ok(section.includes(citation), `the contract cites the host source that decides this: ${citation}`);
    }
    assert.match(section, /not portable/);
    // The builder's marker must not reach the payload, and the contract names the construction.
    assert.ok(section.includes("Type.Unsafe"), "the contract states the construction that hides the marker");
  });

  test("the budget paragraph states the outcome the tests assert, and marks what is only observed", () => {
    const section = readSection();
    // T38 round 4: the exact accounting is gone; the outcome and the measured consequence stay.
    assert.equal(/plus two bytes each/.test(section), false, "the threshold arithmetic is not asserted");
    assert.match(section, /An item past the bound is not returned/);
    assert.match(section, /the omitted items are reported `not-read`/);
    assert.match(section, /\[read: the batch budget of 51200 bytes was reached after N of M items; the rest was not returned\./);
    assert.match(section, /does not bound the result's text/);
    assert.match(section, /51 283 bytes/, "the measured single-item size is stated, not implied away");
    // The access order is a real observation with no test behind it, so it is marked as such.
    assert.match(section, /Observed on the real host:/);
  });

  test("the batch-field rule quotes the refusal and the risk it carries", () => {
    const section = readSection();
    assert.ok(section.includes(readBatchFieldMessage("section")), "the contract quotes the refusal it produces");
    for (const field of ["offset", "limit", "section", "key", "symbol"]) {
      assert.ok(section.includes(`\`${field}\``), `the exclusive single-file field is named: ${field}`);
    }
    assert.match(section, /now gets an error instead of a multi-operation call with the field ignored/);
  });

  test("the selector refusals say which side refuses and which formats are read first", () => {
    const section = readSection();
    assert.match(section, /refused by the handler/);
    // T38 round 3: a text or structured format is read before the provider refuses it.
    assert.match(section, /for a text or structured format such as `\.txt` or `\.json` the provider reads the file before refusing it/);
    assert.match(section, /for a recognised foreign path such as an image or a code file it refuses before reading/);
    assert.match(section, /section-not-found:x/);
  });

  test("the symbol refusals are quoted with their plain-read/search next step", () => {
    const section = readSection();
    for (const message of [
      'read: symbol "x" was not found in <path>; use `read` with offset/limit or `search` for the identifier',
      'read: symbol "x" cannot be resolved from <path>: the structural provider <status>[: <detail>]; use `read` with offset/limit or `search` for the identifier',
      'read: symbol "x" cannot be resolved from <path>: no structural provider is composed; use `read` with offset/limit or `search` for the identifier',
      'read: symbol "x" cannot be resolved from <path>: <denial reason>; use `read` with offset/limit or `search` for the identifier',
    ]) {
      assert.ok(section.includes(message), `the contract quotes the symbol refusal: ${message}`);
    }
  });

  test("published read and edit errors preserve literal tool-name backticks", () => {
    const quotes = [...CONTRACT.matchAll(/(?<!`)``(?!`)([^\n]+?)``(?!`)/g)]
      .map((match) => match[1] ?? "");
    const next = "use `read` with offset/limit or `search` for the identifier";
    assert.equal(quotes.filter((q) => q.startsWith('read: symbol "x"') && q.endsWith(next)).length, 4);
    assert.ok(quotes.some((q) => q.startsWith('edit: symbol "x"') && q.endsWith(next)));
    for (const start of [
      "edit: edits[<i>] range <start>-<end> is out of range",
      "edit: file changed after it was read",
    ]) {
      assert.ok(quotes.some((q) =>
        q.startsWith(start) && q.includes("use `read`") && q.endsWith("nothing was changed."),
      ), start);
    }
  });

  test("the sentences an earlier round could not back are gone", () => {
    const section = readSection();
    for (const withdrawn of WITHDRAWN) {
      assert.equal(section.includes(withdrawn), false, `the contract withdrew: ${withdrawn}`);
    }
    // The history and the byte-count breakdown were removed rather than defended.
    assert.equal(/the earlier 2 409/.test(section), false, "schema history is not the contract");
    assert.equal(/Of our 2 075 bytes/.test(section), false, "the byte breakdown was deleted");
  });

  test("the section says it is documentation and names its authority", () => {
    const section = readSection();
    assert.match(section, /documentation, not guarantees/);
    assert.match(section, /the test is right and the sentence is the defect/);
    assert.equal(/<!-- pinned by /.test(section), false, "no comment claims a backing test the repository does not check");
  });

  test("the contract documents the snippet, the guidelines and the selectors it ships", () => {
    const section = readSection();
    assert.ok(section.includes(READ_PROMPT_SNIPPET), "the contract quotes the shipped snippet");
    for (const guideline of READ_PROMPT_GUIDELINES) {
      assert.ok(section.includes(guideline), `the contract quotes: ${guideline}`);
    }
    assert.equal(section.includes("`outline` is not shipped"), false, "the explicit outline shipped");
    assert.equal(section.includes("no `outline` parameter exists"), false, "the narrowing clause is gone");
    assert.ok(section.includes('read({path:"big.ts",reads:[{outline:true}]})'), "the contract shows the outline-first workflow");
    assert.ok(section.includes("offset: 20, limit: 101"), "the contract states the limit-count window example");
    assert.ok(section.includes("100 symbols"), "the contract states the symbol cap");
    assert.ok(section.includes("8192"), "the contract states the listing byte cap");
    assert.ok(section.includes("1 MiB"), "the contract states the source capture cap");
    assert.ok(section.includes("unsupported-language"), "the contract names the unsupported refusal");
    for (const message of [
      'read: top-level "outline" cannot be combined with "reads"; put "outline": true inside a "reads" item (legacy top-level forms are normalized only when "reads" is absent).',
      'read: "reads" item 1: "outline" cannot be combined with "section"; an outline item is a range {offset?,limit?,outline:true} with no selector.',
      'read: "outline" cannot be combined with "<field>"; outline lists a whole file\'s symbols without reading its contents.',
      "read: outline for <path> was refused: the captured bytes are not valid UTF-8.",
      "read: outline for <path> was refused: parser failure (the file does not parse under its registered grammar).",
      "read: outline for <path> was refused: grammar unavailable (grammar-unavailable: the optional parser grammar/backend for this extension could not be loaded); use a plain read with offset/limit or search for the identifier.",
      "Operation aborted",
    ]) {
      assert.ok(section.includes(message), `the contract quotes the outline refusal: ${message}`);
    }
  });
});
