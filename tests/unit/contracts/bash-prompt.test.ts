import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { BASH_DESCRIPTION_LINE } from "../../../contracts/tools.ts";
import { BASH_PROMPT_GUIDELINES, BASH_PROMPT_SNIPPET, BASH_PURPOSE_CLAUSE } from "../../../lib/pi/tools/bash.ts";

/**
 * The owned `bash` prompt metadata (T18, S12): the line the host's `<tools>` section carried —
 * "Execute bash commands (ls, grep, find, etc.)" — is replaced only by owning the name, and a
 * replacement inherits neither `promptSnippet` nor `promptGuidelines` from the built-in it
 * superseded. So both are declared here, and the contract document has to quote the shipped text
 * verbatim: a reworded snippet that the contract still describes as shipped is a drift the model
 * would read.
 *
 * **Reversal of L53 for measurement** (`odd/tasks/tool-surface.md`). The guidelines now name
 * `read`, `search` and `edit` explicitly because the class-only wording did not move model behaviour.
 * The rule is mechanical and pinned here: those three tool names appear in the guidelines, and no
 * other tool name appears in anything the model reads from this package about `bash`. The shell
 * commands the guidance replaces are not tools, and plain English verbs are not names.
 */

const CONTRACT = readFileSync(new URL("../../../contracts/TOOL_CONTRACTS.md", import.meta.url), "utf8");

/** The `### bash` section, so an assertion cannot be satisfied by another tool's text. */
function bashSection(): string {
  const start = CONTRACT.indexOf("### bash\n");
  const end = CONTRACT.indexOf("### edit\n");
  assert.ok(start !== -1 && end > start, "the contract carries the bash section");
  return CONTRACT.slice(start, end);
}

/** The three tool names the guidance names, whole word, in any case. */
const NAMED_FILE_TOOLS = ["read", "search", "edit"] as const;

/** Tool names that may not appear beyond those three, whole word, in any case. */
const FORBIDDEN = ["find", "ls", "write", "explore", "recall", "grep"] as const;

function namedFileTools(text: string): string[] {
  return NAMED_FILE_TOOLS.filter((word) => new RegExp(`\\b${word}\\b`, "i").test(text));
}

function forbiddenIn(text: string): string[] {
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

describe("bash prompt metadata: guidelines name bash and the three file tools", () => {
  test("at most three short bullets, each naming bash", () => {
    assert.ok(BASH_PROMPT_GUIDELINES.length > 0, "the declaration carries guidelines");
    assert.ok(BASH_PROMPT_GUIDELINES.length <= 3, "at most three short bullets per tool");
    for (const guideline of BASH_PROMPT_GUIDELINES) {
      assert.match(guideline, /\bbash\b/, `the bullet names the tool: ${guideline}`);
    }
    assert.ok(
      BASH_PROMPT_GUIDELINES.includes(
        'Each bash call is a fresh shell: never use `cd`; pass `workdir` — `bash({command:"npm test",workdir:"app"})`.',
      ),
      "the workdir rule is stated as a bullet with a concrete call form",
    );
    // The host's own PI_* rule is restated, not dropped, and it names the tool like every other.
    const host = BASH_PROMPT_GUIDELINES.find((guideline) => guideline.includes("PI_*"));
    assert.ok(host !== undefined, "the host's own PI_* guideline is restated");
    assert.match(host, /\bbash\b/, host);
  });

  test("the guidance names read, search and edit and the shell commands they replace", () => {
    const guidelines = [...BASH_PROMPT_GUIDELINES].join("\n");
    assert.deepEqual(
      namedFileTools(guidelines).sort(),
      [...NAMED_FILE_TOOLS].sort(),
      "the guidance names the three file tools and no fourth tool",
    );
    for (const command of ["cat", "sed", "rg"]) {
      assert.match(guidelines, new RegExp(`\\b${command}\\b`), `the anti-pattern command ${command} is named`);
    }
    assert.match(guidelines, /\bpython\b/, "a python one-liner is named");
  });
});

describe("shipped bash text names only the three file tools", () => {
  test("the guidelines and the description name read, search and edit; the snippet names only bash", () => {
    const guidelines = [...BASH_PROMPT_GUIDELINES].join("\n");
    assert.deepEqual(namedFileTools(guidelines).sort(), [...NAMED_FILE_TOOLS].sort());
    assert.deepEqual(namedFileTools(BASH_PROMPT_SNIPPET), [], "the snippet names only bash");
    assert.deepEqual(namedFileTools(BASH_DESCRIPTION_LINE).sort(), [...NAMED_FILE_TOOLS].sort(), "the description sentence names the same three tools");
    const all = [BASH_PROMPT_SNIPPET, ...BASH_PROMPT_GUIDELINES, BASH_DESCRIPTION_LINE].join("\n");
    assert.deepEqual(forbiddenIn(all), [], `no other tool name appears anywhere: ${all}`);
  });

  test("the checker can fail: the host's own snippet is caught and the new names are allowed", () => {
    // Sensitivity, so a clean result means the rule was applied and not skipped.
    const host = "Execute bash commands (ls, grep, find, etc.)";
    assert.deepEqual(forbiddenIn(host), ["find", "ls", "grep"], "the host's own snippet names forbidden tools");
    assert.deepEqual(namedFileTools(host), [], "host names are caught by the forbidden list");
    const named = "Run shell commands with bash; read, search and edit handle files instead";
    assert.deepEqual(forbiddenIn(named), [], "read, search and edit are the allowed names");
    assert.deepEqual(namedFileTools(named), ["read", "search", "edit"]);
    assert.deepEqual(forbiddenIn("prefer the declared search tool"), ["search tool"]);
    assert.deepEqual(forbiddenIn("Use bash for reading, searching and changing files"), [], "verbs are allowed");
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

  test("the owned purpose clause and the optional loadout line are stated from their constants", () => {
    const section = bashSection();
    assert.ok(section.includes(BASH_PURPOSE_CLAUSE), "the contract states the owned purpose clause");
    assert.ok(section.includes(BASH_DESCRIPTION_LINE), "the contract states the optional description line");
    assert.match(section, /Owned description/, "the contract names the owned description");
    assert.match(section, /BASH_PURPOSE_CLAUSE/, "the contract names the authoritative clause constant");
    assert.equal(
      section.split(BASH_DESCRIPTION_LINE).length - 1,
      1,
      "the contract quotes the optional line once, not once per seam",
    );
    assert.equal(section.split(BASH_PURPOSE_CLAUSE).length - 1, 1, "the contract quotes the purpose clause once");
  });

  test("the classification rule and its mechanical check are stated", () => {
    const section = bashSection();
    assert.match(section, /guidelines name `read`, `search` and `edit`/, "the named-list rule is stated");
    assert.match(section, /reverses L53/, "and that it reverses L53 for measurement");
    assert.match(section, /deliberate/i, "and that it is a choice, with its reason");
    assert.match(section, /whole word/i, "the check is stated as the rule it is");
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
