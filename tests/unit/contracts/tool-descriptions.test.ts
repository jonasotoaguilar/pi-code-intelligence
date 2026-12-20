import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import {
  BASH_DESCRIPTION_LINE,
  FIND_DESCRIPTION_LINE,
  LOADOUT_DESCRIPTION_LINES,
  LOADOUT_DESCRIPTION_MAX_ADDED_BYTES,
  LOADOUT_DESCRIPTION_NEIGHBORS,
  LS_DESCRIPTION_LINE,
  WRITE_DESCRIPTION_LINE,
  loadoutDescriptionChanges,
} from "../../../contracts/tools.ts";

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
      "Use write only to create a new file or replace the whole file.",
    );
    assert.equal(LOADOUT_DESCRIPTION_LINES["write"], WRITE_DESCRIPTION_LINE);
    const addedBytes = Buffer.byteLength(` ${WRITE_DESCRIPTION_LINE}`, "utf8");
    assert.equal(addedBytes, 63, "one joining space plus the line");
    assert.ok(addedBytes <= LOADOUT_DESCRIPTION_MAX_ADDED_BYTES, "the write line alone fits the total budget");
  });

  test("the write line names no other tool, so a neighbor hide can never strand it", () => {
    for (const tool of ["read", "grep", "edit", "bash", "find", "ls", "search", "explore", "recall"]) {
      assert.ok(!new RegExp(`\\b${tool}\\b`, "i").test(WRITE_DESCRIPTION_LINE), `no other tool is named: ${tool}`);
    }
    assert.deepEqual([...(LOADOUT_DESCRIPTION_NEIGHBORS["write"] ?? [])], [], "write waits for no neighbor");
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
    for (const marker of ["search_many", "tail-outline", "planRef", "{oldText", "which tests cover"]) {
      assert.equal(lines.includes(marker), false, `the loadout seam names no T2 example: ${marker}`);
    }
    const added = Object.values(LOADOUT_DESCRIPTION_LINES).reduce(
      (total, line) => total + Buffer.byteLength(` ${line}`),
      0,
    );
    assert.equal(added, 287, "the seam adds exactly the four shipped lines: 54 + 83 + 87 + 63");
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

describe("loadoutDescriptionChanges: host bytes kept, neighbors proved", () => {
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

  test("the write line is present without edit, withheld only without write, and never added twice", () => {
    const withEdit = ["bash", "read", "search", "edit", "write", "grep", "find", "ls"].map(hostDeclaration);
    assert.equal(loadoutDescriptionChanges(withEdit)["write"], `HOST WORDS for write. Output is truncated. ${WRITE_DESCRIPTION_LINE}`);
    // Pre-hide snapshot: another hook may hide `edit` after this seam runs; the line names no
    // tool, so it stays valid whether or not `edit` is declared in the snapshot.
    const withoutEdit = withEdit.filter((entry) => entry.name !== "edit");
    assert.equal(
      loadoutDescriptionChanges(withoutEdit)["write"],
      `HOST WORDS for write. Output is truncated. ${WRITE_DESCRIPTION_LINE}`,
      "no edit in the snapshot: the tool-free write line still appears",
    );
    const withoutWrite = withEdit.filter((entry) => entry.name !== "write");
    assert.equal(loadoutDescriptionChanges(withoutWrite)["write"], undefined, "no write declared: no write line");
    const already = withEdit.map((entry) =>
      entry.name === "write" ? { ...entry, description: `${entry.description} ${WRITE_DESCRIPTION_LINE}` } : entry,
    );
    assert.equal(loadoutDescriptionChanges(already)["write"], undefined, "a write description already carrying the line is untouched");
  });

  test("every line waits for the tools it names: find and ls for grep, bash for read, search and edit", () => {
    const bashLine = `HOST WORDS for bash. Output is truncated. ${BASH_DESCRIPTION_LINE}`;
    const all = ["bash", "read", "search", "edit", "grep", "find", "ls"].map(hostDeclaration);
    assert.equal(loadoutDescriptionChanges(all)["bash"], bashLine, "all three declared: the line appears");
    // Missing any one of the three: the guidance would name a tool the session does not have.
    for (const missing of ["read", "search", "edit"]) {
      const declared = all.filter((entry) => entry.name !== missing);
      const changes = loadoutDescriptionChanges(declared);
      assert.equal(changes["bash"], undefined, `no bash line without ${missing}`);
    }
    // An empty declaration set is the arm-off case: nothing is produced at all.
    assert.deepEqual(loadoutDescriptionChanges([]), {});
  });

  test("the dependency map is the reason a line is withheld, and a line already present is the other", () => {
    assert.deepEqual([...(LOADOUT_DESCRIPTION_NEIGHBORS["bash"] ?? [])], ["read", "search", "edit"]);
    assert.deepEqual([...(LOADOUT_DESCRIPTION_NEIGHBORS["find"] ?? [])], ["grep"]);
    assert.deepEqual([...(LOADOUT_DESCRIPTION_NEIGHBORS["ls"] ?? [])], ["grep"]);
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
