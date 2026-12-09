/**
 * YAML and TOML extraction (TECHNICAL_SPEC §3.2, ADR-0011 (b-iii)): bounded line-aware key paths
 * that return verified source ranges and report what they cannot prove — anchors, aliases, merge
 * keys, unsafe tags, duplicate keys and subtables — instead of inventing structure.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import type { Evidence, EvidenceOutcome } from "../../../../contracts/evidence.ts";
import { createKnowledgeProvider } from "../../../../lib/providers/knowledge/index.ts";
import {
  PYPROJECT_TOML,
  VALUES_YAML,
  contextFor,
  itemsOf,
  limitsOf,
  makeTempTree,
  sliceRange,
  unresolvedOf,
} from "./support.ts";

interface Extraction {
  outcome: EvidenceOutcome;
  item?: Evidence;
}

async function extractPath(
  relativePath: string,
  source: string,
  propertyPath: string | undefined,
): Promise<Extraction> {
  const tree = makeTempTree("pi-knowledge-config-");
  try {
    tree.write(relativePath, source);
    const provider = createKnowledgeProvider();
    const outcome = await provider.extract(contextFor(tree.root), {
      relativePath,
      ...(propertyPath === undefined ? {} : { selector: { propertyPath } }),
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

function textOf(item: Evidence | undefined): string {
  assert.ok(item !== undefined, "no evidence item");
  return (item as { text: string }).text;
}

/* -------------------------------------------------------------------------- */
/* YAML                                                                       */
/* -------------------------------------------------------------------------- */

test("YAML mapping keys, nested blocks and sequence items get exact spans", async () => {
  const cases: ReadonlyArray<readonly [string, string, number, number]> = [
    ["service.name", sliceRange(VALUES_YAML, 2, 2), 2, 2],
    ["service.tags", sliceRange(VALUES_YAML, 4, 6), 4, 6],
    ["service.tags[0]", sliceRange(VALUES_YAML, 5, 5), 5, 5],
    ["service.limits.retries", sliceRange(VALUES_YAML, 8, 8), 8, 8],
  ];
  for (const [propertyPath, text, startLine, endLine] of cases) {
    const { outcome, item } = await extractPath("config/values.yaml", VALUES_YAML, propertyPath);
    assert.equal(outcome.status, "ok", propertyPath);
    assert.equal(textOf(item), text, propertyPath);
    assert.deepEqual([item?.refs[0]?.startLine, item?.refs[0]?.endLine], [startLine, endLine], propertyPath);
    assert.equal(item?.refs[0]?.unit?.propertyPath, propertyPath);
    assert.equal(item?.refs[0]?.unit?.parser, "yaml-keys/1");
    assert.equal(item?.refs[0]?.unit?.extraction, "structured");
    assert.equal(item?.provenance.extraction, "yaml-keys/1");
    assert.equal(item?.refs[0]?.contentKind, "config");
  }
});

test("YAML block scalars and flow collections bound their block and say the value is not parsed", async () => {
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

  const script = await extractPath("config/deploy.yaml", source, "script");
  assert.equal(script.outcome.status, "ok");
  assert.equal(textOf(script.item), sliceRange(source, 1, 3));
  assert.deepEqual([...unresolvedOf(script.outcome)], ["block-scalar:script"]);

  const paths = await extractPath("config/deploy.yaml", source, "paths");
  assert.equal(paths.outcome.status, "ok");
  assert.equal(textOf(paths.item), sliceRange(source, 6, 9));
  assert.deepEqual([...unresolvedOf(paths.outcome)], ["flow-collection:paths"]);
});

test("YAML anchors are reported, merge keys are not expanded, and aliases are never resolved", async () => {
  const merged = ["defaults: &defaults", "  retries: 3", "service:", "  <<: *defaults", "  name: widget", ""].join(
    "\n",
  );

  const anchor = await extractPath("config/merged.yaml", merged, "defaults");
  assert.equal(anchor.outcome.status, "ok");
  assert.equal(textOf(anchor.item), sliceRange(merged, 1, 2));
  assert.deepEqual([...unresolvedOf(anchor.outcome)], ["anchor:defaults"]);

  const name = await extractPath("config/merged.yaml", merged, "service.name");
  assert.equal(name.outcome.status, "ok");
  assert.equal(textOf(name.item), sliceRange(merged, 5, 5));

  for (const propertyPath of ["service.retries", "service.<<"]) {
    const merge = await extractPath("config/merged.yaml", merged, propertyPath);
    assert.equal(merge.outcome.status, "unsupported", propertyPath);
    assert.equal(
      merge.outcome.status === "unsupported" ? merge.outcome.capability : undefined,
      "knowledge:yaml-merge-key",
      propertyPath,
    );
  }

  const aliased = ["defaults: &defaults", "  retries: 3", "service:", "  retries: *defaults.retries", ""].join("\n");
  const alias = await extractPath("config/alias.yaml", aliased, "service.retries");
  assert.equal(alias.outcome.status, "partial");
  assert.deepEqual([...limitsOf(alias.outcome)], ["alias-not-expanded"]);
  assert.equal(alias.item?.refs[0]?.unit?.extraction, "line-fallback");
  assert.equal(textOf(alias.item), sliceRange(aliased, 4, 4));
});

test("a YAML unsafe tag is reported and never evaluated", async () => {
  const source = ["payload: !!python/object:evil {}", "name: widget", ""].join("\n");
  const { outcome, item } = await extractPath("config/tagged.yaml", source, "payload");

  assert.equal(outcome.status, "partial");
  assert.deepEqual([...limitsOf(outcome)], ["unsafe-tag-not-evaluated"]);
  assert.equal(item?.refs[0]?.unit?.extraction, "line-fallback");
  assert.equal(textOf(item), sliceRange(source, 1, 1));
});

test("YAML duplicate keys list both spans and choose neither", async () => {
  const source = ["retries: 1", "retries: 2", ""].join("\n");
  const { outcome } = await extractPath("config/duplicate.yaml", source, "retries");

  assert.equal(outcome.status, "partial");
  assert.deepEqual(
    itemsOf(outcome).map((item) => (item as { text: string }).text),
    [sliceRange(source, 1, 1), sliceRange(source, 2, 2)],
  );
  assert.deepEqual(
    itemsOf(outcome).map((item) => item.refs[0]?.startLine),
    [1, 2],
  );
  assert.deepEqual([...limitsOf(outcome)], ["duplicate-key:retries:1,2"]);
});

test("a dotted YAML key is addressable by escaping the dot", async () => {
  const source = ['"a.b": 1', "a:", "  b: 2", ""].join("\n");

  const literal = await extractPath("config/dotted.yaml", source, "a\\.b");
  assert.equal(literal.outcome.status, "ok");
  assert.equal(textOf(literal.item), sliceRange(source, 1, 1));

  const nested = await extractPath("config/dotted.yaml", source, "a.b");
  assert.equal(nested.outcome.status, "ok");
  assert.equal(textOf(nested.item), sliceRange(source, 3, 3));
});

test("malformed YAML falls back to exact lines with the problem named", async () => {
  const source = ["service:", "\tname: widget", ""].join("\n");
  const { outcome, item } = await extractPath("config/broken.yaml", source, undefined);

  assert.equal(outcome.status, "partial");
  assert.deepEqual([...limitsOf(outcome)], ["yaml-parse-problem:tab-indentation:2"]);
  assert.equal(item?.refs[0]?.unit?.extraction, "line-fallback");
  assert.equal(textOf(item), source);
});

test("an absent YAML path is no matches", async () => {
  const { outcome } = await extractPath("config/values.yaml", VALUES_YAML, "service.absent");
  assert.equal(outcome.status, "no-matches");
});

/* -------------------------------------------------------------------------- */
/* TOML                                                                       */
/* -------------------------------------------------------------------------- */

test("TOML tables and dotted keys get exact spans", async () => {
  const cases: ReadonlyArray<readonly [string, string, number, number]> = [
    ["service.name", sliceRange(PYPROJECT_TOML, 2, 2), 2, 2],
    ["service.retries", sliceRange(PYPROJECT_TOML, 3, 3), 3, 3],
    ["service.limits.retries", sliceRange(PYPROJECT_TOML, 5, 5), 5, 5],
    ["service", sliceRange(PYPROJECT_TOML, 1, 5), 1, 5],
  ];
  for (const [propertyPath, text, startLine, endLine] of cases) {
    const { outcome, item } = await extractPath("config/pyproject.toml", PYPROJECT_TOML, propertyPath);
    assert.equal(outcome.status, "ok", propertyPath);
    assert.equal(textOf(item), text, propertyPath);
    assert.deepEqual([item?.refs[0]?.startLine, item?.refs[0]?.endLine], [startLine, endLine], propertyPath);
    assert.equal(item?.refs[0]?.unit?.propertyPath, propertyPath);
    assert.equal(item?.refs[0]?.unit?.parser, "toml-keys/1");
    assert.equal(item?.provenance.extraction, "toml-keys/1");
  }
});

test("TOML multi-line values are bounded by string-aware scanning", async () => {
  const source = [
    "retries = [",
    "  1,",
    "  2,",
    "]",
    'description = """',
    "line one",
    "line two",
    '"""',
    'paths = ["]",',
    '  "a]b",',
    "]",
    "next = 1",
    "",
  ].join("\n");

  const cases: ReadonlyArray<readonly [string, string, number, number]> = [
    ["retries", sliceRange(source, 1, 4), 1, 4],
    ["description", sliceRange(source, 5, 8), 5, 8],
    ["paths", sliceRange(source, 9, 11), 9, 11],
    ["next", sliceRange(source, 12, 12), 12, 12],
  ];
  for (const [propertyPath, text, startLine, endLine] of cases) {
    const { outcome, item } = await extractPath("config/multi.toml", source, propertyPath);
    assert.equal(outcome.status, "ok", propertyPath);
    assert.equal(textOf(item), text, propertyPath);
    assert.deepEqual([item?.refs[0]?.startLine, item?.refs[0]?.endLine], [startLine, endLine], propertyPath);
  }
});

test("TOML duplicate keys list both spans, and arrays of tables stay separate", async () => {
  const duplicateSource = "retries = 1\nretries = 2\n";
  const duplicate = await extractPath("config/duplicate.toml", duplicateSource, "retries");
  assert.equal(duplicate.outcome.status, "partial");
  assert.deepEqual(
    itemsOf(duplicate.outcome).map((item) => (item as { text: string }).text),
    [sliceRange(duplicateSource, 1, 1), sliceRange(duplicateSource, 2, 2)],
  );
  assert.deepEqual([...limitsOf(duplicate.outcome)], ["duplicate-key:retries:1,2"]);

  const arrayTables = ["[[plugins]]", 'name = "a"', "[[plugins]]", 'name = "b"', ""].join("\n");
  const first = await extractPath("config/plugins.toml", arrayTables, "plugins[0].name");
  assert.equal(first.outcome.status, "ok");
  assert.equal(textOf(first.item), sliceRange(arrayTables, 2, 2));
  const second = await extractPath("config/plugins.toml", arrayTables, "plugins[1].name");
  assert.equal(second.outcome.status, "ok");
  assert.equal(textOf(second.item), sliceRange(arrayTables, 4, 4));
});

test("a TOML subtable below an array of tables is unsupported, not flattened", async () => {
  const source = ["[[plugins]]", 'name = "a"', "[plugins.meta]", "enabled = true", ""].join("\n");
  const { outcome } = await extractPath("config/subtable.toml", source, "plugins[0].meta");

  assert.equal(outcome.status, "unsupported");
  assert.equal(
    outcome.status === "unsupported" ? outcome.capability : undefined,
    "knowledge:toml-subtable-under-array",
  );
});

test("malformed TOML falls back to exact lines with the problem named", async () => {
  const source = ["service", "retries = 1", ""].join("\n");
  const { outcome, item } = await extractPath("config/broken.toml", source, undefined);

  assert.equal(outcome.status, "partial");
  assert.deepEqual([...limitsOf(outcome)], ["toml-parse-problem:unsupported-line:1"]);
  assert.equal(item?.refs[0]?.unit?.extraction, "line-fallback");
  assert.equal(textOf(item), source);
});

test("an absent TOML path is no matches", async () => {
  const { outcome } = await extractPath("config/pyproject.toml", PYPROJECT_TOML, "service.absent");
  assert.equal(outcome.status, "no-matches");
});
