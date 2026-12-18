import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { INTENT_SHAPES, resolveIntent, structuralLookupTerms, type IntentShape, type SearchMode } from "../../../../lib/intelligence/intent/resolve.ts";

/**
 * The intent resolver is the deterministic front door of `explore` (TECHNICAL_SPEC §3): the
 * query alone decides whether structural, textual or hybrid retrieval is authoritative, and an
 * ambiguous query falls back to hybrid instead of a speculative single mode.
 */

interface Case {
  query: string;
  shape: IntentShape;
  mode: SearchMode;
}

const CASES: readonly Case[] = [
  // exact identifiers
  { query: "validateSession", shape: "identifier", mode: "structural" },
  { query: "get_subscription_usage", shape: "identifier", mode: "structural" },
  { query: "ROUTING_CONFIG", shape: "identifier", mode: "structural" },
  { query: "_privateHelper", shape: "identifier", mode: "structural" },
  { query: "$scope", shape: "identifier", mode: "structural" },
  { query: "refreshSession()", shape: "identifier", mode: "structural" },
  { query: "  validateSession  ", shape: "identifier", mode: "structural" },
  // qualified identifiers
  { query: "Foo.bar", shape: "qualified-identifier", mode: "structural" },
  { query: "Format.Price", shape: "qualified-identifier", mode: "structural" },
  { query: "Session::refresh", shape: "qualified-identifier", mode: "structural" },
  { query: "session.Manager.refresh", shape: "qualified-identifier", mode: "structural" },
  // file paths and globs
  { query: "src/auth/session.ts", shape: "file-path", mode: "textual" },
  { query: "./lib/scope.ts", shape: "file-path", mode: "textual" },
  { query: "/etc/hosts", shape: "file-path", mode: "textual" },
  { query: "lib/workspace/source.ts", shape: "file-path", mode: "textual" },
  { query: "src/auth/session.ts:42", shape: "file-path", mode: "textual" },
  { query: "src/auth/session.ts:42:13", shape: "file-path", mode: "textual" },
  { query: "session.ts", shape: "file-path", mode: "textual" },
  { query: "**/*.ts", shape: "glob", mode: "textual" },
  { query: "src/**/session*.ts", shape: "glob", mode: "textual" },
  { query: "*.test.ts", shape: "glob", mode: "textual" },
  // quoted, protocol and configuration literals
  { query: '"unexpected token"', shape: "literal", mode: "textual" },
  { query: "'application/json'", shape: "literal", mode: "textual" },
  // A slash without an extension may be a protocol string or a path fragment: hybrid.
  { query: "application/json", shape: "literal", mode: "hybrid" },
  { query: "Authorization: Bearer", shape: "literal", mode: "textual" },
  { query: "x-service/1.2", shape: "literal", mode: "textual" },
  { query: "error TS2307", shape: "literal", mode: "textual" },
  { query: "http://localhost:8080/health", shape: "literal", mode: "textual" },
  { query: "max-size=1024", shape: "literal", mode: "textual" },
  { query: "GET /api/v1/users", shape: "literal", mode: "textual" },
  { query: "subscription_usage.limit", shape: "qualified-identifier", mode: "structural" },
  // stack traces
  {
    query: "TypeError: x is not a function\n    at validateSession (src/auth/session.ts:42:13)",
    shape: "stack-trace",
    mode: "hybrid",
  },
  { query: "at Object.<anonymous> (src/index.ts:10:3)", shape: "stack-trace", mode: "hybrid" },
  // questions
  { query: "How does session refresh work?", shape: "question", mode: "hybrid" },
  { query: "Where is get_subscription_usage handled?", shape: "question", mode: "hybrid" },
  { query: "What calls validateSession?", shape: "question", mode: "hybrid" },
  { query: "Why is the token refresh rejected?", shape: "question", mode: "hybrid" },
  { query: "Does the index rebuild on startup?", shape: "question", mode: "hybrid" },
  { query: "how sessions expire", shape: "question", mode: "hybrid" },
  // natural language without a question
  { query: "session refresh", shape: "natural-language", mode: "hybrid" },
  { query: "token validation flow", shape: "natural-language", mode: "hybrid" },
  { query: "the session", shape: "natural-language", mode: "hybrid" },
  { query: "config value", shape: "natural-language", mode: "hybrid" },
  { query: "auth", shape: "identifier", mode: "structural" },
  // ambiguous shapes deliberately fall back to hybrid
  { query: "foo/bar", shape: "literal", mode: "hybrid" },
  { query: "42", shape: "literal", mode: "textual" },
];

describe("resolveIntent", () => {
  test("treats single-line implementation prose with embedded code as natural language", () => {
    const intent = resolveIntent('Add a timeout in `lib/response.js` and reject invalid values with new TypeError("invalid timeout").');
    assert.equal(intent.shape, "natural-language");
    assert.equal(intent.mode, "hybrid");
    assert.equal(intent.literal, undefined);
    assert.ok(intent.terms.includes("response.js"));
  });

  test("treats multiline implementation prose with embedded literals as natural language", () => {
    const intent = resolveIntent('Add a timeout in `lib/response.js`.\nReject invalid values with new TypeError("invalid timeout").');
    assert.equal(intent.shape, "natural-language");
    assert.equal(intent.mode, "hybrid");
    assert.equal(intent.literal, undefined);
    assert.ok(intent.terms.length > 0);
    assert.ok(intent.terms.every((term) => !/[\r\n]/.test(term)));
  });

  test("classifies every documented query shape deterministically", () => {
    assert.ok(CASES.length >= 40, `the table must cover at least 40 queries, has ${CASES.length}`);
    for (const entry of CASES) {
      const intent = resolveIntent(entry.query);
      assert.equal(intent.shape, entry.shape, `shape for ${JSON.stringify(entry.query)}`);
      assert.equal(intent.mode, entry.mode, `mode for ${JSON.stringify(entry.query)}`);
      assert.ok(INTENT_SHAPES.includes(intent.shape));
    }
  });

  test("is deterministic and free of hidden state", () => {
    const first = resolveIntent("How does session refresh work?");
    const second = resolveIntent("How does session refresh work?");
    assert.deepEqual(first, second);
    assert.deepEqual(resolveIntent("validateSession"), resolveIntent("validateSession"));
  });

  test("the contract examples carry the identifier the user named", () => {
    const flow = resolveIntent("How does session refresh work?");
    assert.ok(flow.terms.includes("refresh"), flow.terms.join(","));

    const where = resolveIntent("Where is get_subscription_usage handled?");
    assert.ok(where.terms.includes("get_subscription_usage"), where.terms.join(","));

    const calls = resolveIntent("What calls validateSession?");
    assert.ok(calls.terms.includes("validateSession"), calls.terms.join(","));
  });

  test("identifiers expose the full name first and the last segment for a qualified name", () => {
    assert.deepEqual(resolveIntent("validateSession").terms, ["validateSession"]);
    assert.deepEqual(resolveIntent("refreshSession()").terms, ["refreshSession"]);
    assert.deepEqual(resolveIntent("Format.Price").terms, ["Format.Price", "Price"]);
    assert.deepEqual(resolveIntent("Session::refresh").terms, ["Session::refresh", "refresh"]);
  });

  test("paths expose the path itself first and the file name as a second term", () => {
    const path = resolveIntent("src/auth/session.ts:42");
    assert.equal(path.path, "src/auth/session.ts");
    assert.equal(path.line, 42);
    assert.deepEqual(path.terms, ["src/auth/session.ts", "session.ts"]);
  });

  test("a stack trace exposes its location and the frame symbol", () => {
    const trace = resolveIntent("at validateSession (src/auth/session.ts:42:13)");
    assert.equal(trace.path, "src/auth/session.ts");
    assert.equal(trace.line, 42);
    assert.ok(trace.terms.includes("validateSession"), trace.terms.join(","));
  });

  test("a quoted literal is unquoted exactly once and keeps its quoting characters out of the terms", () => {
    assert.equal(resolveIntent('"unexpected token"').literal, "unexpected token");
    assert.equal(resolveIntent("'application/json'").literal, "application/json");
    assert.equal(resolveIntent("application/json").literal, "application/json");
    assert.equal(resolveIntent("validateSession").literal, undefined);
  });

  test("an ambiguous query says why it stayed hybrid instead of guessing", () => {
    const ambiguous = resolveIntent("foo/bar");
    assert.equal(ambiguous.mode, "hybrid");
    assert.ok(ambiguous.ambiguities.length > 0, "ambiguity must be reported");
    assert.deepEqual(resolveIntent("validateSession").ambiguities, []);
  });

  test("an empty query never throws and never claims a mode it cannot support", () => {
    const empty = resolveIntent("   ");
    assert.equal(empty.terms.length, 0);
    assert.equal(empty.mode, "hybrid");
    assert.ok(empty.ambiguities.includes("empty-query"));
  });

  test("natural language keywords skip stopwords and keep the useful words", () => {
    const nl = resolveIntent("how does the session refresh middleware work");
    for (const stopword of ["how", "does", "the", "work"]) {
      assert.equal(nl.terms.includes(stopword), false, `${stopword} is a stopword`);
    }
    assert.ok(nl.terms.includes("session"));
    assert.ok(nl.terms.includes("refresh"));
    assert.ok(nl.terms.length <= 5);
  });

  test("an identifier-looking token outranks the ordinary words of a question", () => {
    const intent = resolveIntent("what breaks if I rename rotateToken?");
    assert.equal(intent.shape, "question");
    assert.equal(intent.terms[0], "rotateToken", intent.terms.join(","));
    for (const word of ["breaks", "if", "rename"]) {
      assert.equal(intent.terms.includes(word), false, `${word} is question phrasing, not a lookup term`);
    }
  });

  test("camelCase, snake_case and qualified names lead a stopword-heavy phrase", () => {
    assert.equal(resolveIntent("is the get_subscription_usage helper still in use?").terms[0], "get_subscription_usage");
    assert.equal(resolveIntent("how does TokenStore.put behave?").terms[0], "TokenStore.put");
    assert.equal(
      resolveIntent("I want to know what the refreshLegacyToken helper does").terms[0],
      "refreshLegacyToken",
    );
  });

  test("structural lookups never spend a term on a word that cannot be a symbol", () => {
    const withIdentifier = resolveIntent("what breaks if I rename rotateToken?");
    assert.deepEqual(structuralLookupTerms(withIdentifier).slice(0, 2), ["rotateToken"]);

    // A question without an identifier keeps today's behaviour: every word stays eligible.
    const wordsOnly = resolveIntent("how does the session refresh middleware work");
    assert.deepEqual(structuralLookupTerms(wordsOnly).slice(0, 2), wordsOnly.terms.slice(0, 2));

    // A bare identifier lookup is unchanged.
    assert.deepEqual(structuralLookupTerms(resolveIntent("rotateToken")), ["rotateToken"]);
  });

  test("a flow question is marked as such and other questions are not", () => {
    assert.equal(resolveIntent("How does a session refresh reach the token store?").task, "flow");
    assert.equal(resolveIntent("How are expired sessions rejected?").task, undefined);
    assert.equal(resolveIntent("Where is get_subscription_usage handled?").task, undefined);
    assert.equal(resolveIntent("refreshSession").task, undefined);
  });
});
