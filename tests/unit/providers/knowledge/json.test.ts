/**
 * JSON extraction (TECHNICAL_SPEC §3.2, ADR-0011 (b-ii)): RFC 6901 pointers resolving to the
 * exact source slice, escaped segments, arrays, duplicate keys reported and malformed input
 * degrading to exact lines instead of a guessed structure.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import type { Evidence } from "../../../../contracts/evidence.ts";
import { createKnowledgeProvider } from "../../../../lib/providers/knowledge/index.ts";
import {
  SETTINGS_JSON,
  contextFor,
  itemsOf,
  limitsOf,
  makeTempTree,
  sha256Hex,
  sliceRange,
} from "./support.ts";

async function extractPointer(
  json: string,
  pointer: string | undefined,
): Promise<{ outcome: Awaited<ReturnType<ReturnType<typeof createKnowledgeProvider>["extract"]>>; item?: Evidence }> {
  const tree = makeTempTree("pi-knowledge-json-");
  try {
    tree.write("config/settings.json", json);
    const provider = createKnowledgeProvider();
    const outcome = await provider.extract(contextFor(tree.root), {
      relativePath: "config/settings.json",
      ...(pointer === undefined ? {} : { selector: { propertyPath: pointer } }),
    });
    if (!("value" in outcome)) {
      return { outcome };
    }
    const item = outcome.value.items[0];
    return item === undefined ? { outcome } : { outcome, item };
  } finally {
    tree.cleanup();
  }
}

test("a pointer returns the exact source slice of its value", async () => {
  const { outcome, item } = await extractPointer(SETTINGS_JSON, "/service/name");
  assert.equal(outcome.status, "ok");
  assert.ok(item !== undefined);
  assert.equal(item.kind, "configuration");
  assert.equal((item as { text: string }).text, '"widget-service"');
  assert.equal(item.refs[0]?.unit?.propertyPath, "/service/name");
  assert.equal(item.refs[0]?.unit?.extraction, "structured");
  assert.equal(item.refs[0]?.unit?.parser, "json/1");
  assert.equal(item.provenance.extraction, "json-pointer/1");
  assert.equal(item.refs[0]?.contentHash, sha256Hex(SETTINGS_JSON));
  assert.deepEqual([item.refs[0]?.startLine, item.refs[0]?.endLine], [3, 3]);
  assert.deepEqual(
    itemsOf(outcome).map((entry) => entry.refs[0]?.unit?.propertyPath),
    ["/service/name"],
  );
});

test("escaped pointer segments, an empty key and arrays all resolve", async () => {
  const cases: ReadonlyArray<readonly [string, string, number]> = [
    ["/service/a~1b", "1", 4],
    ["/service/m~0n", "2", 5],
    ["/service/a~01b", "3", 6],
    ["/service/", "4", 7],
    ["/paths/1", '"/widgets/{id}"', 12],
    ["/service/flags/2", "null", 8],
  ];
  for (const [pointer, text, line] of cases) {
    const { outcome, item } = await extractPointer(SETTINGS_JSON, pointer);
    assert.equal(outcome.status, "ok", pointer);
    assert.ok(item !== undefined);
    assert.equal((item as { text: string }).text, text, pointer);
    assert.deepEqual([item.refs[0]?.startLine, item.refs[0]?.endLine], [line, line], pointer);
  }
});

test("the root pointer is the whole document and stays the file's own bytes", async () => {
  const { outcome, item } = await extractPointer(SETTINGS_JSON, "");
  assert.equal(outcome.status, "ok");
  assert.ok(item !== undefined);
  // The root value's own slice: the document without the trailing newline after its last byte.
  assert.equal((item as { text: string }).text, SETTINGS_JSON.replace(/\n$/, ""));
  assert.deepEqual([item.refs[0]?.startLine, item.refs[0]?.endLine], [1, 14]);
  assert.equal(item.refs[0]?.unit?.propertyPath, "");
});

test("a value that only exists through an escape keeps its verbatim form", async () => {
  const escaped = '{\n  "caf\\u00e9": "x"\n}\n';
  const { outcome, item } = await extractPointer(escaped, "/café");
  assert.equal(outcome.status, "ok");
  assert.ok(item !== undefined);
  assert.equal((item as { text: string }).text, '"x"');
  assert.equal(escaped.includes("\\u00e9"), true);
});

test("a duplicate key returns both spans and never picks one", async () => {
  const duplicate = '{\n  "retries": 1,\n  "retries": 2\n}\n';
  const { outcome, item } = await extractPointer(duplicate, "/retries");
  assert.equal(outcome.status, "partial");
  const items = itemsOf(outcome);
  assert.equal(items.length, 2);
  assert.deepEqual(
    items.map((entry) => (entry as { text: string }).text),
    ["1", "2"],
  );
  assert.deepEqual(
    items.map((entry) => entry.refs[0]?.startLine),
    [2, 3],
  );
  assert.deepEqual(
    items.map((entry) => entry.confidence),
    ["ambiguous", "ambiguous"],
  );
  assert.deepEqual([...limitsOf(outcome)], ["duplicate-key:/retries"]);
  assert.ok(item !== undefined);
});

test("malformed JSON degrades to exact lines with the parser failure named", async () => {
  const malformed = '{\n  "a": 1,\n  "b": 2,\n}\n';
  const { outcome, item } = await extractPointer(malformed, undefined);
  assert.equal(outcome.status, "partial");
  assert.deepEqual([...limitsOf(outcome)], ["json-parse-error:expected-member-name@line:4"]);
  assert.ok(item !== undefined);
  assert.equal(item.provenance.extraction, "lines/1");
  assert.equal(item.refs[0]?.unit?.extraction, "line-fallback");
  assert.equal((item as { text: string }).text, malformed);
});

test("an absent pointer is no matches and an invalid pointer is unsupported", async () => {
  const missing = await extractPointer(SETTINGS_JSON, "/service/unknown");
  assert.equal(missing.outcome.status, "no-matches");

  const invalid = await extractPointer(SETTINGS_JSON, "service/name");
  assert.equal(invalid.outcome.status, "unsupported");
  assert.equal(invalid.outcome.status === "unsupported" ? invalid.outcome.capability : undefined, "knowledge:json-pointer");
});

test("a section selector is unsupported for JSON instead of being guessed", async () => {
  const tree = makeTempTree("pi-knowledge-json-section-");
  try {
    tree.write("config/settings.json", "{\n  \"retries\": 3\n}\n");
    const provider = createKnowledgeProvider();
    const outcome = await provider.extract(contextFor(tree.root), {
      relativePath: "config/settings.json",
      selector: { section: "Retries" },
    });
    assert.equal(outcome.status, "unsupported");
    assert.equal(outcome.status === "unsupported" ? outcome.capability : undefined, "knowledge:section");
  } finally {
    tree.cleanup();
  }
});

test("a line selector on JSON is labelled a fallback", async () => {
  const tree = makeTempTree("pi-knowledge-json-lines-");
  try {
    tree.write("config/settings.json", SETTINGS_JSON);
    const provider = createKnowledgeProvider();
    const outcome = await provider.extract(contextFor(tree.root), {
      relativePath: "config/settings.json",
      selector: { lines: { from: 10, to: 13 } },
    });
    assert.equal(outcome.status, "ok");
    const item = itemsOf(outcome)[0];
    assert.ok(item !== undefined);
    assert.equal(item.provenance.extraction, "lines/1");
    assert.equal(item.refs[0]?.unit?.extraction, "line-fallback");
    assert.equal((item as { text: string }).text, sliceRange(SETTINGS_JSON, 10, 13));
  } finally {
    tree.cleanup();
  }
});
