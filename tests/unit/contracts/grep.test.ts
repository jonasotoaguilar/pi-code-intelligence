import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  GREP_ENRICHMENT_DESCRIPTION_SUFFIX,
  GREP_ENRICHMENT_MAX_HITS,
  GREP_ENRICHMENT_SKIPPED_NOTE,
  GREP_TOOL_NAME,
  isIdentifierShapedGrepPattern,
} from "../../../contracts/tools.ts";

/**
 * The published `grep` bound (S3): the model reads one sentence that states when the structural
 * block appears, and the pattern predicate the tool decides on is the same one the sentence
 * describes. Both are asserted here, not inferred from the tool's behaviour.
 */

describe("grep contract", () => {
  test("the replacement keeps the host's name", () => {
    assert.equal(GREP_TOOL_NAME, "grep");
  });

  test("one sentence states the bound and names the alternative", () => {
    const sentence = GREP_ENRICHMENT_DESCRIPTION_SUFFIX.trim();
    assert.equal(sentence.split(".").filter((part) => part.trim().length > 0).length, 1, sentence);
    assert.match(sentence, new RegExp(`at most ${String(GREP_ENRICHMENT_MAX_HITS)} matches`));
    assert.match(sentence, /identifier/);
    assert.match(sentence, /definition, callers and referencing tests/);
    assert.doesNotMatch(sentence, /explore/, "the suffix must not name a tool the session may not declare");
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
