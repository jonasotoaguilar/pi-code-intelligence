/**
 * ADR-0018 T3: comment/documentation extraction facts — tier-honest,
 * per-language conventions, association without fabrication, tags, caps.
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  commentLanguageForPath,
  extractCommentFacts,
  type CommentDeclarationInput,
} from "../../../lib/code-intelligence/comment-index.ts";
import type { SyntaxRange } from "../../../lib/code-intelligence/syntax.ts";

function range(startUtf16: number, endUtf16: number, content: string): SyntaxRange {
  const before = content.slice(0, startUtf16);
  const lines = before.split("\n");
  const startLine = lines.length;
  const startCol = (lines[lines.length - 1] ?? "").length;
  const upTo = content.slice(0, endUtf16);
  const upLines = upTo.split("\n");
  const endLine = upLines.length;
  const endCol = (upLines[upLines.length - 1] ?? "").length;
  return {
    startLine, endLine, startColumnUtf16: startCol, endColumnUtf16: endCol,
    startUtf16, endUtf16, startByte: startUtf16, endByte: endUtf16,
  };
}

function decl(content: string, name: string, snippet: string): CommentDeclarationInput {
  const start = content.indexOf(snippet);
  assert.ok(start >= 0, `snippet for ${name} present`);
  return { name, kind: "function", range: range(start, Math.min(content.length, start + snippet.length + 20), content) };
}

describe("comment conventions per language tier", () => {
  test("JS/TS: JSDoc leading comment associates to following declaration; line/block styles", () => {
    const content = [
      "/**",
      " * Validates session tokens before refresh.",
      " * @param token raw token",
      " * @returns true when valid",
      " */",
      "export function validateSessionToken(token: string): boolean { // inline expiry check",
      "  return token.length > 0;",
      "}",
      "// trailing loose note",
      "const url = \"https://example.test//not-a-comment\";",
      "",
    ].join("\n");
    const validateDecl = decl(content, "validateSessionToken", "export function validateSessionToken");
    const validateDeclFull: CommentDeclarationInput = { ...validateDecl, range: { ...validateDecl.range, endUtf16: content.indexOf("}", content.indexOf("return")) + 1 } };
    const { facts, limits } = extractCommentFacts({
      path: "src/auth.ts", content,
      declarations: [validateDeclFull],
    });
    assert.deepEqual(limits, []);
    const jsdoc = facts.find((f) => f.text.includes("Validates session tokens"));
    assert.ok(jsdoc, "JSDoc fact present");
    assert.equal(jsdoc.kind, "documentation");
    assert.equal(jsdoc.association, "declaration");
    assert.equal(jsdoc.associatedSymbol, "validateSessionToken");
    assert.equal(jsdoc.tier, "lexer-associated");
    assert.ok(jsdoc.tags.some((t) => t.label === "param"));
    assert.ok(jsdoc.tags.some((t) => t.label === "returns"));
    const inline = facts.find((f) => f.text.includes("inline expiry check"));
    assert.ok(inline);
    assert.equal(inline.association, "enclosing-declaration");
    // comment markers inside string literals are not facts
    assert.ok(!facts.some((f) => f.text.includes("not-a-comment")));
  });

  test("Python: docstring associates to enclosing def; # comments; string # ignored", () => {
    const content = [
      '"""Module helpers for token expiry."""',
      "",
      "def check_expiry(token):",
      '    """Return True when the token expired."""',
      "    # TODO: use monotonic clock (GH-42)",
      "    marker = '# not a comment'",
      "    return False",
      "",
    ].join("\n");
    const d = decl(content, "check_expiry", "def check_expiry");
    // declaration range must span the body for enclosing association
    const dFull: CommentDeclarationInput = { ...d, range: { ...d.range, endUtf16: content.length } };
    const { facts } = extractCommentFacts({ path: "auth.py", content, declarations: [dFull] });
    const doc = facts.find((f) => f.text.includes("Return True when the token expired"));
    assert.ok(doc, "python docstring fact");
    assert.equal(doc.kind, "documentation");
    assert.equal(doc.associatedSymbol, "check_expiry");
    const todo = facts.find((f) => f.tags.some((t) => t.label === "TODO"));
    assert.ok(todo);
    assert.ok(todo.tags.some((t) => t.label === "issue-ref" && t.value?.includes("42")));
    assert.equal(todo.associatedSymbol, "check_expiry");
    assert.ok(!facts.some((f) => f.text.includes("not a comment")));
    const header = facts.find((f) => f.text.includes("Module helpers"));
    assert.ok(header);
    assert.equal(header.association, "file");
  });

  test("Rust: /// and //! documentation, nested block comments do not leak", () => {
    const content = [
      "//! Crate level token helpers.",
      "",
      "/// Validates a refresh token expiry.",
      "/// Returns true for live tokens.",
      "pub fn validate_refresh(token: &str) -> bool {",
      "    /* outer /* nested */ still comment */",
      "    token.len() > 0 // FIXME: empty token handling",
      "}",
      "",
    ].join("\n");
    const rustDecl = decl(content, "validate_refresh", "pub fn validate_refresh");
    const rustDeclFull: CommentDeclarationInput = { ...rustDecl, range: { ...rustDecl.range, endUtf16: content.length } };
    const { facts } = extractCommentFacts({
      path: "src/lib.rs", content,
      declarations: [rustDeclFull],
    });
    const doc = facts.find((f) => f.text.includes("Validates a refresh token"));
    assert.ok(doc, "rustdoc merged fact");
    assert.equal(doc.kind, "documentation");
    assert.equal(doc.associatedSymbol, "validate_refresh");
    assert.ok(doc.text.includes("Returns true for live tokens"), "consecutive /// lines merge");
    const crateDoc = facts.find((f) => f.text.includes("Crate level token"));
    assert.ok(crateDoc);
    assert.equal(crateDoc.association, "file");
    const fixme = facts.find((f) => f.tags.some((t) => t.label === "FIXME"));
    assert.ok(fixme);
    assert.equal(fixme.association, "enclosing-declaration");
  });

  test("generic C-like and script languages: Go, Java Javadoc, Ruby, Lua, Bash, PHP docblock", () => {
    const go = "// CheckExpiry reports whether token expired.\nfunc CheckExpiry() bool { return false }\n";
    const goFacts = extractCommentFacts({ path: "a.go", content: go, declarations: [decl(go, "CheckExpiry", "func CheckExpiry")] }).facts;
    assert.equal(goFacts[0]?.associatedSymbol, "CheckExpiry");

    const java = "/** Validates the token. */\nclass A { boolean ok() { return true; } }\n";
    const javaFacts = extractCommentFacts({ path: "A.java", content: java, declarations: [] }).facts;
    assert.ok(javaFacts.some((f) => f.kind === "documentation" && f.text.includes("Validates the token")));

    const ruby = "# Validates token expiry\ndef check_expiry\nend\n";
    const rubyFacts = extractCommentFacts({ path: "a.rb", content: ruby, declarations: [decl(ruby, "check_expiry", "def check_expiry")] }).facts;
    assert.equal(rubyFacts[0]?.associatedSymbol, "check_expiry");

    const lua = "-- validates token expiry\nlocal function check_expiry() end\n";
    const luaFacts = extractCommentFacts({ path: "a.lua", content: lua, declarations: [decl(lua, "check_expiry", "local function check_expiry")] }).facts;
    assert.equal(luaFacts[0]?.associatedSymbol, "check_expiry");

    const bash = "# validates token expiry\ncheck_expiry() { :; }\n";
    const bashFacts = extractCommentFacts({ path: "a.sh", content: bash, declarations: [] }).facts;
    assert.ok(bashFacts.some((f) => f.text.includes("validates token expiry")));

    const php = "/** Validates token expiry. */\nfunction checkExpiry() {}\n";
    const phpFacts = extractCommentFacts({ path: "a.php", content: php, declarations: [decl(php, "checkExpiry", "function checkExpiry")] }).facts;
    assert.equal(phpFacts[0]?.associatedSymbol, "checkExpiry");
  });

  test("XML/properties: labelled text units, never fabricated associations", () => {
    const xml = "<root><!-- validates token expiry --><item id=\"x\"/></root>\n";
    const { facts } = extractCommentFacts({
      path: "a.xml", content: xml,
      declarations: [{ name: "x", kind: "variable", range: range(xml.indexOf("<item"), xml.length, xml) }],
    });
    assert.equal(facts.length, 1);
    assert.equal(facts[0]?.tier, "textual-partial");
    assert.equal(facts[0]?.association, "text-unit");
    assert.equal(facts[0]?.associatedSymbol, null);

    const props = "# token expiry seconds\ntoken.ttl=60\n";
    const pFacts = extractCommentFacts({
      path: "a.properties", content: props,
      declarations: [{ name: "token.ttl", kind: "variable", range: range(props.indexOf("token.ttl"), props.length, props) }],
    }).facts;
    assert.ok(pFacts[0]);
    assert.equal(pFacts[0]?.tier, "textual-partial");
    assert.equal(pFacts[0]?.associatedSymbol, null);
  });

  test("no fabrication: stray comment far from declarations stays unattached; JSON yields no facts", () => {
    const content = "export const a = 1;\n\n\n// orphan note about zebras\n\nexport const b = 2;\n";
    const { facts } = extractCommentFacts({
      path: "a.ts", content,
      declarations: [
        decl(content, "a", "export const a"),
        decl(content, "b", "export const b"),
      ],
    });
    const orphan = facts.find((f) => f.text.includes("orphan note"));
    assert.ok(orphan);
    assert.equal(orphan.association, "unattached");
    assert.equal(orphan.associatedSymbol, null);
    assert.equal(orphan.tier, "lexer-unattached");

    assert.deepEqual(extractCommentFacts({ path: "a.json", content: '{"a": 1}\n', declarations: [] }).facts, []);
    assert.equal(commentLanguageForPath("a.json"), null);
    assert.ok(commentLanguageForPath("a.xml") !== null);
  });

  test("caps, unterminated blocks and empty input never throw and stay honest", () => {
    const many = Array.from({ length: 20 }, (_, i) => `// note ${i}`).join("\n\n") + "\n";
    const capped = extractCommentFacts({ path: "a.ts", content: many, declarations: [], maxFacts: 5 });
    assert.ok(capped.facts.length <= 5);
    assert.ok(capped.limits.some((l) => l.includes("truncated")));

    const unterminated = extractCommentFacts({ path: "a.ts", content: "/* never closed TODO\ncode();\n", declarations: [] });
    assert.ok(unterminated.limits.some((l) => l.includes("unterminated")));
    // the TODO text is real comment text; if emitted it must be truncated-flagged
    for (const f of unterminated.facts) assert.equal(f.truncated, true);

    assert.deepEqual(extractCommentFacts({ path: "a.ts", content: "", declarations: [] }).facts, []);
    const weird = extractCommentFacts({ path: "a.py", content: "x = 'unterminated\n# real comment\n", declarations: [] });
    assert.ok(Array.isArray(weird.facts));
  });
});
