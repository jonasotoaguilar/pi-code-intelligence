/**
 * T3 verifier blockers (independent verify): durable regressions for
 * issue-ref extraction, Rust nested unterminated blocks, the
 * per-document term cap, and the provider total limit on the
 * explanatory lexical branch.
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { extractCommentFacts, extractCommentTags } from "../../../lib/code-intelligence/comment-index.ts";
import { createFieldedLexicalIndex } from "../../../lib/intelligence/retrieval/fielded-lexical.ts";
import { createCodeIntelligenceProvider } from "../../../lib/providers/code-intelligence.ts";
import { contextFor, makeTempTree } from "../workspace/support.ts";

describe("issue-ref extraction", () => {
  test("extracts #123 and GH-7, never bare LETTERS-<digit> like UTF-8 / ISO-8859", () => {
    const tags = extractCommentTags("TODO: see #123 and GH-7; uses UTF-8 and ISO-8859");
    const refs = tags.filter((t) => t.label === "issue-ref").map((t) => t.value);
    assert.ok(refs.includes("#123"), `expected #123 in ${JSON.stringify(refs)}`);
    assert.ok(refs.includes("GH-7"), `expected GH-7 in ${JSON.stringify(refs)}`);
    assert.ok(!refs.includes("UTF-8"), `UTF-8 must not be an issue ref: ${JSON.stringify(refs)}`);
    assert.ok(!refs.some((v) => v?.includes("8859")), `ISO-8859 must not be an issue ref: ${JSON.stringify(refs)}`);
    assert.ok(tags.some((t) => t.label === "TODO"), "TODO tag preserved");

    const hashOnly = extractCommentTags("see #7");
    assert.ok(hashOnly.some((t) => t.label === "issue-ref" && t.value === "#7"));

    // preceded by a word character is not a valid boundary
    const glued = extractCommentTags("see abc#456 and xGH-9 end");
    assert.ok(!glued.some((t) => t.label === "issue-ref"), `glued refs must not extract: ${JSON.stringify(glued)}`);
  });
});

describe("Rust nested unterminated block comment", () => {
  test("outer block left open after inner close is truncated with a named limit", () => {
    const result = extractCommentFacts({
      path: "src/lib.rs",
      content: "/* outer /* inner */\nfn x() {}\n",
      declarations: [],
    });
    assert.equal(result.truncated, true);
    assert.ok(
      result.limits.some((l) => l.includes("comment-unterminated-block")),
      `expected comment-unterminated-block limit, got ${JSON.stringify(result.limits)}`,
    );
    assert.ok(result.facts.length > 0, "the unterminated block is still one honest fact");
    assert.equal(result.facts[0]?.truncated, true);
  });

  test("fully closed nested Rust block is not truncated (preserve)", () => {
    const result = extractCommentFacts({
      path: "src/lib.rs",
      content: "/* outer /* inner */ still comment */\nfn x() {}\n",
      declarations: [],
    });
    assert.equal(result.truncated, false);
    assert.ok(!result.limits.some((l) => l.includes("unterminated")));
    assert.equal(result.facts[0]?.truncated, false);
  });
});

describe("per-document term cap across fields", () => {
  test("maxTermsPerDocument bounds the document total, not each field", () => {
    const index = createFieldedLexicalIndex(
      [{
        id: "a", path: "src/gamma.ts", name: "alpha",
        signature: "bravo", docs: "charlie", comments: "delta word", code: "echo foxtrot",
      }],
      { maxTermsPerDocument: 3 },
    );
    assert.ok(index.stats.terms <= 3, `expected stats.terms <= 3, got ${index.stats.terms}`);
    assert.equal(index.stats.truncated, true);
    assert.ok(
      index.limits.some((l) => l.includes("terms truncated") && l.includes("maxTermsPerDocument:3")),
      `expected named terms-truncated limit, got ${JSON.stringify(index.limits)}`,
    );
  });
});

const AUTH = [
  "/**",
  " * Validates session tokens before refresh and checks expiry.",
  " * TODO: replace regex expiry check GH-12",
  " */",
  "export function validateSessionToken(token: string): boolean {",
  "  return token.length > 0;",
  "}",
  "",
].join("\n");

describe("provider explanatory lexical branch respects the total limit", () => {
  test("limit:1 returns at most one item in total (structural + lexical)", async () => {
    const tree = makeTempTree();
    const provider = createCodeIntelligenceProvider({ fieldedLexical: true });
    try {
      tree.write("package.json", JSON.stringify({ name: "demo", type: "module" }));
      tree.write("src/auth.ts", AUTH);
      const outcome = await provider.search(contextFor(tree.root), {
        term: "validates session tokens before refresh expiry",
        limit: 1,
      });
      assert.ok("value" in outcome, JSON.stringify(outcome).slice(0, 400));
      const items = (outcome as unknown as { value: { items: readonly unknown[] } }).value.items;
      assert.ok(items.length <= 1, `expected <=1 total item, got ${items.length}: ${JSON.stringify(items).slice(0, 600)}`);
    } finally {
      tree.cleanup();
      await provider.close();
    }
  });
});
