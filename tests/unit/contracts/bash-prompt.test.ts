import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { BASH_DESCRIPTION_LINE } from "../../../contracts/tools.ts";
import { BASH_PROMPT_GUIDELINES, BASH_PROMPT_SNIPPET } from "../../../lib/pi/tools/bash.ts";

/**
 * The owned `bash` prompt metadata (T18, S12): the line the host's `<tools>` section carried —
 * "Execute bash commands (ls, grep, find, etc.)" — is replaced only by owning the name, and a
 * replacement inherits neither `promptSnippet` nor `promptGuidelines` from the built-in it
 * superseded. So both are declared here, and the contract document has to quote the shipped text
 * verbatim: a reworded snippet that the contract still describes as shipped is a drift the model
 * would read.
 *
 * **The text names no tool** (`odd/tasks/tool-surface.md` L53). Three earlier rounds kept it honest
 * about the session's tool set and each one closed a way it could name an absent tool while opening
 * another, so the rule is now mechanical and pinned here: no tool name appears in anything the model
 * reads from this package about `bash`. The shell commands the guidance replaces are not tools, and
 * plain English verbs are not names.
 */

const CONTRACT = readFileSync(new URL("../../../contracts/TOOL_CONTRACTS.md", import.meta.url), "utf8");

/** The `### bash` section, so an assertion cannot be satisfied by another tool's text. */
function bashSection(): string {
  const start = CONTRACT.indexOf("### bash\n");
  const end = CONTRACT.indexOf("### edit\n");
  assert.ok(start !== -1 && end > start, "the contract carries the bash section");
  return CONTRACT.slice(start, end);
}

/** Tool names that may not appear in any shipped `bash` text, as a whole word, in any case. */
const FORBIDDEN = ["read", "grep", "edit", "find", "ls", "write", "explore", "recall"] as const;

function namedTools(text: string): string[] {
  const found: string[] = FORBIDDEN.filter((word) => new RegExp(`\\b${word}\\b`, "i").test(text));
  if (/\bsearch\s+tool\b/i.test(text)) found.push("search tool");
  return found;
}

describe("bash prompt metadata: the snippet is ours and names bash", () => {
  test("one short line that says what bash is for", () => {
    assert.notEqual(BASH_PROMPT_SNIPPET.trim(), "", "a missing promptSnippet removes the tool from the prompt");
    assert.match(BASH_PROMPT_SNIPPET, /\bbash\b/, "the snippet names the tool it belongs to");
    assert.ok(
      Buffer.byteLength(BASH_PROMPT_SNIPPET, "utf8") < 80,
      `the snippet is one short line, not a second description: ${String(BASH_PROMPT_SNIPPET.length)} chars`,
    );
    assert.equal(BASH_PROMPT_SNIPPET.includes("\n"), false, "the <tools> section has one line per tool");
  });
});

describe("bash prompt metadata: guidelines name bash and nothing else", () => {
  test("at most two short bullets, each naming bash", () => {
    assert.ok(BASH_PROMPT_GUIDELINES.length > 0, "the declaration carries guidelines");
    assert.ok(BASH_PROMPT_GUIDELINES.length <= 2, "at most two short bullets per tool");
    for (const guideline of BASH_PROMPT_GUIDELINES) {
      assert.match(guideline, /\bbash\b/, `the bullet names the tool: ${guideline}`);
    }
    // The host's own PI_* rule is restated, not dropped, and it names the tool like every other.
    const host = BASH_PROMPT_GUIDELINES.find((guideline) => guideline.includes("PI_*"));
    assert.ok(host !== undefined, "the host's own PI_* guideline is restated");
    assert.match(host, /\bbash\b/, host);
  });

  test("the guidance points at a class of tool and at the shell commands it replaces", () => {
    const all = [BASH_PROMPT_SNIPPET, ...BASH_PROMPT_GUIDELINES, BASH_DESCRIPTION_LINE].join("\n");
    assert.match(
      all,
      /dedicated file tools this session declares/,
      "the replacement is a capability class, not a name",
    );
    for (const command of ["cat", "sed", "rg"]) {
      assert.match(all, new RegExp(`\\b${command}\\b`), `the anti-pattern command ${command} is named`);
    }
    assert.match(all, /viewing/, "plain English describes the job the shell command is used for");
    assert.match(all, /searching/, "and the job is not a tool name");
  });
});

describe("no shipped bash text names a tool", () => {
  test("the snippet, every guideline and the description sentence are clean", () => {
    const texts: Array<[string, string]> = [
      ["the snippet", BASH_PROMPT_SNIPPET],
      ...[...BASH_PROMPT_GUIDELINES].map(
        (guideline, index) => [`guideline ${String(index + 1)}`, guideline] as [string, string],
      ),
      ["the description sentence", BASH_DESCRIPTION_LINE],
    ];
    for (const [label, text] of texts) {
      assert.deepEqual(namedTools(text), [], `${label} names no tool: ${text}`);
    }
  });

  test("the checker can fail: the host's own snippet and the retired wording are both caught", () => {
    // Sensitivity, so a clean result means the rule was applied and not skipped.
    assert.deepEqual(namedTools("Execute bash commands (ls, grep, find, etc.)"), ["grep", "find", "ls"]);
    assert.deepEqual(namedTools("Run shell commands with bash; read, grep and edit handle files instead"), [
      "read",
      "grep",
      "edit",
    ]);
    assert.deepEqual(namedTools("prefer the declared search tool"), ["search tool"]);
    assert.deepEqual(namedTools("Use bash for reading, searching and changing files"), [], "verbs are allowed");
  });
});

describe("the contract quotes the shipped bash text", () => {
  test("the snippet and every guideline appear verbatim in the bash section", () => {
    const section = bashSection();
    assert.ok(section.includes(BASH_PROMPT_SNIPPET), `the contract quotes the snippet: ${BASH_PROMPT_SNIPPET}`);
    for (const guideline of BASH_PROMPT_GUIDELINES) {
      assert.ok(section.includes(guideline), `the contract quotes the bullet: ${guideline}`);
    }
  });

  test("the description sentence is the loadout seam's own constant, and is stated once", () => {
    const section = bashSection();
    assert.ok(section.includes(BASH_DESCRIPTION_LINE), "the contract states the description line");
    assert.match(section, /single constant/, "the contract says the sentence comes from one constant");
    assert.equal(
      section.split(BASH_DESCRIPTION_LINE).length - 1,
      1,
      "the contract quotes the line once, not once per seam",
    );
  });

  test("the classification rule and its mechanical check are stated", () => {
    const section = bashSection();
    assert.match(section, /names no tool/, "the rule is stated");
    assert.match(section, /deliberate/i, "and that it is a choice, with its reason");
    assert.match(section, /whole word/i, "the check is stated as the rule it is");
    assert.match(section, /capability class/, "and what the text points at instead");
  });

  test("the ownership reason, the delegation guarantee and its exemptions are stated", () => {
    const section = bashSection();
    assert.match(section, /promptSnippet/, "the contract says which field the <tools> section uses");
    assert.match(section, /prepareLoadout/, "the contract says why the loadout seam could not do this");
    assert.match(section, /createBashToolDefinition/, "the contract names the host definition it spreads");
    assert.match(section, /integration\.mode: "replacement"/, "the mode is stated");
    assert.match(section, /features\.augmentation/, "and what the arm does and does not gate");
    assert.match(section, /forwards all five arguments/, "the wrapper's contract is stated");
    // The two exemptions the differential suite relies on, named instead of hidden.
    assert.match(section, /spill path/, "the spill path is named as an exemption");
    assert.match(section, /wall_time_seconds/, "and the timing value");
  });
});
