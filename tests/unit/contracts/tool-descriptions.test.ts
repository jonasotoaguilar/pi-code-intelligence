import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import {
  BASH_DESCRIPTION_LINE,
  FIND_DESCRIPTION_LINE,
  LOADOUT_DESCRIPTION_LINES,
  LOADOUT_DESCRIPTION_MAX_ADDED_BYTES,
  LS_DESCRIPTION_LINE,
  WRITE_DESCRIPTION_LINE,
  loadoutDescriptionChanges,
} from "../../../contracts/tools.ts";
import {
  SEARCH_PROMPT_GUIDELINES,
  SEARCH_PROMPT_SNIPPET,
  SEARCH_TOOL_DESCRIPTION,
  SearchInputSchema,
} from "../../../lib/pi/tools/search.ts";

/**
 * The one line the loadout seam adds per native tool (T4, S2, S10, S12): `bash`, `find` and `ls`.
 *
 * Two things are pinned here and neither is cosmetic. The text is the contract, so it is quoted
 * verbatim in `contracts/TOOL_CONTRACTS.md` and a drift fails this suite rather than the model. And
 * the added bytes are a budget: arm P measured a prompt that grew as zero calls plus the only lost
 * cell, so an addition that is not counted is not allowed to ship.
 */

const CONTRACT = readFileSync(new URL("../../../contracts/TOOL_CONTRACTS.md", import.meta.url), "utf8");

/** The section the three lines live in, so an assertion cannot be satisfied by another tool's text. */
function descriptionSection(): string {
  const start = CONTRACT.indexOf("### The loadout seam's four lines");
  const end = CONTRACT.indexOf("### write, find, ls\n");
  assert.ok(start !== -1 && end > start, "the contract carries the loadout description section");
  return CONTRACT.slice(start, end);
}

/** A declaration as the host hands it to a `prepareLoadout` hook: the name and its own words. */
function hostDeclaration(name: string): { name: string; description: string } {
  return { name, description: `HOST WORDS for ${name}. Output is truncated.` };
}

describe("the loadout description text", () => {
  test("exactly one line per tool, and only the four tools that stay native", () => {
    assert.deepEqual(Object.keys(LOADOUT_DESCRIPTION_LINES).sort(), ["bash", "find", "ls", "write"]);
    for (const [name, line] of Object.entries(LOADOUT_DESCRIPTION_LINES)) {
      assert.equal(line, line.trim(), `${name}: no surrounding whitespace`);
      assert.ok(!line.includes("\n"), `${name}: one line, not a paragraph`);
      assert.ok(line.length > 0);
    }
  });

  test("the bash line is imperative, names read, search and edit, and the shell commands it discourages", () => {
    for (const command of ["cat", "sed", "rg"]) {
      assert.ok(new RegExp(`\\b${command}\\b`).test(BASH_DESCRIPTION_LINE), `the shell command ${command} is named`);
    }
    assert.match(BASH_DESCRIPTION_LINE, /^Use /, "the line stays an imperative, not a preference");
    for (const tool of ["read", "search", "edit"]) {
      assert.ok(new RegExp(`\\b${tool}\\b`, "i").test(BASH_DESCRIPTION_LINE), `the replacement tool ${tool} is named`);
    }
    for (const tool of ["find", "ls", "write", "explore", "recall"]) {
      assert.ok(!new RegExp(`\\b${tool}\\b`, "i").test(BASH_DESCRIPTION_LINE), `no other tool is named: ${tool}`);
    }
  });

  test("find and ls say what they are for and what grep returns instead", () => {
    for (const [line, job] of [
      [FIND_DESCRIPTION_LINE, /files/],
      [LS_DESCRIPTION_LINE, /entr/],
    ] as const) {
      assert.match(line, /`grep`/, "the sibling that returns contents is named");
      assert.match(line, /file paths and line numbers/, "what grep returns is stated");
      assert.match(line, job, "the tool's own job is stated");
    }
  });

  test("the write line is the exact bounded guidance and stays inside the budget", () => {
    assert.equal(
      WRITE_DESCRIPTION_LINE,
      "Use write to create a new file or replace the whole file; use edit for targeted changes.",
    );
    assert.equal(LOADOUT_DESCRIPTION_LINES["write"], WRITE_DESCRIPTION_LINE);
    const addedBytes = Buffer.byteLength(` ${WRITE_DESCRIPTION_LINE}`, "utf8");
    assert.equal(addedBytes, 89, "one joining space plus the 88-byte line");
    assert.ok(addedBytes <= LOADOUT_DESCRIPTION_MAX_ADDED_BYTES, "the write line alone fits the total budget");
  });

  test("the write line names edit for targeted changes under the single base-surface design", () => {
    assert.match(WRITE_DESCRIPTION_LINE, /\buse edit for targeted changes\./, "edit is named explicitly");
    assert.match(WRITE_DESCRIPTION_LINE, /create a new file or replace the whole file/, "whole-file use is stated");
    for (const tool of ["read", "grep", "bash", "find", "ls", "search", "explore", "recall"]) {
      assert.ok(!new RegExp(`\\b${tool}\\b`, "i").test(WRITE_DESCRIPTION_LINE), `no other tool is named: ${tool}`);
    }
  });

  test("the four lines stay inside the stated byte budget", () => {
    const added = Object.values(LOADOUT_DESCRIPTION_LINES).reduce(
      (total, line) => total + Buffer.byteLength(` ${line}`),
      0,
    );
    assert.ok(
      added <= LOADOUT_DESCRIPTION_MAX_ADDED_BYTES,
      `${String(added)} bytes added, budget is ${String(LOADOUT_DESCRIPTION_MAX_ADDED_BYTES)}`,
    );
    assert.ok(LOADOUT_DESCRIPTION_MAX_ADDED_BYTES <= 512, "four lines, not a rewritten tool");
    assert.ok(
      descriptionSection().includes(String(LOADOUT_DESCRIPTION_MAX_ADDED_BYTES)),
      "the contract states the budget the suite enforces",
    );
  });

  test("T2 examples live in tool-owned surfaces, never in the loadout seam", () => {
    const lines = Object.values(LOADOUT_DESCRIPTION_LINES).join("\n");
    for (const marker of ["tail-outline", "outline:true", "planRef", "{oldText", "which tests cover"]) {
      assert.equal(lines.includes(marker), false, `the loadout seam names no T2 example: ${marker}`);
    }
    const added = Object.values(LOADOUT_DESCRIPTION_LINES).reduce(
      (total, line) => total + Buffer.byteLength(` ${line}`),
      0,
    );
    assert.equal(added, 313, "the seam adds exactly the four shipped lines: 54 + 83 + 87 + 89");
    assert.ok(added <= LOADOUT_DESCRIPTION_MAX_ADDED_BYTES, "inside the 512-byte loadout budget");
  });

  test("the contract quotes the shipping text verbatim, and calls the effect unmeasured", () => {
    const section = descriptionSection();
    for (const line of Object.values(LOADOUT_DESCRIPTION_LINES)) {
      assert.ok(section.includes(line), `the contract quotes: ${line}`);
    }
    assert.match(section, /unmeasured/, "the effect on selection is a hypothesis, not a result");
    assert.match(section, /features\.augmentation/, "the gate is stated");
    assert.match(section, /promptSnippet/, "what the seam cannot reach is stated");
  });
});

describe("the search multi-intent contract text", () => {
  test("the contract carries the combined example, header form and exact prompt budgets", () => {
    const bytes = (value: string): number => Buffer.byteLength(value, "utf8");
    const parameterBytes = Object.values((SearchInputSchema as unknown as { properties: Record<string, { description?: string }> }).properties)
      .map((property) => property.description ?? "")
      .join("\n");
    const computed = [
      `description ${String(bytes(SEARCH_TOOL_DESCRIPTION))} (cap 2300)`,
      `snippet ${String(bytes(SEARCH_PROMPT_SNIPPET))} (cap 160)`,
      `guidelines joined by a newline ${String(bytes(SEARCH_PROMPT_GUIDELINES.join("\n")))} (cap 900)`,
      `parameter descriptions joined by a newline ${String(bytes(parameterBytes))} (cap 1200)`,
      `total ${String(bytes(SEARCH_TOOL_DESCRIPTION) + bytes(SEARCH_PROMPT_SNIPPET) + bytes(SEARCH_PROMPT_GUIDELINES.join("\n")) + bytes(parameterBytes))} (cap 4300)`,
    ];
    for (const text of computed) {
      assert.ok(CONTRACT.includes(text), `the contract states the shipped byte count: ${text}`);
    }
    assert.ok(CONTRACT.includes(SEARCH_PROMPT_GUIDELINES[0] ?? ""), "the contract quotes the shipped search guideline");
    for (const text of [
      'search({query:"which tests and calls cover refreshSession?"})',
      "[search: mode=tests intents=tests+callers]",
      "Search with search: task evidence",
      "description 1442 (cap 2300)",
      "snippet 80 (cap 160)",
      "guidelines joined by a newline 397 (cap 900)",
      "parameter descriptions joined by a newline 939 (cap 1200)",
      "total 2858 (cap 4300)",
      "integer 1–1000; units are per route — text matches (default 100), path files/entries (default 1000), structural presentation items",
      "Filter precedence (ADR-0017): `workdir` resolves the workspace (default call cwd) → `scope` restricts inside it → `include`/`exclude` intersect",
      "`context` 0..5 has two documented roles: text lines around matches, and structural bounded excerpts around non-primary items, with omitted/`0` unchanged",
      "direct edges only",
      "requested <intents> evidence unresolved",
      "the multi-intent example below illustrates the form; it is not part of the description text",
    ]) {
      assert.ok(CONTRACT.includes(text), `the contract states: ${text}`);
    }
  });
});

describe("loadoutDescriptionChanges: host bytes kept, declared-tool delivery", () => {
  test("the host's description stays an exact prefix and one line is appended", () => {
    const declared = ["bash", "read", "search", "edit", "grep", "find", "ls"].map(hostDeclaration);
    const changes = loadoutDescriptionChanges(declared);

    for (const name of ["bash", "find", "ls"]) {
      const original = `HOST WORDS for ${name}. Output is truncated.`;
      const rewritten = changes[name];
      assert.ok(rewritten !== undefined, `${name} is rewritten`);
      assert.ok(rewritten.startsWith(`${original} `), `${name}: the host's bytes are an exact prefix`);
      assert.equal(rewritten, `${original} ${LOADOUT_DESCRIPTION_LINES[name]}`);
      assert.equal(rewritten.split("\n").length, 1, `${name}: one line added, nothing restructured`);
    }
  });

  test("read, grep and edit are never rewritten: they already carry their own metadata", () => {
    const changes = loadoutDescriptionChanges(["bash", "read", "search", "edit", "write", "grep", "find", "ls"].map(hostDeclaration));
    for (const name of ["read", "grep", "edit"]) {
      assert.equal(changes[name], undefined, `${name} keeps the host's own description`);
    }
    assert.deepEqual(Object.keys(changes).sort(), ["bash", "find", "ls", "write"]);
    assert.equal(changes["write"], `HOST WORDS for write. Output is truncated. ${WRITE_DESCRIPTION_LINE}`);
  });

  test("the write line is present whether or not edit is declared, withheld only without write, and never added twice", () => {
    const withEdit = ["bash", "read", "search", "edit", "write", "grep", "find", "ls"].map(hostDeclaration);
    assert.equal(loadoutDescriptionChanges(withEdit)["write"], `HOST WORDS for write. Output is truncated. ${WRITE_DESCRIPTION_LINE}`);
    // Single base-surface design: base tools are always declared, and the line is added whenever
    // `write` itself is declared.
    const withoutEdit = withEdit.filter((entry) => entry.name !== "edit");
    assert.equal(
      loadoutDescriptionChanges(withoutEdit)["write"],
      `HOST WORDS for write. Output is truncated. ${WRITE_DESCRIPTION_LINE}`,
      "declared-tool delivery does not depend on any other tool being declared",
    );
    const withoutWrite = withEdit.filter((entry) => entry.name !== "write");
    assert.equal(loadoutDescriptionChanges(withoutWrite)["write"], undefined, "no write declared: no write line");
    const already = withEdit.map((entry) =>
      entry.name === "write" ? { ...entry, description: `${entry.description} ${WRITE_DESCRIPTION_LINE}` } : entry,
    );
    assert.equal(loadoutDescriptionChanges(already)["write"], undefined, "a write description already carrying the line is untouched");
  });

  test("every declared target gains its line without waiting for any other tool", () => {
    const bashLine = `HOST WORDS for bash. Output is truncated. ${BASH_DESCRIPTION_LINE}`;
    const all = ["bash", "read", "search", "edit", "grep", "find", "ls"].map(hostDeclaration);
    assert.equal(loadoutDescriptionChanges(all)["bash"], bashLine, "all declared: the line appears");
    // Single base-surface design: missing any named base tool withholds nothing.
    for (const missing of ["read", "search", "edit", "grep"]) {
      const declared = all.filter((entry) => entry.name !== missing);
      const changes = loadoutDescriptionChanges(declared);
      assert.equal(changes["bash"], bashLine, `bash line appears without ${missing}`);
      assert.equal(changes["find"], `HOST WORDS for find. Output is truncated. ${FIND_DESCRIPTION_LINE}`, `find line appears without ${missing}`);
      assert.equal(changes["ls"], `HOST WORDS for ls. Output is truncated. ${LS_DESCRIPTION_LINE}`, `ls line appears without ${missing}`);
    }
    // A lone declared target still gains its line.
    assert.deepEqual(loadoutDescriptionChanges([hostDeclaration("bash")]), { bash: bashLine });
    // An empty declaration set is the arm-off case: nothing is produced at all.
    assert.deepEqual(loadoutDescriptionChanges([]), {});
  });

  /**
   * T18: in replacement mode this package owns `bash`, so the declared description already ends
   * with the same line. Appending it a second time would show the model the same sentence twice,
   * which is the drift a single constant is supposed to prevent.
   */
  test("a line the declared description already carries is not added twice", () => {
    const owned = {
      name: "bash",
      description: `HOST WORDS for bash. ${BASH_DESCRIPTION_LINE}`,
    };
    const declared = [owned, hostDeclaration("read"), hostDeclaration("search"), hostDeclaration("edit")];
    const changes = loadoutDescriptionChanges(declared);
    assert.equal(changes["bash"], undefined, "an owned bash already states its line");
    // The other two are unaffected: their descriptions never carry their own line.
    assert.ok(changes["find"] === undefined, "find is not declared here");

    // The same declared set with the host's own words still gains exactly one line.
    const native = loadoutDescriptionChanges([
      hostDeclaration("bash"),
      hostDeclaration("read"),
      hostDeclaration("search"),
      hostDeclaration("edit"),
    ]);
    assert.equal(native["bash"], `HOST WORDS for bash. Output is truncated. ${BASH_DESCRIPTION_LINE}`);
  });
});
