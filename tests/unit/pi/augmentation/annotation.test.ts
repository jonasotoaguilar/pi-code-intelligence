import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  AUGMENTATION_ANNOTATION_CLOSE,
  AUGMENTATION_ANNOTATION_OPEN,
  AUGMENTATION_LIMITATIONS,
  MAX_ANNOTATION_LINE_CHARS,
  MAX_ANNOTATION_LINES,
  annotationBlock,
  appendAnnotation,
  pathTerms,
  readCandidate,
  relatedConstraintLine,
  unitLine,
  type VerifiedUnit,
} from "../../../../lib/intelligence/augmentation/index.ts";

/**
 * E02: the annotation is one delimited block added after the native bytes, plus the two pure rules
 * behind it — the verified unit line and the single related constraint.
 *
 * The block never replaces, reorders or hides anything: `appendAnnotation` returns the original
 * text as an exact prefix, and every claim it adds names the bytes it was verified against.
 */

const HASH = "a".repeat(64);

function documentUnit(overrides: Partial<VerifiedUnit> = {}): VerifiedUnit {
  return {
    relativePath: "docs/handbook.md",
    startLine: 9,
    endLine: 13,
    contentHash: HASH,
    parser: "markdown/1",
    headingAncestry: ["Project handbook", "Usage"],
    ...overrides,
  };
}

describe("the annotation is a separate, delimited addition", () => {
  test("the block is delimited and one line per claim", () => {
    assert.equal(annotationBlock(["first", "second"]), `${AUGMENTATION_ANNOTATION_OPEN}\nfirst\nsecond\n${AUGMENTATION_ANNOTATION_CLOSE}`);
  });

  test("nothing to say is no block, never an empty delimiter pair", () => {
    assert.equal(annotationBlock([]), undefined);
    assert.equal(annotationBlock(["", "   "]), undefined);
  });

  test("a block stays short and single-line per claim", () => {
    const block = annotationBlock([
      "line one\nwith a newline",
      "x".repeat(MAX_ANNOTATION_LINE_CHARS + 50),
      "third",
      "fourth",
      "fifth",
    ]);
    assert.ok(block);
    const body = block.split("\n").slice(1, -1);
    assert.equal(body.length, MAX_ANNOTATION_LINES);
    assert.equal(body[0], "line one with a newline");
    assert.equal(body[1]?.length, MAX_ANNOTATION_LINE_CHARS);
    assert.match(body[1] ?? "", /\.\.\.$/);
    assert.equal(body.includes("fifth"), false);
  });

  test("appending keeps the original bytes as an exact prefix", () => {
    const native = "# Project handbook\n\nIntro paragraph.\n";
    const annotated = appendAnnotation(native, "note");
    assert.equal(annotated.startsWith(native), true);
    assert.equal(annotated, `${native}\nnote\n`);
  });

  test("a result with no trailing newline is still only appended to", () => {
    assert.equal(appendAnnotation("no newline", "note"), "no newline\n\nnote\n");
    assert.equal(appendAnnotation("", "note"), "note\n");
    assert.equal(appendAnnotation("text", undefined), "text");
  });
});

describe("a verified unit line names what was returned and where it was verified", () => {
  test("a Markdown section carries its heading ancestry", () => {
    assert.equal(
      unitLine(documentUnit()),
      `Document docs/handbook.md: section "Project handbook > Usage" — verified lines 9-13 ` +
        `(markdown/1, sha256:${"a".repeat(12)})`,
    );
  });

  test("a configuration value carries its key path", () => {
    assert.equal(
      unitLine(
        documentUnit({
          relativePath: "settings.json",
          startLine: 3,
          endLine: 3,
          parser: "json/1",
          headingAncestry: undefined,
          propertyPath: "/service/name",
        }),
      ),
      `Configuration settings.json: key path "/service/name" — verified lines 3-3 ` +
        `(json/1, sha256:${"a".repeat(12)})`,
    );
  });

  test("the empty pointer is the whole document, not an empty key path", () => {
    assert.match(
      String(
        unitLine(
          documentUnit({
            relativePath: "settings.json",
            startLine: 1,
            endLine: 6,
            parser: "json/1",
            headingAncestry: undefined,
            propertyPath: "",
          }),
        ),
      ),
      /: the whole document \(pointer ""\) — verified lines 1-6/,
    );
  });

  test("a unit that carries neither ancestry nor key path says nothing", () => {
    assert.equal(unitLine(documentUnit({ headingAncestry: undefined })), undefined);
    assert.equal(unitLine(documentUnit({ headingAncestry: [] })), undefined);
  });
});

describe("at most one related constraint, always with its source location", () => {
  const document = {
    relativePath: "docs/RETRY.md",
    contentHash: HASH,
    startLine: 1,
    text: ["# Retry policy", "", "Retry attempts must stay below five.", "", "Retry is required for every call.", ""].join("\n"),
  };

  test("the first documented requirement that names the term is quoted with its line", () => {
    assert.equal(
      relatedConstraintLine({ document, terms: ["retry"], returnedText: "export const retries = 2;" }),
      `Related constraint docs/RETRY.md line 3: "Retry attempts must stay below five." ` +
        `(sha256:${"a".repeat(12)})`,
    );
  });

  test("a requirement the returned bytes already carry is not repeated", () => {
    assert.equal(
      relatedConstraintLine({
        document: {
          relativePath: "docs/RETRY.md",
          contentHash: HASH,
          text: ["# Retry policy", "", "Retry attempts must stay below five.", ""].join("\n"),
        },
        terms: ["retry"],
        returnedText: "// Retry attempts must stay below five.",
      }),
      undefined,
    );
  });

  test("two candidates still yield one line: the rule is at most one", () => {
    const line = relatedConstraintLine({
      document,
      terms: ["retry"],
      returnedText: "nothing here",
    });
    assert.ok(line);
    assert.equal(line.includes("Retry is required"), false);
  });

  test("a statement that names no queried term is not a related constraint", () => {
    assert.equal(
      relatedConstraintLine({ document, terms: ["timeout"], returnedText: "setTimeout(fn, 10);" }),
      undefined,
    );
  });

  test("a sentence with no documented requirement is not quoted", () => {
    assert.equal(
      relatedConstraintLine({
        document: { relativePath: "docs/NOTES.md", contentHash: HASH, text: "Retry is a common pattern.\n" },
        terms: ["retry"],
        returnedText: "retries",
      }),
      undefined,
    );
  });

  test("no term means no suggestion at all", () => {
    assert.equal(relatedConstraintLine({ document, terms: [], returnedText: "x" }), undefined);
  });

  test("the reported line is the document's own line number", () => {
    const line = relatedConstraintLine({
      document: { ...document, startLine: 40 },
      terms: ["retry"],
      returnedText: "x",
    });
    assert.match(String(line), /docs\/RETRY\.md line 42:/);
  });
});

describe("a plain read claims a unit only where the provider can verify one", () => {
  test("an ATX heading at the first line is a section candidate", () => {
    assert.deepEqual(readCandidate("# Project handbook\n\nIntro.\n"), {
      kind: "section",
      selector: { section: "Project handbook" },
    });
    assert.deepEqual(readCandidate("## Configuration (limits) ##\nbody\n"), {
      kind: "section",
      selector: { section: "Configuration (limits)" },
    });
  });

  test("a heading deeper in the range is not the enclosing unit", () => {
    assert.equal(readCandidate("body first\n# Later heading\n"), undefined);
  });

  test("a shell comment is not a Markdown heading", () => {
    assert.equal(readCandidate("#!/usr/bin/env bash\nset -eu\n"), undefined);
    assert.equal(readCandidate("#hashtag\n"), undefined);
  });

  test("a configuration key or table at the first line is a key candidate", () => {
    assert.deepEqual(readCandidate("service:\n  name: widget\n"), {
      kind: "key",
      selector: { propertyPath: "service" },
    });
    assert.deepEqual(readCandidate("[service.limits]\nretries = 2\n"), {
      kind: "key",
      selector: { propertyPath: "service.limits" },
    });
  });

  test("an indented key and a key that needs escaping are not candidates", () => {
    assert.equal(readCandidate("  name: widget\n"), undefined);
    assert.equal(readCandidate("a.b: 1\n"), undefined);
    assert.equal(readCandidate("export const answer = 42;\n"), undefined);
  });

  test("terms come from the key path, or from the file name for a code read", () => {
    assert.deepEqual(pathTerms("settings.json", "/service/name"), ["name"]);
    assert.deepEqual(pathTerms("values.yaml", "service.limits.retries"), ["retries"]);
    assert.deepEqual(pathTerms("src/retry-policy.ts"), ["retry", "policy"]);
    assert.deepEqual(pathTerms("src/a.ts"), []);
  });
});

describe("the surfaces this package does not annotate are documented, not silent", () => {
  test("the documented gaps are exactly the four known ones", () => {
    assert.deepEqual(AUGMENTATION_LIMITATIONS.map((entry) => entry.id).sort(), [
      "bash-search",
      "grep-augmented",
      "read-enumeration",
      "read-json-plain",
    ]);
  });

  test("the grep limitation names ADR-0012 and the augmented mode", () => {
    const grep = AUGMENTATION_LIMITATIONS.find((entry) => entry.id === "grep-augmented");
    assert.ok(grep, "the grep limitation is recorded");
    assert.match(grep.limitation, /never annotated in augmented mode/);
    assert.match(grep.reason, /ADR-0012/);
    assert.match(grep.reason, /structuredContent/);
  });

  test("every entry states the absent behaviour and its reason", () => {
    for (const entry of AUGMENTATION_LIMITATIONS) {
      assert.notEqual(entry.limitation.trim(), "");
      assert.notEqual(entry.reason.trim(), "");
    }
    assert.deepEqual([...new Set(AUGMENTATION_LIMITATIONS.map((entry) => entry.surface))].sort(), [
      "bash",
      "grep",
      "read",
    ]);
  });
});
