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
  const start = CONTRACT.indexOf("### The loadout seam's three lines");
  const end = CONTRACT.indexOf("### write, find, ls\n");
  assert.ok(start !== -1 && end > start, "the contract carries the loadout description section");
  return CONTRACT.slice(start, end);
}

/** A declaration as the host hands it to a `prepareLoadout` hook: the name and its own words. */
function hostDeclaration(name: string): { name: string; description: string } {
  return { name, description: `HOST WORDS for ${name}. Output is truncated.` };
}

describe("the loadout description text", () => {
  test("exactly one line per tool, and only the three tools that stay native", () => {
    assert.deepEqual(Object.keys(LOADOUT_DESCRIPTION_LINES).sort(), ["bash", "find", "ls"]);
    for (const [name, line] of Object.entries(LOADOUT_DESCRIPTION_LINES)) {
      assert.equal(line, line.trim(), `${name}: no surrounding whitespace`);
      assert.ok(!line.includes("\n"), `${name}: one line, not a paragraph`);
      assert.ok(line.length > 0);
    }
  });

  test("the bash line names the shell commands it discourages and no tool", () => {
    for (const command of ["cat", "sed", "rg"]) {
      assert.ok(new RegExp(`\\b${command}\\b`).test(BASH_DESCRIPTION_LINE), `the shell command ${command} is named`);
    }
    // A sentence that names no tool cannot go stale when another extension changes the active set.
    for (const tool of ["read", "grep", "edit", "find", "ls", "write", "explore"]) {
      assert.ok(!new RegExp(`\\b${tool}\\b`, "i").test(BASH_DESCRIPTION_LINE), `no tool is named: ${tool}`);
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

  test("the three lines stay inside the stated byte budget", () => {
    const added = Object.values(LOADOUT_DESCRIPTION_LINES).reduce(
      (total, line) => total + Buffer.byteLength(` ${line}`),
      0,
    );
    assert.ok(
      added <= LOADOUT_DESCRIPTION_MAX_ADDED_BYTES,
      `${String(added)} bytes added, budget is ${String(LOADOUT_DESCRIPTION_MAX_ADDED_BYTES)}`,
    );
    assert.ok(LOADOUT_DESCRIPTION_MAX_ADDED_BYTES <= 512, "three lines, not a rewritten tool");
    assert.ok(
      descriptionSection().includes(String(LOADOUT_DESCRIPTION_MAX_ADDED_BYTES)),
      "the contract states the budget the suite enforces",
    );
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
    const declared = ["bash", "read", "grep", "edit", "find", "ls"].map(hostDeclaration);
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
    const changes = loadoutDescriptionChanges(["bash", "read", "grep", "edit", "find", "ls"].map(hostDeclaration));
    for (const name of ["read", "grep", "edit"]) {
      assert.equal(changes[name], undefined, `${name} keeps the host's own description`);
    }
    assert.deepEqual(Object.keys(changes).sort(), ["bash", "find", "ls"]);
  });

  test("find and ls wait for grep; bash needs no neighbor because its line names no tool", () => {
    const bashLine = `HOST WORDS for bash. Output is truncated. ${BASH_DESCRIPTION_LINE}`;
    // `grep` is not declared: no find/ls line may name it. bash names nothing, so it keeps its line.
    assert.deepEqual(loadoutDescriptionChanges(["bash", "read", "edit"].map(hostDeclaration)), { bash: bashLine });
    // `read` missing changes nothing for bash: the line depends on no declared tool.
    const noRead = loadoutDescriptionChanges(["bash", "grep", "edit", "find", "ls"].map(hostDeclaration));
    assert.equal(noRead["bash"], bashLine);
    assert.ok(noRead["find"] !== undefined, "find still names grep, which is declared");
    // An empty declaration set is the arm-off case: nothing is produced at all.
    assert.deepEqual(loadoutDescriptionChanges([]), {});
  });

  test("the dependency map is the reason a line is withheld, and a line already present is the other", () => {
    assert.equal(LOADOUT_DESCRIPTION_NEIGHBORS["bash"], undefined, "bash names no tool, so it depends on none");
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
    const declared = [owned, hostDeclaration("read"), hostDeclaration("grep"), hostDeclaration("edit")];
    const changes = loadoutDescriptionChanges(declared);
    assert.equal(changes["bash"], undefined, "an owned bash already states its line");
    // The other two are unaffected: their descriptions never carry their own line.
    assert.ok(changes["find"] === undefined, "find is not declared here");

    // The same declared set with the host's own words still gains exactly one line.
    const native = loadoutDescriptionChanges([
      hostDeclaration("bash"),
      hostDeclaration("read"),
      hostDeclaration("grep"),
      hostDeclaration("edit"),
    ]);
    assert.equal(native["bash"], `HOST WORDS for bash. Output is truncated. ${BASH_DESCRIPTION_LINE}`);
  });
});
