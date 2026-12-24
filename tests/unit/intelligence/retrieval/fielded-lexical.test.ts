/**
 * ADR-0018 T3: code-aware tokenizer + in-memory fielded BM25-like index,
 * field weights/ablation, explanatory routing honesty.
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  ablateFieldWeights,
  classifyLexicalQuery,
  createFieldedLexicalIndex,
  DEFAULT_FIELD_WEIGHTS,
  searchFieldedLexical,
  tokenizeCodeText,
} from "../../../../lib/intelligence/retrieval/fielded-lexical.ts";

describe("code-aware tokenizer", () => {
  test("splits camelCase, snake_case, kebab, acronyms and digits", () => {
    const toks = tokenizeCodeText("validateSessionToken snake_case_name kebab-name HTTPServer2 oauth2Token");
    assert.ok(toks.includes("validate"));
    assert.ok(toks.includes("session"));
    assert.ok(toks.includes("token"));
    assert.ok(toks.includes("validatesessiontoken"));
    assert.ok(toks.includes("snake"));
    assert.ok(toks.includes("kebab"));
    assert.ok(toks.includes("http"));
    assert.ok(toks.includes("server"));
    assert.ok(toks.includes("oauth"));
  });

  test("qualified/dotted paths tokenize to pieces and the joined form", () => {
    const toks = tokenizeCodeText("auth.tokens.validateSession mod::ExpiryChecker");
    assert.ok(toks.includes("auth"));
    assert.ok(toks.includes("tokens"));
    assert.ok(toks.includes("validate"));
    assert.ok(toks.includes("expiry"));
    assert.ok(toks.includes("checker"));
  });

  test("Unicode prose survives and terms are bounded", () => {
    const toks = tokenizeCodeText("résumé café-token über");
    assert.ok(toks.some((t) => t.includes("café") || t.includes("caf")));
    const long = tokenizeCodeText("x".repeat(200) + " validate", { maxTerms: 4 });
    assert.ok(long.length <= 60);
    assert.ok(long.every((t) => t.length <= 64));
  });
});

const DOCS = [
  {
    id: "a", path: "src/auth.ts", name: "validateSessionToken", kind: "function",
    signature: "function validateSessionToken(token: string): boolean",
    docs: "Validates a session token before refresh and checks expiry.",
    comments: "TODO: replace regex expiry check GH-12",
    code: "export function validateSessionToken(token) { return token.length > 0; }",
  },
  {
    id: "b", path: "src/cart.ts", name: "computeCartTotal", kind: "function",
    signature: "function computeCartTotal(items: Item[]): number",
    docs: "Computes the shopping cart total including tax.",
    comments: "",
    code: "export function computeCartTotal(items) { return items.reduce(sum); }",
  },
  {
    id: "c", path: "src/ghost.ts", name: "renderBanner", kind: "function",
    signature: "function renderBanner(): void",
    docs: "",
    comments: "zebras migrate seasonally across the fictional savanna",
    code: "export function renderBanner() { return null; }",
  },
];

describe("fielded lexical index", () => {
  test("explanatory prose hits the documented symbol first via docs field", () => {
    const index = createFieldedLexicalIndex(DOCS);
    const hits = searchFieldedLexical(index, "session token expiry validation before refresh check");
    assert.ok(hits.length > 0);
    assert.equal(hits[0]?.id, "a");
    assert.ok((hits[0]?.fieldScores.docs ?? 0) > 0);
  });

  test("comment-only query hits through comments field; code field does not leak for unrelated doc", () => {
    const index = createFieldedLexicalIndex(DOCS);
    const hits = index.search("zebras savanna migration seasonal");
    assert.equal(hits[0]?.id, "c");
    assert.ok((hits[0]?.fieldScores.comments ?? 0) > 0);
    const todo = index.search("TODO expiry");
    assert.ok(todo.some((h) => h.id === "a" && (h.fieldScores.comments ?? 0) > 0));
  });

  test("name field dominates for symbol-shaped terms; weights are frozen defaults", () => {
    assert.equal(DEFAULT_FIELD_WEIGHTS.name > DEFAULT_FIELD_WEIGHTS.code, true);
    const index = createFieldedLexicalIndex(DOCS);
    assert.equal(index.search("validateSessionToken")[0]?.id, "a");
    assert.equal(index.search("computeCartTotal")[0]?.id, "b");
  });

  test("ablation: zeroing docs removes the doc-only hit; zeroing all prose fields leaves no hit", () => {
    const index = createFieldedLexicalIndex(DOCS);
    const q = "shopping cart total including tax";
    assert.equal(index.search(q)[0]?.id, "b");
    const noDocs = index.search(q, { weights: ablateFieldWeights(undefined, "docs") });
    // name/signature/path/code may still weakly hit; docs-only terms must drop out
    assert.ok(!noDocs.some((h) => (h.fieldScores.docs ?? 0) > 0));
    const proseOnly = index.search("including tax", { weights: ablateFieldWeights(undefined, "docs", "comments", "code", "signature", "path") });
    assert.deepEqual(proseOnly.map((h) => h.id), []);
    assert.deepEqual(ablateFieldWeights({ docs: 9 }, "docs").docs, 0);
  });

  test("deterministic offline ablation metric: docs field improves prose top-1", () => {
    const index = createFieldedLexicalIndex(DOCS);
    const cases: readonly { readonly query: string; readonly expected: string }[] = [
      { query: "session token expiry before refresh", expected: "a" },
      { query: "shopping cart total including tax", expected: "b" },
      { query: "zebras migrate seasonally savanna", expected: "c" },
    ];
    const top1 = (weights?: Parameters<typeof index.search>[1]): number =>
      cases.filter((c) => index.search(c.query, weights)[0]?.id === c.expected).length;
    const full = top1();
    const ablated = top1({ weights: ablateFieldWeights(undefined, "docs", "comments") });
    assert.equal(full, cases.length);
    assert.ok(ablated < full, `ablating docs+comments must hurt (${ablated} < ${full})`);
    // determinism: identical repeat search
    assert.deepEqual(index.search("session token expiry"), index.search("session token expiry"));
  });

  test("dedupe by id, caps bound the index, empty query is empty", () => {
    const index = createFieldedLexicalIndex([...DOCS, DOCS[0] as (typeof DOCS)[number]], { maxDocuments: 10 });
    assert.equal(index.stats.documents, 3);
    assert.equal(index.stats.duplicatesSkipped, 1);
    assert.deepEqual(index.search(""), []);
    assert.deepEqual(index.search("   "), []);
    const capped = createFieldedLexicalIndex(DOCS, { maxDocuments: 2 });
    assert.equal(capped.stats.documents, 2);
    assert.equal(capped.stats.truncated, true);
    assert.ok(capped.limits.some((l) => l.includes("truncated")));
  });
});

describe("explanatory vs code-shaped routing", () => {
  test("classifyLexicalQuery keeps code-shaped queries code-shaped", () => {
    assert.equal(classifyLexicalQuery("validateSessionToken"), "code-shaped");
    assert.equal(classifyLexicalQuery("auth.tokens.validate"), "code-shaped");
    assert.equal(classifyLexicalQuery("mod::ExpiryChecker"), "code-shaped");
    assert.equal(classifyLexicalQuery("snake_case_name"), "code-shaped");
    assert.equal(classifyLexicalQuery("which function validates session token expiry?"), "explanatory");
    assert.equal(classifyLexicalQuery("TODO expiry handling"), "explanatory");
    assert.equal(classifyLexicalQuery("fixme in the auth module"), "explanatory");
    assert.equal(classifyLexicalQuery("how does token refresh work"), "explanatory");
    assert.equal(classifyLexicalQuery(""), "code-shaped");
  });
});
