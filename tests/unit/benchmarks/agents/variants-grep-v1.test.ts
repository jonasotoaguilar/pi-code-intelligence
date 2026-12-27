import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

import {
  canonicalJson,
  COMMON_F_DESCRIPTION,
  COMMON_F_FIELD_DESCRIPTION,
  DEFINITION_LINE_FORMAT,
  formatAmbiguousHeader,
  formatCompleteHeader,
  formatDefinitionLine,
  formatPartialByteBudgetHeader,
  formatPartialLimitHeader,
  formatTestsCandidatesHeader,
  formatUnknownHeader,
  getGrepVariant,
  GR3F_SURFACE,
  GR3_SURFACE,
  GR4F_SURFACE,
  GR4_SURFACE,
  GREP_ERROR_MESSAGE_UNSUPPORTED_FILTER_RELATIONS,
  GREP_ERROR_MESSAGES,
  GREP_RELATION_KINDS,
  GREP_SURFACES,
  GREP_VARIANT_IDS,
  GREP_VARIANT_IDS_MAIN,
  GREP_VARIANT_IDS_OPTIONAL,
  GREP_VARIANTS,
  grepErrorMessage,
  grepVariantSnapshot,
  grepVariantSnapshotHash,
  GR_ISOLATED_LAYER,
  HEADER_TEMPLATES,
  isExactIdentifierPattern,
  MODE_FIELD_DESCRIPTION,
  modeGuide,
  NATIVE_SURFACE_MARKER,
  neutralGuide,
  orderByRequestedOrder,
  RELATION_ORDER,
  relationsGuide,
  RELATIONS_FIELD_DESCRIPTION,
  requestedRelationOrder,
  unsupportedFilterMessage,
  validateStructuralOptions,
} from "../../../../benchmarks/agents/variants/grep-v1.ts";

const SPEC_PATH = new URL(
  "../../../../docs/research/PI_GREP_EXPERIMENTS_V1.md",
  import.meta.url,
);
const SPEC_AVAILABLE = existsSync(SPEC_PATH);
const specBytes = SPEC_AVAILABLE ? readFileSync(SPEC_PATH) : Buffer.alloc(0);
const SPEC = specBytes.toString("utf8");

function section(from: string, to: string): string {
  const start = SPEC.indexOf(from);
  assert.notEqual(start, -1, `section start not found: ${from}`);
  const end = SPEC.indexOf(to, start);
  assert.notEqual(end, -1, `section end not found: ${to}`);
  return SPEC.slice(start, end);
}

/** First JSON string literal after `marker`, decoded (handles \" escapes). */
function jsonStringAfter(marker: string, startAt = 0): string {
  const at = SPEC.indexOf(marker, startAt);
  assert.notEqual(at, -1, `marker not found in spec: ${marker}`);
  const match = /"((?:\\.|[^"\\])*)"/.exec(SPEC.slice(at + marker.length));
  assert.ok(match, `string literal not found after: ${marker}`);
  return JSON.parse(`"${match[1]}"`) as string;
}

function specSurface(arm: "GR3" | "GR4"): { promptSnippet: string; description: string } {
  const surfaceAt = SPEC.indexOf("export const surface");
  assert.notEqual(surfaceAt, -1, "surface block not found");
  const armAt = SPEC.indexOf(`${arm}: {`, surfaceAt);
  assert.notEqual(armAt, -1, `${arm} surface not found`);
  const block = SPEC.slice(armAt, SPEC.indexOf("},", armAt));
  const read = (field: string): string => {
    const match = new RegExp(`${field}:\\s*"((?:\\\\.|[^"\\\\])*)"`).exec(block);
    assert.ok(match, `${arm}.${field} not found in spec`);
    return JSON.parse(`"${match[1]}"`) as string;
  };
  return { promptSnippet: read("promptSnippet"), description: read("description") };
}

function specTextLinesAfter(marker: string): string[] {
  const at = SPEC.indexOf(marker);
  assert.notEqual(at, -1, `marker not found in spec: ${marker}`);
  const match = /```text\n([\s\S]*?)\n```/.exec(SPEC.slice(at));
  assert.ok(match, `text block not found after: ${marker}`);
  return (match[1] as string).split("\n");
}

function curlyQuoted(pattern: RegExp): string {
  const match = pattern.exec(SPEC);
  assert.ok(match, `curly-quoted spec text not found: ${pattern}`);
  return match[1] as string;
}

test("surface texts and guides equal the spec section 4 literals", { skip: SPEC_AVAILABLE ? false : "spec file not present (gitignored docs/research)" }, () => {
  const gr3 = specSurface("GR3");
  assert.equal(GR3_SURFACE.promptSnippet, gr3.promptSnippet);
  assert.equal(GR3_SURFACE.description, gr3.description);
  assert.deepEqual([...GR3_SURFACE.promptGuidelines], []);

  const gr4 = specSurface("GR4");
  assert.equal(GR4_SURFACE.promptSnippet, gr4.promptSnippet);
  assert.equal(GR4_SURFACE.description, gr4.description);
  assert.deepEqual([...GR4_SURFACE.promptGuidelines], []);

  // GR2 is native: filled from createGrepToolDefinition at arm time.
  assert.equal(NATIVE_SURFACE_MARKER, "native");
  assert.equal(GREP_SURFACES.GR2, "native");
  assert.ok(SPEC.includes("promptSnippet: native.promptSnippet"));
  assert.ok(SPEC.includes("description: native.description"));
  assert.ok(SPEC.includes("promptGuidelines: native.promptGuidelines"));

  assert.equal(modeGuide, jsonStringAfter("export const modeGuide ="));
  assert.equal(relationsGuide, jsonStringAfter("export const relationsGuide ="));
  assert.equal(neutralGuide, jsonStringAfter("export const neutralGuide ="));
});

test("field descriptions and GR3F/GR4F common texts equal the spec literals", { skip: SPEC_AVAILABLE ? false : "spec file not present (gitignored docs/research)" }, () => {
  assert.equal(
    MODE_FIELD_DESCRIPTION,
    jsonStringAfter("description:", SPEC.indexOf("modeSchema")),
  );
  assert.equal(
    RELATIONS_FIELD_DESCRIPTION,
    jsonStringAfter("description:", SPEC.indexOf("relationsSchema")),
  );
  assert.equal(
    COMMON_F_DESCRIPTION,
    curlyQuoted(/“(Search files by regex or literal text, or request code facts[^”]*)”/),
  );
  assert.equal(COMMON_F_FIELD_DESCRIPTION, curlyQuoted(/“(Omit for text matches\.)”/));
  assert.equal(GR3F_SURFACE.promptSnippet, GR3_SURFACE.promptSnippet);
  assert.equal(GR4F_SURFACE.promptSnippet, GR3_SURFACE.promptSnippet);
  assert.equal(GR3F_SURFACE.description, COMMON_F_DESCRIPTION);
  assert.equal(GR4F_SURFACE.description, COMMON_F_DESCRIPTION);
  assert.deepEqual([...GR3F_SURFACE.promptGuidelines], []);
  assert.deepEqual([...GR4F_SURFACE.promptGuidelines], []);
});

test("definition line equals the spec section 6 example", { skip: SPEC_AVAILABLE ? false : "spec file not present (gitignored docs/research)" }, () => {
  const [line] = specTextLinesAfter("GR2. Después del resultado nativo exitoso");
  assert.equal(DEFINITION_LINE_FORMAT, line);
  assert.equal(
    formatDefinitionLine("src/config.ts", 18, 31),
    DEFINITION_LINE_FORMAT,
  );
});

test("frozen headers and error messages equal the spec section 6 block", { skip: SPEC_AVAILABLE ? false : "spec file not present (gitignored docs/research)" }, () => {
  const frozen = specTextLinesAfter("Mensajes congelados.");
  assert.equal(frozen[0], HEADER_TEMPLATES.partialLimitReached);
  assert.equal(frozen[1], HEADER_TEMPLATES.unknownIndexUnavailable);
  assert.equal(frozen[2], HEADER_TEMPLATES.unknownScopeLimited);
  assert.equal(frozen[3], HEADER_TEMPLATES.ambiguous);

  // Byte-budget wording replaces "limit reached" (spec prose after the block).
  assert.ok(SPEC.includes("“byte budget reached”"));
  assert.equal(
    HEADER_TEMPLATES.partialByteBudgetReached,
    HEADER_TEMPLATES.partialLimitReached.replace("limit reached", "byte budget reached"),
  );

  const errors = frozen.slice(4);
  assert.equal(errors.length, 5);
  assert.equal(GREP_ERROR_MESSAGES.requires_identifier, errors[0]);
  assert.equal(GREP_ERROR_MESSAGES.requires_case_sensitive, errors[1]);
  assert.equal(GREP_ERROR_MESSAGES.unsupported_filter, errors[2]);
  assert.equal(GREP_ERROR_MESSAGES.invalid_context, errors[3]);
  assert.equal(GREP_ERROR_MESSAGES.invalid_limit, errors[4]);

  // GR4 wording variant: "omit relations" replaces "use text mode".
  assert.ok(
    SPEC.includes("sustituir “use text mode” por “omit relations” en unsupported_filter"),
  );
  assert.equal(
    GREP_ERROR_MESSAGE_UNSUPPORTED_FILTER_RELATIONS,
    (errors[2] as string).replace("use text mode", "omit relations"),
  );
  assert.equal(unsupportedFilterMessage("mode"), errors[2]);
  assert.equal(
    unsupportedFilterMessage("relations"),
    GREP_ERROR_MESSAGE_UNSUPPORTED_FILTER_RELATIONS,
  );
  assert.equal(grepErrorMessage("unsupported_filter", "relations"), unsupportedFilterMessage("relations"));
  assert.equal(grepErrorMessage("unsupported_filter", "mode"), errors[2]);
});

test("complete and tests-candidates headers match the spec examples", { skip: SPEC_AVAILABLE ? false : "spec file not present (gitignored docs/research)" }, () => {
  const completeLine = /^(\w+) \| complete within indexed scope \| (\d+)$/m.exec(SPEC);
  assert.ok(completeLine, "complete example line not found in spec");
  assert.equal(
    `${completeLine[1]} | complete within indexed scope | ${completeLine[2]}`,
    HEADER_TEMPLATES.complete
      .replace("{relation}", completeLine[1] as string)
      .replace("{n}", completeLine[2] as string),
  );
  assert.equal(formatCompleteHeader("callers", 2), completeLine[0]);

  const testsLine = /^tests \| candidates \| (\d+)$/m.exec(SPEC);
  assert.ok(testsLine, "tests candidates example line not found in spec");
  assert.equal(
    HEADER_TEMPLATES.testsCandidates.replace("{n}", testsLine[1] as string),
    testsLine[0],
  );
  assert.equal(formatTestsCandidatesHeader(1), testsLine[0]);
  assert.equal(formatTestsCandidatesHeader(0), "tests | candidates | 0");

  assert.equal(
    formatPartialLimitHeader("callers", 3),
    "callers | partial | 3 shown | limit reached",
  );
  assert.equal(
    formatPartialByteBudgetHeader("callers", 3),
    "callers | partial | 3 shown | byte budget reached",
  );
  assert.equal(
    formatUnknownHeader("callers", "index unavailable"),
    "callers | unknown | index unavailable",
  );
  assert.equal(
    formatUnknownHeader("callers", "scope_limited"),
    "callers | unknown | scope_limited",
  );
  assert.equal(
    formatAmbiguousHeader("definition"),
    "definition | ambiguous | narrow path to one definition",
  );
});

test("isolated GR0-GR5 layer equals the spec section 3 JSON", { skip: SPEC_AVAILABLE ? false : "spec file not present (gitignored docs/research)" }, () => {
  const match = /```json\n([\s\S]*?)\n```/.exec(section("## 3.", "## 4."));
  assert.ok(match, "section 3 JSON block not found");
  assert.ok((match[1] as string).includes('"replaceTools":["grep"]'));
  const expected = JSON.parse(match[1] as string) as unknown;
  assert.equal(canonicalJson(GR_ISOLATED_LAYER), canonicalJson(expected));
});

function collectStrings(value: unknown, out: string[]): void {
  if (typeof value === "string") {
    out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out);
  } else if (value !== null && typeof value === "object") {
    for (const item of Object.values(value)) collectStrings(item, out);
  }
}

test("no BOM, CR, trailing spaces or trailing newline in any exported literal", { skip: SPEC_AVAILABLE ? false : "spec file not present (gitignored docs/research)" }, () => {
  assert.equal(specBytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), false);
  const strings: string[] = [];
  collectStrings(
    {
      GR3_SURFACE,
      GR4_SURFACE,
      GR3F_SURFACE,
      GR4F_SURFACE,
      modeGuide,
      relationsGuide,
      neutralGuide,
      MODE_FIELD_DESCRIPTION,
      RELATIONS_FIELD_DESCRIPTION,
      COMMON_F_DESCRIPTION,
      COMMON_F_FIELD_DESCRIPTION,
      DEFINITION_LINE_FORMAT,
      HEADER_TEMPLATES,
      GREP_ERROR_MESSAGES,
      GREP_ERROR_MESSAGE_UNSUPPORTED_FILTER_RELATIONS,
      GR_ISOLATED_LAYER,
      GREP_VARIANTS,
    },
    strings,
  );
  assert.ok(strings.length > 50, "expected the full literal set to be collected");
  for (const value of strings) {
    assert.equal(value.startsWith("\uFEFF"), false, JSON.stringify(value));
    assert.equal(value.includes("\r"), false, JSON.stringify(value));
    assert.equal(value.endsWith("\n"), false, JSON.stringify(value));
    for (const line of value.split("\n")) {
      assert.equal(/[ \t]$/.test(line), false, `trailing space in ${JSON.stringify(line)}`);
    }
  }
});

const EXPECTED_MAIN_IDS = [
  "A",
  "S",
  "GR0",
  "GR1",
  "GR2",
  "GR3",
  "GR3N",
  "GR3E",
  "GR4",
  "GR4N",
  "GR4E",
  "GR5",
  "GR3F",
  "GR4F",
] as const;

test("every id in spec section 5 is present, GN pair optional", { skip: SPEC_AVAILABLE ? false : "spec file not present (gitignored docs/research)" }, () => {
  assert.deepEqual([...GREP_VARIANT_IDS_MAIN], [...EXPECTED_MAIN_IDS]);
  assert.deepEqual([...GREP_VARIANT_IDS_OPTIONAL], ["GN_G", "GN_S"]);
  assert.deepEqual(
    [...GREP_VARIANT_IDS].sort(),
    [...EXPECTED_MAIN_IDS, "GN_G", "GN_S"].sort(),
  );
  const section5 = section("## 5.", "## 6.");
  for (const id of EXPECTED_MAIN_IDS) {
    const pattern = new RegExp(`(^|[^A-Za-z0-9])${id}([^A-Za-z0-9]|$)`);
    assert.ok(pattern.test(section5), `${id} not named in section 5`);
  }
  for (const id of GREP_VARIANT_IDS_OPTIONAL) {
    assert.ok(section5.includes(id), `${id} not named in section 5`);
    assert.equal(getGrepVariant(id).optional, true);
  }
  for (const id of EXPECTED_MAIN_IDS) {
    assert.equal(getGrepVariant(id).optional, undefined, `${id} must not be optional`);
  }
  assert.equal(getGrepVariant("GR3N").base, "GR3");
  assert.equal(getGrepVariant("GR3E").base, "GR3");
  assert.equal(getGrepVariant("GR5").base, "GR3E");
  assert.equal(getGrepVariant("GN_G").base, "GR3F");
  assert.equal(getGrepVariant("GN_S").base, "GR3F");
  assert.equal(getGrepVariant("A").base, null);
  assert.equal(getGrepVariant("S").base, null);
});

// Pinned after first generating the module and checking determinism
// (recompute + repeated calls below); update only with a descriptor change.
const PINNED_HASHES: Record<string, string> = {
  A: "a260bfb61e58f84ca02f0b4c4b9f24b565a0487817f64c69aeac5ef1a7d36004",
  S: "5e4d2db61c2ef58b2c6420ebae7dea86eae2b6a1221f4349e392a7ef797f5508",
  GR0: "e78a8146a22a04734650964212568b8df15950b497d0877140a86b3c292f3985",
  GR1: "69fb02e05105d1f027d923e006e60f8a96168cb25de99dcd0cbe3374414e621c",
  GR2: "b74017915300f8e8f259420aeabb4142e75a924625a32f6e7fb2f0001d2d6656",
  GR3: "264e4ef7a071dcb704a9edf3da8f3459a96329a1b83110f889f9badf9a7cc603",
  GR3N: "948bf45067104c32b4edfaa0565cdf4a89d90cd533499e0bba40430b2b32a33a",
  GR3E: "804e1334d2243cb6a5326946d5e5f2b13653124c9e1e1319dec5477760388271",
  GR4: "57814992334f84281a14aeb2be3810a136ba196588a8b2b737f473014aec67a4",
  GR4N: "d12802afee4462b6edf78e3609cb5175e04e1dd6ce2a2fb96b9512d33be137a2",
  GR4E: "8a6359909540bac25cc787ad14a42d08b597abf18da7f41b7bc4e7cb6dac4410",
  GR5: "a76d4a9818c1a1da8653a6f493d59fb5e32dc13c612700e33edf6cf42ee64524",
  GR3F: "8d57144c44589f889d945cab28a3a3950b7ac48d4196462892b24d49e54ab25c",
  GR4F: "32485f9fe283484ccfc50681059570e8ea9c47a758ac90ba802c885e4705953c",
  GN_G: "e8e30367c3d62d24219289164d44b412cfb0f2d4f3c1a3d844fece16fbbea3f1",
  GN_S: "51383bb63f30484a5895c569840fd0a7975d9b62474cb6d32f416bd11649b60a",
};

test("snapshot hashes are stable, pinned and distinct where variants differ", () => {
  const hashes = new Set<string>();
  for (const id of GREP_VARIANT_IDS) {
    const first = grepVariantSnapshot(id);
    assert.equal(first, grepVariantSnapshot(id), `${id} snapshot not deterministic`);
    const recomputed = createHash("sha256").update(first, "utf8").digest("hex");
    assert.equal(grepVariantSnapshotHash(id), recomputed);
    assert.equal(grepVariantSnapshotHash(id), PINNED_HASHES[id], `${id} pinned hash changed`);
    assert.equal(getGrepVariant(id).snapshotHash, recomputed);
    hashes.add(recomputed);
  }
  assert.equal(hashes.size, GREP_VARIANTS.length, "distinct variants must have distinct hashes");
  assert.notEqual(grepVariantSnapshotHash("GR3F"), grepVariantSnapshotHash("GR4F"));
  assert.notEqual(grepVariantSnapshotHash("GR3"), grepVariantSnapshotHash("GR4"));
  assert.equal(canonicalJson({ b: 1, a: [{ d: 4, c: 3 }] }), '{"a":[{"c":3,"d":4}],"b":1}');
});

test("identifier check accepts exact identifiers and rejects regex", () => {
  for (const ok of ["parseConfig", "_x", "$x", "x1", "A", "a_$9"]) {
    assert.equal(isExactIdentifierPattern(ok), true, ok);
  }
  for (const bad of [
    "",
    "parse.Config",
    "parse.*",
    "9x",
    "parse-config",
    "parseConfig ",
    " parseConfig",
    "parseConfig()",
    "(parseConfig)",
    "café",
    42,
    undefined,
    null,
  ]) {
    assert.equal(isExactIdentifierPattern(bad), false, String(bad));
  }
});

function expectError(
  input: Record<string, unknown>,
  field: "mode" | "relations",
  errorKey: string,
  options?: { unsupportedFilter?: boolean },
): void {
  const result = validateStructuralOptions(input, field, options);
  assert.deepEqual(result, { ok: false, errorKey }, JSON.stringify(input));
}

test("validator: pattern must be one exact identifier", () => {
  expectError({ pattern: "parse.*" }, "mode", "requires_identifier");
  expectError({ pattern: "parse.Config", mode: "callers" }, "mode", "requires_identifier");
  expectError({ mode: "callers" }, "mode", "requires_identifier");
  expectError({ pattern: "", relations: ["callers"] }, "relations", "requires_identifier");
});

test("validator: ignoreCase true and literal false are invalid", () => {
  expectError(
    { pattern: "parseConfig", mode: "callers", ignoreCase: true },
    "mode",
    "requires_case_sensitive",
  );
  expectError(
    { pattern: "parseConfig", mode: "callers", literal: false },
    "mode",
    "requires_case_sensitive",
  );
  expectError(
    { pattern: "parseConfig", relations: ["callers"], ignoreCase: true },
    "relations",
    "requires_case_sensitive",
  );
  const ok = validateStructuralOptions(
    { pattern: "parseConfig", mode: "callers", ignoreCase: false, literal: true },
    "mode",
  );
  assert.equal(ok.ok, true);
});

test("validator: context bounds 0..5 integer", () => {
  for (const good of [0, 1, 5]) {
    assert.equal(
      validateStructuralOptions({ pattern: "parseConfig", mode: "callers", context: good }, "mode").ok,
      true,
      String(good),
    );
  }
  for (const bad of [-1, 6, 1.5, "2", true, null]) {
    expectError(
      { pattern: "parseConfig", mode: "callers", context: bad },
      "mode",
      "invalid_context",
    );
  }
});

test("validator: limit bounds 1..100 integer", () => {
  for (const good of [1, 12, 100]) {
    assert.equal(
      validateStructuralOptions({ pattern: "parseConfig", mode: "callers", limit: good }, "mode").ok,
      true,
      String(good),
    );
  }
  for (const bad of [0, -1, 101, 2.5, "40", null]) {
    expectError(
      { pattern: "parseConfig", mode: "callers", limit: bad },
      "mode",
      "invalid_limit",
    );
  }
});

test("validator: mode absent/text and single relations", () => {
  assert.deepEqual(validateStructuralOptions({ pattern: "parseConfig" }, "mode"), {
    ok: true,
    request: { structural: false, relations: [], field: "mode" },
  });
  assert.deepEqual(
    validateStructuralOptions({ pattern: "parseConfig", mode: "text" }, "mode"),
    { ok: true, request: { structural: false, relations: [], field: "mode" } },
  );
  assert.deepEqual(
    validateStructuralOptions({ pattern: "parseConfig", mode: "tests" }, "mode"),
    { ok: true, request: { structural: true, relations: ["tests"], field: "mode" } },
  );
  expectError({ pattern: "parseConfig", mode: "references" }, "mode", "invalid_mode");
  expectError({ pattern: "parseConfig", mode: "callers " }, "mode", "invalid_mode");
  expectError({ pattern: "parseConfig", mode: 3 }, "mode", "invalid_mode");
});

test("validator: relations 1..4 unique kinds, requested order preserved", () => {
  const all = validateStructuralOptions(
    { pattern: "parseConfig", relations: ["tests", "definition", "impact", "callers"] },
    "relations",
  );
  assert.deepEqual(all, {
    ok: true,
    request: {
      structural: true,
      relations: ["tests", "definition", "impact", "callers"],
      field: "relations",
    },
  });
  assert.deepEqual(validateStructuralOptions({ pattern: "parseConfig" }, "relations"), {
    ok: true,
    request: { structural: false, relations: [], field: "relations" },
  });
  expectError({ pattern: "parseConfig", relations: [] }, "relations", "invalid_relations");
  expectError(
    { pattern: "parseConfig", relations: ["callers", "callers"] },
    "relations",
    "invalid_relations",
  );
  expectError(
    { pattern: "parseConfig", relations: ["callers", "references"] },
    "relations",
    "invalid_relations",
  );
  expectError(
    { pattern: "parseConfig", relations: "callers" },
    "relations",
    "invalid_relations",
  );
  expectError(
    { pattern: "parseConfig", relations: ["definition", "callers", "tests", "impact", "callers"] },
    "relations",
    "invalid_relations",
  );
});

test("validator: unknown extra fields rejected on both variants", () => {
  expectError(
    { pattern: "parseConfig", mode: "callers", query: "x" },
    "mode",
    "unknown_field",
  );
  expectError(
    { pattern: "parseConfig", mode: "callers", relations: ["callers"] },
    "mode",
    "unknown_field",
  );
  expectError(
    { pattern: "parseConfig", relations: ["callers"], mode: "callers" },
    "relations",
    "unknown_field",
  );
  expectError(
    { pattern: "parseConfig", relations: ["callers"], offset: 3 },
    "relations",
    "unknown_field",
  );
});

test("validator: GR4 unsupported_filter wording omits relations", () => {
  expectError(
    { pattern: "parseConfig", relations: ["callers"], glob: "**/*.ts" },
    "relations",
    "unsupported_filter",
    { unsupportedFilter: true },
  );
  expectError(
    { pattern: "parseConfig", mode: "callers", glob: "**/*.ts" },
    "mode",
    "unsupported_filter",
    { unsupportedFilter: true },
  );
  // A text request is never an unsupported structural filter.
  assert.equal(
    validateStructuralOptions({ pattern: "parseConfig" }, "relations", {
      unsupportedFilter: true,
    }).ok,
    true,
  );
});

test("relation order mapping follows the spec kinds order", () => {
  assert.deepEqual([...GREP_RELATION_KINDS], ["definition", "callers", "tests", "impact"]);
  assert.equal(RELATION_ORDER.definition, 0);
  assert.equal(RELATION_ORDER.callers, 1);
  assert.equal(RELATION_ORDER.tests, 2);
  assert.equal(RELATION_ORDER.impact, 3);
  assert.equal(requestedRelationOrder(["tests", "callers"], "callers"), 1);
  assert.equal(requestedRelationOrder(["tests", "callers"], "impact"), -1);
  assert.deepEqual(
    orderByRequestedOrder(["tests", "callers"], ["callers", "tests", "impact"]),
    ["tests", "callers"],
  );
});

test("GR3F and GR4F differ only in the extra field", () => {
  const f3 = getGrepVariant("GR3F");
  const f4 = getGrepVariant("GR4F");
  assert.equal(f3.settings.extraField, "mode");
  assert.equal(f4.settings.extraField, "relations");
  assert.equal(
    canonicalJson(f3.literals.surface),
    canonicalJson(f4.literals.surface),
  );
  assert.equal(f3.literals.fieldDescription, f4.literals.fieldDescription);
  assert.equal(f3.literals.fieldDescription, COMMON_F_FIELD_DESCRIPTION);
});

test("native grep fields are allowed on structural requests", () => {
  const result = validateStructuralOptions(
    {
      pattern: "parseConfig",
      path: "src",
      glob: "*.ts",
      ignoreCase: false,
      literal: true,
      context: 2,
      limit: 12,
      relations: ["definition", "callers"],
    },
    "relations",
  );
  assert.equal(result.ok, true);
});
