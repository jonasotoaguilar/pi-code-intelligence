import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { FIXTURE_DIR, fixtureFileList } from "../../../benchmarks/retrieval/fixture.ts";
import { QUERIES, HELDOUT_QUERIES, ALL_QUERIES } from "../../../benchmarks/retrieval/gold.ts";

/**
 * The gold corpus cannot rot: every range is checked against the fixture bytes, every anchor must
 * be inside its own range, and the structural promises of the corpus (group coverage, no-gold
 * cases, distinct ids, a rationale per query) are asserted here.
 */

function lines(relativePath: string): string[] {
  return readFileSync(join(FIXTURE_DIR, relativePath), "utf8").split("\n");
}

const FILES = new Set(fixtureFileList());

describe("gold corpus shape", () => {
  it("has 16 to 20 pinned queries with distinct ids", () => {
    assert.ok(QUERIES.length >= 16 && QUERIES.length <= 20, `expected 16-20 queries, found ${String(QUERIES.length)}`);
    const ids = new Set(ALL_QUERIES.map((query) => query.id));
    assert.equal(ids.size, ALL_QUERIES.length);
  });

  it("keeps a separate five-query held-out corpus", () => {
    assert.equal(HELDOUT_QUERIES.length, 5);
    assert.ok(HELDOUT_QUERIES.every((query) => query.id.startsWith("h")), "held-out ids are marked");
    assert.ok(
      HELDOUT_QUERIES.some((query) => query.expectAbstain),
      "the held-out group keeps a no-gold case",
    );
  });

  it("covers every task group the fixture was built for", () => {
    const groups = new Set(QUERIES.map((query) => query.group));
    for (const group of [
      "locate",
      "literal",
      "flow",
      "impact",
      "code2test",
      "ambiguous",
      "config",
      "stack-trace",
      "natural-language",
      "no-gold",
    ]) {
      assert.ok(groups.has(group as never), `missing query group: ${group}`);
    }
  });

  it("has at least three no-gold queries whose correct answer is an abstention", () => {
    const noGold = QUERIES.filter((query) => query.group === "no-gold");
    assert.ok(noGold.length >= 3);
    for (const query of noGold) {
      assert.equal(query.expectAbstain, true, `${query.id} must expect an abstention`);
      assert.equal(query.gold.length, 0, `${query.id} must have no gold evidence`);
      assert.equal(query.relations.length, 0);
    }
  });

  it("states a rationale for every query and has gold where abstention is not expected", () => {
    for (const query of ALL_QUERIES) {
      assert.ok(query.rationale.trim().length >= 40, `${query.id} needs a real rationale`);
      assert.ok(query.query.trim().length > 0);
      if (!query.expectAbstain) {
        assert.ok(query.gold.length > 0, `${query.id} expects evidence, so it needs gold ranges`);
      }
    }
  });
});

describe("gold ranges are verified against the fixture bytes", () => {
  it("names only files that exist in the committed fixture", () => {
    for (const query of ALL_QUERIES) {
      for (const range of [...query.gold]) {
        assert.ok(FILES.has(range.file), `${query.id} points at a missing file: ${range.file}`);
      }
      for (const relation of query.relations) {
        assert.ok(FILES.has(relation.callerFile), `${query.id} names a missing caller file: ${relation.callerFile}`);
      }
    }
  });

  it("keeps every range inside its file and its anchor inside the range", () => {
    for (const query of ALL_QUERIES) {
      for (const range of query.gold) {
        const file = lines(range.file);
        assert.ok(range.startLine >= 1, `${query.id}: startLine below 1 in ${range.file}`);
        assert.ok(range.endLine >= range.startLine, `${query.id}: endLine before startLine in ${range.file}`);
        assert.ok(
          range.endLine <= file.length,
          `${query.id}: endLine ${String(range.endLine)} is past the end of ${range.file} (${String(file.length)} lines)`,
        );
        const body = file.slice(range.startLine - 1, range.endLine).join("\n");
        assert.ok(
          body.includes(range.anchor),
          `${query.id}: anchor "${range.anchor}" is not inside ${range.file}:${String(range.startLine)}-${String(range.endLine)}`,
        );
      }
    }
  });

  it("verifies that every relation names a real caller symbol at its caller range", () => {
    for (const query of ALL_QUERIES) {
      for (const relation of query.relations) {
        const file = lines(relation.callerFile);
        const body = file.slice(relation.callerStartLine - 1, relation.callerEndLine).join("\n");
        assert.ok(
          body.includes(relation.callerSymbol),
          `${query.id}: caller ${relation.callerSymbol} is not declared inside ${relation.callerFile}:${String(
            relation.callerStartLine,
          )}-${String(relation.callerEndLine)}`,
        );
        assert.ok(relation.calleeSymbol.length > 0);
      }
    }
  });

  it("points every impact query at a real relation set", () => {
    for (const query of ALL_QUERIES.filter((candidate) => candidate.group === "impact")) {
      assert.ok(query.relations.length > 0, `${query.id} is an impact query without verified relations`);
    }
  });
});

describe("the fixture keeps the shaping the corpus relies on", () => {
  it("excludes the generated file from the index with the same list a reader sees", () => {
    const configured = JSON.parse(readFileSync(join(FIXTURE_DIR, "codegraph.json"), "utf8")) as { exclude?: string[] };
    const listed = readFileSync(join(FIXTURE_DIR, "ignore.txt"), "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith("#"));
    assert.deepEqual(configured.exclude, listed);
    assert.deepEqual(listed, ["src/generated/"]);
  });

  it("keeps the generated file out of git's ignore rules, so a text search can still see it", () => {
    assert.equal(FILES.has(".gitignore"), false, "a .gitignore would hide the generated file from ripgrep too");
    assert.ok(FILES.has("src/generated/protocol.generated.ts"));
  });

  it("defines the same test name in two test files and the same symbol in two modules", () => {
    const duplicates = readFileSync(join(FIXTURE_DIR, "tests/session/refresh.test.ts"), "utf8").includes(
      'it("rejects expired sessions"',
    );
    const duplicatesAgain = readFileSync(join(FIXTURE_DIR, "tests/session/validate.test.ts"), "utf8").includes(
      'it("rejects expired sessions"',
    );
    assert.ok(duplicates && duplicatesAgain, "the duplicate test name the corpus relies on is gone");
    assert.ok(readFileSync(join(FIXTURE_DIR, "src/session/normalize.ts"), "utf8").includes("export function normalize("));
    assert.ok(readFileSync(join(FIXTURE_DIR, "src/text/normalize.ts"), "utf8").includes("export function normalize("));
  });

  it("keeps the alias import the caller query relies on", () => {
    const test = readFileSync(join(FIXTURE_DIR, "tests/session/refresh.test.ts"), "utf8");
    assert.ok(test.includes('import { refreshSession as refresh } from "../../src/session/refresh.ts";'));
    assert.ok(test.includes("refresh(state)"));
  });
});
