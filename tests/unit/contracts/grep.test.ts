import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import {
  GREP_ENRICHMENT_MAX_CALLERS,
  GREP_ENRICHMENT_MAX_HITS,
  GREP_ENRICHMENT_MAX_TESTS,
  GREP_ENRICHMENT_SKIPPED_NOTE,
  GREP_TOOL_NAME,
  isIdentifierShapedGrepPattern,
} from "../../../contracts/tools.ts";
import { GREP_PROMPT_GUIDELINES, GREP_PROMPT_SNIPPET } from "../../../lib/pi/tools/grep.ts";

const CONTRACT = readFileSync(new URL("../../../contracts/TOOL_CONTRACTS.md", import.meta.url), "utf8");

function grepSection(): string {
  const start = CONTRACT.indexOf("### grep\n");
  const end = CONTRACT.indexOf("### bash\n");
  assert.ok(start !== -1 && end > start, "the contract carries the grep section");
  return CONTRACT.slice(start, end);
}

/**
 * The published `grep` bound (S3): the model reads one sentence that states when the structural
 * block appears, and the pattern predicate the tool decides on is the same one the sentence
 * describes. Both are asserted here, not inferred from the tool's behaviour.
 */

describe("grep contract", () => {
  test("the replacement keeps the host's name", () => {
    assert.equal(GREP_TOOL_NAME, "grep");
  });

  test("the description is the host's own and the bound rides in prompt metadata", () => {
    const section = grepSection();
    assert.match(section, /the host's own description, byte for byte/);
    assert.equal(section.includes("each matched symbol also reports its definition"), false);
    assert.match(section, new RegExp(`at most ${String(GREP_ENRICHMENT_MAX_HITS)} verified matches`));
  });

  test("the enrichment caps stay bounded and the contract quotes them", () => {
    assert.equal(GREP_ENRICHMENT_MAX_HITS, 20);
    assert.equal(GREP_ENRICHMENT_MAX_CALLERS, 2);
    assert.equal(GREP_ENRICHMENT_MAX_TESTS, 1);
    const section = grepSection();
    assert.match(section, /at most 2 callers and at most 1 test reference/);
  });

  test("the prompt snippet and guidelines name grep and the contract quotes them", () => {
    assert.match(GREP_PROMPT_SNIPPET.toLowerCase(), /\bgrep\b/);
    assert.ok(GREP_PROMPT_GUIDELINES.length > 0 && GREP_PROMPT_GUIDELINES.length <= 2);
    for (const guideline of GREP_PROMPT_GUIDELINES) {
      assert.match(guideline.toLowerCase(), /\bgrep\b/, guideline);
    }
    const section = grepSection();
    assert.ok(section.includes(GREP_PROMPT_SNIPPET), "the contract quotes the snippet");
    for (const guideline of GREP_PROMPT_GUIDELINES) {
      assert.ok(section.includes(guideline), `the contract quotes the bullet: ${guideline}`);
    }
  });

  test("only one identifier shape may be enriched", () => {
    assert.equal(isIdentifierShapedGrepPattern("refreshSession"), true);
    assert.equal(isIdentifierShapedGrepPattern("$state"), true);
    assert.equal(isIdentifierShapedGrepPattern("_private2"), true);
    assert.equal(isIdentifierShapedGrepPattern("refresh.*"), false);
    assert.equal(isIdentifierShapedGrepPattern("a b"), false);
    assert.equal(isIdentifierShapedGrepPattern("^refresh"), false);
    assert.equal(isIdentifierShapedGrepPattern(""), false);
  });

  test("the skip line names the alternative tool", () => {
    assert.match(GREP_ENRICHMENT_SKIPPED_NOTE, /explore/);
  });
});
