import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { classifyByPath } from "../../../lib/providers/knowledge/classify.ts";
import { fixtureFiles, fixtureLines, fixtureRangeBytes } from "../../../benchmarks/non-code/fixture.ts";
import { QUERIES, goldDigest, resolveGold } from "../../../benchmarks/non-code/gold.ts";
import { MUTATION_CHECK_IDS } from "../../../benchmarks/non-code/mutation.ts";
import { CLASS_COVERAGE, FIXTURE_CLASSES } from "../../../benchmarks/non-code/types.ts";

/**
 * The non-code corpus cannot rot.
 *
 * Every gold entry is re-read from the committed fixture: its file exists, its range is inside the
 * file, its anchor is inside the range, and its documented key path resolves inside the range. The
 * class coverage, the deliberate failures and the shaping each class relies on are asserted here,
 * so a published number can always be traced back to bytes a reviewer can open.
 */

const FILES = new Set(fixtureFiles());

/** Logical lines: a trailing newline terminates the last line, it does not add one. */
function logicalLineCount(relativePath: string): number {
  const lines = fixtureLines(relativePath);
  return lines.length === 0 ? 0 : lines[lines.length - 1] === "" ? lines.length - 1 : lines.length;
}

function kindOf(relativePath: string): "code" | "docs" | "config" {
  const classified = classifyByPath(relativePath)?.contentKind;
  return classified === "docs" || classified === "config" ? classified : "code";
}

/** Every segment of a key path must appear in order inside the range bytes. */
function keyPathSegments(keyPath: string): string[] {
  return keyPath
    .split(/[/.]/)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
}

describe("corpus shape", () => {
  it("pins a query for every class that is measured by a query", () => {
    const classes = new Set(QUERIES.map((query) => query.fixtureClass));
    for (const fixtureClass of FIXTURE_CLASSES) {
      if (CLASS_COVERAGE[fixtureClass] === "query") {
        assert.ok(classes.has(fixtureClass), `no query covers the ${fixtureClass} class`);
      }
    }
    assert.ok(MUTATION_CHECK_IDS.length > 0, "the worktree-mutation class has no hard check");
  });

  it("accounts for every class in one place, so a new class cannot be added silently", () => {
    assert.deepEqual([...FIXTURE_CLASSES].sort(), [...Object.keys(CLASS_COVERAGE)].sort());
  });

  it("has distinct ids, one rationale per query and a real query string", () => {
    const ids = new Set(QUERIES.map((query) => query.id));
    assert.equal(ids.size, QUERIES.length);
    for (const query of QUERIES) {
      assert.ok(query.id.length > 0);
      assert.ok(query.rationale.trim().length >= 60, `${query.id} needs a real rationale`);
      assert.ok(query.query.trim().length > 0);
      assert.ok(query.gold.length > 0 || query.expectAbstain || query.expectParserFailure, `${query.id} asserts nothing`);
    }
  });

  it("keeps a stable gold digest, so a report names the corpus it scored", () => {
    assert.match(goldDigest(), /^[0-9a-f]{64}$/);
  });
});

describe("gold evidence resolves to the committed bytes", () => {
  it("names only files that exist in the committed fixture", () => {
    for (const query of QUERIES) {
      for (const entry of query.gold) {
        assert.ok(FILES.has(entry.file), `${query.id} points at a missing file: ${entry.file}`);
      }
      for (const decoy of query.decoys) {
        assert.ok(FILES.has(decoy), `${query.id} names a missing decoy: ${decoy}`);
        assert.ok(
          !query.gold.some((entry) => entry.file === decoy),
          `${query.id} declares its own gold file as a decoy: ${decoy}`,
        );
      }
      if (query.malformedFile !== undefined) {
        assert.ok(FILES.has(query.malformedFile), `${query.id} names a missing malformed file`);
      }
    }
  });

  it("keeps every range inside its file and every anchor inside its range", () => {
    for (const query of QUERIES) {
      for (const entry of query.gold) {
        const total = logicalLineCount(entry.file);
        assert.ok(entry.startLine >= 1, `${query.id}: startLine below 1 in ${entry.file}`);
        assert.ok(entry.endLine >= entry.startLine, `${query.id}: endLine before startLine in ${entry.file}`);
        assert.ok(
          entry.endLine <= total,
          `${query.id}: endLine ${String(entry.endLine)} is past the end of ${entry.file} (${String(total)} lines)`,
        );
        const bytes = fixtureRangeBytes(entry.file, entry.startLine, entry.endLine);
        assert.ok(bytes.includes(entry.anchor), `${query.id}: anchor "${entry.anchor}" is not inside its range`);
        assert.equal(resolveGold([entry])[0]?.bytes, bytes);
      }
    }
  });

  it("keeps every documented key path inside its gold range", () => {
    for (const query of QUERIES) {
      for (const entry of query.gold) {
        if (entry.keyPath === undefined) {
          continue;
        }
        // The pointer or dotted path addresses within the document, so every segment must appear in
        // order in the file; the property's own segment must be inside the range the query asserts.
        const fileBytes = fixtureLines(entry.file).join("\n");
        let from = 0;
        const segments = keyPathSegments(entry.keyPath);
        for (const segment of segments) {
          const at = fileBytes.indexOf(segment, from);
          assert.notEqual(at, -1, `${query.id}: key path segment "${segment}" is not inside ${entry.file}`);
          from = at + segment.length;
        }
        const rangeBytes = fixtureRangeBytes(entry.file, entry.startLine, entry.endLine);
        const own = segments[segments.length - 1] ?? "";
        assert.ok(
          rangeBytes.includes(own),
          `${query.id}: the key path's own segment "${own}" is not inside its gold range`,
        );
      }
    }
  });

  it("documents a key path for every configuration gold entry", () => {
    for (const query of QUERIES) {
      for (const entry of query.gold) {
        if (kindOf(entry.file) !== "config") {
          continue;
        }
        assert.ok(entry.keyPath !== undefined, `${query.id} has a configuration gold entry without a key path`);
      }
    }
  });

  it("classifies every gold entry the same way the report will", () => {
    for (const query of QUERIES) {
      for (const entry of query.gold) {
        assert.equal(resolveGold([entry])[0]?.fileKind, kindOf(entry.file));
      }
    }
  });
});

describe("the class properties the corpus relies on", () => {
  it("answers the code-only class with code gold and no knowledge call", () => {
    const queries = QUERIES.filter((query) => query.fixtureClass === "code-only");
    assert.ok(queries.length > 0);
    for (const query of queries) {
      assert.ok(query.gold.every((entry) => kindOf(entry.file) === "code"));
      assert.equal(query.content, "auto");
      assert.equal(query.structural, "indexed");
    }
  });

  it("runs the docs-only class on an unindexed copy", () => {
    for (const query of QUERIES.filter((candidate) => candidate.fixtureClass === "docs-only")) {
      assert.equal(query.structural, "unindexed", "the docs-only class is specified as structural-unavailable");
      assert.ok(query.gold.every((entry) => kindOf(entry.file) === "docs"));
    }
  });

  it("runs every class whose gold includes code on an indexed copy", () => {
    for (const query of QUERIES) {
      if (query.gold.some((entry) => kindOf(entry.file) === "code")) {
        assert.equal(query.structural, "indexed", `${query.id} needs the structural provider indexed`);
      }
    }
  });

  it("keeps the mixed class needing all three kinds", () => {
    for (const query of QUERIES.filter((candidate) => candidate.fixtureClass === "mixed")) {
      const kinds = new Set(query.gold.map((entry) => kindOf(entry.file)));
      assert.deepEqual([...kinds].sort(), ["code", "config", "docs"]);
      assert.ok(query.gold.every((entry) => entry.required));
    }
  });

  it("keeps the contradictory class contradictory: documentation and code disagree", () => {
    const query = QUERIES.find((candidate) => candidate.fixtureClass === "contradictory");
    assert.ok(query !== undefined);
    const doc = query.gold.find((entry) => kindOf(entry.file) === "docs");
    const code = query.gold.find((entry) => kindOf(entry.file) === "code");
    assert.ok(doc !== undefined && code !== undefined, "both locations must be asserted");
    assert.ok(fixtureRangeBytes(doc.file, doc.startLine, doc.endLine).includes("three attempts"));
    assert.ok(fixtureRangeBytes(code.file, code.startLine, code.endLine).includes("MAX_ATTEMPTS = 5"));
  });

  it("keeps duplicate headings in the long repetitive reference and points gold at the gateway one", () => {
    const query = QUERIES.find((candidate) => candidate.fixtureClass === "long-repetitive");
    assert.ok(query !== undefined);
    const entry = query.gold[0];
    assert.ok(entry !== undefined);
    const lines = fixtureLines(entry.file);
    const duplicateHeadings = lines.filter((line) => line.trim() === "## Retry ceiling").length;
    assert.ok(duplicateHeadings >= 2, "the duplicate heading the class relies on is gone");
    const before = lines.slice(0, entry.startLine - 1);
    const parent = [...before].reverse().find((line) => line.startsWith("# "));
    assert.equal(parent, "# Gateway reference", "the gold section must belong to the gateway parent");
    assert.ok(lines.filter((line) => line.startsWith("|")).length >= 20, "the repeated tables are gone");
  });

  it("keeps the adversarial README large and sorting before the right file", () => {
    const query = QUERIES.find((candidate) => candidate.fixtureClass === "adversarial-readme");
    assert.ok(query !== undefined);
    const answer = query.gold[0];
    assert.ok(answer !== undefined);
    for (const decoy of query.decoys) {
      assert.ok(decoy < answer.file, `${decoy} must sort before ${answer.file} for the crowding to be real`);
    }
    const readme = readFileSync(new URL("../../../benchmarks/fixtures/non-code-repo/README.md", import.meta.url), "utf8");
    assert.ok(readme.length > 3_000, "the README must be large enough to crowd");
    assert.ok(readme.toLowerCase().includes("connection pooling"));
  });

  it("keeps both malformed files malformed", () => {
    const json = QUERIES.find((candidate) => candidate.id === "nc09-parser-failure-json");
    assert.ok(json !== undefined && json.malformedFile !== undefined);
    assert.throws(() => JSON.parse(readFileSync(new URL(`../../../benchmarks/fixtures/non-code-repo/${json.malformedFile ?? ""}`, import.meta.url), "utf8")));

    const yaml = QUERIES.find((candidate) => candidate.id === "nc10-parser-failure-yaml");
    assert.ok(yaml !== undefined && yaml.malformedFile !== undefined);
    const raw = readFileSync(new URL(`../../../benchmarks/fixtures/non-code-repo/${yaml.malformedFile ?? ""}`, import.meta.url), "utf8");
    const quotes = [...raw.split("\n")[0] ?? ""].filter((character) => character === '"').length;
    assert.equal(quotes % 2, 1, "the unterminated quote the class relies on is gone");
  });

  it("keeps a multilingual query in each non-English script the fixture ships", () => {
    const queries = QUERIES.filter((query) => query.fixtureClass === "multilingual");
    const ids = queries.map((query) => query.id).join(",");
    assert.ok(ids.includes("spanish"), "no Spanish query");
    assert.ok(ids.includes("portuguese"), "no Portuguese query");
    assert.ok(ids.includes("japanese"), "no Japanese query");
    assert.ok(
      queries.some((query) => /[^\u0000-\u007F]/.test(query.query)),
      "no query carries a non-ASCII script",
    );
  });

  it("keeps the no-match class honest: no gold and an expected abstention", () => {
    for (const query of QUERIES.filter((candidate) => candidate.fixtureClass === "no-match")) {
      assert.equal(query.expectAbstain, true);
      assert.equal(query.gold.length, 0);
    }
  });

  it("keeps parser failures free of gold, so no structure is asserted", () => {
    for (const query of QUERIES.filter((candidate) => candidate.fixtureClass === "parser-failure")) {
      assert.equal(query.expectParserFailure, true);
      assert.equal(query.gold.length, 0);
      assert.ok(query.malformedFile !== undefined);
    }
  });
});
