/**
 * ADR-0018 T3 persistence: comment/documentation facts stored in the
 * existing content-addressed `blob_facts` store via CieIndexManager —
 * parser/version/language-tier keys, honest validation, corrupt/wrong-tier
 * rejection, parser-version invalidation, and bounded payloads.
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, test } from "node:test";

import {
  CIE_COMMENT_FACTS_PARSER,
  CIE_COMMENT_FACTS_PARSER_VERSION,
  CieIndexManager,
} from "../../../lib/code-intelligence/indexer.ts";
import {
  commentDeclarationsKey,
  commentFactsKind,
  extractCommentFacts,
  restoreCommentFacts,
  validateCommentFactsPayload,
  type CommentDeclarationInput,
} from "../../../lib/code-intelligence/comment-index.ts";
import { openManifestStore } from "../../../lib/code-intelligence/manifest.ts";
import { makeTempTree, sha256Hex, type TempTree } from "../workspace/support.ts";

const AUTH = [
  "/**",
  " * Validates session tokens before refresh and checks expiry.",
  " * @param token raw bearer token",
  " */",
  "export function validateSessionToken(token: string): boolean {",
  "  // TODO: replace regex expiry check GH-12",
  "  return token.length > 0;",
  "}",
  "",
].join("\n");
const XML = "<root><!-- validates token expiry --><item id=\"x\"/></root>\n";

function decls(): CommentDeclarationInput[] {
  const start = AUTH.indexOf("export function validateSessionToken");
  const end = AUTH.indexOf("}", AUTH.indexOf("return")) + 1;
  const before = AUTH.slice(0, start).split("\n");
  const line = before.length;
  const col = (before[before.length - 1] ?? "").length;
  const upTo = AUTH.slice(0, end).split("\n");
  return [{
    name: "validateSessionToken", kind: "function",
    range: {
      startLine: line, endLine: upTo.length,
      startColumnUtf16: col, endColumnUtf16: (upTo[upTo.length - 1] ?? "").length,
      startUtf16: start, endUtf16: end, startByte: start, endByte: end,
    },
  }];
}

function setup(options: { maxPayloadBytes?: number } = {}): { tree: TempTree; storeTree: TempTree; storePath: string; manager: CieIndexManager } {
  const tree = makeTempTree();
  const storeTree = makeTempTree();
  const storePath = join(storeTree.root, "cie.db");
  const manager = new CieIndexManager({
    storePath,
    ...(options.maxPayloadBytes !== undefined ? { maxPayloadBytes: options.maxPayloadBytes } : {}),
  });
  return { tree, storeTree, storePath, manager };
}

describe("comment fact persistence accessors", () => {
  test("store then get round-trips facts with path rebinding across worktrees", async () => {
    const { storeTree, manager } = setup();
    try {
      const declarations = decls();
      const declarationsKey = commentDeclarationsKey(declarations);
      const result = extractCommentFacts({ path: "src/auth.ts", content: AUTH, declarations });
      assert.ok(result.facts.some((f) => f.associatedSymbol === "validateSessionToken"));
      const stored = manager.storeCommentFacts({
        contentHash: sha256Hex(AUTH), language: "typescript", path: "src/auth.ts",
        byteLength: Buffer.byteLength(AUTH), utf16Length: AUTH.length,
        declarationsKey, result,
      });
      assert.deepEqual(stored, { status: "stored" }, JSON.stringify(stored));

      const hit = manager.getStoredCommentFacts({
        contentHash: sha256Hex(AUTH), language: "typescript", path: "renamed/auth.ts",
        byteLength: Buffer.byteLength(AUTH), utf16Length: AUTH.length, declarationsKey,
      });
      assert.equal(hit.status, "found", JSON.stringify(hit));
      if (hit.status !== "found") return;
      assert.equal(hit.facts.facts.length, result.facts.length);
      assert.ok(hit.facts.facts.every((f) => f.path === "renamed/auth.ts"), "path rebound to current worktree path");
      const jsdoc = hit.facts.facts.find((f) => f.text.includes("Validates session tokens"));
      assert.ok(jsdoc);
      assert.equal(jsdoc.associatedSymbol, "validateSessionToken");
      assert.equal(jsdoc.tier, "lexer-associated");
      assert.equal(jsdoc.satisfiesStructuralCoverage, false);
    } finally {
      await manager.close();
      storeTree.cleanup();
    }
  });

  test("keys encode parser, version and language/tier kind in the existing blob_facts store", async () => {
    const { storePath, storeTree, manager } = setup();
    try {
      assert.equal(CIE_COMMENT_FACTS_PARSER, "cie-comments");
      assert.equal(CIE_COMMENT_FACTS_PARSER_VERSION, "v1");
      const result = extractCommentFacts({ path: "src/auth.ts", content: AUTH, declarations: decls() });
      assert.equal(manager.storeCommentFacts({
        contentHash: sha256Hex(AUTH), language: "typescript", path: "src/auth.ts",
        byteLength: Buffer.byteLength(AUTH), utf16Length: AUTH.length,
        declarationsKey: commentDeclarationsKey(decls()), result,
      }).status, "stored");
      const xmlResult = extractCommentFacts({ path: "a.xml", content: XML, declarations: [] });
      assert.equal(manager.storeCommentFacts({
        contentHash: sha256Hex(XML), language: "xml", path: "a.xml",
        byteLength: Buffer.byteLength(XML), utf16Length: XML.length,
        declarationsKey: "", result: xmlResult,
      }).status, "stored");
      await manager.close();

      const opened = openManifestStore({ path: storePath });
      assert.equal(opened.status, "opened");
      if (opened.status !== "opened") return;
      try {
        assert.equal(commentFactsKind("typescript"), "comments:typescript:lexer");
        assert.equal(commentFactsKind("xml"), "comments:xml:textual-partial");
        const ts = opened.store.getFact({
          contentHash: sha256Hex(AUTH), parser: CIE_COMMENT_FACTS_PARSER,
          parserVersion: CIE_COMMENT_FACTS_PARSER_VERSION, kind: "comments:typescript:lexer",
        });
        assert.equal(ts.status, "found");
        const xml = opened.store.getFact({
          contentHash: sha256Hex(XML), parser: CIE_COMMENT_FACTS_PARSER,
          parserVersion: CIE_COMMENT_FACTS_PARSER_VERSION, kind: "comments:xml:textual-partial",
        });
        assert.equal(xml.status, "found");
        if (xml.status === "found") {
          const payload = xml.fact.payload as { facts: { tier: string }[] };
          assert.ok(payload.facts.every((f) => f.tier === "textual-partial"));
        }
      } finally {
        opened.store.close();
      }
    } finally {
      await manager.close().catch(() => undefined);
      storeTree.cleanup();
    }
  });

  test("not-found, wrong language/tier/declarations/byteLength, corrupt and wrong-version are invalid, never found", async () => {
    const { storePath, storeTree, manager } = setup();
    try {
      const declarations = decls();
      const declarationsKey = commentDeclarationsKey(declarations);
      const result = extractCommentFacts({ path: "src/auth.ts", content: AUTH, declarations });
      const base = {
        contentHash: sha256Hex(AUTH), language: "typescript", path: "src/auth.ts",
        byteLength: Buffer.byteLength(AUTH), utf16Length: AUTH.length, declarationsKey,
      };
      assert.equal(manager.getStoredCommentFacts(base).status, "not-found");
      assert.equal(manager.storeCommentFacts({ ...base, result }).status, "stored");
      assert.equal(manager.getStoredCommentFacts({ ...base, language: "python" }).status, "not-found", "other language kind misses");
      assert.equal(manager.getStoredCommentFacts({ ...base, byteLength: Buffer.byteLength(AUTH) + 1 }).status, "invalid");
      assert.equal(manager.getStoredCommentFacts({ ...base, declarationsKey: "other-decls" }).status, "invalid");
      await manager.close();

      // Tamper the stored payload: wrong tier on a lexer-associated fact.
      const opened = openManifestStore({ path: storePath });
      assert.equal(opened.status, "opened");
      if (opened.status !== "opened") return;
      const got = opened.store.getFact({
        contentHash: sha256Hex(AUTH), parser: CIE_COMMENT_FACTS_PARSER,
        parserVersion: CIE_COMMENT_FACTS_PARSER_VERSION, kind: commentFactsKind("typescript"),
      });
      assert.equal(got.status, "found");
      if (got.status !== "found") return;
      const payload = got.fact.payload as { facts: Record<string, unknown>[]; language: string };
      const tampered = {
        ...payload,
        facts: payload.facts.map((f, i) => i === 0 ? { ...f, tier: "textual-partial" } : f),
      };
      assert.equal(validateCommentFactsPayload(tampered, {
        language: "typescript", byteLength: Buffer.byteLength(AUTH), utf16Length: AUTH.length, declarationsKey,
      }), null);
      assert.equal(restoreCommentFacts(tampered, {
        language: "typescript", path: "src/auth.ts", byteLength: Buffer.byteLength(AUTH), utf16Length: AUTH.length, declarationsKey,
      }), null);
      assert.equal(opened.store.putFact({
        contentHash: sha256Hex(AUTH), parser: CIE_COMMENT_FACTS_PARSER,
        parserVersion: CIE_COMMENT_FACTS_PARSER_VERSION, kind: commentFactsKind("typescript"), payload: tampered,
      }).status, "stored");
      opened.store.close();

      const manager2 = new CieIndexManager({ storePath });
      try {
        const hit = manager2.getStoredCommentFacts(base);
        assert.equal(hit.status, "invalid", JSON.stringify(hit));
      } finally {
        await manager2.close();
      }
    } finally {
      await manager.close().catch(() => undefined);
      storeTree.cleanup();
    }
  });

  test("oversize payloads are refused as invalid/payload-too-large; closed manager is unavailable", async () => {
    const { storeTree, manager } = setup({ maxPayloadBytes: 128 });
    try {
      const result = extractCommentFacts({ path: "src/auth.ts", content: AUTH, declarations: decls() });
      const stored = manager.storeCommentFacts({
        contentHash: sha256Hex(AUTH), language: "typescript", path: "src/auth.ts",
        byteLength: Buffer.byteLength(AUTH), utf16Length: AUTH.length,
        declarationsKey: commentDeclarationsKey(decls()), result,
      });
      assert.equal(stored.status, "invalid", JSON.stringify(stored));
      if (stored.status === "invalid") assert.equal(stored.reason, "payload-too-large");
    } finally {
      await manager.close();
    }
    const closedHit = manager.getStoredCommentFacts({
      contentHash: sha256Hex(AUTH), language: "typescript", path: "src/auth.ts", byteLength: Buffer.byteLength(AUTH),
    });
    assert.deepEqual(closedHit, { status: "unavailable", reason: "closed" });
    const closedStore = manager.storeCommentFacts({
      contentHash: sha256Hex(AUTH), language: "typescript",
      byteLength: Buffer.byteLength(AUTH), utf16Length: AUTH.length, declarationsKey: "",
      result: { facts: [], limits: [], truncated: false },
    });
    assert.deepEqual(closedStore, { status: "unavailable", reason: "closed" });
    storeTree.cleanup();
  });

  test("truncated / extraction-failure results persist honestly and restore as truncated", async () => {
    const { storeTree, manager } = setup();
    try {
      const declarationsKey = "";
      const failure = {
        facts: [], limits: ["comment-extraction-failure:src/auth.ts:boom"], truncated: true,
      } as const;
      assert.equal(manager.storeCommentFacts({
        contentHash: sha256Hex(AUTH), language: "typescript", path: "src/auth.ts",
        byteLength: Buffer.byteLength(AUTH), utf16Length: AUTH.length, declarationsKey, result: failure,
      }).status, "stored");
      const hit = manager.getStoredCommentFacts({
        contentHash: sha256Hex(AUTH), language: "typescript", path: "src/auth.ts",
        byteLength: Buffer.byteLength(AUTH), utf16Length: AUTH.length, declarationsKey,
      });
      assert.equal(hit.status, "found", JSON.stringify(hit));
      if (hit.status === "found") {
        assert.equal(hit.facts.truncated, true);
        assert.deepEqual([...hit.facts.limits], [...failure.limits]);
        assert.equal(hit.facts.facts.length, 0);
      }
      // A truncated unterminated-block fact round-trips with its flag.
      const content = "/* never closed TODO\ncode();\n";
      const unterminated = extractCommentFacts({ path: "a.ts", content, declarations: [] });
      assert.ok(unterminated.truncated);
      assert.equal(manager.storeCommentFacts({
        contentHash: sha256Hex(content), language: "typescript", path: "a.ts",
        byteLength: Buffer.byteLength(content), utf16Length: content.length, declarationsKey: "", result: unterminated,
      }).status, "stored");
      const hit2 = manager.getStoredCommentFacts({
        contentHash: sha256Hex(content), language: "typescript", path: "b.ts",
        byteLength: Buffer.byteLength(content), utf16Length: content.length, declarationsKey: "",
      });
      assert.equal(hit2.status, "found", JSON.stringify(hit2));
      if (hit2.status === "found") {
        assert.equal(hit2.facts.truncated, true);
        assert.ok(hit2.facts.facts.length === 0 || hit2.facts.facts.every((f) => f.truncated));
      }
    } finally {
      await manager.close();
      storeTree.cleanup();
    }
  });
});
