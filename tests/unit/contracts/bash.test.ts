import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  BASH_ANNOTATION_DEADLINE_MS,
  BASH_ANNOTATION_MAX_BYTES,
  BASH_ANNOTATION_MAX_LINES,
  BASH_PATH_SEARCH_ALTERNATIVE,
  BASH_PATH_SEARCH_COMMANDS,
  BASH_RANGED_READ_ALTERNATIVE,
  BASH_RANGED_READ_COMMAND,
  BASH_READ_ALTERNATIVE,
  BASH_READ_COMMAND,
  BASH_SEARCH_ALTERNATIVE,
  BASH_SEARCH_COMMANDS,
  bashDefinitionLine,
  bashGraphSkippedLine,
} from "../../../contracts/tools.ts";
import { MAX_ANNOTATION_LINE_CHARS, MAX_ANNOTATION_LINES } from "../../../lib/intelligence/augmentation/index.ts";

/**
 * TOOL_CONTRACTS.md §2 `bash`: the annotation a literal search or read earns (T10, S2/S10), its
 * bounds and its refusals. The wording is the contract — every alternative names the tool that does
 * the job with structure, and a graph that cannot answer says so instead of inventing a range.
 */

describe("bash annotation: bounds", () => {
  test("one block, bounded in lines and bytes, below the generic annotation bounds", () => {
    assert.ok(BASH_ANNOTATION_MAX_LINES >= 1);
    assert.ok(BASH_ANNOTATION_MAX_LINES <= MAX_ANNOTATION_LINES, "a bash block never outgrows an annotation");
    assert.ok(BASH_ANNOTATION_MAX_BYTES > 0);
    // Three lines of the published per-line bound plus the delimiters is the arithmetic ceiling.
    assert.ok(BASH_ANNOTATION_MAX_BYTES <= BASH_ANNOTATION_MAX_LINES * MAX_ANNOTATION_LINE_CHARS + 128);
  });

  test("the one graph query is bounded by a short deadline", () => {
    assert.ok(BASH_ANNOTATION_DEADLINE_MS > 0);
    assert.ok(BASH_ANNOTATION_DEADLINE_MS < 30_000, "well under the default explore deadline");
  });
});

describe("bash annotation: the tools it names", () => {
  test("every literal job names the tool that answers it", () => {
    assert.match(BASH_SEARCH_ALTERNATIVE, /`grep`/);
    assert.doesNotMatch(BASH_SEARCH_ALTERNATIVE, /`explore`/, "optional explore is never advertised");
    assert.match(BASH_PATH_SEARCH_ALTERNATIVE, /`find`/);
    assert.doesNotMatch(BASH_PATH_SEARCH_ALTERNATIVE, /`explore`/, "optional explore is never advertised");
    for (const line of [
      BASH_SEARCH_ALTERNATIVE,
      BASH_PATH_SEARCH_ALTERNATIVE,
      BASH_READ_ALTERNATIVE,
      BASH_RANGED_READ_ALTERNATIVE,
    ]) {
      for (const optional of ["explore", "recall", "codemode"]) {
        assert.equal(line.includes("`" + optional + "`"), false, `optional ${optional} never named: ${line}`);
      }
    }
    assert.match(BASH_READ_ALTERNATIVE, /`read`/);
    assert.match(BASH_READ_ALTERNATIVE, /`symbol`/);
    assert.match(BASH_RANGED_READ_ALTERNATIVE, /`read`/);
    for (const line of [
      BASH_SEARCH_ALTERNATIVE,
      BASH_PATH_SEARCH_ALTERNATIVE,
      BASH_READ_ALTERNATIVE,
      BASH_RANGED_READ_ALTERNATIVE,
    ]) {
      assert.ok(line.length < MAX_ANNOTATION_LINE_CHARS, "one claim fits one bounded line");
    }
  });

  test("the recognized commands are the literal ones, and `sed` is a range read only", () => {
    assert.deepEqual([...BASH_SEARCH_COMMANDS], ["grep", "rg"]);
    assert.deepEqual([...BASH_PATH_SEARCH_COMMANDS], ["find", "fd"]);
    assert.equal(BASH_READ_COMMAND, "cat");
    assert.equal(BASH_RANGED_READ_COMMAND, "sed");
  });
});

describe("bash annotation: a graph that cannot answer", () => {
  test("states the provider state and that no range was guessed, naming no optional tool", () => {
    const line = bashGraphSkippedLine("is not-initialized: no index for this workspace");
    assert.doesNotMatch(line, /`explore`/, "optional explore is never advertised");
    assert.match(line, /no range was guessed/);
    assert.match(line, /not-initialized/);
    assert.ok(line.length < MAX_ANNOTATION_LINE_CHARS);
  });

  test("a verified definition is one line with its range and its symbol", () => {
    const line = bashDefinitionLine({ relativePath: "src/session.ts", startLine: 10, endLine: 12, symbol: "refreshSession" });
    assert.equal(line, "Definition (structural graph): src/session.ts:10-12 (refreshSession)");
    assert.equal(
      bashDefinitionLine({ relativePath: "src/session.ts", startLine: 10, endLine: 12 }),
      "Definition (structural graph): src/session.ts:10-12",
    );
  });
});
