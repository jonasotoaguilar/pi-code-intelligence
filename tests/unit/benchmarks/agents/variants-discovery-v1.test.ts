import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

import {
  canonicalJson,
  CM_GUIDELINE,
  D_EDIT_GUIDELINE,
  D_READ_GUIDELINE,
  DISCOVERY_VARIANT_IDS,
  DISCOVERY_VARIANTS,
  DRIFT_WARNING,
  getVariant,
  INSPECT_V1,
  LE_GUIDELINE,
  LP2_FIRST_SENTENCE,
  LP2_GUIDELINE,
  P_GUIDELINE,
  SBSG_GUIDELINE,
  SEARCH_V1,
  variantSnapshot,
  variantSnapshotHash,
} from "../../../../benchmarks/agents/variants/discovery-v1.ts";

const SPEC_PATH = new URL("../../../../docs/research/DISCOVERY_EXPERIMENTS_V1.md", import.meta.url);
const SPEC_AVAILABLE = existsSync(SPEC_PATH);
const specBytes = SPEC_AVAILABLE ? readFileSync(SPEC_PATH) : Buffer.alloc(0);
const SPEC = specBytes.toString("utf8");

function textBlockAfter(marker: string, start = 0): string {
  const at = SPEC.indexOf(marker, start);
  assert.notEqual(at, -1, `marker not found in spec: ${marker}`);
  const match = /```text\n([\s\S]*?)\n```/.exec(SPEC.slice(at));
  assert.ok(match, `text block not found after: ${marker}`);
  return match[1] as string;
}

function tsBlockContaining(marker: string): string {
  for (const match of SPEC.matchAll(/```ts\n([\s\S]*?)\n```/g)) {
    if ((match[1] as string).includes(marker)) return match[1] as string;
  }
  assert.fail(`ts block not found containing: ${marker}`);
}

function evaluateTsObject(block: string, name: string): unknown {
  const expr = block
    .slice(block.indexOf("=") + 1)
    .replace(/as\s+const\s*;?\s*$/, "")
    .trim()
    .replace(/;$/, "");
  void name;
  return new Function(`return (${expr});`)() as unknown;
}

function specTextLiterals(): Record<string, string> {
  const dStart = SPEC.indexOf("### D · reemplazos del producto");
  assert.notEqual(dStart, -1);
  const dRead = textBlockAfter("### D · reemplazos del producto");
  const firstFence = SPEC.indexOf("```text", dStart);
  const firstClose = SPEC.indexOf("```", firstFence + 7);
  const dBlocks = [...SPEC.slice(firstClose).matchAll(/```text\n([\s\S]*?)\n```/g)].map((m) => m[1] as string);
  return {
    P_GUIDELINE: textBlockAfter("Esta es la cadena P exacta."),
    LE_GUIDELINE: textBlockAfter("LE = L1S + el siguiente único guideline alternativo."),
    CM_GUIDELINE: textBlockAfter("Único texto exacto."),
    LP2_FIRST_SENTENCE: textBlockAfter("cambiar exclusivamente la primera oración de P en LP2"),
    D_READ_GUIDELINE: dRead,
    D_EDIT_GUIDELINE: dBlocks[0] as string,
    SBSG_GUIDELINE: dBlocks[1] as string,
    DRIFT_WARNING: textBlockAfter("Texto literal:", SPEC.indexOf("## 7.")),
  };
}

const STRING_LITERALS: Record<string, string> = {
  P_GUIDELINE,
  LE_GUIDELINE,
  CM_GUIDELINE,
  LP2_FIRST_SENTENCE,
  D_READ_GUIDELINE,
  D_EDIT_GUIDELINE,
  SBSG_GUIDELINE,
  DRIFT_WARNING,
};

test("every string literal equals the spec text extracted from the spec file", { skip: SPEC_AVAILABLE ? false : "spec file not present (gitignored docs/research)" }, () => {
  const expected = specTextLiterals();
  for (const [name, value] of Object.entries(STRING_LITERALS)) {
    assert.equal(value, expected[name], `${name} differs from the spec literal`);
  }
});

test("SEARCH_V1 and INSPECT_V1 equal the spec objects extracted from the spec file", { skip: SPEC_AVAILABLE ? false : "spec file not present (gitignored docs/research)" }, () => {
  const expectedSearch = evaluateTsObject(tsBlockContaining("export const SEARCH_V1"), "SEARCH_V1");
  const expectedInspect = evaluateTsObject(tsBlockContaining("export const INSPECT_V1"), "INSPECT_V1");
  assert.equal(canonicalJson(SEARCH_V1), canonicalJson(expectedSearch));
  assert.equal(canonicalJson(INSPECT_V1), canonicalJson(expectedInspect));
});

test("no BOM, trailing spaces or trailing newline in any literal", { skip: SPEC_AVAILABLE ? false : "spec file not present (gitignored docs/research)" }, () => {
  assert.equal(specBytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), false);
  const all: string[] = [
    ...Object.values(STRING_LITERALS),
    SEARCH_V1.name,
    SEARCH_V1.promptSnippet,
    SEARCH_V1.description,
    INSPECT_V1.name,
    INSPECT_V1.promptSnippet,
    INSPECT_V1.description,
    LP2_GUIDELINE,
  ];
  for (const value of all) {
    assert.equal(value.startsWith("\uFEFF"), false, JSON.stringify(value));
    assert.equal(value.endsWith("\n"), false, JSON.stringify(value));
    assert.equal(value.endsWith("\r"), false, JSON.stringify(value));
    assert.equal(value.includes("\r"), false, JSON.stringify(value));
    for (const line of value.split("\n")) {
      assert.equal(/[ \t]$/.test(line), false, `trailing space in ${JSON.stringify(line)}`);
    }
  }
});

test("LP2_GUIDELINE swaps only the first sentence of P, preserving the rest", () => {
  const pFirstEnd = P_GUIDELINE.indexOf(".");
  assert.ok(LP2_GUIDELINE.startsWith(LP2_FIRST_SENTENCE));
  assert.equal(LP2_GUIDELINE.slice(LP2_FIRST_SENTENCE.length), P_GUIDELINE.slice(pFirstEnd + 1));
});

const EXPECTED_IDS = [
  "SP", "L0S", "L1S", "LD", "LG", "LP", "LE", "LN", "LR", "LPR",
  "E0", "G0", "G1", "G2", "I", "IL", "CM", "LP2", "RE", "D", "DR",
  "DE", "SEDG", "SBSG",
] as const;

test("every id named in sections 4 and 6 of the spec is present", { skip: SPEC_AVAILABLE ? false : "spec file not present (gitignored docs/research)" }, () => {
  assert.deepEqual([...DISCOVERY_VARIANT_IDS].sort(), [...EXPECTED_IDS].sort());
  const section4 = SPEC.slice(SPEC.indexOf("## 4."), SPEC.indexOf("## 5."));
  const section6 = SPEC.slice(SPEC.indexOf("## 6."), SPEC.indexOf("## 7."));
  for (const id of EXPECTED_IDS) {
    const pattern = new RegExp(`(^|[^A-Za-z0-9])${id}([^A-Za-z0-9]|$)`);
    assert.ok(pattern.test(section4) || pattern.test(section6), `${id} not named in spec sections 4/6`);
  }
  const e0 = getVariant("E0");
  assert.equal(e0.base, "A");
  assert.match(e0.description, /zero extra tools/i);
});

// Pinned after first generating the module and checking determinism
// (recompute + repeated calls below); update only with the descriptor change.
const PINNED_HASHES: Record<string, string> = {
  SP: "96a4148b56da625757591c5d56c6bc7a558c4717ce3bd933ba8631af47612b64",
  L0S: "c7d73d78b897433a3e824ffc7d50a05550bac0a26e00d41021e92ca4578480e8",
  LD: "434c4d6aa14fa9fb68d2402a3131e96c22c764d9a312562528de08ff78c3af47",
  LG: "1f4a020619bdb3e60af2268af88b4ada229ca7a3923ee7598cffc6ced2a1b754",
  L1S: "6805293cbcf8a54a4ddbf844cef469c8ae3d5c2ca818404aed13cf9ee60d1faf",
  LP: "a571571ba36f507e1941d1c10139f83691d859e1583656e450775b8f208fd5f7",
  LE: "a64e6bce7ba3c90a82f4ea91e0a5a7723735a7197b1532694b9258f92441ea43",
  LN: "a9ba48331773bb75ca0812950e7ce9f40d3a11faa7ad6b239d9141f74b9ae9e9",
  LR: "2ef995eb44f76c42a5d4cfe1b0f41d32cc3a19c60d548936ba7e43782644a738",
  LPR: "3e24ddbb9451b11f77cc232aee1c7bb289518f24fda65fdad5d114b3d993d511",
  E0: "2c8b25d8d8d374bfd2313161b72db276d652798e0bf7801fd77e25536a83b780",
  G0: "bc9e1683ac0c84042d53766e82e447e68a68536a3fb334ccd4b5154cb396d747",
  G1: "233e843600a91e0157bef2492f974db65920795a8c838733429f7cfdcb4d81f6",
  G2: "518030434bcd291f0bb8a445504e5d273940c9eaa08427eeb19430e38b11ba07",
  I: "803df3000a003f3147edfc983b6e6fbd4a63167752b8245f42e65b623bc17b2c",
  IL: "9166c88c51c0637d5a7d5aaa2603a9df5e8bfc1f085773ca9a6a7a7cf03e14bb",
  CM: "b163f8f1a6ba0ae7b6b65221d7927195469bef50bc00a5f3217a24f066dc224e",
  LP2: "9eaaeee8e20b79f4e729f1520082995b29901f94cd3a9b2c15c018e389d122e3",
  RE: "491d8060208f2de61f259ae5ead5179d69c0fb9f9cfbd1a16fa3a441e45baa75",
  DR: "2a9f29ecb3b536e96524ad14253e312bdccbfad4d0b31b67e1cbd88cc6c73410",
  DE: "0d64e020bb5ed475d14bff4455a79bd01da479e150073ca0f5df719a6f02a42f",
  D: "28d2cbc523bf32dd1d4436ec4c4b62bf9c5f7aa25f7a4b20418610923d9f3ecf",
  SEDG: "18b312ff061a120470e3eec60dffe0dc1c7a796df0ff7bacaa33e43c65c0415a",
  SBSG: "d7033703c31c7292af8853ce755b83502e124f0259a13df9d93563794c6777ce",
};

test("snapshot hashes are deterministic, pinned, and differ between variants", () => {
  const hashes = new Set<string>();
  for (const id of DISCOVERY_VARIANT_IDS) {
    const first = variantSnapshot(id);
    const second = variantSnapshot(id);
    assert.equal(first, second, `${id} snapshot not deterministic`);
    const recomputed = createHash("sha256").update(first, "utf8").digest("hex");
    assert.equal(variantSnapshotHash(id), recomputed, `${id} hash is not SHA-256 of its snapshot`);
    assert.equal(variantSnapshotHash(id), PINNED_HASHES[id], `${id} pinned hash changed`);
    assert.equal(getVariant(id).snapshotHash, recomputed);
    hashes.add(recomputed);
  }
  assert.equal(hashes.size, DISCOVERY_VARIANT_IDS.length, "distinct variants must have distinct hashes");
});

test("canonicalJson sorts keys recursively and preserves array order", () => {
  assert.equal(canonicalJson({ b: 1, a: [{ d: 4, c: 3 }] }), '{"a":[{"c":3,"d":4}],"b":1}');
  assert.equal(canonicalJson(["b", "a"]), '["b","a"]');
  assert.equal(DISCOVERY_VARIANTS.length, EXPECTED_IDS.length);
});
