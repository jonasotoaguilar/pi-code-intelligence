/**
 * SPIKE-07 question (b-ii): do JSON Pointer spans verified against the real bytes work without a
 * parser dependency? Each unit's slice is compared with `JSON.parse` of the whole document, so a
 * span that is off by one character fails here instead of in a later feature. See ADR-0011.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  escapePointerSegment,
  resolvePointer,
  scanJson,
  unescapePointerSegment,
  valueAtPointer,
  type JsonDuplicate,
  type JsonUnit,
} from "./json-probe.ts";
import { contentLines } from "./support.ts";

const DOCUMENT = [
  "{",
  '  "service": {',
  '    "name": "widget-service",',
  '    "retries": 3,',
  '    "a/b": 1,',
  '    "m~n": 2,',
  '    "a~1b": 4,',
  '    "": 3,',
  '    "unicode": "caf\\u00e9",',
  '    "flags": [true, null, 4.5e2],',
  '    "nested": {',
  '      "deep": ["x", {"k": true}]',
  "    }",
  "  },",
  '  "paths": [',
  '    "a/b",',
  '    "c/d"',
  "  ]",
  "}",
  "",
].join("\n");

function scanOk(source: string): { units: readonly JsonUnit[]; duplicates: readonly JsonDuplicate[] } {
  const scan = scanJson(source);
  assert.ok(scan.ok, `expected a successful scan: ${JSON.stringify(scan)}`);
  return scan;
}

function byPointer(units: readonly JsonUnit[]): Map<string, JsonUnit> {
  return new Map(units.map((unit) => [unit.pointer, unit]));
}

test("escaped keys, arrays and an empty key produce RFC 6901 pointers over the real bytes", () => {
  const { units } = scanOk(DOCUMENT);
  assert.deepEqual(
    units.map((unit) => unit.pointer).sort(),
    [
      "",
      "/paths",
      "/paths/0",
      "/paths/1",
      "/service",
      "/service/",
      "/service/a~01b",
      "/service/a~1b",
      "/service/flags",
      "/service/flags/0",
      "/service/flags/1",
      "/service/flags/2",
      "/service/m~0n",
      "/service/name",
      "/service/nested",
      "/service/nested/deep",
      "/service/nested/deep/0",
      "/service/nested/deep/1",
      "/service/nested/deep/1/k",
      "/service/retries",
      "/service/unicode",
    ].sort(),
  );

  const pointers = byPointer(units);
  assert.equal(pointer(units, "/service/a~1b").startLine, 5);
  assert.equal(sourceSlice(DOCUMENT, pointer(units, "/service/a~1b")), "1");
  assert.equal(sourceSlice(DOCUMENT, pointer(units, "/service/m~0n")), "2");
  // RFC 6901: a literal key `a~1b` encodes to `a~01b`, not to `a~1b`.
  assert.equal(sourceSlice(DOCUMENT, pointer(units, "/service/a~01b")), "4");
  assert.equal(sourceSlice(DOCUMENT, pointer(units, "/service/")), "3");
  assert.equal(sourceSlice(DOCUMENT, pointer(units, "/service/unicode")), '"caf\\u00e9"');
  assert.deepEqual(JSON.parse(sourceSlice(DOCUMENT, pointer(units, "/service/unicode"))), "café");
  assert.equal(pointer(units, "/paths/0").startLine, 16);
  assert.equal(sourceSlice(DOCUMENT, pointer(units, "/paths/1")), '"c/d"');
  assert.equal(pointer(units, "/service/flags/2").startLine, 10);
  assert.equal(pointers.size, 21);
});

/** The span is the document's own text: parse it and compare with the pointer's parsed value. */
test("every value span re-parses to the value its pointer names", () => {
  const { units } = scanOk(DOCUMENT);
  const parsed: unknown = JSON.parse(DOCUMENT);
  assert.ok(units.length > 0);
  for (const unit of units) {
    const text = DOCUMENT.slice(unit.startOffset, unit.endOffset);
    assert.ok(text.length > 0, `empty span for ${unit.pointer || "<root>"}`);
    assert.deepEqual(
      JSON.parse(text),
      valueAtPointer(parsed, unit.pointer),
      `span for ${unit.pointer || "<root>"} does not match JSON.parse: ${text}`,
    );
  }
  // The root span is the whole document and the nested object span keeps its formatting.
  assert.equal(DOCUMENT.slice(0, DOCUMENT.length).trimEnd(), sourceSlice(DOCUMENT, pointer(units, "")));
  assert.equal(
    sourceSlice(DOCUMENT, pointer(units, "/service/nested")),
    ['{', '      "deep": ["x", {"k": true}]', "    }"].join("\n"),
  );
});

test("line numbers follow the offsets, not a re-rendered copy", () => {
  const { units } = scanOk(DOCUMENT);
  for (const unit of units) {
    assert.equal(unit.startLine, lineOfOffset(DOCUMENT, unit.startOffset), `start line of ${unit.pointer}`);
    assert.equal(unit.endLine, lineOfOffset(DOCUMENT, Math.max(unit.startOffset, unit.endOffset - 1)));
  }
  // The multi-line object starts on line 2 and ends on line 14.
  assert.deepEqual(
    (() => {
      const service = pointer(units, "/service");
      return [service.startLine, service.endLine];
    })(),
    [2, 14],
  );
  assert.deepEqual(
    (() => {
      const array = pointer(units, "/paths");
      return [array.startLine, array.endLine];
    })(),
    [15, 18],
  );
});

test("a duplicate member name is reported and stays ambiguous", () => {
  const source = ['{', '  "retries": 1,', '  "retries": 2', "}", ""].join("\n");
  const scan = scanOk(source);
  assert.equal(scan.duplicates.length, 1);
  const duplicate = scan.duplicates[0];
  assert.ok(duplicate !== undefined);
  assert.equal(duplicate.pointer, "/retries");
  assert.deepEqual(duplicate.lines, [2, 3]);

  const matches = resolvePointer(scan.units, "/retries");
  assert.equal(matches.length, 2);
  assert.deepEqual(
    matches.map((unit) => [unit.startLine, unit.duplicate, sourceSlice(source, unit)]),
    [
      [2, true, "1"],
      [3, true, "2"],
    ],
  );
  // `JSON.parse` silently keeps the last member; the scanner does not decide for the caller.
  assert.deepEqual(JSON.parse(source), { retries: 2 });
});

test("invalid JSON returns a typed failure with a line instead of a guessed structure", () => {
  const trailingComma = scanJson('{\n  "a": 1,\n}\n');
  assert.equal(trailingComma.ok, false);
  if (!trailingComma.ok) {
    assert.equal(trailingComma.reason, "expected-member-name");
    assert.equal(trailingComma.line, 3);
  }

  const unterminated = scanJson('{"a": "x}');
  assert.equal(unterminated.ok, false);
  if (!unterminated.ok) {
    assert.equal(unterminated.reason, "unterminated-string");
    assert.equal(unterminated.line, 1);
  }

  const trailing = scanJson('{"a": 1} extra');
  assert.equal(trailing.ok, false);
  if (!trailing.ok) {
    assert.equal(trailing.reason, "trailing-content");
  }
});

test("pointer escaping round-trips the two RFC 6901 escapes", () => {
  assert.equal(escapePointerSegment("a/b"), "a~1b");
  assert.equal(escapePointerSegment("m~n"), "m~0n");
  assert.equal(escapePointerSegment("a~1b"), "a~01b");
  assert.equal(unescapePointerSegment("a~1b"), "a/b");
  assert.equal(unescapePointerSegment("m~0n"), "m~n");
  assert.equal(unescapePointerSegment("a~01b"), "a~1b");
  assert.equal(unescapePointerSegment(""), "");
});

function pointer(units: readonly JsonUnit[], value: string): JsonUnit {
  const unit = units.find((entry) => entry.pointer === value);
  assert.ok(unit !== undefined, `missing pointer ${JSON.stringify(value)}`);
  return unit;
}

function sourceSlice(source: string, unit: JsonUnit): string {
  return source.slice(unit.startOffset, unit.endOffset);
}

function lineOfOffset(source: string, offset: number): number {
  // Include the character at the offset: a slice that ends on the previous newline would lose
  // the line the character sits on.
  return contentLines(source.slice(0, offset + 1)).length;
}
