/**
 * SPIKE-07 question (b), YAML and TOML part: what bounded line scanning with the current
 * dependencies can prove, and which constructs it must refuse instead of guessing. Spans are
 * checked against the fixture text; the notes and problems are the honest output. See ADR-0011.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { scanToml, scanYaml, type ConfigUnit } from "./config-probe.ts";
import { sliceLines } from "./support.ts";

function unit(units: readonly ConfigUnit[], path: string): ConfigUnit {
  const found = units.find((entry) => entry.path === path);
  assert.ok(found !== undefined, `missing config path ${JSON.stringify(path)}: ${units.map((u) => u.path).join(", ")}`);
  return found;
}

/* -------------------------------------------------------------------------- */
/* YAML                                                                       */
/* -------------------------------------------------------------------------- */

test("YAML mapping keys, nested blocks and sequence items get exact line spans", () => {
  const source = [
    "service:",
    "  name: widget-service",
    "  retries: 3",
    "  tags:",
    "    - fast",
    "    - safe",
    "  limits:",
    "    retries: 2",
    "",
  ].join("\n");
  const scan = scanYaml(source);
  assert.deepEqual(scan.problems, []);
  assert.deepEqual(
    scan.units.map((entry) => [entry.kind, entry.path, entry.startLine, entry.endLine]),
    [
      ["key", "service", 1, 8],
      ["key", "service.name", 2, 2],
      ["key", "service.retries", 3, 3],
      ["key", "service.tags", 4, 6],
      ["key", "service.tags[0]", 5, 5],
      ["key", "service.tags[1]", 6, 6],
      ["key", "service.limits", 7, 8],
      ["key", "service.limits.retries", 8, 8],
    ],
  );
  assert.equal(sliceLines(source, 2, 2), "  name: widget-service");
  assert.equal(sliceLines(source, 5, 5), "    - fast");
  assert.equal(unit(scan.units, "service.tags").notes.join(","), "");
});

test("YAML block scalars and multi-line flow collections bound their block, not their value", () => {
  const source = [
    "script: |",
    "  line one",
    "  line two",
    "next: x",
    "",
    "paths: [",
    '  "a/b",',
    '  "c/d",',
    "]",
    "tail: 1",
    "",
  ].join("\n");
  const scan = scanYaml(source);
  assert.deepEqual(scan.problems, []);
  assert.deepEqual(
    scan.units.map((entry) => [entry.path, entry.startLine, entry.endLine, entry.notes.join(",")]),
    [
      ["script", 1, 3, "block-scalar"],
      // The blank line before the next key stays inside the block: the span is line-based.
      ["next", 4, 5, ""],
      ["paths", 6, 9, "flow-collection"],
      ["tail", 10, 10, ""],
    ],
  );
  assert.equal(sliceLines(source, 1, 3), "script: |\n  line one\n  line two");
  assert.equal(sliceLines(source, 6, 9), 'paths: [\n  "a/b",\n  "c/d",\n]');
});

test("YAML anchors and merge keys are reported, never expanded", () => {
  const source = ["defaults: &defaults", "  retries: 3", "service:", "  <<: *defaults", "  name: widget", ""].join(
    "\n",
  );
  const scan = scanYaml(source);
  assert.deepEqual(
    scan.units.map((entry) => [entry.path, entry.startLine, entry.endLine]),
    [
      ["defaults", 1, 2],
      ["defaults.retries", 2, 2],
      ["service", 3, 5],
      ["service.<<", 4, 4],
      ["service.name", 5, 5],
    ],
  );
  assert.equal(unit(scan.units, "defaults").notes.join(","), "anchor");
  assert.equal(unit(scan.units, "service.<<").notes.join(","), "merge-key-not-expanded,alias-not-expanded");
  // The merged value is absent: expansion needs the anchor graph, which this scan does not keep.
  assert.equal(
    scan.units.some((entry) => entry.path === "service.retries"),
    false,
  );
});

test("YAML unsafe tags are reported and not evaluated", () => {
  const source = ["payload: !!python/object:evil {}", "name: widget", ""].join("\n");
  const scan = scanYaml(source);
  assert.equal(unit(scan.units, "payload").notes.join(","), "unsafe-tag-not-evaluated");
  assert.equal(sliceLines(source, 1, 1), "payload: !!python/object:evil {}");
});

test("YAML duplicate keys are reported instead of chosen", () => {
  const source = ["retries: 1", "retries: 2", ""].join("\n");
  const scan = scanYaml(source);
  assert.deepEqual(scan.problems, ["duplicate-key:retries:1,2"]);
  assert.deepEqual(
    scan.units.map((entry) => [entry.path, entry.startLine, entry.endLine]),
    [
      ["retries", 1, 1],
      ["retries", 2, 2],
    ],
  );
});

test("a real OpenAPI document yields verified key paths for CodeGraph-invisible content", () => {
  const source = [
    "openapi: 3.1.0",
    "info:",
    "  title: Widget API",
    "  version: 1.0.0",
    "paths:",
    "  /widgets:",
    "    get:",
    "      operationId: listWidgets",
    "      responses:",
    "        '200':",
    "          description: A list of widgets",
    "",
  ].join("\n");
  const scan = scanYaml(source);
  assert.deepEqual(scan.problems, []);
  const operation = unit(scan.units, "paths./widgets.get.operationId");
  assert.deepEqual([operation.startLine, operation.endLine], [8, 8]);
  assert.equal(sliceLines(source, operation.startLine, operation.endLine), "      operationId: listWidgets");
  // Quoted keys are unquoted, so `'200'` becomes the path segment `200`.
  const description = unit(scan.units, "paths./widgets.get.responses.200.description");
  assert.equal(sliceLines(source, description.startLine, description.endLine), "          description: A list of widgets");
});

test("the probe's dotted YAML path cannot address a key that contains a dot", () => {
  const source = ['"a.b": 1', "a:", "  b: 2", ""].join("\n");
  const scan = scanYaml(source);
  // Two different values share one probe path: a documented syntax has to escape segments.
  assert.deepEqual(
    scan.units.map((entry) => [entry.path, entry.startLine, entry.endLine]),
    [
      ["a.b", 1, 1],
      ["a", 2, 3],
      ["a.b", 3, 3],
    ],
  );
});

/* -------------------------------------------------------------------------- */
/* TOML                                                                       */
/* -------------------------------------------------------------------------- */

test("TOML tables and keys get exact spans, including dotted keys", () => {
  const source = ["[service]", 'name = "widget-service"', "retries = 3", "", "limits.retries = 2", ""].join("\n");
  const scan = scanToml(source);
  assert.deepEqual(scan.problems, []);
  assert.deepEqual(
    scan.units.map((entry) => [entry.kind, entry.path, entry.startLine, entry.endLine]),
    [
      ["key", "service.name", 2, 2],
      ["key", "service.retries", 3, 3],
      ["key", "service.limits.retries", 5, 5],
      ["table", "service", 1, 5],
    ],
  );
  assert.equal(sliceLines(source, 2, 2), 'name = "widget-service"');
});

test("TOML multi-line values are bounded by string-aware scanning", () => {
  const source = [
    "retries = [",
    "  1,",
    "  2,",
    "]",
    "description = \"\"\"",
    "line one",
    "line two",
    "\"\"\"",
    'paths = ["]",',
    '  "a]b",',
    "]",
    "next = 1",
    "",
  ].join("\n");
  const scan = scanToml(source);
  assert.deepEqual(scan.problems, []);
  assert.deepEqual(
    scan.units.map((entry) => [entry.path, entry.startLine, entry.endLine, entry.notes.join(",")]),
    [
      ["retries", 1, 4, "array"],
      ["description", 5, 8, "multiline-basic-string"],
      ["paths", 9, 11, "array"],
      ["next", 12, 12, ""],
    ],
  );
  // A string-unaware `]` counter would close the array on line 9, where `"]"` appears.
  assert.equal(sliceLines(source, 9, 11), 'paths = ["]",\n  "a]b",\n]');
});

test("TOML duplicate keys are reported and array-of-tables headers are not duplicates", () => {
  const duplicate = scanToml(["retries = 1", "retries = 2", ""].join("\n"));
  assert.deepEqual(duplicate.problems, ["duplicate-key:retries:1,2"]);

  const arrayTables = ["[[plugins]]", 'name = "a"', "[[plugins]]", 'name = "b"', ""].join("\n");
  const scan = scanToml(arrayTables);
  assert.deepEqual(scan.problems, []);
  assert.deepEqual(
    scan.units
      .filter((entry) => entry.kind === "table")
      .map((entry) => [entry.path, entry.startLine, entry.endLine, entry.notes.join(",")]),
    [
      ["plugins[0]", 1, 2, "array-of-tables"],
      ["plugins[1]", 3, 4, "array-of-tables"],
    ],
  );
  assert.deepEqual(
    scan.units.filter((entry) => entry.kind === "key").map((entry) => entry.path),
    ["plugins[0].name", "plugins[1].name"],
  );
});
